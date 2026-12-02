# Offline dashboard measurements in Go

Build with Go 1.27.4, then replay a saved capture without the display or a reader:

```sh
bash jstack/dashboard/baseline/go/build.sh /tmp/dashboard-measure
/tmp/dashboard-measure --replay observations.json --out baseline.json --timings
/tmp/dashboard-measure first-look first-look-capture.json
/tmp/dashboard-measure cold-read cold-read-capture.json
```

`--replay` takes the observation file from the Bun collector's `--capture`. It writes the baseline JSON and exits 1 on changed Git status, as the collector does. `--timings` prints `reportMs` to stderr. That covers the saved sampling calculations and report encoding, not server startup or live sample collection. The two `gzipBytes` fields report the size from Go's standard gzip writer, not Bun's compressor. Uncompressed byte counts and the rest of the report are unchanged for the checked capture.

Scoring captures contain `truth` and an ordered, non-empty `readers` array of saved reply strings. First-look also takes `marker` (a saved reply string or null) and returns the page's `runs`, `median` and `pass`. Cold-read returns `runs` and `median`, with `screenshot` if supplied in the capture. Unreadable replies score zero. A report with a low score is still a successful replay; an invalid first-look marker exits 2. A malformed cold-read capture exits 1.

The Go binary does not start Next, open a browser or call a model. The live collector and scoring callers have not been switched. Run `bash jstack/harness/fixtures/go-dashboard-measure/verify.sh` with the exact Go binary in `GO`, Bun 1.4.5 on `PATH` (or in `BUN`), and the frozen dashboard dependencies already installed for the Bun reference.
