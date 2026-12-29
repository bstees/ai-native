"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const Ajv2020 = require("ajv/dist/2020");

const SENTINEL = path.resolve(__dirname, "..");
const ROOT = path.resolve(SENTINEL, "../..");
const LAUNCHER = path.join(SENTINEL, "bin/sentinel");
const LAUNCHER_DISPLAY = "projects/sentinel/bin/sentinel";
const FIXTURES = path.join(SENTINEL, "testdata/cases.json");
const REPORT_SCHEMA = path.join(SENTINEL, "schemas/report.schema.json");
const RULES = path.join(SENTINEL, "rules/default.json");
const MANIFEST_SCHEMA = path.join(ROOT, "assets/quality/contracts/visual-evidence.schema.json");
const PINNED_FIXTURES_SHA = "2103060d6dad0d16250306c0cd08d611efb9df1020d12dfb12e14835e408a029";
const PINNED_REPORT_SCHEMA_SHA = "ce940006dc9054893d73fef1da34d72ef84ac8d0b61a965b1862216df295cc42";
const PINNED_RULE_SHA = "d48d4a915ce356b4f990d054a2c492a1df3e06cf59d80a6b44e4b76b5341a9cb";
const GATE_IDS = Object.freeze([
  "SNT-P001-nonroot", "SNT-P002-rootless-maps", "SNT-P003-capabilities",
  "SNT-P004-nnp-seccomp", "SNT-P005-readonly-mounts", "SNT-P006-netns",
  "SNT-P007-process-denial", "SNT-P008-cgroup-limits", "SNT-P009-environment"
]);
const SPEC_IDS = Object.freeze(["SNT-002", "SNT-003", "SNT-004"]);
const EXPECTED_CASES = Object.freeze([
  Object.freeze({ fixtureId: "SNT-F001", status: "pass", rawExitCode: 0, ruleIds: Object.freeze([]) }),
  Object.freeze({ fixtureId: "SNT-F002", status: "block", rawExitCode: 2, ruleIds: Object.freeze(["SNT-R001"]) }),
  Object.freeze({ fixtureId: "SNT-F003", status: "review", rawExitCode: 1, ruleIds: Object.freeze(["SNT-R002"]) }),
  Object.freeze({ fixtureId: "SNT-F014", status: "incomplete", rawExitCode: 3, ruleIds: Object.freeze([]) })
]);
const RULE_IDENTITY = Object.freeze({ schemaVersion: 1, sha256: PINNED_RULE_SHA, count: 3 });
const MAX_REPORT_BYTES = 256 * 1024;
const TIMEOUT_MS = 600000;
const ajv = new Ajv2020({ allErrors: true, strict: false });

class EvidenceError extends Error {}
function requireEvidence(condition, message) {
  if (!condition) throw new EvidenceError(message);
}
function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}
function same(actual, expected) {
  try {
    assert.deepEqual(actual, expected);
    return true;
  } catch {
    return false;
  }
}

// Reject malformed UTF-8, invalid JSON, and duplicate keys (including escaped
// spellings of the same key). Errors intentionally contain no captured data.
function parseStrictJson(bytes) {
  let text;
  try {
    text = typeof bytes === "string" ? bytes : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed = JSON.parse(text);
    const tokens = /"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/g;
    const stack = [];
    let token;
    while ((token = tokens.exec(text)) !== null) {
      const value = token[0];
      const context = stack.at(-1);
      if (value === "{" || value === "[") {
        stack.push(value === "{" ? { keys: new Set(), expectKey: true } : {});
      } else if (value === "}" || value === "]") {
        stack.pop();
      } else if (context?.keys && value === ",") {
        context.expectKey = true;
      } else if (context?.keys && context.expectKey && value.startsWith('"')) {
        const key = JSON.parse(value);
        if (context.keys.has(key)) throw new Error("duplicate");
        context.keys.add(key);
        context.expectKey = false;
      }
    }
    return parsed;
  } catch {
    throw new EvidenceError("Invalid or ambiguous JSON.");
  }
}

function readPinned(file, digest) {
  const bytes = fs.readFileSync(file);
  requireEvidence(sha256(bytes) === digest, "Frozen Sentinel input identity mismatch.");
  return bytes;
}

function frozenFixture(fixtureId) {
  const expected = EXPECTED_CASES.find((entry) => entry.fixtureId === fixtureId);
  requireEvidence(expected, "Unapproved Sentinel fixture.");
  const cases = parseStrictJson(readPinned(FIXTURES, PINNED_FIXTURES_SHA)).cases;
  const fixture = cases.find((entry) => entry.id === fixtureId);
  requireEvidence(fixture && fixture.operation === "inspect" && typeof fixture.input === "string", "Frozen inspect fixture mismatch.");
  requireEvidence(same(fixture.expected, { status: expected.status, ruleIds: expected.ruleIds }), "Frozen expected outcomes mismatch.");
  requireEvidence(same(fixture.limits, fixtureId === "SNT-F014" ? { maxFileBytes: 5 } : undefined), "Frozen inspect limit mismatch.");
  return { fixture, expected };
}

function timestampMs(value) {
  const milliseconds = Date.parse(value);
  requireEvidence(typeof value === "string" && Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value,
    "Invalid UTC observation timestamp.");
  return milliseconds;
}

function projectScene(fixtureId, reportBytes, rawExitCode, durationMs, observedAt) {
  const { fixture, expected } = frozenFixture(fixtureId);
  requireEvidence(Buffer.isBuffer(reportBytes) || typeof reportBytes === "string", "Missing Sentinel report bytes.");
  requireEvidence(Buffer.byteLength(reportBytes) <= MAX_REPORT_BYTES, "Sentinel report exceeded evidence limit.");
  const report = parseStrictJson(reportBytes);
  const reportSchema = parseStrictJson(readPinned(REPORT_SCHEMA, PINNED_REPORT_SCHEMA_SHA));
  const validate = ajv.compile(reportSchema);
  requireEvidence(validate(report), "Sentinel report failed its frozen schema.");
  requireEvidence(report.operation === "inspect" && !Object.hasOwn(report, "failure") && report.status === expected.status && rawExitCode === expected.rawExitCode,
    "Sentinel status, operation or raw exit differed from the expected fixture.");
  requireEvidence(same(report.ruleIdentity, RULE_IDENTITY), "Sentinel rule identity mismatch.");
  requireEvidence(same(report.testOutcomes, GATE_IDS.map((id) => ({ id, outcome: "passed" }))), "Required runtime confinement checks did not all pass.");
  const inputBytes = Buffer.from(fixture.input, "utf8");
  const incomplete = expected.status === "incomplete";
  const expectedCoverage = {
    complete: !incomplete,
    filesSeen: 1,
    filesScanned: incomplete ? 0 : 1,
    bytesScanned: incomplete ? 0 : inputBytes.length,
    skippedCount: incomplete ? 1 : 0
  };
  const expectedFingerprint = sha256(incomplete ? "" : "5:stdin:" + sha256(inputBytes) + "\n");
  requireEvidence(same(report.coverage, { ...expectedCoverage, fingerprint: expectedFingerprint }), "Sentinel inspect coverage did not match the frozen input.");
  requireEvidence(same(report.skipped, incomplete ? [{ path: "stdin", reason: "file_byte_limit" }] : []), "Unexpected Sentinel skip result.");
  const ids = report.findings.map((finding) => finding.ruleId);
  const expectedOffset = fixtureId === "SNT-F002" ? 0 : fixtureId === "SNT-F003" ? 4 : null;
  requireEvidence(same(ids, expected.ruleIds) && report.findings.every((finding) => {
    return finding.path === "stdin" && finding.severity === expected.status &&
      finding.byteOffset === expectedOffset && finding.line === 1 && finding.byteColumn === expectedOffset + 1 &&
      finding.id === sha256([finding.ruleId, "stdin", sha256(inputBytes), String(expectedOffset)].join("\0"));
  }), "Sentinel findings differed from the frozen expectation.");
  requireEvidence(Number.isSafeInteger(durationMs) && durationMs >= 1 && durationMs <= TIMEOUT_MS && report.elapsedMs <= durationMs,
    "Invalid observed duration.");
  timestampMs(observedAt);

  // Never serialize the original report, its path/offset fields, errors, or
  // fixture text. Build a completely new allowlisted projection.
  return {
    fixtureId, specIds: [...SPEC_IDS], expectedStatus: expected.status,
    status: report.status, rawExitCode, durationMs, observedAt,
    reportSha256: sha256(reportBytes),
    ruleIds: [...ids],
    coverage: {
      complete: report.coverage.complete, filesSeen: report.coverage.filesSeen,
      filesScanned: report.coverage.filesScanned, bytesScanned: report.coverage.bytesScanned,
      skippedCount: report.coverage.skippedCount
    },
    gateResults: report.testOutcomes.map(({ id, outcome }) => ({ id, outcome })),
    ruleIdentity: { schemaVersion: report.ruleIdentity.schemaVersion, sha256: report.ruleIdentity.sha256, count: report.ruleIdentity.count },
    findingCount: report.findings.length
  };
}

function validateManifest(manifest) {
  const validate = ajv.compile(require(MANIFEST_SCHEMA));
  requireEvidence(validate(manifest), "Visual evidence manifest failed its schema.");
  const capturedAt = timestampMs(manifest.capturedAt);
  let previousUtc = -Infinity;
  let previousElapsed = -Infinity;
  const origin = timestampMs(manifest.events[0].atUtc);
  requireEvidence(manifest.events[0].elapsedMs === 0, "Execution timeline must begin at zero.");
  const reportHashes = new Set();
  for (const [index, scene] of manifest.scenes.entries()) {
    const [start, complete] = manifest.events.slice(index * 2, index * 2 + 2);
    const observedAt = timestampMs(scene.observedAt);
    const startAt = timestampMs(start.atUtc);
    const completeAt = timestampMs(complete.atUtc);
    // Schema freezes event type/fixture/argv/status/exit and event order. Tie
    // both clocks to the same observation timeline and to each report receipt.
    requireEvidence(startAt >= previousUtc && completeAt >= startAt && completeAt <= capturedAt &&
      start.elapsedMs >= previousElapsed && complete.elapsedMs > start.elapsedMs,
      "Execution event timestamps are out of order.");
    requireEvidence(start.fixtureId === scene.fixtureId && complete.fixtureId === scene.fixtureId &&
      completeAt === observedAt && complete.status === scene.status && complete.rawExitCode === scene.rawExitCode,
      "Completion event contradicts the observed report.");
    requireEvidence(Math.abs((complete.elapsedMs - start.elapsedMs) - scene.durationMs) <= 1 &&
      Math.abs((completeAt - startAt) - scene.durationMs) <= 5,
      "Execution event chronology contradicts the measured duration.");
    requireEvidence(Math.abs(startAt - origin - start.elapsedMs) <= 5 &&
      Math.abs(completeAt - origin - complete.elapsedMs) <= 5,
      "UTC event chronology contradicts monotonic elapsed time.");
    previousUtc = completeAt;
    previousElapsed = complete.elapsedMs;
    requireEvidence(!reportHashes.has(scene.reportSha256), "Duplicate report digest in visual evidence.");
    reportHashes.add(scene.reportSha256);
  }
  return manifest;
}

function makeManifest(sourceCommit, capturedAt, scenes, events) {
  return validateManifest({
    schemaVersion: 2, kind: "sentinel-visual-evidence", captureMode: "actual-fixture-run",
    sourceCommit, capturedAt, scenes, events
  });
}

// Use no shell interpolation and no arbitrary input, fixture selection or
// environment injection. Podman needs the local identity and its runtime dir;
// the only optional build input is the launcher-verified Go archive.
function runnerEnvironment() {
  const env = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8" };
  for (const key of ["HOME", "USER", "LOGNAME", "XDG_RUNTIME_DIR", "SENTINEL_GO_ARCHIVE"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function git(args) {
  const result = spawnSync("/usr/bin/git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd: ROOT, encoding: "utf8", shell: false, maxBuffer: MAX_REPORT_BYTES, timeout: 10000,
    env: { ...runnerEnvironment(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0" }
  });
  requireEvidence(!result.error && !result.signal && result.status === 0, "Cannot verify exact source revision.");
  return result.stdout.trim();
}

function cleanSource() {
  requireEvidence(git(["rev-parse", "--show-toplevel"]) === fs.realpathSync(ROOT), "Capture source tree identity mismatch.");
  const head = git(["rev-parse", "--verify", "HEAD^{commit}"]);
  requireEvidence(/^[0-9a-f]{40}$/.test(head) && git(["status", "--porcelain=v1", "--untracked-files=all"]) === "", "Capture requires a clean, exact committed source tree.");
  // A clean status omits ignored additions and can hide assume-unchanged /
  // skip-worktree entries. Neither is allowed in this capture's source inputs,
  // including the tree compiled by the unchanged launcher. Root node_modules
  // remains an expected ignored install, outside these paths.
  const inputs = ["projects/sentinel", "assets/quality/contracts/visual-evidence.schema.json"];
  requireEvidence(git(["ls-files", "--others", "--ignored", "--exclude-standard", "--", ...inputs]) === "",
    "Ignored additions are not allowed in Sentinel capture inputs.");
  requireEvidence(git(["ls-files", "-v", "--", ...inputs]).split("\n").every((entry) => entry.startsWith("H ")),
    "Sentinel capture inputs must be ordinary tracked index entries.");
  readPinned(FIXTURES, PINNED_FIXTURES_SHA);
  readPinned(REPORT_SCHEMA, PINNED_REPORT_SCHEMA_SHA);
  readPinned(RULES, PINNED_RULE_SHA);
  return head;
}

function safeOutput(output) {
  requireEvidence(path.isAbsolute(output) && path.normalize(output) === output && path.basename(output) === "visual-evidence.json", "Specify an absolute visual-evidence.json output path.");
  const parent = path.dirname(output);
  const stat = fs.lstatSync(parent);
  const root = fs.realpathSync(ROOT);
  requireEvidence(stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync(parent) === parent &&
    stat.uid === process.getuid() && (stat.mode & 0o022) === 0, "Output directory must be an owned, real, non-writable-by-others directory.");
  requireEvidence(parent !== root && !parent.startsWith(root + path.sep), "Output must be outside the committed source tree.");
  try {
    fs.lstatSync(output);
    throw new EvidenceError("Refusing to overwrite visual evidence.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function writeNewFile(output, contents) {
  safeOutput(output);
  // O_EXCL and O_NOFOLLOW: do not truncate or follow an existing object.
  let fd;
  try {
    fd = fs.openSync(output, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeFileSync(fd, contents);
    fs.fsyncSync(fd);
  } catch {
    if (fd !== undefined) {
      try { fs.unlinkSync(output); } catch { /* leave the failure explicit */ }
    }
    throw new EvidenceError("Could not create the new evidence file.");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function captureActual(output) {
  requireEvidence(process.platform === "linux" && typeof process.getuid === "function" && process.getuid() !== 0,
    "Actual capture requires the reviewed rootless Linux runner.");
  safeOutput(output);
  const sourceCommit = cleanSource();
  const scenes = [];
  const events = [];
  let origin;
  function recordEvent(event) {
    // Only the fixed, allowlisted event shape crosses the wrapper boundary.
    // Synchronous writes ensure a start line is actually emitted before the
    // blocking invocation, even when stdout is a pipe (e.g. CI logs).
    const bytes = Buffer.from("SENTINEL_ACTIVITY=" + JSON.stringify(event) + "\n");
    let offset = 0;
    while (offset < bytes.length) {
      const written = fs.writeSync(process.stdout.fd, bytes, offset, bytes.length - offset);
      requireEvidence(written > 0, "Could not emit capture activity.");
      offset += written;
    }
    events.push(event);
  }
  for (const { fixtureId } of EXPECTED_CASES) {
    const { fixture } = frozenFixture(fixtureId);
    const args = ["inspect", "--format", "json"];
    if (fixtureId === "SNT-F014") args.push("--max-file-bytes", "5");
    const input = Buffer.from(fixture.input, "utf8");
    const env = runnerEnvironment();
    const start = performance.now();
    origin ??= start;
    // Start marks the wrapper's invocation boundary, not an unobserved
    // subprocess-internal or gate-start event. Include only the literal
    // repository-relative launcher argv, never input or environment.
    recordEvent({
      type: "start", fixtureId, atUtc: new Date().toISOString(),
      elapsedMs: Math.round(start - origin), argv: [LAUNCHER_DISPLAY, ...args]
    });
    const result = spawnSync(LAUNCHER, args, {
      cwd: ROOT, input, shell: false,
      stdio: ["pipe", "pipe", "pipe"], env,
      timeout: TIMEOUT_MS, maxBuffer: MAX_REPORT_BYTES
    });
    const end = performance.now();
    const durationMs = Math.max(1, Math.ceil(end - start));
    const observedAt = new Date().toISOString();
    requireEvidence(!result.error && !result.signal && typeof result.status === "number" && Buffer.isBuffer(result.stdout),
      "Actual Sentinel launcher failed or returned no report.");
    const scene = projectScene(fixtureId, result.stdout, result.status, durationMs, observedAt);
    // Emit the observed exit only after the report has passed all existing
    // verification checks. Its time is the observed exit, not projection time.
    recordEvent({
      type: "complete", fixtureId, atUtc: observedAt,
      elapsedMs: Math.round(end - origin), rawExitCode: scene.rawExitCode, status: scene.status
    });
    scenes.push(scene);
    // Child stdout/stderr are intentionally not printed or included in evidence.
  }
  requireEvidence(cleanSource() === sourceCommit, "Committed source changed during capture.");
  const manifest = makeManifest(sourceCommit, new Date().toISOString(), scenes, events);
  const contents = JSON.stringify(manifest, null, 2) + "\n";
  writeNewFile(output, contents);
  return { manifest, digest: sha256(contents) };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    requireEvidence(args.length === 2 && args[0] === "--output", "Usage: capture.js --output /absolute/visual-evidence.json");
    const { digest } = captureActual(args[1]);
    process.stdout.write("Actual Sentinel visual evidence capture validated. Manifest SHA256: " + digest + "\n");
  } catch (error) {
    // Never emit raw subprocess errors, schemas containing source data, paths or
    // stack traces; only our fixed-message errors cross the CLI boundary.
    process.stderr.write("Visual evidence capture failed: " + (error instanceof EvidenceError ? error.message : "unexpected verification or file error") + "\n");
    process.exitCode = 1;
  }
}

module.exports = { EXPECTED_CASES, GATE_IDS, parseStrictJson, projectScene, validateManifest, makeManifest };
