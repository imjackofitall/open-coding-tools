#!/usr/bin/env bash
# Install jstack as the owner account's launcher, in ~/Library/Application Support/jstack, which every kitchen's
# routes, its Git gate and Chiperus run. The folder, its bin/ and its grants/ are made, or made again, the owner's
# alone (mode 700): the gate refuses an installation another user could change. A new installation also starts its
# list of protected destinations empty, as the gate reads it; after that only jstack destinations set changes it.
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
for file in jstack bun jstack-project-read.js; do
  mv -f "$stage/bin/$file" "$account/bin/$file"
done
inventory=$account/managed-destinations.json
if [[ ! -e $inventory && ! -e $inventory.initialised ]]; then
  "$2" --no-install --no-env-file -e 'const [file, dir] = process.argv.slice(1);
(await import(file)).provisionManagedDestinations(dir, "initialise", []);' "$root/jstack/cli/legacy-destination.ts" "$account"
fi
printf 'Installed jstack at %s\n' "$account"
