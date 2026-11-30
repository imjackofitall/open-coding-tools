#!/usr/bin/env bash
#
# Refuse a new analytics, crash-reporting or tracing dependency.
#
# jstack's budget rule: no telemetry to anything the chef has not asked for or
# designed, not from the harness, the apps or the tools. Once an SDK is in a
# manifest it ships, so this gate stops it at the manifest: an edit to
# package.json, Cargo.toml, requirements*.txt, pyproject.toml, Podfile or
# Package.swift that adds a listed name, or an install command that names one.
#
# The names live in telemetry-packages.txt, one case-insensitive glob per line.
# A name the manifest already has is not new, so bumping or removing it passes.
#
# A shell command that names a manifest and a listed package is refused too:
# that is how a dependency gets in through echo or jq. Read manifests with the
# Read or Grep tools instead.
#
# Tool names are case-insensitive (Claude Code says Bash, omp says bash). A tool
# this gate does not know is refused unless it is read-only, because an unknown
# name is how a harness bridge would slip past every gate.
#
# There is deliberately no escape hatch. Adding telemetry is the chef's call.
#
# Requirement: GATE-4 No new telemetry dependency gets into a manifest
# An install command or manifest edit that adds a package telemetry-packages.txt
# lists MUST be refused. Bumping or removing one the manifest has goes through.
# Scenario: WHEN an agent runs `npm i @sentry/node` THEN the gate refuses it.
# Relied on: GATE-4 no-telemetry.test.sh
set -uo pipefail
. "$(dirname "$0")/_common.sh"
shopt -s nocasematch

tool=$(printf '%s' "$tool" | tr '[:upper:]' '[:lower:]')
list="$(dirname "$0")/telemetry-packages.txt"

ROUTE="Telemetry the chef has not asked for is refused (jstack interface §5). If the chef wants it, the chef adds it."

load_globs() {
  [ -r "$list" ] || deny "Blocked: $list is missing, so this gate cannot tell what is telemetry. Restore it from jstack."
  globs=()
  local g
  while IFS= read -r g || [ -n "$g" ]; do
    g="${g#"${g%%[![:space:]]*}"}"
    g="${g%"${g##*[![:space:]]}"}"
    case "$g" in ''|'#'*) continue ;; esac
    globs+=("$g")
  done <"$list"
  [ "${#globs[@]}" -gt 0 ] || deny "Blocked: $list lists no packages, so this gate cannot tell what is telemetry. Restore it from jstack."
}

# Print each token of $1 that matches a listed glob, lower-cased, sorted.
listed() {
  local tok g
  tr -c 'A-Za-z0-9@/._+-' '\n' <<<"$1" | tr '[:upper:]' '[:lower:]' | sort -u |
    while IFS= read -r tok; do
      [ -n "$tok" ] || continue
      for g in "${globs[@]}"; do
        # shellcheck disable=SC2053 # $g is a glob on purpose
        [[ $tok == $g ]] && { printf '%s\n' "$tok"; break; }
      done
    done
}

case "$tool" in
  read|grep|glob|ls) exit 0 ;;

  bash)
    cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
    INSTALL='(^|[[:space:];&|(/])(npm|pnpm|yarn|bun|cargo|pip3?|uv|poetry|swift)[[:space:]]([^;&|]*[[:space:]])?(i|install|add|add-dependency|set)([[:space:]]|$)'
    MANIFEST='(package\.json|cargo\.toml|requirements[^[:space:]/]*\.txt|pyproject\.toml|podfile|package\.swift)'
    grep -qiE "$INSTALL|$MANIFEST" <<<"$cmd" || exit 0
    load_globs
    hits=$(listed "$cmd")
    [ -z "$hits" ] || deny "Blocked: this command would add telemetry: $(tr '\n' ' ' <<<"$hits")
$ROUTE To read a manifest, use the Read or Grep tool."
    ;;

  write|edit|multiedit|notebookedit)
    file=$(jq -r '.tool_input.file_path // .tool_input.path // .tool_input.notebook_path // empty' <<<"$input")
    case "${file##*/}" in
      package.json|cargo.toml|requirements*.txt|pyproject.toml|podfile|package.swift) ;;
      *) exit 0 ;;
    esac
    after=$(jq -r '[.tool_input.content, .tool_input.new_string, (.tool_input.edits[]?.new_string)] | map(select(type == "string")) | join("\n")' <<<"$input")
    before=$(jq -r '[.tool_input.old_string, (.tool_input.edits[]?.old_string)] | map(select(type == "string")) | join("\n")' <<<"$input")
    case "$file" in /*) ;; *) file="$cwd/$file" ;; esac
    [ -f "$file" ] && before="$before
$(cat "$file")"
    load_globs
    new=$(comm -23 <(listed "$after") <(listed "$before"))
    [ -z "$new" ] || deny "Blocked: this edit adds telemetry to ${file##*/}: $(tr '\n' ' ' <<<"$new")
$ROUTE"
    ;;

  *)
    deny "Blocked: no-telemetry does not know the tool '$tool', so it refuses it. Only Read, Grep, Glob and LS pass unchecked. Add the tool to this gate if it is safe."
    ;;
esac

exit 0
