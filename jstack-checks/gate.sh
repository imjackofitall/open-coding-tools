#!/bin/sh
# Runs one gate, the command in its arguments, as jstack/test.sh runs it in a checkout. The runner's clean copy is
# read-only and has no Git or packages, and these tests write under the repo and ask Git where it is, so the gate runs
# in a one-commit checkout of its own in the run's scratch folder, which every check of the run shares, with a home of
# its own that names a Git author, as a runner machine's does. The runner puts the installed Bun and the pinned Go and
# Rust on PATH. Bun installs and Cargo builds offline from the Bun cache and Cargo vendor installed beside Bun.
# With --native first, it builds jstack's native tools into the checkout, as bash jstack/harness/go/install.sh does in
# a kitchen, for the tests that run them.
set -e
native=false
if [ "$1" = --native ]; then native=true; shift; fi
tools=$(dirname "$(command -v bun)")
TMPDIR=$(mktemp -d "$TMPDIR/gate.XXXXXX")
HOME=$TMPDIR/home
CARGO_HOME=$TMPDIR/cargo
export TMPDIR HOME CARGO_HOME
mkdir "$HOME" "$CARGO_HOME"
printf '[user]\n\tname = gate\n\temail = gate@example.invalid\n' > "$HOME/.gitconfig"
printf '[source.crates-io]\nreplace-with = "vendor"\n[source.vendor]\ndirectory = "%s/cargo-vendor"\n' "$tools" \
  > "$CARGO_HOME/config.toml"
# A managed station's Git data is private. Build a new repository from its files.
copy_repo() {
  set --
  for entry in ./* ./.[!.]* ./..?*; do
    [ "$entry" != ./.git ] || continue
    [ -e "$entry" ] || [ -L "$entry" ] || continue
    set -- "$@" "$entry"
  done
  mkdir "$TMPDIR/repo"
  cp -R "$@" "$TMPDIR/repo"
}
copy_repo
cd "$TMPDIR/repo"
git init -q -b main
git add -A
git commit -q --no-verify -m candidate
if [ -f bun.lock ]; then
  bun install --frozen-lockfile --ignore-scripts --linker hoisted --offline --cache-dir "$tools/bun-cache" > /dev/null
fi
if "$native"; then GO=$(command -v go) bash jstack/harness/go/install.sh > /dev/null; fi
exec "$@"
