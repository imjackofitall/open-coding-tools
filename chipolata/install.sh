#!/bin/bash -p
set -eu
umask 077
export PATH=/usr/bin:/bin LC_ALL=C

fail() { printf 'chipolata install: %s\n' "$*" >&2; exit 1; }
usage() { printf 'Usage: /bin/bash -p chipolata/install.sh --chipolata PATH --codex PATH [--bun PATH] [--prefix ABSOLUTE_DIR] [--upgrade]\n'; }

prefix=${HOME:?}/.chipolata
chipolata=
bun=
codex=
upgrade=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --upgrade) upgrade=true; shift ;;
    --chipolata|--bun|--codex|--prefix)
      [ "$#" -ge 2 ] && [ -n "$2" ] || fail "$1 needs a path"
      case "$1" in
        --chipolata) chipolata=$2 ;;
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

safe_acl() {
  local listing
  listing=$(ls -ldbe -- "$1") || return 1
  # macOS gives HOME a deny-only delete entry. All other ACLs are ambiguous here.
  case "$listing" in
    *$'\n'*) [[ "${listing#*$'\n'}" = ' 0: group:everyone deny delete' ]] ;;
    *) [ "${listing:10:1}" != '+' ] ;;
  esac
}

trusted_dir() {
  local metadata owner group mode
  [ ! -L "$1" ] && [ -d "$1" ] || return 1
  metadata=$(stat -f '%u %g %p' "$1") || return 1
  read -r owner group mode <<<"$metadata"
  [ "$owner" = "$uid" ] || [ "$owner" = 0 ] || return 1
  if [ "$((8#$mode & 022))" != 0 ]; then
    case "$1:$owner:$group:$mode" in
      /private/tmp:0:*:41777|/private/var/tmp:0:*:41777|/Applications:0:80:40775) ;;
      *) return 1 ;;
    esac
  fi
  safe_acl "$1"
}

trusted_dirs() {
  local dir=$1
  while :; do
    trusted_dir "$dir" || fail "untrusted directory: $dir"
    [ "$dir" != / ] || break
    dir=${dir%/*}
    dir=${dir:-/}
  done
}

trusted_file() {
  local metadata owner mode links
  [ ! -L "$1" ] && [ -f "$1" ] || return 1
  metadata=$(stat -f '%u %p %l' "$1") || return 1
  read -r owner mode links <<<"$metadata"
  { [ "$owner" = "$uid" ] || [ "$owner" = 0 ]; } && [ "$links" = 1 ] &&
    [ "$((8#$mode & 022))" = 0 ] && safe_acl "$1"
}

# An untrusted writer on an ancestor could replace the private installation as a whole.
ancestor=$parent
while :; do
  [ ! "$ancestor" -ef "$source_root" ] || fail 'the prefix must be outside the source checkout'
  for state in "$home/.chipolata-codex" "$home/.chipolata-sessions" "$home/.chipolata-reviews"; do
    [ ! "$ancestor" -ef "$state" ] || fail 'the prefix must be outside the sign-in, session and review directories'
  done
  trusted_dir "$ancestor" || fail "untrusted prefix ancestor: $ancestor"
  [ "$ancestor" != / ] || break
  ancestor=$(dirname -- "$ancestor")
done
prefix=$parent/$name
case "$prefix" in *:*) fail 'the prefix must not contain a colon (PATH separator)' ;; esac
if [ "$parent" -ef "$home" ]; then
  shopt -s nocasematch
  case "$name" in .chipolata-codex|.chipolata-sessions|.chipolata-reviews) fail 'the prefix must not be a sign-in or session directory or a review store' ;; esac
  shopt -u nocasematch
fi

private_dir() {
  [ ! -L "$1" ] && [ -d "$1" ] &&
    [ "$(stat -f '%u:%p' "$1")" = "$uid:40700" ] &&
    safe_acl "$1"
}

if "$upgrade"; then
  # Only replace the private installation, never a project or an unmanaged directory.
  private_dir "$prefix" || fail "not a private managed Chipolata installation: $prefix"
  shopt -s dotglob nullglob
  entries=("$prefix"/*)
  shopt -u dotglob nullglob
  [ "${#entries[@]}" -eq 3 ] &&
    private_dir "$prefix/bin" && private_dir "$prefix/libexec" && private_dir "$prefix/share" &&
    trusted_file "$prefix/bin/chipolata" && [ -x "$prefix/bin/chipolata" ] &&
    trusted_file "$prefix/libexec/codex" && [ -x "$prefix/libexec/codex" ] &&
    trusted_file "$prefix/libexec/codex-code-mode-host" && [ -x "$prefix/libexec/codex-code-mode-host" ] ||
    fail "not a private managed Chipolata installation: $prefix"
else
  [ ! -e "$prefix" ] && [ ! -L "$prefix" ] || fail "will not replace an existing path: $prefix"
fi

native_tool() {
  local real input_dir real_dir
  case "$1" in /*) ;; *) fail "$2 needs an absolute executable path" ;; esac
  input_dir=$(CDPATH= cd -- "$(dirname -- "$1")" && pwd -P) || fail "cannot resolve the directory for $2"
  trusted_dirs "$input_dir"
  real=$(readlink -f -- "$1") || fail "cannot resolve $2: $1"
  real_dir=${real%/*}
  [ "$input_dir" = "${real_dir:-/}" ] || trusted_dirs "${real_dir:-/}"
  trusted_file "$real" && [ -x "$real" ] || fail "$2 is not a trusted executable file: $real"
  case "$(file -b -- "$real")" in
    'Mach-O 64-bit executable arm64'|'Mach-O 64-bit executable arm64 '*) ;;
    *) fail "$2 must be a native Apple Silicon executable, not a launcher script" ;;
  esac
  printf '%s\n' "$real"
}

stage=$(mktemp -d "$parent/.chipolata-stage.XXXXXXXX")
trap 'rm -rfx -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM
candidate=$stage/install
stage_home=$stage/home
mkdir "$candidate" "$stage_home"
private_dir "$stage" && private_dir "$candidate" && private_dir "$stage_home" ||
  fail 'the staging directories are not private'
chipolata=$(native_tool "$chipolata" Chipolata)
codex=$(native_tool "$codex" Codex)
mkdir "$candidate/bin" "$candidate/libexec" "$candidate/share"
private_dir "$candidate/bin" && private_dir "$candidate/libexec" && private_dir "$candidate/share" ||
  fail 'the staged installation directories are not private'
install -m 700 "$chipolata" "$candidate/bin/chipolata"
# Signed with the Mac's Apple Development identity when it has one, so macOS keeps Keychain and privacy answers for
# Chipolata across rebuilds instead of asking again for each new build. Without one it stays ad hoc, as linked.
/usr/bin/codesign --force --sign "${CHIPOLATA_SIGN_IDENTITY:-Apple Development}" "$candidate/bin/chipolata" 2>/dev/null ||
  printf 'chipolata: no code-signing identity, so it stays ad hoc and macOS asks again after each upgrade\n' >&2
install -m 700 "$codex" "$candidate/libexec/codex"
if "$upgrade" && [ -z "$bun" ] && { [ -e "$prefix/libexec/bun" ] || [ -L "$prefix/libexec/bun" ]; }; then
  [ ! -L "$prefix/libexec/bun" ] || fail 'the installed Bun executable must not be a symlink'
  bun="$prefix/libexec/bun"
fi
if [ -n "$bun" ]; then
  bun=$(native_tool "$bun" Bun)
  install -m 700 "$bun" "$candidate/libexec/bun"
fi
codex_dir=${codex%/*}
# The pinned app server dispatches dynamic tools through this sibling executable.
tool_host="$codex_dir/codex-code-mode-host"
tool_host=$(native_tool "$tool_host" "Codex tool host from the same distribution")
install -m 700 "$tool_host" "$candidate/libexec/codex-code-mode-host"

if "$upgrade"; then
  # The owner provisions these offline inputs independently of the app.
  node="$prefix/libexec/node"
  vendor="$prefix/libexec/cargo-vendor"
  cache="$prefix/libexec/bun-cache"
  if [ -e "$node" ] || [ -L "$node" ]; then
    [ ! -L "$node" ] || fail 'the provisioned Node executable must not be a symlink'
    node=$(native_tool "$node" Node)
    cp -cp "$node" "$candidate/libexec/node"
  fi
  if [ -e "$vendor" ] || [ -L "$vendor" ]; then
    [ ! -L "$vendor" ] && [ -d "$vendor" ] || fail 'the provisioned Cargo vendor must be a real directory'
    cp -cRPp "$vendor" "$candidate/libexec/cargo-vendor"
  fi
  # The checks install packages offline from this cache, so an upgrade that drops it fails every card check.
  if [ -e "$cache" ] || [ -L "$cache" ]; then
    [ ! -L "$cache" ] && [ -d "$cache" ] || fail 'the provisioned Bun cache must be a real directory'
    cp -cRPp "$cache" "$candidate/libexec/bun-cache"
  fi
fi

if [ -n "$bun" ]; then
  source_jstack=$(CDPATH= cd -- "$source_root/jstack" && pwd -P) || fail 'the source jstack assets are missing'
  trusted_dirs "$source_jstack"
  for dir in cli dashboard dashboard/core dashboard/core/cards git-hooks hooks executive-chef; do
    trusted_dir "$source_jstack/$dir" || fail "untrusted asset directory: $dir"
  done
  for asset in \
    jstack/cli/{commit.ts,quote.ts,station-lock.ts} \
    jstack/dashboard/core/{config.ts,cards/proof.ts} \
    jstack/git-hooks/{_chain,_gate,commit-msg,post-commit,pre-commit,pre-push,prepare-commit-msg} \
    jstack/hooks/_native \
    jstack/executive-chef/kitchen.ts; do
    dest=$candidate/share/$asset
    mkdir -p "$(dirname -- "$dest")"
    source=$source_jstack/${asset#jstack/}
    trusted_file "$source" || fail "missing or untrusted source asset: $asset"
    install -m 600 "$source" "$dest"
  done
fi

for tool in chipolata codex codex-code-mode-host ${bun:+bun}; do
  case "$tool" in chipolata) path=$candidate/bin/$tool ;; *) path=$candidate/libexec/$tool ;; esac
  trusted_file "$path" && [ -x "$path" ] || fail "untrusted staged executable: $tool"
done
[ "$(env -i HOME="$stage_home" PATH=/usr/bin:/bin "$candidate/libexec/codex" --version)" = 'codex-cli 0.172.0' ] || fail 'Codex CLI 0.172.0 is required'
if [ -n "$bun" ]; then
  [ "$(env -i HOME="$stage_home" PATH=/usr/bin:/bin "$candidate/libexec/bun" --version)" = 1.4.5 ] || fail 'jstack requires Bun 1.4.5'
fi

help=$(cd / && env -i HOME="$stage_home" PATH=/usr/bin:/bin "$candidate/bin/chipolata" --help) ||
  fail 'the staged launcher did not start'
[[ "$help" == 'Usage: chipolata'* ]] || fail 'the staged launcher did not show usage'

# Both paths are on the same filesystem: swap atomically on upgrade; never overwrite on fresh install.
# After a successful swap the old installation is inside the private staging directory.
(cd / && env -i HOME="$stage_home" PATH=/usr/bin:/bin "$candidate/bin/chipolata" --activate-install \
  "$candidate" "$prefix" "$upgrade") || fail "could not activate the staged installation at $prefix"
printf 'Installed Chipolata at %s/bin/chipolata\n' "$prefix"
