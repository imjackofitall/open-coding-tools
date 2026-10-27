#!/usr/bin/env bash
#
# Run WebStorm's Reformat Code from the command line, even while the IDE is open.
#
#   tools/webstorm-format.sh                 every tracked .md and .sh file
#   tools/webstorm-format.sh a.md hooks/b.sh just these files
#
# format.sh refuses to start alongside an open IDE because both would share the
# same config and cache folders. Pointing a second instance at its own folders
# gets round that. Markdown and shell use WebStorm's built-in style, so nothing
# from the IDE's settings needs copying; the output matches the IDE exactly.
#
# The cache folder grows to ~240MB on first run and is reused after that.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
dir="$PWD/.scratch/webstorm-format"
mkdir -p "$dir"
# The launcher's env-var prefix is WEBIDE, not WEBSTORM.
printf 'idea.config.path=%s\nidea.system.path=%s\n' "$dir/config" "$dir/system" >"$dir/idea.properties"

webstorm=${WEBSTORM_APP:-/Applications/WebStorm.app}

# The formatter doesn't run from this directory, so it needs absolute paths.
if [ "$#" -gt 0 ]; then printf '%s\n' "$@"; else git ls-files '*.md' '*.sh'; fi |
  sed "s|^\([^/]\)|$PWD/\1|" |
  WEBIDE_PROPERTIES="$dir/idea.properties" xargs "$webstorm/Contents/bin/format.sh" -allowDefaults 2>&1 |
  grep -E '^Formatting|file\(s\)'
