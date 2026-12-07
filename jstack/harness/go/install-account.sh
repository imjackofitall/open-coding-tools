#!/usr/bin/env bash
# Install jstack as the owner account's launcher, in ~/Library/Application Support/jstack, which every kitchen's
# routes, its Git gate and Chiperus run. The folder, its bin/ and its grants/ are made, or made again, the owner's
# alone (mode 700): the gate refuses an installation another user could change. A new installation also starts its
# list of protected destinations empty, as the gate reads it; after that only jstack destinations set changes it.
# Run it as your login user.
set -euo pipefail

if [[ $# != 2 || $1 != /* || $2 != /* || ! -x $1 || ! -x $2 ]]; then
  echo 'usage: bash install-account.sh /path/to/jstack /path/to/bun' >&2
  exit 2
fi
if [[ $(id -u) == 0 || ${HOME:-} != /* ]]; then
  echo 'Run it as your login user, with HOME set, never with sudo.' >&2
  exit 2
fi
account=$HOME/Library/Application\ Support/jstack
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
  root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)
  "$2" --no-install --no-env-file -e 'const [file, dir] = process.argv.slice(1);
(await import(file)).provisionManagedDestinations(dir, "initialise", []);' "$root/jstack/cli/legacy-destination.ts" "$account"
fi
printf 'Installed jstack at %s\n' "$account"
