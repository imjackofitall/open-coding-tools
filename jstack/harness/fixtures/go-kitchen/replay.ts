import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { copyFixture } from '../../../../prep/test/helpers.js';
import { q } from '../../../cli/quote.ts';

const core = new URL('../core-commands/', import.meta.url);
const repo = fileURLToPath(new URL('../../../../', core));
const baseline = process.env.JSTACK_BUN_BASELINE;
assert.ok(baseline, "set JSTACK_BUN_BASELINE to the archived 9c28a347 Bun composition");
const input = JSON.parse(fs.readFileSync(new URL('kitchen.json', core), 'utf8')) as {
  files: Record<string, string>; binary: Record<string, string>; executables: string[]; directories: string[];
  steps: { name: string; entry: string; args: string[]; stdin?: string; env?: Record<string, string>; json?: boolean }[];
};
const expected = JSON.parse(fs.readFileSync(new URL('expected.json', core), 'utf8'));
const assets = [
  'jstack/cli', 'jstack/executive-chef', 'jstack/orders', 'jstack/trail', 'jstack/formal/formal.ts',
  'jstack/invariants/invariants.ts', 'jstack/mascot/make.ts', 'jstack/dashboard/app/kitchen.ts',
  'jstack/dashboard/app/results', 'jstack/dashboard/core/config.ts', 'jstack/dashboard/core/results.ts', 'jstack/dashboard/core/cards',
];
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const [mode, candidate, invariants, second] = process.argv.slice(2);
assert.equal(process.versions.bun, '1.4.5');
assert.ok(mode === 'baseline' || (mode === 'parity' && candidate && invariants && second),
  'usage: replay.ts baseline | parity KITCHEN INVARIANTS KITCHEN_2');
assert.deepEqual(input.steps.map(s => s.name), Object.keys(expected));
const frameworkSpecs = {
  'orders-yaml-adapter': 'title: >-\n  Folded title\narea: studio\nowner: Ben\n',
  'orders-store-adapter': JSON.stringify({
    title: 'Acceptance case', area: 'studio', owner: 'Ben',
    acceptance: [{ text: 'The source still exists', how: 'command', command: 'test -f source/worker.md' }],
  }),
};
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'go-kitchen-replay-'));
let copier: string | undefined;
const timings: Record<string, { bun: number[]; go: number[] }> = Object.fromEntries(
  [...input.steps.map(s => s.name), ...Object.keys(frameworkSpecs)].map(name => [name, { bun: [], go: [] }]),
);

type Run = {
  exit: number | null;
  stdout: unknown;
  stderr: string;
  written: Record<string, { mode: string; content: string } | null>;
};

async function replay(reverse: boolean, bin: string, kitchen?: string, scanner?: string, measure = false): Promise<Run[] | undefined> {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(work, 'kitchen-')));
  const home = path.join(cwd, 'home');
  const env: NodeJS.ProcessEnv = {
    PATH: bin, HOME: home, TMPDIR: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test',
    TZ: reverse ? 'Pacific/Auckland' : 'UTC', LC_ALL: reverse ? 'en_US.UTF-8' : 'C',
    NODE_ENV: reverse ? 'production' : 'development', EDITOR: reverse ? 'emacs' : 'vi',
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', NODE_DISABLE_COMPILE_CACHE: '1',
    JSTACK_ROOT: cwd,
  };
  try {
    fs.mkdirSync(home);
    execFileSync('git', ['init', '--quiet', '--template='], { cwd, env });
    for (const rel of assets) fs.cpSync(path.join(baseline!, rel), path.join(cwd, rel), {
      recursive: true, filter: p => !/\.test\.tsx?$/.test(p) && path.basename(p) !== 'go',
    });
    fs.copyFileSync(new URL('results-request.ts', core), path.join(cwd, 'results-request.ts'));
    fs.symlinkSync(fs.realpathSync(path.join(repo, 'node_modules')), path.join(cwd, 'node_modules'), 'dir');
    for (const rel of input.directories) fs.mkdirSync(path.join(cwd, rel), { recursive: true });
    const files = Object.entries({ ...input.files, ...input.binary });
    for (const [rel, content] of reverse ? files.reverse() : files) {
      const file = path.join(cwd, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, rel in input.binary ? Buffer.from(content, 'hex') : content, { mode: input.executables.includes(rel) ? 0o755 : 0o644 });
    }
    const normalize = (text: string) => text.replaceAll(cwd, '$KITCHEN')
      .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?=Z|\+00:00)/g, '@time').replace(/\b\d{18}-shot\.png\b/g, '@image');
    function snapshot(dir = cwd, out: Record<string, { mode: string; content: string }> = {}) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) snapshot(file, out);
        else {
          const bytes = fs.readFileSync(file);
          out[normalize(path.relative(cwd, file))] = {
            mode: (fs.lstatSync(file).mode & 0o777).toString(8),
            content: /\.(?:png|svg|ans)$/.test(file) ? `sha256:${digest(bytes)}` : normalize(bytes.toString()),
          };
        }
      }
      return out;
    }
    let before = snapshot();
    function run(name: string, entry: string, args: string[], stdin?: string, settings?: Record<string, string>, json?: boolean) {
      if (entry === kitchen && (args[0] === 'sync' || args[0] === 'hooks') && !args.includes('--dry-run'))
        entry = copier ??= copyFixture(work);
      const start = performance.now();
      const result = spawnSync(entry, args, { cwd, env: { ...env, ...settings }, input: stdin, encoding: 'utf8', timeout: 10_000 });
      const elapsed = performance.now() - start;
      if (result.error) throw result.error;
      assert.notEqual(result.status, null, `${name}: ${result.stderr || result.signal}`);
      const stdout = normalize(result.stdout);
      const after = snapshot();
      const written = Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
        .filter(file => before[file]?.mode !== after[file]?.mode || before[file]?.content !== after[file]?.content)
        .map(file => [file, after[file] ?? null]));
      before = after;
      if (measure) timings[name][kitchen ? 'go' : 'bun'].push(elapsed);
      return { exit: result.status, stdout: json ? JSON.parse(stdout) : stdout, stderr: normalize(result.stderr), written };
    }
    for (const step of input.steps) {
      if (kitchen && step.entry === 'results-request.ts') continue; // The installed HTTP listener handles these below.
      let args = step.args.map(arg => arg === '/results/@image'
        ? `/results/${JSON.parse(fs.readFileSync(path.join(cwd, '.scratch/results/results.jsonl'), 'utf8')).image}` : arg);
      let entry = path.join(cwd, step.entry);
      if (kitchen) {
        const group = step.entry.split('/')[1];
        entry = group === 'invariants' ? scanner! : kitchen;
        if (group === 'formal') args = ['formal', '--root', cwd, ...args];
        else if (group === 'mascot') args = ['mascot', '--dir', path.join(cwd, 'jstack/mascot'), ...args];
        else if (group !== 'cli' && group !== 'invariants') args = [group, ...args];
      } else if (step.entry === 'results-request.ts') {
        args = ['--no-install', '--no-env-file', entry, ...args];
        entry = 'bun';
      }
      let want = expected[step.name];
      if (kitchen && (step.name === 'results-refused' || step.name === 'invariants-refused')) {
        want = structuredClone(want);
        const [error] = want.stdout.errors;
        error.fix = step.name === 'results-refused'
          ? error.fix.replace('bun --no-install --no-env-file $KITCHEN/jstack/cli/jstack.ts', q(kitchen))
          : 'jstack/invariants/invariants';
      }
      assert.deepEqual(run(step.name, entry, args, step.stdin, step.env, step.json), want, `${kitchen ? 'Go' : 'Bun'}: ${step.name}`);
    }
    if (kitchen && !measure) {
      for (const args of [['formal', 'bogus'], ['trail', 'append'], ['mascot', '--bogus'], ['orders', 'bogus'], ['results', 'add'], ['not-a-verb']]) {
        const result = run(args.join(' '), kitchen, args);
        assert.equal(result.exit, 2, args.join(' '));
        assert.ok(result.stderr, args.join(' '));
        assert.deepEqual(result.written, {}, args.join(' '));
      }
      const publicBind = run('results refuses a non-loopback listener', kitchen, ['results', 'serve', '--kitchen', cwd, '--listen', '0.0.0.0:0']);
      assert.match(publicBind.stderr, /must be a loopback IP and port/);
      assert.equal(publicBind.exit, 2);
      assert.deepEqual(publicBind.written, {});
      const server = spawn(kitchen, ['results', 'serve', '--kitchen', cwd, '--listen', '127.0.0.1:0'], {
        cwd, env, stdio: ['ignore', 'pipe', 'inherit'],
      });
      const closed = once(server, 'close');
      const lines = createInterface({ input: server.stdout });
      try {
        const [address] = await once(lines, 'line', { signal: AbortSignal.timeout(5_000) });
        for (const step of input.steps.filter(s => s.entry === 'results-request.ts')) {
          const named = step.args[0] === '/results/@image'
            ? `/results/${JSON.parse(fs.readFileSync(path.join(cwd, '.scratch/results/results.jsonl'), 'utf8')).image}` : step.args[0];
          const response = await fetch(`http://${address}${named}`, { signal: AbortSignal.timeout(5_000) });
          const contentType = response.headers.get('content-type');
          const bytes = Buffer.from(await response.arrayBuffer());
          assert.deepEqual({
            status: response.status, contentType, cacheControl: response.headers.get('cache-control'),
            body: contentType?.startsWith('image/') ? digest(bytes) : normalize(bytes.toString()),
          }, expected[step.name].stdout, `Go over HTTP: ${step.name}`);
        }
        const nested = await fetch(`http://${address}/results/nested/name.png`, { signal: AbortSignal.timeout(5_000) });
        assert.equal(nested.status, 404);
        assert.deepEqual(snapshot(), before);
      } finally {
        lines.close();
        server.kill();
        await closed;
      }
      const hookArgs = ['hooks', '--kitchen', '.', '--runtime', 'claude-code', '--json'];
      const wired = run('hooks idempotent', kitchen, hookArgs, undefined, undefined, true);
      assert.equal(wired.exit, 0);
      assert.deepEqual(wired.stdout.data.wired, ['archive-not-delete']);
      assert.deepEqual(wired.written, {});

      fs.writeFileSync(path.join(cwd, 'kitchen', 'worker.md'), 'changed after sync\n');
      before = snapshot();
      const drift = run('edited copy', kitchen, ['check', '--kitchen', '.', '--json'], undefined, undefined, true);
      assert.equal(drift.exit, 3);
      assert.deepEqual(drift.stdout.errors.map((e: { code: string; fix: string }) => [e.code, e.fix]), [
        ['edited-in-place', 'cp $KITCHEN/kitchen/worker.md $KITCHEN/source/worker.md'],
      ]);
      assert.deepEqual(drift.written, {});

      fs.mkdirSync(path.join(cwd, 'kitchen/git-hooks'));
      fs.writeFileSync(path.join(cwd, 'kitchen/git-hooks/pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      execFileSync('git', ['config', 'core.hooksPath', 'existing-hooks'], { cwd, env });
      before = snapshot();
      const gitHooks = ['hooks', '--kitchen', '.', '--runtime', 'git', '--json'];
      const dry = run('git hooks dry run', kitchen, [...gitHooks, '--dry-run'], undefined, undefined, true);
      assert.equal(dry.exit, 0);
      assert.equal(dry.stdout.data.chain, 'existing-hooks');
      assert.equal(execFileSync('git', ['config', '--get', 'core.hooksPath'], { cwd, env }).toString().trim(), 'existing-hooks');
      const installed = run('chain git hooks', kitchen, gitHooks, undefined, undefined, true);
      assert.equal(installed.exit, 0);
      assert.equal(execFileSync('git', ['config', '--get', 'core.hooksPath'], { cwd, env }).toString().trim(), 'kitchen/git-hooks');
      assert.equal(execFileSync('git', ['config', '--get', 'jstack.hooks.chain'], { cwd, env }).toString().trim(), 'existing-hooks');
      assert.deepEqual(dry.written, {});
      assert.deepEqual(installed.written, {});

      fs.writeFileSync(path.join(cwd, 'old.tsv'), 'ts\tphase\tdecision\twhy\tevidence\tresult\n2026-12-02T07:34:00Z\tA\tB\tC\tD\tE\n');
      fs.writeFileSync(path.join(cwd, 'bend'), '#!/bin/sh\nprintf "%s\\n" "ALL PROOFS CHECK" >&2\n', { mode: 0o755 });
      fs.writeFileSync(path.join(cwd, 'law.bend'), 'law product : Example\nlaw sum : Example\n');
      before = snapshot();
      const oldTrail = run('old trail read', kitchen, ['trail', 'show', 'old.tsv', '--json'], undefined, undefined, true);
      assert.deepEqual(oldTrail.stdout, [{ ts: '@timeZ', phase: 'A', decision: 'B', why: 'C', evidence: 'D', result: 'E' }]);
      const badProof = run('stderr-only verdict', kitchen, ['formal', '--root', cwd, 'check', '--json'], undefined, { BEND: './bend' }, true);
      assert.equal(badProof.exit, 1);
      assert.equal(badProof.stdout.errors[0].code, 'proof-failed');
      assert.deepEqual(badProof.written, {
        '.scratch/formal/results.json': { mode: '644', content: '{\n \"law.bend!product\": \"failed\",\n \"law.bend!sum\": \"failed\"\n}\n' },
      });
    }
    if (mode === 'parity' && measure) {
      const args = ['new', '--kitchen', '.', '--json'];
      const entry = kitchen ?? path.join(cwd, 'jstack/orders/orders.ts');
      return Object.entries(frameworkSpecs).map(([name, stdin]) => {
        const outcome = run(name, entry, kitchen ? ['orders', ...args] : args, stdin, { BUN: process.execPath }, true);
        assert.equal(outcome.exit, 0, JSON.stringify({ name, outcome }));
        assert.ok(outcome.written[outcome.stdout.data.path]?.content, name);
        return outcome;
      });
    }
    return undefined;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

try {
  const bunBin = path.join(work, 'bun-bin'), goBin = path.join(work, 'go-bin');
  const git = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  for (const bin of [bunBin, goBin]) {
    fs.mkdirSync(bin);
    fs.symlinkSync(fs.realpathSync(git), path.join(bin, 'git'));
  }
  fs.symlinkSync(fs.realpathSync(process.execPath), path.join(bunBin, 'bun'));
  if (mode === 'parity') {
    await replay(false, goBin, candidate, invariants);
    await replay(true, goBin, second, invariants);
  }
  await replay(false, bunBin);
  for (let i = 0; i < 5; i++) {
    const reverse = Boolean(i % 2);
    const first: Run[] | undefined = mode === 'parity' && reverse ? await replay(reverse, bunBin, candidate, invariants, true) : undefined;
    const bun = await replay(reverse, bunBin, undefined, undefined, true);
    if (mode === 'parity') {
      assert.deepEqual(reverse ? first : await replay(reverse, bunBin, candidate, invariants, true), bun,
        'explicit orders framework adapters');
    }
  }
  for (const [name, samples] of Object.entries(timings)) {
    if (samples.bun.length) console.log(JSON.stringify({ name, ...samples }));
  }
  if (mode === 'parity') console.log(`Matched ${input.steps.length} saved cases in both native builds, including Results over HTTP, with no Bun or Node on their PATH. Negative inputs failed without writes. Matched both explicit orders framework adapters.`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
