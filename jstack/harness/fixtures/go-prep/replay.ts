import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { checkout, git, gitState, kitchen, REPO } from '../../../../prep/test/helpers.js';
import expected from '../prep/expected.json' with { type: 'json' };

const [temp, native, core] = process.argv.slice(2);
const work = fs.realpathSync(temp);
const bun = process.execPath;
const path0 = process.env.PATH;
const cache = process.env.BUN_INSTALL_CACHE_DIR ?? path.join(process.env.HOME!, '.bun/install/cache');
const home = path.join(work, 'home');
const bin = path.join(work, 'bin');
const networkBin = path.join(work, 'workshop-bin');
for (const p of [home, bin, networkBin]) fs.mkdirSync(p);
for (const key of Object.keys(process.env)) {
  if (key.startsWith('GIT_') || ['ENV', 'BASH_ENV', 'NODE_OPTIONS', 'NODE_PATH'].includes(key)) delete process.env[key];
}
Object.assign(process.env, {
  HOME: home, TMPDIR: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_DATE: '2026-01-01T12:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T12:00:00Z',
  NODE_DISABLE_COMPILE_CACHE: '1', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', BUN_INSTALL_CACHE_DIR: cache, LC_ALL: 'C', TZ: 'UTC',
});
process.umask(0o022);
assert.equal(process.versions.bun, '1.4.5');

// Load the actual reference modules from each disposable checkout, not from the station.
const reference = `
  const [oct, cwd] = process.argv.slice(1);
  const { Run } = await import(oct + '/prep/src/flow.js');
  const { Events } = await import(oct + '/prep/src/events.js');
  const { attach } = await import(oct + '/prep/src/plain.js');
  const flags = { yes: true, plain: true };
  const events = new Events(flags);
  const face = await attach(events, flags);
  const run = new Run(flags, events, { oct, cwd });
  run.mac = false;
  process.exitCode = await run.go();
  await face.close();
`;
const bunArgs = ['run', '--no-install', '--no-env-file'];

type Observation = { exit: number | null; out: string; err: string; ms: number };
function call(argv: string[], cwd: string, env = process.env): Observation {
  const start = performance.now();
  const r = spawnSync(argv[0], argv.slice(1), { cwd, env, encoding: 'utf8', timeout: 20_000, maxBuffer: 2 ** 23 });
  const ms = performance.now() - start;
  if (r.error) throw r.error;
  assert.equal(r.signal, null, argv.join(' '));
  return { exit: r.status, out: r.stdout, err: r.stderr, ms };
}
function exits(r: Observation, n: number) { assert.equal(r.exit, n, r.out + r.err); }
function clean(r: Observation, n: number) { exits(r, n); assert.equal(r.err, ''); }
function hash(bytes: Buffer | string) { return createHash('sha256').update(bytes).digest('hex'); }
function logJSON(label: string, data: unknown) { console.log(`${label}: ${JSON.stringify(data)}`); }

// Keep `node` off the workshop PATH and `bun` off the native core PATH.
for (const cmd of ['sh', 'bash', 'git', 'dirname', 'id', 'jq', 'uname', ...(process.platform === 'darwin' ? ['sw_vers'] : [])]) {
  const found = call(['/bin/sh', '-c', 'command -v "$1"', 'sh', cmd], work);
  exits(found, 0);
  fs.symlinkSync(found.out.trim(), path.join(networkBin, cmd));
}
fs.symlinkSync(bun, path.join(networkBin, 'bun'));
// The archived commands spell the runtime "node" and check its compatibility version.
fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh
if [ "$#" = 1 ] && [ "$1" = --version ]; then
  printf '%s\\n' '${process.version}'
  exit 0
fi
exec '${bun.replaceAll("'", "'\\''")}' --no-install --no-env-file "$@"
`, { mode: 0o755 });
for (const cmd of ['awk', 'bash', 'cat', 'dirname', 'git', 'id', 'jq', 'mkdir', 'sed', 'sh', 'tr', 'uname', 'wc', ...(process.platform === 'darwin' ? ['sw_vers'] : [])]) {
  const found = call(['/bin/sh', '-c', 'command -v "$1"', 'sh', cmd], work);
  exits(found, 0);
  fs.symlinkSync(found.out.trim(), path.join(bin, cmd));
}
const goEnv = { ...process.env, PATH: bin };
const bunEnv = { ...process.env, PATH: `${networkBin}:${bin}:${path0}` };
const workshopEnv = { ...process.env, PATH: networkBin };
clean(call(['/bin/sh', '-c', '! command -v bun && command -v node >/dev/null'], work, goEnv), 0);
clean(call(['/bin/sh', '-c', '! command -v node && ! command -v npm'], work, workshopEnv), 0);

if (!process.env.PREP_DEPS) {
  const deps = path.join(work, 'frozen-deps');
  fs.mkdirSync(deps);
  for (const rel of ['package.json', 'bun.lock', 'jstack/harness/frozen-install.ts', 'docs/package.json', 'jstack/dashboard/package.json',
    ...fs.readdirSync(path.join(REPO, 'packages')).map(name => `packages/${name}/package.json`)]) {
    if (!fs.existsSync(path.join(REPO, rel))) continue;
    fs.mkdirSync(path.dirname(path.join(deps, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(deps, rel));
  }
  const original = hash(fs.readFileSync(path.join(deps, 'bun.lock')));
  const install = call([bun, ...bunArgs, 'jstack/harness/frozen-install.ts'], deps);
  exits(install, 0);
  assert.equal(hash(fs.readFileSync(path.join(deps, 'bun.lock'))), original);
  process.env.PREP_DEPS = path.join(deps, 'node_modules');
  logJSON('frozen dependency staging ms (not a setup sample)', +install.ms.toFixed(3));
}
assert.ok(fs.existsSync(path.join(process.env.PREP_DEPS, 'yaml/package.json')), 'frozen yaml dependency is missing');

function snapshot(dir: string, mtime = true) {
  const files: Record<string, { mode: number; sha: string; mtime?: number }> = {};
  function record(rel: string) {
    const file = path.join(dir, rel);
    const s = fs.lstatSync(file);
    if (s.isDirectory()) {
      for (const name of fs.readdirSync(file)) if (name !== '.git') record(path.join(rel, name));
    } else {
      const bytes = s.isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file);
      files[rel] = { mode: s.mode & 0o777, sha: hash(bytes), ...(mtime ? { mtime: s.mtimeMs } : {}) };
    }
  }
  record('');
  if (fs.existsSync(path.join(dir, '.git/jstack'))) record('.git/jstack');
  return files;
}
function state(dir: string) { return { files: snapshot(dir), git: gitState(dir), config: git(dir, 'config', '--local', '--list') }; }
function stable(s: string, dir: string, oct: string) {
  return s.replaceAll(dir, '<kitchen>').replaceAll(oct, '<checkout>')
    .replace(/sha256:[a-f0-9]{12}\b/g, '<version>')
    .replace(/done in .*? s\./g, 'done.')
    .replace(/added \d+, changed/g, 'added <files>, changed')
    .replace(/port \d+$/gm, 'port <port>')
    .replace(/committed [a-f0-9]+$/gm, 'committed <commit>')
    .replace(/\/runs\/\d{4}-[\dT-]+\.json\./g, '/runs/<run>.json.');
}
function golden(name: 'fresh' | 'rerun' | 'refused', r: Observation, dir: string, oct: string) {
  clean(r, expected[name].exit);
  const lines = r.out.split('\n').filter(s => /^(?:Step (?:[4-8]|12): done|Step 2: failed|Step (?:9|10|11): skipped|Done\.|Stopped,|Fix:|This run's record:|convention:|commit:)/.test(s));
  assert.deepEqual(lines.map(l => stable(l, dir, oct)), expected[name].stdout, name);
  if (name !== 'fresh') assert.doesNotMatch(r.out, /^Step [4-9] of /m);
}
function checkFresh(dir: string, oct: string, head: string) {
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.deepEqual(git(dir, 'log', `${head}..HEAD`, '--format=%s').split('\n').map(s => stable(s, dir, oct)), expected.commits);
  assert.equal(git(dir, 'config', '--local', '--get', 'core.hooksPath'), expected.hooksPath);
  for (const [rel, f] of Object.entries(expected.files)) {
    const out = path.join(dir, rel);
    assert.equal((fs.statSync(out).mode & 0o777).toString(8), f.mode, rel);
    if ('text' in f) assert.equal(fs.readFileSync(out, 'utf8'), f.text, rel);
    if ('contains' in f) for (const fragment of f.contains) assert.ok(fs.readFileSync(out, 'utf8').includes(fragment), rel);
  }
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'kitchen/jstack.lock'), 'utf8'));
  assert.ok(lock.files['worker.md']);
  for (const [rel, sha] of Object.entries(lock.files)) {
    const extensions: Record<string, string> = { 'runtimes/omp/house-rules.ts': '.omp/extensions/house-rules.ts', 'runtimes/omp/todos.ts': '.omp/extensions/jstack-todos.ts' };
    const target = path.join(dir, extensions[rel] ?? (rel.startsWith('dashboard/') ? rel : `kitchen/${rel}`));
    const from = path.join(oct, 'jstack', rel);
    assert.equal(fs.statSync(target).mode & 0o777, fs.statSync(from).mode & 0o777, rel);
    const bytes = fs.readFileSync(target);
    assert.deepEqual(bytes, fs.readFileSync(from), rel);
    assert.equal(hash(bytes), sha, rel);
  }
}
type RecordedStep = { name: string; state: string; summary: string; commands: { cmd: string; exit: number }[]; files: number };
type RecordedRun = {
  id: string; head: string; route: string; exit: number; status: Record<string, string>;
  steps: RecordedStep[]; files: Record<string, { kind: string; step: number; sha: string | null }>;
  board: { files: { path: string }[]; key: string; keyBefore: boolean };
  hooksPathSet: string; hooksPathBefore: string | null;
};
function runRecord(dir: string): RecordedRun {
  const runs = path.join(dir, '.scratch/prep/runs');
  const names = fs.readdirSync(runs);
  assert.equal(names.length, 1);
  return JSON.parse(fs.readFileSync(path.join(runs, names[0]), 'utf8'));
}
function comparable(dir: string, oct: string) {
  const m = runRecord(dir);
  return Object.fromEntries(Object.entries(snapshot(dir, false)).map(([p, info]) => {
    const file = path.join(dir, p);
    let sha: string | undefined;
    if (p === '.git/jstack/card.key') {
      assert.ok(fs.statSync(file).size > 0); sha = '<generated key>';
    } else if (p === '.plans/kitchen/cards/KIT-1.md') {
      sha = hash(fs.readFileSync(file, 'utf8').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<timestamp>'));
    } else if (p.startsWith('.scratch/prep/logs/')) {
      const s = fs.readFileSync(file, 'utf8');
      assert.match(s, /^\$ /); assert.match(s, /\[exit (?:\d+|signal) after \d+ ms\]$/m);
      // Commands are compared in the run record; raw stdout contains runtime versions and commit IDs.
      sha = '<command transcript>';
    } else if (p.startsWith('.scratch/prep/runs/')) {
      const normalize = (s: string) => stable(s, dir, oct).replace(/\bnode ((?:\S+\/)?(?:jstack|invariants|orders)\.ts)/g, 'bun run --no-install --no-env-file $1');
      const steps = m.steps.map(({ name, state, summary, commands, files }) => ({ name, state, summary: normalize(summary), files,
        commands: commands.map(({ cmd, exit }) => ({ cmd: normalize(cmd), exit })) }));
      const files = Object.fromEntries(Object.entries(m.files).filter(([name]) => !name.startsWith('.plans/'))
        .map(([name, f]) => [name, { kind: f.kind, step: f.step, sha: f.sha }]));
      const board = { paths: m.board.files.map(f => f.path), key: stable(m.board.key, dir, oct), keyBefore: m.board.keyBefore };
      sha = hash(JSON.stringify({ steps, files: Object.entries(files).sort(), board, head: m.head, route: m.route, status: m.status,
        hooksPathSet: m.hooksPathSet, hooksPathBefore: m.hooksPathBefore, exit: m.exit }));
    }
    return [p.replaceAll(m.id, '<run>'), { ...info, ...(sha === undefined ? {} : { sha }) }];
  }));
}

function installBinary(oct: string, binary: string) {
  const dest = path.join(oct, 'prep/go/prep');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(binary, dest);
  fs.appendFileSync(path.join(oct, '.git/info/exclude'), '/prep/go/prep\n');
  return dest;
}

const sides = ['Bun', 'Go'].map(name => {
  const dir = path.join(work, name);
  const { oct } = checkout(dir);
  const target = kitchen(dir);
  const pristine = snapshot(target, false);
  const exe = installBinary(oct, core);
  const env = name === 'Bun' ? bunEnv : goEnv;
  const launch = name === 'Bun' ? [bun, ...bunArgs, path.join(oct, 'prep/src/prep.js')] : [exe];
  const setup = (cwd: string) => name === 'Bun' ? call([bun, '--no-env-file', '-e', reference, oct, cwd], cwd, env) : call([...launch, '--plain', '--yes'], cwd, env);
  return { name, dir, oct, target, launch, env, setup, pristine };
});
const homeBefore = snapshot(home);
const outputs: unknown[] = [];
const timings: unknown[] = [];
for (const s of sides) {
  const { name, target, oct, dir, setup } = s;
  const head = git(target, 'rev-parse', 'HEAD');
  const source = state(oct);
  const fresh = setup(target);
  golden('fresh', fresh, target, oct);
  checkFresh(target, oct, head);
  assert.equal(fs.existsSync(path.join(target, 'dashboard/.next')), false);
  assert.equal(fs.existsSync(path.join(target, '.git/jstack/owner.pub')), false);
  outputs.push(comparable(target, oct));
  const plated = state(target);
  const rerun = setup(target);
  golden('rerun', rerun, target, oct);
  assert.deepEqual(state(target), plated, `${name}: rerun wrote to kitchen`);
  assert.deepEqual(state(oct), source, `${name}: setup wrote to source`);
  const failed = kitchen(dir, 'refused');
  const before = state(failed);
  const dirty = path.join(oct, 'jstack/worker.md');
  const original = fs.readFileSync(dirty);
  fs.appendFileSync(dirty, '\nnot committed\n');
  const bad = setup(failed);
  golden('refused', bad, failed, oct);
  assert.match(stable(bad.out, failed, oct), /^Running git -C <checkout> status --porcelain --untracked-files=all -- jstack\/worker.md\b/m);
  assert.deepEqual(state(failed), before, `${name}: refused setup wrote to kitchen`);
  fs.writeFileSync(dirty, original);
  timings.push({runtime: name, freshMs: +fresh.ms.toFixed(3), rerunMs: +rerun.ms.toFixed(3), refusedMs: +bad.ms.toFixed(3)});
}
assert.deepEqual(outputs[1], outputs[0], 'fresh setups differ by path, SHA-256 or mode');
console.log('parity: fresh plate, byte-and-mtime identical rerun, dirty checkout refusal and command');
logJSON('setup wall ms, install excluded (one per side)', timings);

// Cross-consume the recorded schema: each implementation undoes the other implementation's plate.
for (const s of sides) {
  const other = sides.find(side => side !== s)!;
  const launch = other.name === 'Go' ? [path.join(s.oct, 'prep/go/prep')] : [bun, ...bunArgs, path.join(s.oct, 'prep/src/prep.js')];
  const head = git(s.target, 'rev-parse', 'HEAD');
  const gitBefore = runRecord(s.target).head;
  const before = state(s.target);
  const dry = call([...launch, 'undo', '--dry-run', '--plain', '--yes'], s.target, other.env);
  clean(dry, 0); assert.match(dry.out, /Done\. dry run: nothing undone/);
  assert.deepEqual(state(s.target), before);
  assert.equal(git(s.target, 'rev-parse', 'HEAD'), head);
  const next = git(s.target, 'commit-tree', 'HEAD^{tree}', '-p', head, '-m', 'the chef’s next commit');
  git(s.target, 'update-ref', 'HEAD', next, head);
  const afterCommit = state(s.target);
  const denied = call([...launch, 'undo', '--plain', '--yes'], s.target, other.env);
  clean(denied, 3); assert.ok(denied.out.includes(`Fix: git log --oneline ${head.slice(0, 7)}..HEAD`));
  assert.deepEqual(state(s.target), afterCommit);
  git(s.target, 'update-ref', 'HEAD', head, next);
  const undo = call([...launch, 'undo', '--plain', '--yes'], s.target, other.env);
  clean(undo, 0); assert.match(undo.out, /took back its 3 commits/);
  assert.equal(git(s.target, 'rev-parse', 'HEAD'), gitBefore);
  assert.equal(git(s.target, 'status', '--porcelain'), '');
  assert.ok(!git(s.target, 'config', '--local', '--list').includes('core.hookspath='));
  const files = Object.entries(snapshot(s.target, false)).filter(([p]) => !p.startsWith('.scratch/prep/'));
  assert.deepEqual(Object.fromEntries(files), s.pristine);
  const repeated = call([...launch, 'undo', '--plain', '--yes'], s.target, other.env);
  clean(repeated, 3); assert.match(repeated.out, /was undone at /);
}
console.log('parity: cross-runtime undo; read-only preview, newer-commit refusal, restoration and repeated refusal');

const go = sides[1];
const previewTarget = kitchen(go.dir, 'preview');
const previewBefore = state(previewTarget);
const previewSource = state(go.oct);
const indexes = [previewTarget, go.oct].map(dir => path.join(dir, '.git/index'));
const indexTime = indexes.map(file => fs.statSync(file).mtimeMs);
const previewEnv: NodeJS.ProcessEnv = { ...goEnv, NODE_COMPILE_CACHE: path.join(home, 'node-compile') };
delete previewEnv.NODE_DISABLE_COMPILE_CACHE;
const preview = call([...go.launch, '--dry-run', '--yes', '--json'], previewTarget, previewEnv);
clean(preview, 0);
assert.equal(JSON.parse(preview.out).data.steps.find((s: RecordedStep) => s.name === 'sync').state, 'done');
assert.deepEqual(indexes.map(file => fs.statSync(file).mtimeMs), indexTime);
assert.deepEqual(state(previewTarget), previewBefore);
assert.deepEqual(state(go.oct), previewSource);
assert.deepEqual(snapshot(home), homeBefore);
console.log('negative: preview cannot write to kitchen, source, Git indexes or HOME even with Node cache requested');

const noDeps = checkout(path.join(work, 'missing'), { installed: false });
const noDepsExe = installBinary(noDeps.oct, core);
const noDepsTarget = kitchen(noDeps.parent);
const noDepsBefore = state(noDepsTarget);
const noDepsResult = call([noDepsExe, '--yes', '--json'], noDepsTarget, goEnv);
clean(noDepsResult, 2);
assert.deepEqual(JSON.parse(noDepsResult.out).errors, [{ code: 'checkout-not-installed',
  message: "the checkout's card library can't load: its packages aren't installed, and step 6 needs them",
  fix: `cd ${noDeps.oct} && bun run --no-install --no-env-file jstack/harness/frozen-install.ts` }]);
assert.deepEqual(state(noDepsTarget), noDepsBefore);
const dirty = kitchen(go.dir, 'dirty');
fs.writeFileSync(path.join(dirty, 'kitchen.config'), 'mine\n');
const beforeDirty = state(dirty);
const dirtyResult = call([...go.launch, '--yes', '--json'], dirty, goEnv);
clean(dirtyResult, 3);
assert.equal(JSON.parse(dirtyResult.out).errors[0].fix, 'git status --short -- kitchen.config');
assert.deepEqual(state(dirty), beforeDirty);

const signalOpts = { installed: true, stub: `
  import { spawn } from 'node:child_process';
  import fs from 'node:fs';
  if (process.argv.includes('--dry-run')) {
    console.log(JSON.stringify({exit: 0, ok: true, data: {version: 'sha256:000000000000'}}));
  } else {
    const child = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
    fs.writeFileSync(process.env.PID_FILE, String(child.pid));
    process.on('SIGTERM', () => {});
    console.log('syncing');
    child.once('exit', () => process.exit(0));
  }
` };
const signalFixture = checkout(path.join(work, 'signal'), signalOpts);
const signalTarget = kitchen(signalFixture.parent);
const signalExe = installBinary(signalFixture.oct, core);
const pidFile = path.join(signalFixture.parent, 'sleep.pid');
{
  const child = spawn(signalExe, ['--yes', '--plain'], { cwd: signalTarget, env: { ...goEnv, PID_FILE: pidFile }, timeout: 15_000 });
  let out = '', err = '', sent = false;
  child.stdout.on('data', data => {
    out += data;
    if (!sent && out.includes('\nsyncing\n')) { sent = true; child.kill('SIGINT'); }
  });
  child.stderr.on('data', data => { err += data; });
  const [exit, signal] = await once(child, 'close');
  assert.ok(sent); assert.equal(signal, null); assert.equal(exit, 1, out + err); assert.equal(err, '');
  assert.match(out, /Step 4: stopped by you at \d\d:\d\d\./);
  assert.throws(() => process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 0), { code: 'ESRCH' });
  const m = runRecord(signalTarget);
  assert.equal(m.exit, 1); assert.equal(m.steps.at(-1)?.state, 'stopped');
  assert.equal(fs.existsSync(path.join(signalTarget, 'kitchen.config')), false);
}
console.log('negative: SIGINT stops the command group and saves the stopped step');

function workshop(side: string) {
  const opts = { installed: false, stub: 'export {}\n' };
  const { oct } = checkout(path.join(work, `workshop-${side}`), opts);
  fs.cpSync(path.join(REPO, 'jstack/harness/fixtures/frozen-install'), oct, { recursive: true });
  fs.renameSync(path.join(oct, 'packages/app/package.input.json'), path.join(oct, 'packages/app/package.json'));
  const p = path.join(oct, 'package.json');
  fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(fs.readFileSync(p, 'utf8')), packageManager: 'bun@1.4.5' }) + '\n');
  fs.mkdirSync(path.join(oct, 'jstack/harness'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'jstack/harness/frozen-install.ts'), path.join(oct, 'jstack/harness/frozen-install.ts'));
  fs.writeFileSync(path.join(oct, '.gitignore'), 'node_modules/\n');
  git(oct, 'add', '-A'); git(oct, 'commit', '-qm', 'local frozen fixture');
  const exe = installBinary(oct, native);
  const direct = side === 'Go' ? [exe] : [bun, ...bunArgs, path.join(oct, 'prep/src/prep.js')];
  return { oct, direct };
}
const workshops = ['Bun', 'Go'].map(workshop);
const flags = ['--repo', '.', '--plain', '--dry-run'];
for (const w of workshops) {
  const before = state(w.oct);
  const r = call([...w.direct, ...flags, '--yes'], w.oct, workshopEnv);
  clean(r, 0);
  assert.match(r.out, /would run bun run --no-install --no-env-file jstack\/harness\/frozen-install\.ts/);
  assert.match(r.out, /^Done\. dry run: nothing written$/m);
  assert.deepEqual(state(w.oct), before);
}
const [bw, gw] = workshops;
const missingBunBefore = state(gw.oct);
const missingBun = call([...gw.direct, '--repo', '.', '--yes', '--json'], gw.oct, goEnv);
clean(missingBun, 2);
assert.match(JSON.parse(missingBun.out).errors[0].message, /needs Bun 1\.4\.5 for the frozen install/);
assert.deepEqual(state(gw.oct), missingBunBefore);
for (const [args, error] of [
  [flags, 'not a terminal: run prep --repo . --plain --dry-run --yes'],
  [['undo', '--dry-run'], 'not a terminal: run prep undo --dry-run --plain --yes'],
  [['--json'], '--json needs --yes: run prep --json --yes'],
  [['--repo'], '--repo needs a path'],
  [['--motion=fast'], '--motion takes show, live, calm'],
  [['--bad'], 'unknown flag --bad'],
  [['undo', 'a', 'b'], 'undo takes one run, got a b'],
] as const) {
  const a = call([...bw.direct, ...args], bw.oct, workshopEnv);
  const b = call([...gw.direct, ...args], gw.oct, workshopEnv);
  exits(b, 2); assert.equal(b.out, ''); assert.ok(b.err.startsWith(`prep: ${error}`), b.err);
  assert.deepEqual([b.exit, b.out, b.err], [a.exit, a.out, a.err]);
}
console.log('negative: argument/refusal commands match exactly; no dependencies and dirty destination fail before writing');

function timingsFor(label: string, args: string[]) {
  const results: number[][] = [[], []];
  for (let i = 0; i < 14; i++) {
    const seen: string[] = [];
    for (const side of (i % 2 ? [1, 0] : [0, 1])) {
      const w = workshops[side];
      const r = call([...w.direct, ...args], w.oct, workshopEnv);
      clean(r, 0);
      seen[side] = args.includes('--help') ? r.out : stable(r.out, w.oct, w.oct)
        .replace(/^Running bun --version\n1\.4\.5\n/m, '')
        .replace(/\b[0-9a-f]{7}\b/g, '<head>');
      if (i >= 2) results[side].push(+r.ms.toFixed(3));
    }
    assert.equal(seen[1], seen[0], `${label}: timed output work differs`);
  }
  logJSON(label, results.map((ms, i) => {
    const sorted = ms.toSorted((a, b) => a - b);
    return { runtime: sides[i].name, median: +((sorted[5] + sorted[6]) / 2).toFixed(3), p90: sorted[10], ms };
  }));
}
timingsFor('matched help wall ms', ['--help']);
timingsFor('matched workshop preview wall ms', [...flags, '--yes']);

const installedTrees = [];
const installTimes = [];
for (const [i, w] of workshops.entries()) {
  const lock = path.join(w.oct, 'bun.lock');
  const original = fs.readFileSync(lock);
  const r = call([...w.direct, '--repo', '.', '--yes', '--json'], w.oct, workshopEnv);
  clean(r, 0);
  const e = JSON.parse(r.out);
  assert.deepEqual(e.data.steps.map(({name, state}: {name: string; state: string}) => [name, state]), [
    ['checks', 'done'], ['checkout', 'done'], ['kitchen', 'done'], ['install', 'done'], ['docs', 'skipped'], ['tests', 'skipped'],
  ]);
  const step = e.data.steps[3].commands[0];
  assert.equal(step.cmd, 'bun run --no-install --no-env-file jstack/harness/frozen-install.ts');
  assert.equal(step.exit, 0);
  assert.deepEqual(fs.readFileSync(lock), original);
  installedTrees.push(snapshot(path.join(w.oct, 'node_modules'), false));
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.oct, 'packages/app/node_modules/frozen-local/package.json'), 'utf8')).name, 'frozen-local');
  installTimes.push({runtime: sides[i].name, wallMs: +r.ms.toFixed(3), frozenMs: step.ms, outsideFrozenMs: +(r.ms - step.ms).toFixed(3)});
}
assert.deepEqual(installedTrees[1], installedTrees[0]);
logJSON('local frozen workshop install ms (one per side)', installTimes);

for (const stale of [false, true]) {
  for (const side of ['Bun', 'Go']) {
    const w = workshop(`${side}-${stale ? 'stale' : 'missing'}`);
    const exe = side === 'Bun' ? [bun, ...bunArgs, path.join(w.oct, 'prep/src/prep.js')] : [path.join(w.oct, 'prep/go/prep')];
    const lock = path.join(w.oct, 'bun.lock');
    const original = fs.readFileSync(lock);
    if (stale) fs.copyFileSync(path.join(w.oct, 'stale-app.json'), path.join(w.oct, 'packages/app/package.json'));
    else fs.unlinkSync(lock);
    const r = call([...exe, '--repo', '.', '--yes', '--json'], w.oct, workshopEnv);
    clean(r, 1);
    const e = JSON.parse(r.out);
    assert.equal(e.data.steps.at(-1).name, 'install');
    assert.equal(e.data.steps.at(-1).state, 'failed');
    assert.equal(e.data.steps.at(-1).commands[0].exit, 1);
    const message = e.errors[0].message;
    assert.match(message, stale ? /lockfile (?:had changes|is frozen)|frozen lockfile/i : /Frozen install needs bun\.lock/);
    assert.ok(!fs.existsSync(path.join(w.oct, 'node_modules')));
    if (stale) assert.deepEqual(fs.readFileSync(lock), original); else assert.ok(!fs.existsSync(lock));
  }
}
assert.deepEqual(snapshot(home), homeBefore, 'Prep touched fixture HOME');
console.log('parity: real frozen dependency install and missing/stale lock refusals; fixture HOME unchanged');
