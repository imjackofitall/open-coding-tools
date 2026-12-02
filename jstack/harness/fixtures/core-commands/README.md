# Core command replay

From the repo root, with Bun 1.4.5 and the accepted `bun run install:frozen` workspace:

```sh
bun --no-install --no-env-file jstack/harness/fixtures/core-commands/replay.ts
```

`kitchen.json` fixes the input files, arguments and stdin. The replay runs real commands and the Results `GET` handler from two clean kitchens, with reversed file creation order and different ambient settings. Only Bun and git are on the command `PATH`; the fixture Bend executable uses `/bin/sh`. The checked-in capture compares exit status, parsed JSON or text stdout, stderr, and file changes with modes. Checkout paths, clock values and the clock-derived screenshot name are normalised; image and mascot bytes are compared by SHA-256. Git metadata and installed dependencies are not output files.

Add `--capture` to print a new capture for review. It does not update the expected file. For a different implementation, use the same input and compare the same outcomes rather than taking a new capture as a pass.

`invariants-calls.json` lists the six automated production calls from the Invariants pilot. It records the observed command and the cutover for the final integration. The feature tests in `jstack/invariants/` and the sync test in `jstack/cli/` already use Bun; this slice does not change the shared dispatcher or production callers outside its scope.
