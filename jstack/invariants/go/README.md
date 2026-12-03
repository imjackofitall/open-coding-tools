# Invariants Go pilot

```sh
GO=/path/to/go1.27.4/bin/go bash jstack/invariants/go/build.sh /tmp/invariants
/tmp/invariants --root . --check
GO=/path/to/go1.27.4/bin/go BUN=/path/to/bun bash jstack/harness/go/verify-invariants.sh
```

The build takes one explicit output path and uses the host target. It needs Go 1.27.4 and the standard library only. In a cook station, it finds the pinned Go under `COOK_ORCH` when `GO` is unset. The verifier uses Bun 1.4.5 for the reference only, and builds from two copies of the sources with empty caches and different environments before comparing the binaries byte for byte.

The binary needs Git only for `--commits`. Use `--root` for a staged or fixture tree. Without it, a binary installed under `jstack/invariants/` or `kitchen/invariants/` uses that checkout, including when called from elsewhere. A binary built elsewhere finds the checkout from its working directory. The live Bun entry point, callers and command text in fix suggestions stay in place for this pilot.

Source checks use Go's standard-library regular expressions. The shipped checks use the shared syntax. JavaScript-specific features such as lookaround and backreferences are rejected rather than ignored. Check custom baseline patterns against the pilot before switching callers.

The replay compares exit status, output, and changed paths and file hashes. For JSON it compares the entire parsed envelope, replacing only source timestamps and absolute fixture roots. Timing is a separate pass: 20 measured launches per binary and input, after two warm-ups, alternating launch order and discarding output for both. `--help` measures launch without walking a tree; `--check` includes the work on the same passing fixture.
