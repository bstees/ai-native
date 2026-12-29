# Sentinel Foundation v0.1

A bounded, deterministic security **indicator scanner** for repository files,
code comments, agent and skill definitions, and stdin prompt data. Sentinel
does not understand intent, install skills, invoke an AI model or execute
anything it scans. A pass means only that this scan was complete under configured
limits and no configured indicator matched. It does **not** establish safety.

**See Sentinel in action:** [Visual evidence pilot](demo/README.md), a reproducible
fixture-run capture and accessible replay of actual CLI activity, elapsed
time, case progress, and the verified outcomes.

## Requirements and use

Use an isolated **Linux amd64 or arm64** machine with locally installed,
provenance-verified rootless Podman **4.9.3**, delegated cgroup v2, subuid/subgid
mappings, Bash, curl, tar and sha256sum. This version is pinned for the reviewed
Ubuntu 24.04 scratch-image verification path; it is not a recommendation to
downgrade or run this older release for arbitrary containers. Newer Podman
versions require review and repeated confinement testing. Never install a
remote-only client in place of a local engine or disable security controls to
get a scan running. Native macOS execution is intentionally unsupported.

From the repo root, invoke:

```sh
projects/sentinel/bin/sentinel scan . --format json
printf 'A benign prompt.' | projects/sentinel/bin/sentinel inspect --format human
```

The launcher checks the local engine and rootless cgroups, builds with a
checksum-verified Go **1.27.5** archive from go.dev (or an existing exact archive
via `SENTINEL_GO_ARCHIVE`), uses no Go modules beyond the standard library, and
builds an isolated `scratch` image without a pull or build network. Each
invocation runs actual synthetic confinement probes in a separate scratch
image before mounting the chosen content, then uses a fresh private build directory and a locally built image
identifier; no global Go install, host socket, arbitrary image, checkpoint
restore, or external skill. Archive downloads use HTTPS outside the container.
The build does not contact the scanned target or run its build scripts.

The only content mount is the explicitly chosen directory, read-only,
non-executable, nodev and nosuid. For stdin, an empty disposable target is mounted.
The launcher rejects broad host directories and obvious ambiguous/symlink roots.
Choose a deliberately scoped project; do not scan a home directory or a
checkout that could change while the scan is running. Rootless Podman uses
`--userns=nomap`, excluding the caller's host identity from the container
namespace; the fixed non-root UID/GID 65532 must map to subordinate IDs.
Private files the scanner cannot read are reported as incomplete. Sentinel
never changes permissions on a user-selected target. The container runs with
no network, capabilities, writable root/temp mounts, or arbitrary host environment.
Actual runtime state must pass the mandatory preflight before rules or input
are read. The build/host runner is itself a trust boundary.

## Outputs, limits, and status

The JSON format (`schemas/report.schema.json`) includes rule-set SHA256 and
version, stable finding SHA256 IDs, escaped relative paths and byte offsets,
1-based line/byte-column, coverage counts, aggregate fingerprint (only fully
read UTF-8 files), skip reasons, runtime preflight outcomes and elapsed ms.
No excerpts, matched text, absolute host paths, or secret values are emitted.
Relative names and hashes may themselves be sensitive, so keep reports private
until independently reviewed. Elapsed time alone is not deterministic.
Test outcomes mean runtime preflight checks, not unit/fuzz/review certification.

| Status | Exit | Meaning |
|---|---:|---|
| pass | 0 | complete under limits; no indicators |
| review | 1 | complete; at least one review indicator |
| block | 2 | complete; block indicator, or mandatory validation/preflight rejected |
| incomplete | 3 | coverage unknown, truncated, skipped, or runner failed |

If any coverage is incomplete, preserve discovered findings but do not pass
even if the other files were benign. A launcher failure before output is an
incomplete/blocked operation, not a scan result. Limits cannot exceed 2 MiB per
file, 20,000 visited non-directory entries, 128 MiB of input reads, 50,000
directory entries, depth 64, 5,000 findings and 1,000 detailed skip records.
Use `--max-file-bytes`, `--max-files`, `--max-total-bytes` to lower those
bounds. Binary/invalid UTF-8, symlink, nonregular, inaccessible, oversize and
changing inputs are reported as incomplete. No test, skill, agent or hidden
directory is exempt. The scanner detects ASCII case-insensitive phrase
indicators and Unicode format/control characters, not arbitrary semantic
threats, encoded/transformed content or source-code behavior.

Rules are reviewed declarative JSON packaged into the image; schema and
strict parser reject unknown fields, duplicate keys/IDs, invalid severity,
oversized rules, malformed JSON, executable fields, invalid literals and
trailing data. No arbitrary external rules are loaded by the CLI. Review and
rebuild changes from trusted project source, not from scan target.

## Evidence and verification

Native checks (using the pinned Go toolchain and installed repository Node
dependencies):

```sh
(cd projects/sentinel && GOTOOLCHAIN=local CGO_ENABLED=0 go test ./...)
bash projects/sentinel/tests/verify.sh
bash projects/sentinel/tests/confinement.sh
```

`verify.sh` includes frozen fixtures, mutation checks and 30-second fuzzing.
A native Darwin test can cover scan/report only; cross-compile is not Linux
runtime verification. `confinement.sh` compiles a benign test-only probe from
trusted source, tests actual denied writes/socket/process creation using the
same Podman launch flags, then tests direct insecure invocation refusal and
CLI pass/block/incomplete status. Any unexpected capability or missing runner
is a hard failure, never a reason to relax the scope.

Run the self-scan through the launcher at the exact reviewed commit:
`projects/sentinel/bin/sentinel scan . --format json`. Keep the output as
commit-bound private evidence. Expected fixture and detection-source
self-matches are not suppressed. Review every finding and skip, distinguishing
documented inert examples from unresolved candidates. An incomplete or
nonzero result must be interpreted, not treated as independence or safety
proof. No unverified scanner is deployed or merged. See the [spec convention](specs/README.md),
[foundation requirements](specs/foundation.md), [threat model](architecture/threat-model.md)
and [deferred roadmap](ROADMAP.md).

For the pinned revision 2 base, the clean tracked-tree archive contains three
symlinks: `.claude/skills/model-selector`, `.github/copilot-instructions.md` and
`CLAUDE.md`. They must remain explicit incomplete-coverage skips. Their
canonical tracked targets (`.agents/skills/model-selector/` and `agents.md`)
can be scanned separately as ordinary paths in the same archive, not by
following the links. Verify the actual inventory again at the final commit;
do not infer safety from those known skips or exclude other tracked content.
