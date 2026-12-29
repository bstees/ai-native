# Visual Evidence

Visual demonstrations help people understand what the engineering system does,
why a requirement matters, and what was actually verified. They complement,
rather than replace, the [task contract](task-contract.md) and
[independent verification](independent-verification.md).

## Choose the artifact at planning time

| Kind | Purpose | Source of truth |
| --- | --- | --- |
| Verification recording | Show an observable action and its expected and observed outcome. | Actual spec-driven browser, terminal, or integration test run. |
| Evidence replay | Present a captured run with captions, pacing, diagrams, or visual summaries. | An immutable receipt and its validated, allowlisted projection. |
| Tutorial | Explain how to use a feature, including meaningful alternatives and failure cases. | Approved examples; distinguish actual actions from illustrations. |

**Choose the interface that matches the feature.** For a CLI with no
user-facing GUI, record its actual invocation, allowlisted terminal activity
or structured events, elapsed time and observed exit. Make progress a
function of observed events: use an indeterminate running indicator when
there is no measured intermediate progress, and count completed invocations
only at actual completion. Do not invent terminal output or reveal buffered
checks at guessed times. Playback position and execution progress are
different quantities. For a GUI feature, record the actual user-facing
interface and interactions in an isolated test session, rather than
substituting a terminal or simulated screens. Both formats must bind actions,
expected and observed outcomes, and evidence to the frozen requirements.

A screenshot alone is not proof of behavior. A recording alone does not
establish test coverage, performance, security, or causality. A replay must
say that it is paced or edited, and preserve the original observed result.
Do not replay a synthetic illustration as if it were a recorded test.

Use visual evidence for new user-facing behavior, consequential workflows,
complex CLI behavior, or whenever a human would materially benefit from
seeing the result. Use a short textual receipt or tests alone for changes
without a meaningful visual outcome. If the visual artifact is required for
acceptance, freeze it in the task contract rather than adding a new gate
after implementation.

## Capture and review workflow

1. Select stable spec and acceptance IDs. Write the expected action, input,
   preconditions, outcome, and meaningful negative case before implementation.
2. Choose an isolated, trusted capture environment and approved fixtures.
   Record the exact source commit, test/run identity, expected outcome, raw
   outcome, independently validated result, timestamps, duration, and
   relevant artifact or report hashes. Preserve failed or incomplete outputs;
   never turn unexpected behavior into a successful demonstration.
3. Run the same entry point and fixtures used for the feature. Retain the
   authoritative machine-readable receipts for independent verification.
   A browser tool may capture a test's screenshots or video; a CLI tool may
   capture terminal events or structured outputs. Do not stage a fabricated
   result to tell a better story.
4. Create a projection for viewers. Use only explicitly approved fields,
   redact before artifact creation rather than relying on editing afterward,
   and prefer completely synthetic inputs over recording a personal desktop.
   No credentials, hidden instructions, private content, client data,
   absolute paths, or unchecked outputs. Never interpret output as commands
   or executable markup. Show the source identity, spec IDs, actual
   statuses, and limitations in the visual artifact itself.
5. Review the artifact and underlying receipts independently. Check alignment
   between observed behavior and captions, legibility, alternative/failure
   states, accessibility, actual playback, and privacy. Review source
   identity and artifact hashes. Fail or label evidence insufficient if
   any required recording or validation is missing.
6. Deliver a short human-facing preview alongside the evidence bundle.
   Keep original outputs according to their classification and retention
   requirements. Use durable commit/run links and hashes; CI artifact
   retention is not durable publication. Do not commit large videos or
   publish an artifact merely because a test succeeded.

## The manifest

Use the [visual evidence schema](../quality/contracts/visual-evidence.schema.json)
for the first Sentinel replay. It captures the exact source commit and four
sanitized, actual fixture-run scenes, their report digests, raw exit statuses,
spec/fixture IDs and runtime outcomes. Version 2 adds the real ordered
wrapper invocation-start and validated completion events, with relative
launcher argv, UTC timestamps and measured monotonic time. Results arrive
together at completion; there are no per-gate timestamps.

A schema validates structure and consistency, not the authenticity of a
structurally valid fabricated record. Independently attest the manifest hash
against the actual exact-source run before treating a replay as evidence.

This pilot's schema is deliberately strict and scoped to Sentinel. A later
version may define reusable browser recordings, images, and other project
types with their own validated evidence. Do not overload the pilot schema
with arbitrary media fields or replace the underlying task-evidence bundle.

## Studio direction

The [Sentinel demo](../../projects/sentinel/demo/README.md) is the first
consumer of a structured manifest and offline CLI execution replay. It shows
observed activity and case-level progress before showing the result appendix. Once several
real artifacts exist, the existing React/D3 Studio can provide a capability
gallery and searchable spec-to-evidence view: feature, preview, source
revision, coverage, outcome, limitations, and independent review. The gallery
should link to authoritative receipts rather than claiming verification
from the presentation alone. A dashboard and cross-repo media retention are
separate, future tasks.
