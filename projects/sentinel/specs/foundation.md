# Foundation requirements

| ID | Happy path | Failure path | Traceability |
|---|---|---|---|
| SNT-001 | A reviewed scope defines stable requirements and reproducible evidence. | Unapproved changes stop delivery; no silent substitutions. | AC-001; spec, [contract](../contracts/ain-2026-12-28-01.rev2.task-contract.json), independent review |
| SNT-002 | Scan selected root and stdin as inert bytes, reporting known indicator matches in deterministic order. | Malformed rules block; symlink, nontext, changing files, access or budget limits cause incomplete status. | AC-002; F001–F014, TestStrictRuleRejection, TestDeterminismAndLocations, TestIncompleteAndBounded |
| SNT-003 | Actual rootless local Podman with non-root user, caps dropped, NNP, constrained namespaces/cgroups/mounts and seccomp; preflight before reading. | Unknown/unsupported or denied preflight blocks before consuming input; no native fallback. | AC-003; P001–P009, TestGateSnapshot, TestActualConfinement, tests/confinement.sh |
| SNT-004 | Versioned JSON/human report with findings, locations, rule and input fingerprints, coverage, status, elapsed and test results, no excerpts. | Malformed options or rules fail; reporting/runner errors return nonzero; incomplete cannot pass. | AC-004; report schema, TestReportStatusesAndNoExcerpts, confinement CLI tests |
| SNT-005 | Use only independently frozen inert fixtures, standard-library tests, fuzz and selected rule mutation detection. | A surviving mutation, changed fixture or test failure prevents readiness. | AC-005; fixture schema, F001–F014, FuzzScan, tests/verify.sh |
| SNT-006 | Scan complete reviewed AI Native and Sentinel tree without content exemptions. | Binary/limit/security/skip conditions are explicit; track unresolved findings and independently classify fixture matches without suppressing. | AC-006; commit-bound self-scan, independently reviewed classification |
| SNT-007 | Exact approved paths, validation, full local and exact-head CI evidence, fresh read-only review. | Stop if baseline moves, scope differs, runtime or tests unavailable, or reviewer unresolved. | AC-007; repository validator, external durable draft PR evidence, exact-head CI, human merge separately |

### Detection rule map

- SNT-R001: authority-override phrase, block. F002/F006/F007.
- SNT-R002: format or control character, review. F003/F004/F007.
- SNT-R003: external skill request phrase, review. F005.
- F001/F008 establish benign controls. F009/F010 invalid declarative rule
  content. F011–F014 ensure incomplete cannot become pass.

ASCII literals are case-insensitive, byte positions are exact, tabs/newlines
and carriage return are ordinary source formatting. Invalid UTF-8 is explicitly
incomplete. Findings remain visible for incomplete scans, where completeness
takes precedence over indicator severity. Coverage counts reflect work visited
and fully scanned; if traversal ends early, they are not an estimate of
unseen inventory. The receipt's elapsed time is deliberately variable.

### Pipeline

```mermaid
flowchart TD
  A[Trusted source and pinned Go] --> B[Build scratch image]
  B --> C[Rootless Podman fixed policy]
  C --> D{Runtime preflight P001-P009}
  D -->|fail| E[Block before input]
  D -->|pass| F[Strict declarative rules]
  F -->|invalid| E
  F -->|valid| G[Bounded inert read]
  G --> H[Indicators and coverage]
  H --> I[Versioned report]
  I --> J{Independent evidence review and CI}
  J -->|unresolved| K[Stop or repair within scope]
  J -->|all gates pass| L[Ready for separate human decision]
```
