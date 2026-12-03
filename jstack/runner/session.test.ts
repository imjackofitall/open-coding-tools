import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runSession } from "./session.ts";

const model = "openrouter/anthropic/example";

function fixture(script: string, check: (paths: NonNullable<Parameters<typeof runSession>[1]>, apply: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "jstack-session-test-"));
  const checkout = join(root, "checkout");
  const apply = join(root, "apply");
  const brief = join(root, "brief.md");
  const omp = join(root, "omp");
  const patch = join(root, "jstack-result.patch");
  try {
    for (const dir of [checkout, apply]) {
      mkdirSync(dir);
      writeFileSync(join(dir, ".gitignore"), "*.bin\n");
      writeFileSync(join(dir, "keep.txt"), "original\n");
      writeFileSync(join(dir, "discard.txt"), "remove me\n");
    }
    writeFileSync(brief, "replacement\n");
    writeFileSync(omp, `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o700 });
    check({ checkout, brief, omp, patch }, apply);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the separate patch reapplies working-tree edits against the archive even after an agent commit", () => {
  fixture(`
    cd "$2"
    for arg do
      case "$arg" in @*) /bin/cat "\${arg#@}" > keep.txt;; esac
    done
    /usr/bin/git -c user.name=stand-in -c user.email=stand-in@localhost commit -am intermediate >/dev/null
    /bin/rm discard.txt
    printf '\\000\\377\\001' > new.bin
  `, (paths, apply) => {
    assert.equal(runSession(["cook", model], paths), 0);
    execFileSync("/usr/bin/git", ["apply", paths.patch], {
      cwd: apply,
      env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    assert.deepEqual({
      edited: readFileSync(join(apply, "keep.txt"), "utf8"),
      deleted: !existsSync(join(apply, "discard.txt")),
      added: [...readFileSync(join(apply, "new.bin"))],
    }, { edited: "replacement\n", deleted: true, added: [0, 255, 1] });
  });
});

test("a failing agent has no retrievable patch, even with stale output", () => {
  fixture("printf changed > keep.txt; exit 37", paths => {
    writeFileSync(paths.patch, "stale patch");
    assert.deepEqual({ status: runSession(["chef", model], paths), patch: existsSync(paths.patch) }, { status: 37, patch: false });
  });
});

test("a successful read-only session publishes an empty patch", () => {
  fixture("exit 0", paths => {
    assert.equal(runSession(["chef", model], paths), 0);
    assert.equal(readFileSync(paths.patch).length, 0);
  });
});

test("the selected model runs offline with a private relay config instead of ambient credentials", () => {
  fixture(`
    [ "$3 $4 $5 $6" = "--no-session --offline --model ${model}" ]
    [ -z "\${OPENROUTER_API_KEY+x}" ]
    [ -d "$PI_CODING_AGENT_DIR" ]
    [ "$HOME" = "$PI_CODING_AGENT_DIR" ]
    [ "$PI_CODING_AGENT_DIR" != /not-the-guest-config ]
    /bin/cp "$PI_CODING_AGENT_DIR/models.yml" relay.yml
    printf '%s' "$PI_CODING_AGENT_DIR" > agent-dir
  `, paths => {
    const keys = { OPENROUTER_API_KEY: "inert-host-key", PI_CODING_AGENT_DIR: "/not-the-guest-config" };
    const original = Object.entries(keys).map(([key, value]) => {
      const previous = process.env[key];
      process.env[key] = value;
      return [key, previous] as const;
    });
    try {
      assert.equal(runSession(["chef", model], paths), 0);
    } finally {
      for (const [key, value] of original) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    assert.equal(readFileSync(join(paths.checkout, "relay.yml"), "utf8"),
      'providers:\n  "openrouter":\n    transport: pi-native\n    baseUrl: http://127.0.0.1:39147\n    apiKey: jstack-local-relay\n',
    );
    assert.equal(existsSync(readFileSync(join(paths.checkout, "agent-dir"), "utf8")), false);
  });
});
