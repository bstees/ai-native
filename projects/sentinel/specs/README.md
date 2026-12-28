# Sentinel specification convention

A requirement has a stable ID `SNT-###`, actor, expected success path, explicit
failure path and test/evidence linkage. Keep approved IDs stable when
implementation changes. New or superseded requirements receive independent
review before authorizing a revised contract. Rule IDs `SNT-R###`, fixtures
`SNT-F###`, and preflight checks `SNT-P###` are distinct namespaces.

Authors provide concrete test inputs and expected outcomes in a frozen
declarative fixture, never executable target material. The implementation
actor may not redefine the fixture or acceptance criteria after seeing the
solution. Tests and evidence must identify the exact contract revision,
source commit, commands, results and limitations. A fresh read-only reviewer
classifies self-scan findings and unresolved risks; they do not patch their
own findings. A missing runtime or failed verification is not a pass.

The [approved contract](../contracts/ain-2026-12-28-01.rev2.task-contract.json)
is authoritative. [Foundation](foundation.md) maps the spec to its seven
frozen criteria. New projects can adopt the same convention without linking
Sentinel implementation or affecting existing CI.
