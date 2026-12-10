#!/bin/sh
# Builds Play Pen. GhosttyKit comes from Ghostty's own source at a pinned tag, built with its pinned Zig, once.
#   GHOSTTY_SRC  Ghostty checkout (default ~/src/ghostty, cloned at $GHOSTTY_TAG if missing)
#   ZIG          Zig 0.17.0 (default ~/sdk/zig-aarch64-macos-0.17.0/zig)
set -eu
cd "$(dirname "$0")"
GHOSTTY_TAG=v1.4.0
GHOSTTY_SRC=${GHOSTTY_SRC:-$HOME/src/ghostty}
ZIG=${ZIG:-$HOME/sdk/zig-aarch64-macos-0.17.0/zig}

if [ ! -d GhosttyKit.xcframework ]; then
	if [ ! -d "$GHOSTTY_SRC/macos/GhosttyKit.xcframework" ]; then
		[ -d "$GHOSTTY_SRC" ] || git clone --depth 1 --branch "$GHOSTTY_TAG" https://github.com/ghostty-org/ghostty.git "$GHOSTTY_SRC"
		(cd "$GHOSTTY_SRC" && "$ZIG" build -Demit-macos-app=false -Doptimize=ReleaseFast)
	fi
	ln -s "$GHOSTTY_SRC/macos/GhosttyKit.xcframework" GhosttyKit.xcframework
fi

swift build -c release

# An app bundle, so Play Pen launches from Finder or `open` with the system's clean environment.
APP=".build/Play Pen.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp .build/release/PlayPen "$APP/Contents/MacOS/PlayPen"
cp -R .build/release/PlayPen_PlayPen.bundle "$APP/Contents/Resources/"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Play Pen</string>
<key>CFBundleIdentifier</key><string>dev.opencodingtools.playpen</string>
<key>CFBundleExecutable</key><string>PlayPen</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>LSMinimumSystemVersion</key><string>26.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
# Signed with the Mac's Apple Development identity when it has one, so macOS keeps Keychain and privacy answers for
# Play Pen across rebuilds; ad hoc otherwise.
codesign --force --sign "${PLAY_PEN_SIGN_IDENTITY:-Apple Development}" "$APP" >/dev/null 2>&1 || codesign --force --sign - "$APP" >/dev/null
echo "$APP"
