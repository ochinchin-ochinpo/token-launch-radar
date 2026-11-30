// Token launch radar: score the sealed snapshot and lay out /output.
//
// Run it outside the grader, where /input and /output are mounted:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
//
// The scoring lives in lib/model.ts and the dossier writer in
// vendor/makefun-board.ts. This file only wires them together: read the
// snapshot, build the ranked board, write the dashboard's data file, copy
// the static dashboard and the three screenshots, then seal the dossier.
// It needs nothing but the Node standard library.

import {
  copyFileSync as copyFile,
  existsSync as exists,
  mkdirSync as makeDir,
  readFileSync as readFile,
  readdirSync as readDir,
  statSync as stat,
  writeFileSync as writeFile,
} from 'node:fs';
import { join as joinPath } from 'node:path';
import { fileURLToPath as toPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot as readSnapshot } from './lib/model.ts';
import { buildDossier as sealDossier } from './vendor/makefun-board.ts';

const here = toPath(new URL('.', import.meta.url));

// Caps the grader enforces on the dossier (see reference/gate.json).
const DOSSIER_TEXT_LIMIT = 65_536;
const SHOT_LIMITS = { max: 4, max_bytes: 524_288 };
const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Read a `--name <value>` (or `--name=<value>`) flag, else the fallback. */
function flag(name: string, fallback: string): string {
  const args = process.argv;
  const at = args.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < args.length) return args[at + 1]!;
  const joined = args.find((a) => a.startsWith(`--${name}=`));
  return joined === undefined ? fallback : joined.slice(name.length + 3);
}

/** Print an error to stderr and exit with the given code. */
function fail(message: string, code: number): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(code);
}

const inputArg = flag('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : joinPath(inputArg, 'snapshot.json');
if (!exists(inputFile)) {
  fail(`no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input`, 2);
}
const outDir = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = readSnapshot(readFile(inputFile, 'utf8'));
const scored = buildRadar(snapshot);
const board = scored.board;
const radar = scored.radar;
const issue = boardIssue(board, snapshot);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`, 1);

makeDir(outDir, { recursive: true });
writeFile(joinPath(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFile(joinPath(outDir, 'data.js'), dataScript(radar));

/** Copy a directory's plain files into `to`, skipping dotfiles. Returns the names copied. */
function copyDir(from: string, to: string): string[] {
  if (!exists(from)) return [];
  makeDir(to, { recursive: true });
  const names: string[] = [];
  for (const name of readDir(from)) {
    if (name[0] === '.') continue;
    const path = joinPath(from, name);
    if (!stat(path).isFile()) continue;
    copyFile(path, joinPath(to, name));
    names.push(name);
  }
  return names;
}

copyDir(joinPath(here, 'dashboard'), joinPath(outDir, 'dashboard'));
const shots = copyDir(joinPath(here, 'screenshots'), joinPath(outDir, 'screenshots'));
if (shots.length < 3) {
  fail(`screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view`, 1);
}
for (const shot of shots) {
  if (!SHOT_NAME.test(shot)) {
    fail(`screenshots/${shot}: names use letters, digits and . _ - only, 1 to 128 characters`, 1);
  }
}

// Seal the dossier last: the scorer rebuilds it from this output and compares the bytes.
writeFile(
  joinPath(outDir, 'dossier.json'),
  sealDossier(outDir, {
    text_max_bytes: DOSSIER_TEXT_LIMIT,
    screenshots: SHOT_LIMITS,
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

const summary =
  `token radar: scored ${board.length} rows from ${snapshot.protocols.length} protocols ` +
  `(${snapshot.watchlist.length} watchlist, ${radar.early_size} early, ${radar.live_size} live set aside)\n` +
  `token radar: wrote ${joinPath(outDir, 'board.json')}, ${joinPath(outDir, 'data.js')}, ` +
  `${joinPath(outDir, 'dashboard')} (3 files), ${joinPath(outDir, 'screenshots')} (${shots.length} images) ` +
  `and ${joinPath(outDir, 'dossier.json')}\n`;
process.stdout.write(summary);
