import fs from "node:fs";
import path from "node:path";
import { newSeed, publicOf } from "../dashboard/core/cards/proof.ts";
import { within, type RehearsalRun, type RehearsalStep } from "./rehearsal-run.ts";

const session = "rehearsal-chiperus";
const rustPath = ".rustup/toolchains/1.99.1-aarch64-apple-darwin";
const checkScript = "jstack-checks/rehearsal-language.sh";
const developer = "/Library/Developer/CommandLineTools";
const languages = ["swift", "rust", "typescript"];

function privateDir(root: string, relative: string): string {
  let dir = root;
  for (const part of relative.split("/")) {
    dir = path.join(dir, part);
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir, { mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Not a standalone rehearsal directory: ${dir}`);
  }
  return dir;
}

function write(file: string, data: string, mode = 0o600) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, mode);
  try { fs.writeFileSync(fd, data); }
  finally { fs.closeSync(fd); }
}

function executable(from: string, to: string) {
  if (!fs.lstatSync(from).isFile()) throw new Error(`Expected a regular executable at ${from}`);
  fs.accessSync(from, fs.constants.X_OK);
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
  fs.chmodSync(to, 0o700);
}

// The comparison in the pane shim must use the same spelling as the broker's shellQuote.
function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

function cookOpener(run: RehearsalRun, launcher: string): string {
  const { code, home, socket, tmux } = run;
  return `#!/bin/sh
set -eu
fail() { printf '%s\n' "$1" >&2; exit 2; }
code=${shellQuote(code)}
home=${shellQuote(home)}
socket=${shellQuote(socket)}
launcher=${shellQuote(launcher)}
expected=${shellQuote(`${shellQuote(launcher)} __launch-cook ${shellQuote(code)}`)}
[ "$#" -eq 5 ] && [ "$1" = open-terminal ] && [ "$5" = --run-now ] || fail 'Expected a managed cook pane request.'
case "$2" in --cmd=*) ;; *) fail 'Missing cook command.' ;; esac
case "$3" in --cwd=/*) ;; *) fail 'Missing absolute cook station.' ;; esac
case "$4" in --request-id=*) ;; *) fail 'Missing cook allocation.' ;; esac
id=\${4#--request-id=}
cwd=\${3#--cwd=}
printf '%s\n' "$id" | /usr/bin/grep -Eq '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' || fail 'Not a cook allocation ID.'
[ "\${2#--cmd=}" = "$expected $id" ] || fail 'Refusing a command other than the private broker launcher.'
actual=$(CDPATH= cd -- "$cwd" && pwd -P) || fail 'Cook station is missing.'
case "$actual" in "$code/.stations/"*) ;; *) fail 'Cook station is outside the rehearsal.' ;; esac
[ "$actual" = "$cwd" ] || fail 'Cook station is not canonical.'
[ -f "$code/.git/jstack/launches/$id.json" ] || fail 'No private launch record for the allocation.'
[ -S "$socket" ] && [ ! -L "$socket" ] || fail 'The private tmux socket is unavailable.'
case "$actual" in
  "$code/.stations/RHS-1.write-swift") /bin/mkdir -p "$actual/docs/rehearsal/swift" ;;
  "$code/.stations/RHS-2.write-rust") /bin/mkdir -p "$actual/docs/rehearsal/rust" ;;
  "$code/.stations/RHS-3.write-typescript") /bin/mkdir -p "$actual/docs/rehearsal/typescript" ;;
esac
exec ${shellQuote(tmux)} -S "$socket" new-window -d -t '=${session}:' -n "$id" -c "$actual" /bin/sh -c '
  socket=$1; home=$2; shift 2
  case \${TMUX-} in "$socket",*) ;; *) exit 2 ;; esac
  [ -n "\${TMUX_PANE:-}" ] || exit 2
  exec /usr/bin/env -i "HOME=$home" PATH=/usr/bin:/bin TERM=xterm-256color "TMUX=$TMUX" "TMUX_PANE=$TMUX_PANE" "$@"
' rehearsal-cook "$socket" "$home" "$launcher" __launch-cook "$code" "$id"
`;
}
export async function prepareRehearsal(run: RehearsalRun, step: RehearsalStep): Promise<void> {
  const { root, code, plans, home, keys, socket, liveHome, tmux } = run;
  const dir = fs.lstatSync(root);
  if (!dir.isDirectory() || fs.realpathSync(root) !== root || (dir.mode & 0o777) !== 0o700) {
    throw new Error(`Expected a canonical, private (0700) rehearsal directory: ${root}`);
  }
  for (const [checkout, name] of [[code, "code"], [plans, "plans"], [home, "home"], [keys, "keys"]]) {
    if (checkout !== path.join(root, name)) throw new Error(`Expected ${name} inside the private rehearsal directory`);
  }
  for (const source of [run.sourceCode, run.sourcePlans]) {
    const canonical = fs.realpathSync(source);
    if (within(canonical, root) || within(root, canonical)) throw new Error(`Rehearsal overlaps source checkout: ${source}`);
  }
  if (path.dirname(socket) !== root || [code, plans, keys, socket].some((file) => fs.lstatSync(file, { throwIfNoEntry: false }))) {
    throw new Error("Use a fresh rehearsal directory and a fresh socket inside it.");
  }
  const tmp = privateDir(root, "tmp");
  const bin = privateDir(root, "home/Library/Application Support/jstack/bin");
  privateDir(root, "home/Library/Application Support/jstack/grants");
  const libexec = privateDir(root, "home/.chipolata/libexec");
  const chip = path.join(privateDir(root, "home/.chipolata/bin"), "chipolata");
  privateDir(root, "home/.chipolata-codex");
  privateDir(root, "keys");
  const env: NodeJS.ProcessEnv = { HOME: home, TMPDIR: tmp, PATH: "/usr/bin:/bin", LC_ALL: "C", NODE_ENV: "test", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const git = (name: string, cwd: string, ...args: string[]) => step(name, "/usr/bin/git", args, { cwd, env, timeout: 120_000 });

  async function clone(label: string, source: string, dest: string, ref: string, revision: string) {
    const branch = ref.replace(/^refs\/heads\//, "");
    if (!/^refs\/heads\/.+/.test(ref) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new Error(`Expected a pinned ${label} branch and commit`);
    // Fetch copies Git objects, unlike a local clone which can hardlink them; never configure a remote.
    await git(`Initialise private ${label} checkout`, root, "init", "--quiet", "--template=", dest);
    await git(`Copy pinned ${label} commit`, dest, "fetch", "--no-tags", "--no-write-fetch-head", fs.realpathSync(source), revision);
    await git(`Check out pinned ${label} branch`, dest, "checkout", "--quiet", "-b", branch, revision);
  }
  async function commit(label: string, cwd: string, message: string, ...files: string[]) {
    await git(`Stage ${label}`, cwd, "add", "--", ...files);
    await git(`Commit ${label}`, cwd, "-c", "user.name=Rehearsal", "-c", "user.email=rehearsal@example.test", "-c", "commit.gpgSign=false", "commit", "--quiet", "-m", message);
    return (await git(`Pin ${label}`, cwd, "rev-parse", "HEAD")).trim();
  }
  await clone("code", run.sourceCode, code, run.codeRef, run.codeRevision);
  await clone("Plans", run.sourcePlans, plans, run.plansRef, run.plansRevision);

  const seed = newSeed();
  const owner = publicOf(seed);
  if (!owner) throw new Error("Could not derive the private rehearsal owner key.");
  fs.writeFileSync(path.join(keys, "owner.seed"), `${seed}\n`, { flag: "wx", mode: 0o600 });
  for (const checkout of [code, plans]) write(path.join(privateDir(checkout, ".git/jstack"), "owner.pub"), `${owner}\n`);
  write(path.join(home, "fixture-level"), "3\n");
  write(path.join(code, "kitchen.config"), '[paths.shared]\ntrail = ".plans/trail"\ntodos = ".scratch/todos"\n\n[team]\ncook_limit = 1\npark_minutes = 1\ncook_spend_usd = 25\ncook_model = "gpt-6.2-sol"\n');
  privateDir(code, "jstack-checks");
  write(path.join(code, checkScript), fs.readFileSync(new URL("./rehearsal-language.sh", import.meta.url), "utf8"), 0o755);
  const checks = languages.map((language) => ({ id: `rehearsal-${language}`, run: ["/bin/sh", checkScript, language], inputs: [`docs/rehearsal/${language}`, checkScript] }));
  write(path.join(code, "jstack-card-checks.json"), JSON.stringify({ checks }, null, 2) + "\n");
  write(path.join(code, "jstack-checks.json"), JSON.stringify({ bundle: "jstack-checks", checks: [["rehearsal-language.sh", "present"]], frozen: "none" }, null, 2) + "\n");
  const revision = await commit("the isolated check configuration", code, "test(rehearsal): pin the three language checks", "jstack-card-checks.json", "jstack-checks.json", checkScript);
  const sampleDir = privateDir(plans, ".plans/rehearsal/samples");
  const areaReadme = path.join(sampleDir, "README.md");
  fs.writeFileSync(areaReadme, "---\ntitle: Rehearsal samples\nprefix: RHS\nstatus: active\n---\n", { flag: "wx", mode: 0o600 });
  const tip = await commit("the isolated sample card area", plans, "test(rehearsal): add the isolated sample card area", path.relative(plans, areaReadme));

  for (const tool of ["codex", "codex-code-mode-host", "bun"]) executable(path.join(liveHome, ".chipolata/libexec", tool), path.join(libexec, tool));
  const bun = path.join(libexec, "bun");
  await step("Install the clone's locked dependencies", bun, ["run", "install:frozen"], { cwd: code, env, timeout: 60_000 });
  const rust = privateDir(root, `home/${rustPath}`);
  await step("Stage the pinned Rust toolchain", "/bin/cp", ["-cR", ...["bin", "lib", "libexec", "etc"].map((part) => path.join(liveHome, rustPath, part)), rust], { cwd: root, env, timeout: 60_000 });
  const build = { ...env, DEVELOPER_DIR: developer };
  const target = path.join(root, "chipolata-target");
  await step("Compile real debug Chipolata", path.join(rust, "bin/cargo"), ["build", "--locked", "--manifest-path", "chipolata/native/Cargo.toml", "--target-dir", target], {
    cwd: code, env: { ...build, PATH: `${rust}/bin:${env.PATH}` }, timeout: 300_000,
  });
  executable(path.join(target, "debug/chipolata"), chip);
  const launcher = path.join(bin, "fixture-jstack");
  await step("Compile the real broker fixture launcher", path.join(liveHome, "sdk/go1.27.4/bin/go"), ["test", "-c", "-o", launcher, "./jstack/cli/go"], {
    cwd: code, env: { ...build, GO111MODULE: "off", GOTOOLCHAIN: "local", GOENV: "off", GOPROXY: "off", GOSUMDB: "off", CGO_ENABLED: "0" }, timeout: 180_000,
  });
  fs.chmodSync(launcher, 0o700);
  executable(bun, path.join(bin, "bun"));
  await step("Build the installed project reader", bun, ["build", "jstack/cli/project-read.ts", "--target=bun", "--outfile", path.join(bin, "jstack-project-read.js")], { cwd: code, env });
  write(path.join(bin, "jstack"), `#!/bin/sh
case "$1" in __project-chef|__project-read|__project-publish|__project-destination|__launch-cook|__main-check) exec "\${0%/*}/fixture-jstack" "$@" ;; esac
printf 'Private rehearsal launcher refused %s\n' "$1" >&2
exit 2
`, 0o700);
  const canvas = privateDir(root, "home/Library/Application Support/node-terminal/canvas-control");
  write(path.join(canvas, "nodeterm.sh"), cookOpener(run, launcher), 0o700);

  const chef = (name: string, verb: string, ...args: string[]) => step(name, launcher, [verb, code, ...args], { cwd: code, env, input: seed, timeout: 60_000 });
  await chef("Register the private kitchen", "__fixture-register");
  await chef("Bind the private code and Plans checkouts", "__fixture-bind", plans, "rehearsal");
  await chef("Sign the private check revision and scope", "__fixture-binding-scope", revision, "docs");
  await chef("Approve the committed rehearsal specification", "__fixture-approve", "specifications/jstack/rehearsal.md");
  await chef("Adopt the private sample card area", "__fixture-plans-adopt", tip);
  const isolated = { ...env, CHIPOLATA_TEST_ACCOUNT_HOME: home, CHIPOLATA_TEST_KEYCHAIN: keys, TERM: "xterm-256color" };
  // The first validation is supposed to refuse until its new actor key is granted.
  const actor = (await step("Discover the private Chiperus actor key", "/bin/sh", ["-c", `
if output=$("$1" --executive-chef --validate-config 2>&1); then
  printf '%s\n' "$output" >&2
  exit 1
fi
key=$(printf '%s\n' "$output" | /usr/bin/sed -nE 's/.*--public-key ([0-9a-f]{64}).*/\\1/p')
if [ "\${#key}" -ne 64 ]; then printf '%s\n' "$output" >&2; exit 1; fi
printf '%s\n' "$key"
`, "rehearsal-actor", chip], { cwd: code, env: isolated, timeout: 60_000 })).trim();
  await chef("Grant the private Chiperus actor key", "__fixture-actor-grant", actor);
  await step("Validate real Chiperus against the private kitchen", chip, ["--executive-chef", "--validate-config"], { cwd: code, env: isolated, timeout: 60_000 });
  await chef("Switch the private kitchen on", "__fixture-kitchen", "on");
  await step("Open detached private Chiperus", tmux, ["-f", "/dev/null", "-S", socket, "new-session", "-d", "-s", session, "-n", "chiperus", "-c", code, "-x", "120", "-y", "35", chip, "--executive-chef"], { cwd: code, env: isolated });
  await step("Confirm the private Chiperus session exists", tmux, ["-S", socket, "has-session", "-t", `=${session}`], { cwd: code, env: isolated });
  write(path.join(root, "Open Rehearsal.command"), `#!/bin/sh
exec /usr/bin/env -i ${shellQuote(`HOME=${home}`)} PATH=/usr/bin:/bin TERM=xterm-256color ${shellQuote(tmux)} -S ${shellQuote(socket)} attach-session -t ${shellQuote(`=${session}`)}
`, 0o700);
}
