#!/usr/bin/env bash
#
# Refuse a command that starts a paid run, unless the chef has approved it.
#
# The kitchen runs free beyond GitHub Pro. The Actions allowance is one per
# account, shared by every kitchen, and hosted macOS minutes cost about ten
# times Linux. Cloud agents are paid too. So a cook never starts one of these
# on its own say-so (jstack interface §5, where-to-cook "When to use the cloud").
#
# Actions this gate knows, and the name the chef approves each by:
#
#   workflow-run   gh workflow run, or a POST to a .../dispatches endpoint
#   run-rerun      gh run rerun, or a .../rerun endpoint
#   hosted-macos   a hosted macOS label (macos-latest, macos-14 ...) added to a
#                  workflow file; [self-hosted, macOS] is the free route
#   cloud-agent    any command listed in [budgets] cloud_agent_commands
#
# Approval lives in kitchen.config (TOML) as [budgets] paid_routes_approved: a
# list of action names, or of tables { action = "...", cap = "..." }. The cap is
# for the chef; this gate cannot meter money. No file, or a file that does not
# parse, means nothing is approved.
#
# The config is read from the main checkout, not the session's own worktree,
# so a cook cannot approve itself by editing its station's copy.
#
# Tool names are case-insensitive (Claude Code says Bash, omp says bash). A tool
# this gate does not know is refused unless it is read-only.
#
# There is deliberately no escape hatch. Spending money is the chef's call.
#
# Requirement: GATE-3 No paid run starts without the chef's approval
# A workflow run, rerun, hosted macOS label or cloud agent command MUST be
# refused unless kitchen.config in the main checkout approves that action.
# Scenario: WHEN an agent runs `gh workflow run ci.yml` with nothing approved THEN the gate refuses it.
# Relied on: GATE-3 no-paid-route.test.sh
set -uo pipefail
. "$(dirname "$0")/_common.sh"
shopt -s nocasematch

tool=$(printf '%s' "$tool" | tr '[:upper:]' '[:lower:]')
case "$tool" in read|grep|glob|ls) exit 0 ;; esac

common=$(git -C "$root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || common=""
if [ -n "$common" ]; then conf="${common%/*}/kitchen.config"; else conf="$root/kitchen.config"; fi

# Print the strings in [budgets].$1, one per line. A table entry gives its
# action. Prints nothing when the file is absent or does not parse.
budget() {
  [ -f "$conf" ] || return 0
  python3 -c '
import sys, tomllib
with open(sys.argv[1], "rb") as f:
    v = tomllib.load(f).get("budgets", {}).get(sys.argv[2], [])
for x in v if isinstance(v, list) else []:
    x = x.get("action") if isinstance(x, dict) else x
    if isinstance(x, str) and x.strip():
        print(x.strip())
' "$conf" "$1" 2>/dev/null
}

HOSTED_MAC='macos-(latest|[0-9]+)'
count_mac() { grep -oiE "$HOSTED_MAC" <<<"$1" | wc -l | tr -d ' '; }

actions=""
case "$tool" in
  bash)
    cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
    [ -n "$cmd" ] || exit 0
    # gh, then any flags (-R owner/repo), staying inside one command of a chain.
    GH='(^|[[:space:]/;&|(`])gh[[:space:]]([^;&|]*[[:space:]])?'
    grep -qE "${GH}workflow[[:space:]]+run([[:space:]]|$)|/dispatches([^[:alnum:]_-]|$)" <<<"$cmd" && actions+=" workflow-run"
    grep -qE "${GH}run[[:space:]]+rerun([[:space:]]|$)|/actions/(runs|jobs)/[^[:space:]]*/rerun" <<<"$cmd" && actions+=" run-rerun"
    grep -qiE '\.github/workflows' <<<"$cmd" && grep -qiE "$HOSTED_MAC" <<<"$cmd" && actions+=" hosted-macos"
    while IFS= read -r c; do
      grep -qiF -- "$c" <<<"$cmd" && { actions+=" cloud-agent"; break; }
    done < <(budget cloud_agent_commands)
    ;;

  write|edit|multiedit|notebookedit)
    file=$(jq -r '.tool_input.file_path // .tool_input.path // .tool_input.notebook_path // empty' <<<"$input")
    case "$file" in
      */.github/workflows/*|.github/workflows/*) ;;
      *) exit 0 ;;
    esac
    after=$(jq -r '[.tool_input.content, .tool_input.new_string, (.tool_input.edits[]?.new_string)] | map(select(type == "string")) | join("\n")' <<<"$input")
    if [ "$tool" = write ]; then
      case "$file" in /*) ;; *) file="$cwd/$file" ;; esac
      before=$([ -f "$file" ] && cat "$file")
    else
      before=$(jq -r '[.tool_input.old_string, (.tool_input.edits[]?.old_string)] | map(select(type == "string")) | join("\n")' <<<"$input")
    fi
    [ "$(count_mac "$after")" -gt "$(count_mac "$before")" ] && actions=" hosted-macos"
    ;;

  *)
    deny "Blocked: no-paid-route does not know the tool '$tool', so it refuses it. Only Read, Grep, Glob and LS pass unchecked. Add the tool to this gate if it is safe."
    ;;
esac

[ -n "$actions" ] || exit 0

approved=$(budget paid_routes_approved)
for a in $actions; do
  grep -qxF -- "$a" <<<"$approved" && continue
  case "$a" in
    hosted-macos) why="Hosted macOS costs about ten times Linux. Use the kitchen's own Macs: runs-on: [self-hosted, macOS]. To read a workflow, use the Read or Grep tool." ;;
    cloud-agent) why="Cloud agents are a paid route." ;;
    *) why="A hosted run spends the account's shared Actions allowance. Run the check locally, or read results with the kitchen's ci-status knife." ;;
  esac
  deny "Blocked: '$a' starts a paid run, and kitchen.config ($conf) does not list it in [budgets] paid_routes_approved.
$why
Approving it is the chef's call. Stop and ask; do not route around this through another command."
done

exit 0
