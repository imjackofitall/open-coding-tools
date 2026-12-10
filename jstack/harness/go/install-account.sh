#!/usr/bin/env bash
# Install jstack as the owner account's launcher, in ~/Library/Application Support/jstack, which every kitchen's
# routes, its Git gate and Chiperus run. The folder, its bin/ and its grants/ are made, or made again, the owner's
# alone (mode 700): the gate refuses an installation another user could change. A new installation also starts its
# list of protected destinations empty, as the gate reads it; after that only jstack destinations set changes it.
# It also builds owner-key, the helper that keeps the chef's key sealed to the Secure Enclave (R-JSTK-51), into bin/.
# The account's home comes from its user record, as every reader of the installation finds it, never from $HOME.
# Run it as your login user.
set -euo pipefail

if [[ $# != 2 || $1 != /* || $2 != /* || ! -x $1 || ! -x $2 ]]; then
  echo 'usage: bash install-account.sh /path/to/jstack /path/to/bun' >&2
  exit 2
fi
if [[ $(id -u) == 0 ]]; then
  echo 'Run it as your login user, never with sudo.' >&2
  exit 2
fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)
account=$("$2" --no-install --no-env-file -e 'console.log((await import(process.argv[1])).installationDir())' "$root/jstack/dashboard/core/account.ts")
if [[ $account != /*/Library/Application\ Support/jstack ]]; then
  printf 'Could not read your account home from its user record: %s\n' "$account" >&2
  exit 2
fi
mkdir -p "${account%/*}"
install -d -m 0700 "$account" "$account/bin" "$account/grants"
stage=$account/.install.$$
trap 'rm -rf -- "$stage"' EXIT
bash "$(dirname -- "${BASH_SOURCE[0]}")/stage-installed-project.sh" "$1" "$2" "$stage" >/dev/null
# The Secure Enclave, not the signature, guards the key, so no rebuild asks the chef anything, and an ad hoc signature
# keeps installs off the Mac's signing key. Signed with the hardened runtime, so no other code is loaded into it.
# swiftc's scratch files go in the stage, the one folder a sandboxed check may write.
keychain=$root/jstack/keychain/Sources
mkdir "$stage/tmp"
TMPDIR=$stage/tmp swiftc -O -module-name OwnerKey -o "$stage/bin/owner-key" "$keychain"/OwnerKeyCore/*.swift "$keychain/owner-key/main.swift"
codesign --force --options runtime --identifier dev.opencodingtools.owner-key --sign - "$stage/bin/owner-key"
for file in jstack bun jstack-project-read.js owner-key; do
  mv -f "$stage/bin/$file" "$account/bin/$file"
done
inventory=$account/managed-destinations.json
if [[ ! -e $inventory && ! -e $inventory.initialised ]]; then
  "$2" --no-install --no-env-file -e 'const [file, dir] = process.argv.slice(1);
(await import(file)).provisionManagedDestinations(dir, "initialise", []);' "$root/jstack/cli/legacy-destination.ts" "$account"
fi
# macOS ships a Java tool also called jstack in /usr/bin, which asks for a Java runtime. A launcher in ~/.local/bin,
# which comes before /usr/bin on the PATH, makes a bare `jstack` run this one. Never replaces a file it didn't write.
launcher=$HOME/.local/bin/jstack
if [[ ! -e $launcher ]] || grep -q 'jstack launcher, written by install-account.sh' "$launcher" 2>/dev/null; then
  mkdir -p "${launcher%/*}"
  printf '#!/bin/sh\n# jstack launcher, written by install-account.sh\nexec "%s/bin/jstack" "$@"\n' "$account" >"$launcher"
  chmod 755 "$launcher"
fi
printf 'Installed jstack at %s\n' "$account"
