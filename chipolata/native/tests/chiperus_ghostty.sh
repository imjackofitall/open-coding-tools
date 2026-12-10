#!/bin/sh
# Run on macOS with Ghostty installed. Only the LaunchServices call is intercepted.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../../.." && pwd)
proof=$(mktemp -d /tmp/chiperus-launch.XXXXXX)
socket=$proof/tmux
mux() { env -u TMUX -u TMUX_PANE -u TERM_PROGRAM tmux -S "$socket" -f /dev/null "$@"; }
trap 'mux kill-server >/dev/null 2>&1 || :; rm -R "$proof"' 0

mkdir -p "$proof/home/.chipolata/bin" "$proof/bin"
cat > "$proof/home/.chipolata/bin/chipolata" <<'SH'
#!/bin/sh
[ "$#" -eq 1 ] && [ "$1" = --executive-chef ] && printf '%s\n' "$1"
SH
cat > "$proof/bin/open" <<'SH'
#!/bin/sh
printf 'open %s\n' "$*"
SH
chmod +x "$proof/home/.chipolata/bin/chipolata" "$proof/bin/open"

mux new-session -d -x 80 -y 24 -s nt-proof /bin/sh
mux set-option -g status off
mux set-option -gw window-size latest
attach() {
    # A detached helper session supplies a real PTY without needing an interactive test runner.
    mux new-session -d -x "$2" -y "$3" -s "client-$1" \
        env -u TMUX -u TMUX_PANE TERM="$1" TERMINFO=/Applications/Ghostty.app/Contents/Resources/terminfo \
        tmux -S "$socket" attach -t nt-proof
    i=0
    until mux list-clients -t nt-proof -F '#{client_termname} #{client_width} #{client_height}' | grep -Fxq "$1 $2 $3"; do
        i=$((i + 1))
        [ "$i" -lt 100 ] || { printf '%s did not attach\n' "$1" >&2; exit 1; }
        sleep 0.02
    done
}
launch() {
    PATH="$proof/bin:$PATH" HOME="$proof/home" NODETERM_NODE_ID=proof TMUX="$socket,0,0" \
        /bin/sh "$root/chipolata/chiperus-ghostty.sh" --sandbox workspace-write
}

attach xterm-256color 80 24
first=$(launch)
failed=0
case "$first" in
    'open '*"--window-save-state=never --window-width=80 --window-height=24 "*"$socket attach -E -t =nt-proof"*'--executive-chef') ;;
    *) printf 'expected Ghostty to start at 80x24, got:\n%s\n' "$first" >&2; failed=1 ;;
esac
window=$(mux show-options -wv -t nt-proof: window-size)
if [ "$window" != smallest ]; then
    printf 'expected the shared window to fit the smaller client, got %s\n' "$window" >&2
    failed=1
fi
[ "$failed" -eq 0 ]
[ "$(mux show-options -gwv window-size)" = latest ]

attach xterm-ghostty 92 31
expected='xterm-256color 80x24 80x24 0
xterm-ghostty 92x31 80x24 0'
i=0
until geometry=$(mux list-clients -t nt-proof -F '#{client_termname} #{client_width}x#{client_height} #{window_width}x#{window_height} #{window_bigger}' | LC_ALL=C sort) &&
    [ "$geometry" = "$expected" ]; do
    i=$((i + 1))
    [ "$i" -lt 100 ] || { printf 'clients did not share an uncropped 80x24 window:\n%s\n' "$geometry" >&2; exit 1; }
    sleep 0.02
done
again=$(launch)
[ "$again" = --executive-chef ] || { printf 'relaunch opened another window:\n%s\n' "$again" >&2; exit 1; }
printf '%s\n' 'launch sizes Ghostty from Nodeterm; both clients fit; relaunch reuses Ghostty'
