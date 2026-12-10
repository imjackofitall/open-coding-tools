#!/bin/sh
# Nodeterm appends its base agent's flags. Chiperus does not take them.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
app=/Applications/Ghostty.app
chipolata=$HOME/.chipolata/bin/chipolata
tmux=$(command -v tmux) || { echo "tmux is missing. Add Nodeterm's tmux to PATH." >&2; exit 1; }

[ -d "$app" ] || { echo "Ghostty is missing. Install it with: sh $root/chipolata/ghostty-install.sh" >&2; exit 1; }
[ -n "${NODETERM_NODE_ID:-}" ] || { echo "Start Chiperus from her Nodeterm agent node, which gives her the canvas." >&2; exit 1; }
[ -n "${TMUX:-}" ] || { echo "Start Chiperus from inside her Nodeterm tmux pane." >&2; exit 1; }
[ -x "$chipolata" ] || { echo "Install Chipolata at $chipolata before starting Chiperus." >&2; exit 1; }

socket=${TMUX%,*}
socket=${socket%,*}
session="=nt-$NODETERM_NODE_ID"
"$tmux" -S "$socket" set-option -w -t "$session:" window-size smallest
clients=$("$tmux" -S "$socket" list-clients -t "$session" -F '#{client_termname} #{client_width} #{client_height}')
attached=
set --
while read -r term columns rows; do
    case "$term" in
        xterm-ghostty) attached=yes; break ;;
        xterm-256color)
            if [ "$#" -eq 0 ] && [ -n "$columns" ] && [ -n "$rows" ]; then
                # A saved Ghostty frame can override the requested grid on macOS.
                set -- --window-save-state=never "--window-width=$columns" "--window-height=$rows"
            fi
            ;;
    esac
done <<EOF
$clients
EOF
if [ -z "$attached" ]; then
    open -na "$app" --args "$@" -e /usr/bin/env -u TMUX -u TMUX_PANE "$tmux" -S "$socket" attach -E -t "$session"
fi
exec "$chipolata" --executive-chef
