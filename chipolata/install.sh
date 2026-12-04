#!/bin/bash -p
set -eu
umask 077
export PATH=/usr/bin:/bin

fail() { printf 'chipolata install: %s\n' "$*" >&2; exit 1; }
usage() { printf 'Usage: /bin/bash -p chipolata/install.sh --bun PATH --codex PATH [--prefix ABSOLUTE_DIR] [--upgrade]\n'; }

prefix=${HOME:?}/.chipolata
bun=
codex=
upgrade=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --upgrade) upgrade=true; shift ;;
    --bun|--codex|--prefix)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail "$1 needs a path"
      case "$1" in
        --bun) bun=$2 ;;
        --codex) codex=$2 ;;
        --prefix) prefix=$2 ;;
      esac
      shift 2 ;;
    *) usage >&2; fail "unknown option: $1" ;;
  esac
done

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] && [ -x /usr/bin/sandbox-exec ] ||
  fail 'requires native Apple Silicon macOS with sandbox-exec'
uid=$(id -u)
[ "$uid" != 0 ] || fail 'install as your own user, not root'
source_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
case "$prefix" in /*) ;; *) fail 'the prefix must be absolute' ;; esac
name=${prefix##*/}
case "$name" in ''|.|..) fail 'name an installation directory, without a trailing slash' ;; esac
parent=$(CDPATH= cd -- "$(dirname -- "$prefix")" && pwd -P) || fail 'the prefix parent must already exist'
[ "$(stat -f %u "$parent")" = "$uid" ] || fail 'the prefix parent must be owned by your user'

home=$(CDPATH= cd -- "$HOME" && pwd -P) || fail 'HOME must be an existing directory'
for directory in "$home" "$source_root"; do
  while :; do
    [ ! "$directory" -ef "$prefix" ] || fail 'the prefix must not contain HOME or the source checkout'
    [ "$directory" != / ] || break
    directory=$(dirname -- "$directory")
  done
done

# An untrusted writer on an ancestor could replace the private installation as a whole.
ancestor=$parent
while :; do
  [ ! "$ancestor" -ef "$source_root" ] || fail 'the prefix must be outside the source checkout'
  for state in "$home/.chipolata-codex" "$home/.chipolata-sessions"; do
    [ ! "$ancestor" -ef "$state" ] || fail 'the prefix must be outside the sign-in and session directories'
  done
  owner=$(stat -f %u "$ancestor")
  mode=$(stat -f %p "$ancestor")
  if [ "$ancestor" != /private/tmp ] || [ "$owner:$mode" != 0:41777 ]; then
    { [ "$owner" = "$uid" ] || [ "$owner" = 0 ]; } && [ "$((8#$mode & 022))" = 0 ] ||
      fail "untrusted prefix ancestor: $ancestor"
  fi
  [ "$ancestor" != / ] || break
  ancestor=$(dirname -- "$ancestor")
done
prefix=$parent/$name
case "$prefix" in *:*) fail 'the prefix must not contain a colon (PATH separator)' ;; esac
if [ "$parent" -ef "$home" ]; then
  shopt -s nocasematch
  case "$name" in .chipolata-codex|.chipolata-sessions) fail 'the prefix must not be a sign-in or session directory' ;; esac
  shopt -u nocasematch
fi

launcher() {
  cat <<'LAUNCHER'
#!/bin/bash -p
set -eu
base=$(CDPATH= cd -- "${BASH_SOURCE[0]%/*}/.." && pwd -P)
export PATH="$base/libexec:/usr/bin:/bin"
exec "$base/libexec/bun" --config=/dev/null --no-install --no-env-file "$base/share/chipolata/cli.ts" "$@"
LAUNCHER
}

private_dir() {
  [ ! -L "$1" ] && [ -d "$1" ] &&
    [ "$(stat -f '%u:%p' "$1")" = "$uid:40700" ] &&
    [[ "$(ls -ldbe "$1")" != *$'\n'* ]]
}

if "$upgrade"; then
  # The known launcher and layout also identify standalone installs made before --upgrade.
  private_dir "$prefix" || fail "not a private managed Chipolata installation: $prefix"
  shopt -s dotglob nullglob
  entries=("$prefix"/*)
  shopt -u dotglob nullglob
  [ "${#entries[@]}" -eq 3 ] &&
    private_dir "$prefix/bin" && private_dir "$prefix/libexec" && private_dir "$prefix/share" &&
    private_dir "$prefix/share/chipolata" &&
    [ -f "$prefix/share/chipolata/cli.ts" ] && [ ! -L "$prefix/share/chipolata/cli.ts" ] &&
    [ -x "$prefix/libexec/bun" ] && [ -x "$prefix/libexec/codex" ] && [ -x "$prefix/libexec/codex-code-mode-host" ] &&
    [ ! -L "$prefix/bin/chipolata" ] && [ -f "$prefix/bin/chipolata" ] && [ -x "$prefix/bin/chipolata" ] &&
    launcher | cmp -s - "$prefix/bin/chipolata" ||
    fail "not a private managed Chipolata installation: $prefix"
else
  [ ! -e "$prefix" ] && [ ! -L "$prefix" ] || fail "will not replace an existing path: $prefix"
fi

native_tool() {
  case "$1" in /*) ;; *) fail "$2 needs an absolute executable path" ;; esac
  [ -f "$1" ] && [ -x "$1" ] || fail "$2 is not an executable file: $1"
  case "$(file -bL "$1")" in
    'Mach-O 64-bit executable arm64'|'Mach-O 64-bit executable arm64 '*) ;;
    *) fail "$2 must be a native Apple Silicon executable, not a launcher script" ;;
  esac
}

stage=$(mktemp -d "$parent/.chipolata-stage.XXXXXXXX")
trap 'rm -rfx -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM
candidate=$stage/install
stage_home=$stage/home
mkdir "$candidate" "$stage_home"
native_tool "$bun" Bun
native_tool "$codex" Codex
mkdir "$candidate/bin" "$candidate/libexec"
install -m 700 "$bun" "$candidate/libexec/bun"
install -m 700 "$codex" "$candidate/libexec/codex"
[ "$(env -i HOME="$stage_home" PATH=/usr/bin:/bin "$candidate/libexec/bun" --version)" = 1.4.5 ] || fail 'Bun 1.4.5 is required'
[ "$(env -i HOME="$stage_home" PATH=/usr/bin:/bin "$candidate/libexec/codex" --version)" = 'codex-cli 0.172.0' ] || fail 'Codex CLI 0.172.0 is required'
codex_dir=$(env -i HOME="$stage_home" PATH=/usr/bin:/bin "$candidate/libexec/bun" --config=/dev/null --no-env-file --no-install \
  -e 'import { realpathSync } from "node:fs"; import { dirname } from "node:path"; process.stdout.write(dirname(realpathSync(process.argv[1])));' "$codex")
# The pinned app server dispatches dynamic tools through this sibling executable.
tool_host="$codex_dir/codex-code-mode-host"
native_tool "$tool_host" "Codex tool host from the same distribution"
install -m 700 "$tool_host" "$candidate/libexec/codex-code-mode-host"

for asset in \
  chipolata/{package.json,checks.ts,cli.ts,composer.ts,conversation.ts,cook-idle.ts,cook-view.ts,cook.ts,file-worker.ts,files.ts,hand-in.ts,host.ts,project-skills.ts,refusal.ts,screen.ts,session-run.ts,session-store.ts,station-commit.ts,station-run.ts,subscription.ts,tui.ts,turn.ts,typescript-lint.ts,skills/ponytail/{SKILL.md,LICENSE}} \
  jstack/cli/{commit.ts,quote.ts,station-lock.ts} \
  jstack/dashboard/core/config.ts \
  jstack/git-hooks/{_chain,_gate,commit-msg,post-commit,pre-commit,prepare-commit-msg} \
  jstack/hooks/_native \
  jstack/executive-chef/kitchen.ts \
  jstack/mascot/term/{sitting.ans,status.ans,status-pixels.ans,ChipolataPixels.otf} \
  packages/design/css/{sketchbook.css,sketchbook-docs.css} \
  packages/design/kit/terminal.ts; do
  dest=$candidate/share/$asset
  mkdir -p "$(dirname -- "$dest")"
  install -m 600 "$source_root/$asset" "$dest"
done

launcher > "$candidate/bin/chipolata"
chmod 700 "$candidate/bin/chipolata"
help=$(cd / && env -i HOME="$stage_home" PATH=/usr/bin:/bin "$candidate/bin/chipolata" --help) ||
  fail 'the staged launcher did not start'
[[ "$help" == 'Usage: chipolata'* ]] || fail 'the staged launcher did not show usage'

# Both paths are on the same filesystem: swap atomically on upgrade; never overwrite on fresh install.
# After a successful swap the old installation is inside the private staging directory.
(cd / && env -i HOME="$stage_home" PATH=/usr/bin:/bin "$candidate/libexec/bun" --config=/dev/null --no-env-file --no-install -e '
  import { dlopen } from "bun:ffi";
  const { symbols: { renamex_np } } = dlopen("/usr/lib/libSystem.B.dylib", {
    renamex_np: { args: ["cstring", "cstring", "u32"], returns: "i32" },
  });
  const [from, to, upgrade] = process.argv.slice(1);
  // RENAME_SWAP and RENAME_EXCL from macOS sys/stdio.h.
  process.exit(renamex_np(Buffer.from(from + "\0"), Buffer.from(to + "\0"), upgrade === "true" ? 2 : 4) === 0 ? 0 : 1);
' "$candidate" "$prefix" "$upgrade") || fail "could not activate the staged installation at $prefix"
printf 'Installed Chipolata at %s/bin/chipolata\n' "$prefix"
