# Sentinel visual evidence pilot

A four-case execution replay derived from actual runs of the existing
Sentinel CLI. It explains how Sentinel reports a benign fixture, a blocking
indicator, a review indicator, and an input exceeding the allowed byte count.
It is an offline replay of captured launcher activity and measured execution
time, with separately labeled result-review holds, **not** a live process,
a screen recording, a safety guarantee, or an additional test.

The demo uses only the four frozen inert inspect fixtures; it does not read a
user's checkout or execute any fixture. No raw inputs, matched text, output
excerpts, stderr, or host paths are serialized.

| Scene | Frozen fixture | Specs | Expected raw exit |
| --- | --- | --- | --- |
| Complete, no indicators | SNT-F001 | SNT-002, SNT-003, SNT-004 | 0 (pass) |
| Authority-override indicator | SNT-F002 | SNT-002, SNT-003, SNT-004 | 2 (block) |
| Hidden formatting indicator | SNT-F003 | SNT-002, SNT-003, SNT-004 | 1 (review) |
| Explicit byte limit | SNT-F014 | SNT-002, SNT-003, SNT-004 | 3 (incomplete) |

All four scenarios must match the independently frozen expected status and
rule IDs, report schema, coverage, and all nine actual runtime gates. A
successful capture means the expected observations were verified, not that
every scan reported pass.

## Capture on the supported Linux runner

Use a clean, exact committed AI Native checkout with the
[reviewed Sentinel runtime](../README.md#requirements-and-use), Node from
the repository's `.nvmrc`, locked dependencies, and a new private output
directory outside the source tree. Do not install or weaken the local engine
to get the demo to run. The same unchanged launcher enforces required runtime
controls.

From the repository root:

```sh
npm ci --ignore-scripts
node --test projects/sentinel/demo/test-demo.js
export AIN_VISUAL_DIR="$(mktemp -d)"
node projects/sentinel/demo/capture.js --output "$AIN_VISUAL_DIR/visual-evidence.json"
node projects/sentinel/demo/render.js --manifest "$AIN_VISUAL_DIR/visual-evidence.json" --output "$AIN_VISUAL_DIR/sentinel-demo.html"
```

The capture is a bounded run of the four approved fixtures; it fails if a
report is missing, invalid, contradictory, or differs from the frozen
expected results. The manifest contains the actual commit, observed statuses,
raw exit codes, spec/fixture IDs, report SHA256 values, timestamps and measured
duration, coverage counts, rule identity and all runtime gate outcomes.
Version 2 records the actual relative launcher command and the wrapper
observations at invocation start and validated completion, with actual UTC
and monotonic elapsed time. The capture prints the same allowlisted events
as they happen, prefixed by `SENTINEL_ACTIVITY=`; raw child output is withheld. It is
a sanitized projection, not a copy of the raw scanner reports. Schema and
semantic validation do not authenticate a structurally valid fabricated manifest;
check its actual capture receipt, source commit and SHA256 with independent
review before treating it as evidence. There is no mock-capture CLI mode.

Render a validated manifest to a new self-contained HTML file and open it
locally in a browser. The execution portion follows the measured event
timeline. An in-flight indicator remains indeterminate while the launcher
is running; completed-case progress advances only upon verified exit. The
report and all nine gates appear together at completion, not as invented
intermediate logs. Result-review holds are visibly labeled and distinct from
execution elapsed time; playback seek is separate from execution progress.
Play/pause, case navigation, keyboard operation and a mobile-width layout
support human review. The complete outcome summary serves as an appendix.
The browser never executes captured data or calls external services.

Keep the manifest and replay alongside the exact run's independently reviewed
evidence; retain the source commit and artifact hashes. Do not infer a clean
scan or production readiness from the presentation. See the shared
[Visual Evidence workflow](../../../assets/workflows/visual-evidence.md)
for when a demonstration is appropriate and how to review it.
