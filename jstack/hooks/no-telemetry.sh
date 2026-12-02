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
# Adding telemetry is the chef's call.
#
# Requirement: GATE-4 No new telemetry dependency gets into a manifest
# An install command or manifest edit that adds a package telemetry-packages.txt
# lists MUST be refused. Bumping or removing one the manifest has goes through.
# Scenario: WHEN an agent runs `npm i @sentry/node` THEN the gate refuses it.
# Relied on: GATE-4 no-telemetry.test.sh
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
