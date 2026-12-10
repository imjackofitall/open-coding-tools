#!/bin/sh
# Starts an omp cook in a Nodeterm "omp cook" agent node. The node's base agent is Grok, whose launch line omp
# already takes: --model, --session-id, --resume, and the brief after --. Nodeterm also adds the project's
# permission mode, which omp has no flag for: cook.yml decides what a cook may run. The station folder names the slice.
set -eu
COOK_SLICE=$(basename "$PWD")
export COOK_SLICE
n=$#
brief=0
while [ "$n" -gt 0 ]; do
	a=$1
	shift
	n=$((n - 1))
	if [ "$brief" = 0 ]; then
		case $a in
		--) brief=1 ;;
		--permission-mode)
			shift
			n=$((n - 1))
			continue
			;;
		--permission-mode=*) continue ;;
		esac
	fi
	set -- "$@" "$a"
done
exec "$HOME/.local/bin/omp" --auto-approve --config .omp/cook.yml --max-cost 25 "$@"
