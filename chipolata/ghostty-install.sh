#!/bin/sh
# Installs Ghostty, pinned and checked, where Chiperus runs (chipolata/chiperus-ghostty.sh). A matching install is left
# as it is.
set -eu
version=1.4.0
sha256=3a02075dbd24318d778426af41dee5507d53ecc4578ede96912ec9ce6d18d3e8
app=/Applications/Ghostty.app

have=$(defaults read "$app/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null || true)
if [ "$have" = "$version" ]; then
	echo "Ghostty $version is installed."
	exit 0
fi

dir=$(mktemp -d)
trap 'hdiutil detach -quiet "$dir/mnt" 2>/dev/null || true; rm -rf "$dir"' EXIT
curl -fsSL -o "$dir/Ghostty.dmg" "https://release.files.ghostty.org/$version/Ghostty.dmg"
echo "$sha256  $dir/Ghostty.dmg" | shasum -a 256 -c - >/dev/null
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$dir/mnt" "$dir/Ghostty.dmg"
codesign --verify --deep --strict "$dir/mnt/Ghostty.app"
[ -z "$have" ] || rm -rf "$app"
ditto "$dir/mnt/Ghostty.app" "$app"
echo "Installed Ghostty $version."
