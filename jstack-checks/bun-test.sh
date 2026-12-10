#!/bin/sh
# Passes only when exactly COUNT Bun tests in FILE whose names match PATTERN ran and passed, and none failed.
# A missing file or test fails. Usage: bun-test.sh FILE PATTERN COUNT
out=$(bun --no-install --no-env-file test --timeout 0 "$1" -t "$2" 2>&1)
status=$?
printf '%s\n' "$out"
test $status -eq 0 &&
  printf '%s\n' "$out" | grep -Eq "^ *$3 pass\$" &&
  printf '%s\n' "$out" | grep -Eq '^ *0 fail$'
