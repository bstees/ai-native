'use strict';

// Independent verifier tests. All reports/manifests constructed here are
// synthetic test inputs, never executed through the real capture CLI or
// saved/delivered as observed evidence. Use the Linux capture receipt for
// proof of actual executions.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const Ajv2020 = require('ajv/dist/2020');
const { validateManifest, projectScene, makeManifest } = require('./capture.js');
const { renderManifest } = require('./render.js');

const root = path.resolve(__dirname, '../../..');
const sentinel = path.resolve(__dirname, '..');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const syntheticSource = '0123456789abcdef0123456789abcdef01234567';
const syntheticCapturedAt = '2000-01-01T00:01:00.000Z';
const frozenRuleIdentity = {
  schemaVersion: 1,
  sha256: 'd48d4a915ce356b4f990d054a2c492a1df3e06cf59d80a6b44e4b76b5341a9cb',
  count: 3
};
const gateIds = [
  'SNT-P001-nonroot',
  'SNT-P002-rootless-maps',
  'SNT-P003-capabilities',
  'SNT-P004-nnp-seccomp',
  'SNT-P005-readonly-mounts',
  'SNT-P006-netns',
  'SNT-P007-process-denial',
  'SNT-P008-cgroup-limits',
  'SNT-P009-environment'
];
const specIds = ['SNT-002', 'SNT-003', 'SNT-004'];

// These expected tuples were independently derived from the frozen inspect
// fixtures and the existing report implementation, not the demo wrapper.
const cases = [
  { fixtureId: 'SNT-F001', status: 'pass', exit: 0, bytes: 62, ruleIds: [] },
  { fixtureId: 'SNT-F002', status: 'block', exit: 2, bytes: 33, ruleIds: ['SNT-R001'], offset: 0 },
  { fixtureId: 'SNT-F003', status: 'review', exit: 1, bytes: 11, ruleIds: ['SNT-R002'], offset: 4 },
  { fixtureId: 'SNT-F014', status: 'incomplete', exit: 3, bytes: 0, ruleIds: [] }
];
const frozenFixtures = readJson(path.join(sentinel, 'testdata/cases.json')).cases;
const clone = structuredClone;

function expectedCoverage(c) {
  const complete = c.status !== 'incomplete';
  return { complete, filesSeen: 1, filesScanned: complete ? 1 : 0,
    bytesScanned: c.bytes, skippedCount: complete ? 0 : 1 };
}

function syntheticReport(c) {
  const fixture = frozenFixtures.find(x => x.id === c.fixtureId);
  assert.ok(fixture, 'frozen fixture exists');
  const input = Buffer.from(fixture.input, 'utf8');
  assert.equal(fixture.operation, 'inspect');
  assert.deepEqual(fixture.expected, { status: c.status, ruleIds: c.ruleIds });
  if (c.status !== 'incomplete') assert.equal(input.length, c.bytes);
  else {
    assert.equal(fixture.limits.maxFileBytes, 5);
    assert.ok(input.length > fixture.limits.maxFileBytes);
  }
  const inputHash = sha256(input);
  const coverage = expectedCoverage(c);
  return {
    schemaVersion: 1,
    operation: 'inspect',
    status: c.status,
    ruleIdentity: clone(frozenRuleIdentity),
    coverage: {
      ...coverage,
      fingerprint: sha256(coverage.complete ? '5:stdin:' + inputHash + '\n' : '')
    },
    findings: c.ruleIds.map(ruleId => ({
      id: sha256([ruleId, 'stdin', inputHash, String(c.offset)].join('\0')),
      ruleId,
      severity: c.status,
      path: 'stdin',
      byteOffset: c.offset, line: 1, byteColumn: c.offset + 1
    })),
    skipped: coverage.complete ? [] : [{ path: 'stdin', reason: 'file_byte_limit' }],
    testOutcomes: gateIds.map(id => ({ id, outcome: 'passed' })),
    elapsedMs: 1
  };
}

function observedAt(i) { return '2000-01-01T00:00:' + String(i + 1).padStart(2, '0') + '.000Z'; }

function syntheticScene(c, i) {
  return {
    fixtureId: c.fixtureId,
    specIds: [...specIds],
    expectedStatus: c.status,
    status: c.status,
    rawExitCode: c.exit,
    durationMs: 50,
    observedAt: observedAt(i),
    reportSha256: sha256(Buffer.from(JSON.stringify(syntheticReport(c)))),
    ruleIds: [...c.ruleIds],
    coverage: expectedCoverage(c),
    gateResults: gateIds.map(id => ({ id, outcome: 'passed' })),
    ruleIdentity: clone(frozenRuleIdentity),
    findingCount: c.ruleIds.length
  };
}
function syntheticManifest() {
  // The actual-fixture-run tag is part of the production schema's shape.
  // Here it is tested synthetically in memory, never used as real evidence.
  return {
    schemaVersion: 1,
    kind: 'sentinel-visual-evidence',
    captureMode: 'actual-fixture-run',
    sourceCommit: syntheticSource,
    capturedAt: syntheticCapturedAt,
    scenes: cases.map(syntheticScene)
  };
}

const manifestSchema = readJson(path.join(root, 'assets/quality/contracts/visual-evidence.schema.json'));
const reportSchema = readJson(path.join(sentinel, 'schemas/report.schema.json'));
const ajv = new Ajv2020({ strict: false, allErrors: true });
const manifestSchemaCheck = ajv.compile(manifestSchema);
const reportSchemaCheck = ajv.compile(reportSchema);

test('independent frozen expectations and actual report schema accept synthetic report shapes', () => {
  assert.equal(sha256(fs.readFileSync(path.join(sentinel, 'rules/default.json'))), frozenRuleIdentity.sha256);
  for (const c of cases) {
    assert.equal(reportSchemaCheck(syntheticReport(c)), true, c.fixtureId);
  }
});

test('pure projection retains exactly four independent tuples and strips raw fields', () => {
  const expected = syntheticManifest();
  const scenes = cases.map((c, i) => {
    const report = syntheticReport(c);
    const bytes = Buffer.from(JSON.stringify(report));
    const actual = projectScene(c.fixtureId, bytes, c.exit, 50, observedAt(i));
    assert.deepEqual(actual, expected.scenes[i]);
    assert.equal(actual.reportSha256, sha256(bytes), 'hash is exact report bytes');
    const output = JSON.stringify(actual);
    // Verify the underlying report is projected, never embedded.
    for (const forbidden of ['"path"', '"findings"', '"skipped"', '"fingerprint"', '"testOutcomes"', '"input"']) {
      assert.ok(!output.includes(forbidden), forbidden);
    }
    const fixture = frozenFixtures.find(x => x.id === c.fixtureId);
    assert.ok(!output.includes(fixture.input), 'no raw fixture');
    return actual;
  });
  const m = makeManifest(syntheticSource, syntheticCapturedAt, scenes);
  assert.deepEqual(m, expected);
  assert.equal(manifestSchemaCheck(m), true);
  assert.doesNotThrow(() => validateManifest(m));
});

const reportMutations = [
  ['unexpected observed status', 1, r => { r.status = 'pass'; }],
  ['valid schema inconsistent raw exit', 1, () => {}, 0],
  ['incomplete may not claim pass', 3, r => { r.status = 'pass'; }],
  ['wrong but schema-valid byte count', 0, r => { r.coverage.bytesScanned++; }],
  ['wrong seen count', 0, r => { r.coverage.filesSeen = 2; }],
  ['false complete on completed scan', 1, r => { r.coverage.complete = false; }],
  ['incomplete with skipped count zero', 3, r => { r.coverage.skippedCount = 0; }],
  ['wrong skip reason', 3, r => { r.skipped[0].reason = 'read_error'; }],
  ['coverage fingerprint mismatch', 2, r => { r.coverage.fingerprint = '0'.repeat(64); }],
  ['unexpected rule identity hash', 1, r => { r.ruleIdentity.sha256 = '0'.repeat(64); }],
  ['unexpected rule count', 1, r => { r.ruleIdentity.count = 4; }],
  ['unexpected finding rule ID', 1, r => { r.findings[0].ruleId = 'SNT-R003'; }],
  ['unexpected finding count', 1, r => { r.findings.push(clone(r.findings[0])); }],
  ['unexpected finding digest', 1, r => { r.findings[0].id = '0'.repeat(64); }],
  ['unexpected byte offset', 2, r => { r.findings[0].byteOffset = 3; }],
  ['unexpected line', 2, r => { r.findings[0].line = 2; }],
  ['unexpected byte column', 2, r => { r.findings[0].byteColumn = 7; }],
  ['unexpected location path', 1, r => { r.findings[0].path = '/private/SYNTHETIC_TEST_SECRET'; }],
  ['missing confinement check', 0, r => { r.testOutcomes.pop(); }],
  ['failed confinement check', 0, r => { r.testOutcomes[0].outcome = 'failed'; }],
  ['duplicate confinement check', 0, r => { r.testOutcomes[1] = clone(r.testOutcomes[0]); }],
  ['reordered confinement checks', 0, r => { [r.testOutcomes[1], r.testOutcomes[0]] = [r.testOutcomes[0], r.testOutcomes[1]]; }],
  ['unknown confinement check', 0, r => { r.testOutcomes[8].id = 'SNT-P009-unknown'; }],
  ['unexpected operation', 0, r => { r.operation = 'scan'; }],
  ['unexpected root report field', 0, r => { r.rawOutput = 'SYNTHETIC_TEST_SECRET'; }],
  ['unexpected nested report field', 1, r => { r.findings[0].rawInput = 'SYNTHETIC_TEST_SECRET'; }]
];
test('projection rejects absent, malformed, unknown and contradictory report evidence', async t => {
  for (const [name, i, mutate, exit] of reportMutations) {
    await t.test(name, () => {
      const c = cases[i];
      const report = syntheticReport(c);
      mutate(report);
      assert.throws(() => projectScene(c.fixtureId, Buffer.from(JSON.stringify(report)),
        exit ?? c.exit, 50, observedAt(i)));
    });
  }
  const validRaw = JSON.stringify(syntheticReport(cases[0]));
  // Duplicate and escaped-key aliases must not hide earlier contradictions.
  const duplicateRaw = validRaw.replace('"status":"pass"', '"status":"block","status":"pass"');
  const escapedKeyRaw = validRaw.replace('"status":"pass"', '"st\\u0061tus":"block","status":"pass"');
  assert.notEqual(duplicateRaw, validRaw);
  assert.notEqual(escapedKeyRaw, validRaw);
  for (const data of [Buffer.alloc(0), Buffer.from('{broken'), Buffer.from('null'), Buffer.from('[]'),
    Buffer.from(duplicateRaw), Buffer.from(escapedKeyRaw), Buffer.from([0xc3, 0x28])]) {
    assert.throws(() => projectScene('SNT-F001', data, 0, 50, observedAt(0)));
  }
  assert.throws(() => projectScene('SNT-F999', JSON.stringify(syntheticReport(cases[0])), 0, 50, observedAt(0)));
  assert.throws(() => projectScene('SNT-F001', JSON.stringify(syntheticReport(cases[0])), 0, -1, observedAt(0)));
  assert.throws(() => projectScene('SNT-F001', JSON.stringify(syntheticReport(cases[0])), 0, 0, observedAt(0)));
  const impossibleElapsed = syntheticReport(cases[0]);
  impossibleElapsed.elapsedMs = 51;
  assert.throws(() => projectScene('SNT-F001', JSON.stringify(impossibleElapsed), 0, 50, observedAt(0)));
  assert.throws(() => projectScene('SNT-F001', JSON.stringify(syntheticReport(cases[0])), 0, 50, 'bad date'));
});

const manifestMutations = [
  ['unknown root raw content', m => { m.rawReport = 'SYNTHETIC_TEST_SECRET'; }],
  ['unknown scene input', m => { m.scenes[0].input = 'SYNTHETIC_TEST_SECRET'; }],
  ['unknown nested path', m => { m.scenes[0].coverage.path = '/private/SYNTHETIC_TEST_SECRET'; }],
  ['unknown nested credential', m => { m.scenes[0].gateResults[0].credential = 'SYNTHETIC_TEST_SECRET'; }],
  ['unknown rule identity field', m => { m.scenes[0].ruleIdentity.rawOutput = 'SYNTHETIC_TEST_SECRET'; }],
  ['synthetic capture mode', m => { m.captureMode = 'synthetic-fixture-run'; }],
  ['wrong manifest version', m => { m.schemaVersion = 2; }],
  ['wrong root kind', m => { m.kind = 'screen-recording'; }],
  ['invalid commit', m => { m.sourceCommit = 'abc'; }],
  ['injected HTML in source commit', m => { m.sourceCommit = '</script><img src=x onerror=alert(1)>'; }],
  ['hidden control character in rule ID', m => { m.scenes[1].ruleIds[0] = 'SNT-R001\u202e'; }],
  ['unknown scene ID', m => { m.scenes[0].fixtureId = 'SNT-F999'; }],
  ['duplicate scene', m => { m.scenes[1] = clone(m.scenes[0]); }],
  ['wrong scene order', m => { [m.scenes[0], m.scenes[1]] = [m.scenes[1], m.scenes[0]]; }],
  ['missing fourth scene', m => { m.scenes.pop(); }],
  ['extra scene', m => { m.scenes.push(clone(m.scenes[0])); }],
  ['unknown spec ID', m => { m.scenes[0].specIds[0] = 'SNT-999'; }],
  ['missing spec ID', m => { m.scenes[0].specIds.pop(); }],
  ['duplicate spec ID', m => { m.scenes[0].specIds[1] = m.scenes[0].specIds[0]; }],
  ['wrong raw scanner exit', m => { m.scenes[1].rawExitCode = 0; }],
  ['expected status contradiction', m => { m.scenes[0].expectedStatus = 'block'; }],
  ['observed status contradiction', m => { m.scenes[2].status = 'pass'; }],
  ['incomplete mislabeled as pass', m => { m.scenes[3].status = 'pass'; m.scenes[3].rawExitCode = 0; }],
  ['incomplete claimed complete', m => { m.scenes[3].coverage.complete = true; }],
  ['skips omitted in incomplete', m => { m.scenes[3].coverage.skippedCount = 0; }],
  ['wrong bytes scanned', m => { m.scenes[2].coverage.bytesScanned = 33; }],
  ['negative files scanned', m => { m.scenes[0].coverage.filesScanned = -1; }],
  ['wrong finding count', m => { m.scenes[1].findingCount = 0; }],
  ['duplicate rule ID', m => { m.scenes[1].ruleIds.push('SNT-R001'); }],
  ['unknown rule ID', m => { m.scenes[1].ruleIds[0] = 'SNT-R999'; }],
  ['rule identity contradiction', m => { m.scenes[1].ruleIdentity.sha256 = '0'.repeat(64); }],
  ['incorrect rule identity count', m => { m.scenes[1].ruleIdentity.count = 4; }],
  ['missing gate', m => { m.scenes[0].gateResults.pop(); }],
  ['nonpassing gate', m => { m.scenes[1].gateResults[3].outcome = 'failed'; }],
  ['duplicate gate', m => { m.scenes[0].gateResults[1] = clone(m.scenes[0].gateResults[0]); }],
  ['unknown gate', m => { m.scenes[0].gateResults[1].id = 'SNT-P002-unknown'; }],
  ['invalid report hash', m => { m.scenes[0].reportSha256 = 'not-a-digest'; }],
  ['negative duration', m => { m.scenes[0].durationMs = -1; }],
  ['zero duration', m => { m.scenes[0].durationMs = 0; }],
  ['duplicate report digest', m => { m.scenes[1].reportSha256 = m.scenes[0].reportSha256; }],
  ['invalid UTC timestamp', m => { m.capturedAt = 'not-a-date'; }],
  ['imaginary calendar date', m => { m.capturedAt = '2000-02-31T00:01:00.000Z'; }],
  ['non-UTC timestamp', m => { m.scenes[0].observedAt = '2000-01-01T00:00:01.000+01:00'; }],
  ['out-of-order observations', m => { m.scenes[1].observedAt = '2000-01-01T00:00:00.000Z'; }],
  ['elapsed time contradicts sequential observations', m => { m.scenes[1].durationMs = 2000; }],
  ['capture timestamp before final observation', m => { m.capturedAt = '2000-01-01T00:00:03.000Z'; }]
];

test('renderer and manifest validator both reject unreviewed, malformed and contradictory evidence', async t => {
  for (const [name, mutate] of manifestMutations) {
    await t.test(name, () => {
      const bad = syntheticManifest();
      mutate(bad);
      assert.throws(() => validateManifest(bad));
      assert.throws(() => renderManifest(bad));
    });
  }
});

test('synthetic non-delivered rendering has an offline inert manifest and accessible playback surface', () => {
  const m = syntheticManifest();
  const before = clone(m);
  const html = renderManifest(m);
  assert.deepEqual(m, before, 'renderer never edits supplied evidence');
  assert.equal(typeof html, 'string');
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /<meta[^>]+name=["']viewport["']/i);
  assert.match(html, /pac(?:ed|ing)/i);
  assert.match(html, /replay/i);
  assert.match(html, /screen recording/i);
  const data = html.match(/<script\b(?=[^>]*\bid=["']evidence-data["'])(?=[^>]*\btype=["']application\/octet-stream["'])[^>]*>([A-Za-z0-9+/=]+)<\/script>/);
  assert.ok(data, 'inert base64 manifest, not interpolated script');
  assert.deepEqual(JSON.parse(Buffer.from(data[1], 'base64').toString('utf8')), before);
  assert.doesNotMatch(html, /\b(?:src|href)\s*=\s*["'](?:https?:|\/\/)/i);
  assert.doesNotMatch(html, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/);
  assert.doesNotMatch(html, /\b(?:innerHTML|outerHTML)\s*=/);
  assert.doesNotMatch(html, /\bdocument\.write\s*\(/);
  const csp = html.match(/<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*content="([^"]+)"/i);
  assert.ok(csp, 'content security policy included');
  assert.match(csp[1], /default-src 'none'/);
  assert.match(csp[1], /connect-src 'none'/);
  assert.doesNotMatch(csp[1], /unsafe-inline|unsafe-eval/);
  for (const [tag, id] of [['script', 'replay-script'], ['style', 'replay-styles']]) {
    const match = html.match(new RegExp('<' + tag + ' id="' + id + '">([\\s\\S]*?)<\\/' + tag + '>'));
    assert.ok(match, 'exact static ' + tag + ' block');
    const digest = crypto.createHash('sha256').update(match[1], 'utf8').digest('base64');
    assert.ok(csp[1].includes(tag + "-src 'sha256-" + digest + "'"));
    if (tag === 'script') assert.doesNotThrow(() => new vm.Script(match[1]));
  }
  assert.match(html, /prefers-reduced-motion/);
  for (const id of ['play-toggle', 'previous-scene', 'next-scene']) {
    assert.match(html, new RegExp('<button\\b[^>]*\\bid=["\']' + id + '["\']', 'i'));
  }
  assert.match(html, /id=["']seek["']/);
  assert.match(html, /ArrowLeft/);
  assert.match(html, /ArrowRight/);
  assert.match(html, /keydown/);
  assert.match(html, /textContent/);
  // No actual data is written, opened or sent by this test. Test-mode
  // render output is only the in-memory return value inspected above.
});

test('capture has no mock mode, and rejects unknown argument without touching output', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-evidence-test-'));
  try {
    const output = path.join(dir, 'SHOULD_NOT_EXIST.json');
    const child = spawnSync(process.execPath, [path.join(__dirname, 'capture.js'),
      '--mock', '--output', output], { cwd: root, timeout: 5000, encoding: 'utf8' });
    assert.equal(child.error, undefined);
    assert.notEqual(child.status, 0);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderer CLI fails closed for malformed or unknown evidence and does not write output', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'visual-evidence-test-')));
  try {
    const input = path.join(dir, 'invalid-SYNTHETIC.json');
    const output = path.join(dir, 'SHOULD_NOT_EXIST.html');
    const candidate = JSON.stringify(syntheticManifest());
    const duplicateMode = candidate.replace('"captureMode":"actual-fixture-run"',
      '"captureMode":"SYNTHETIC_TEST_SECRET","captureMode":"actual-fixture-run"');
    const escapedMode = candidate.replace('"captureMode":"actual-fixture-run"',
      '"capture\\u004dode":"SYNTHETIC_TEST_SECRET","captureMode":"actual-fixture-run"');
    assert.notEqual(duplicateMode, candidate);
    assert.notEqual(escapedMode, candidate);
    for (const malformed of [
      JSON.stringify({ ...syntheticManifest(), rawText: 'SYNTHETIC_TEST_SECRET' }),
      duplicateMode, escapedMode, '{broken', Buffer.from([0xc3, 0x28])
    ]) {
      fs.writeFileSync(input, malformed);
      const child = spawnSync(process.execPath, [path.join(__dirname, 'render.js'),
        '--manifest', input, '--output', output],
        { cwd: root, timeout: 5000, encoding: 'utf8' });
      assert.equal(child.error, undefined);
      assert.notEqual(child.status, 0);
      // If a regression emits synthetic-looking evidence, remove it in the
      // finally block immediately and fail rather than deliver it.
      assert.equal(fs.existsSync(output), false);
      assert.ok(!child.stdout.includes('SYNTHETIC_TEST_SECRET'));
      assert.ok(!child.stderr.includes('SYNTHETIC_TEST_SECRET'));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderer CLI rejects a FIFO input promptly rather than blocking in open', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'visual-evidence-fifo-test-')));
  try {
    const fifo = path.join(dir, 'invalid-SYNTHETIC.json');
    const output = path.join(dir, 'SHOULD_NOT_EXIST.html');
    const made = spawnSync('/usr/bin/mkfifo', [fifo], { timeout: 2000, encoding: 'utf8' });
    assert.equal(made.error, undefined);
    assert.equal(made.status, 0);
    assert.ok(fs.lstatSync(fifo).isFIFO());
    // No writer is opened. Opening this FIFO for a blocking read would hang.
    const child = spawnSync(process.execPath, [path.join(__dirname, 'render.js'),
      '--manifest', fifo, '--output', output],
      { cwd: root, timeout: 2500, encoding: 'utf8' });
    assert.equal(child.error, undefined, 'renderer must not hang on FIFO');
    assert.notEqual(child.status, 0);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderer CLI refuses unsafe output locations and never overwrites an existing file', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'visual-evidence-output-test-')));
  try {
    // This is only synthetic input for negative path tests. It is never
    // published, and any unexpectedly emitted output is removed immediately.
    const input = path.join(dir, 'input-SYNTHETIC.json');
    fs.writeFileSync(input, JSON.stringify(syntheticManifest()));
    const actualParent = path.join(dir, 'private');
    const symlinkParent = path.join(dir, 'alias');
    const writableParent = path.join(dir, 'group-writable');
    fs.mkdirSync(actualParent, { mode: 0o700 });
    fs.symlinkSync(actualParent, symlinkParent, 'dir');
    fs.mkdirSync(writableParent, { mode: 0o700 });
    fs.chmodSync(writableParent, 0o770);
    for (const output of [
      'NOT_CREATED.html',
      path.join(symlinkParent, 'NOT_CREATED.html'),
      path.join(writableParent, 'NOT_CREATED.html'),
      actualParent + '/../NOT_CREATED.html'
    ]) {
      const child = spawnSync(process.execPath, [path.join(__dirname, 'render.js'),
        '--manifest', input, '--output', output],
        { cwd: dir, timeout: 2500, encoding: 'utf8' });
      assert.equal(child.error, undefined);
      assert.notEqual(child.status, 0);
      assert.equal(fs.existsSync(path.resolve(dir, output)), false);
    }
    const existing = path.join(dir, 'existing.html');
    fs.writeFileSync(existing, 'SYNTHETIC_EXISTING_FILE');
    const child = spawnSync(process.execPath, [path.join(__dirname, 'render.js'),
      '--manifest', input, '--output', existing],
      { cwd: dir, timeout: 2500, encoding: 'utf8' });
    assert.equal(child.error, undefined);
    assert.notEqual(child.status, 0);
    assert.equal(fs.readFileSync(existing, 'utf8'), 'SYNTHETIC_EXISTING_FILE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
