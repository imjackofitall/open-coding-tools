#!/bin/sh
# Use Xcode's native build driver so the compiler keeps the runner's private TMPDIR.
cd play-pen/app || exit
out=$(DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift test --build-system native --disable-sandbox --filter theBellCountsPanesThatNeedYou 2>&1)
status=$?
printf '%s\n' "$out"
test "$status" -eq 0 && printf '%s\n' "$out" | grep -q 'Test theBellCountsPanesThatNeedYou() passed'
