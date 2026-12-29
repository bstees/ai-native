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
function syntheticEvents(scenes) {
  const origin = Date.parse(scenes[0].observedAt) - scenes[0].durationMs;
  return scenes.flatMap(scene => {
    const finish = Date.parse(scene.observedAt);
    const start = finish - scene.durationMs;
    const argv = ['projects/sentinel/bin/sentinel', 'inspect', '--format', 'json'];
    if (scene.fixtureId === 'SNT-F014') argv.push('--max-file-bytes', '5');
    return [
      { type: 'start', fixtureId: scene.fixtureId, atUtc: new Date(start).toISOString(),
        elapsedMs: start - origin, argv },
      { type: 'complete', fixtureId: scene.fixtureId, atUtc: scene.observedAt,
        elapsedMs: finish - origin, rawExitCode: scene.rawExitCode, status: scene.status }
    ];
  });
}

function syntheticManifest() {
  // The actual-fixture-run tag is part of the production schema's shape.
  // Here it is tested synthetically in memory, never used as real evidence.
  const scenes = cases.map(syntheticScene);
  return {
    schemaVersion: 2,
    kind: 'sentinel-visual-evidence',
    captureMode: 'actual-fixture-run',
    sourceCommit: syntheticSource,
    capturedAt: syntheticCapturedAt,
    scenes,
    events: syntheticEvents(scenes)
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
  const m = makeManifest(syntheticSource, syntheticCapturedAt, scenes, expected.events);
  assert.throws(() => makeManifest(syntheticSource, syntheticCapturedAt, scenes), 'events are mandatory');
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
  ['wrong manifest version', m => { m.schemaVersion = 1; }],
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

const eventMutations = [
  ['missing entire timeline', m => { delete m.events; }],
  ['empty timeline', m => { m.events = []; }],
  ['missing completion', m => { m.events.pop(); }],
  ['extra event', m => { m.events.push(clone(m.events[7])); }],
  ['duplicated start', m => { m.events[1] = clone(m.events[0]); }],
  ['duplicated completion', m => { m.events[3] = clone(m.events[1]); }],
  ['reversed start and completion', m => { [m.events[0], m.events[1]] = [m.events[1], m.events[0]]; }],
  ['gate event fabricated before exit', m => { m.events[0].type = 'gate-passed'; }],
  ['unknown event type', m => { m.events[0].type = 'heartbeat'; }],
  ['wrong fixture identity', m => { m.events[2].fixtureId = 'SNT-F001'; }],
  ['invented fixture identity', m => { m.events[5].fixtureId = 'SNT-F999'; }],
  ['event with unexpected raw field', m => { m.events[0].stdout = 'SYNTHETIC_TEST_SECRET'; }],
  ['event with raw stderr', m => { m.events[1].stderr = 'SYNTHETIC_TEST_SECRET'; }],
  ['event with raw input', m => { m.events[0].input = 'SYNTHETIC_TEST_SECRET'; }],
  ['event with invented progress', m => { m.events[0].progress = 0.9; }],
  ['event with raw environment', m => { m.events[0].env = { SECRET: 'SYNTHETIC_TEST_SECRET' }; }],
  ['completion with command field', m => { m.events[1].argv = clone(m.events[0].argv); }],
  ['start claims completion code', m => { m.events[0].rawExitCode = 0; }],
  ['start prematurely claims observed status', m => { m.events[0].status = 'pass'; }],
  ['missing command', m => { delete m.events[0].argv; }],
  ['forged launcher path', m => { m.events[0].argv[0] = '/private/SYNTHETIC_TEST_SECRET'; }],
  ['forged operation', m => { m.events[0].argv[1] = 'scan'; }],
  ['hidden character in command', m => { m.events[0].argv[1] = 'inspect\u202e'; }],
  ['HTML injection in command', m => { m.events[0].argv[1] = '</script><img src=x onerror=alert(1)>'; }],
  ['shell injection in argument', m => { m.events[0].argv[3] = 'json; echo SYNTHETIC_TEST_SECRET'; }],
  ['unapproved extra argument', m => { m.events[0].argv.push('--raw'); }],
  ['F014 limit omitted', m => { m.events[6].argv.splice(4); }],
  ['F014 limit wrong', m => { m.events[6].argv[5] = '50'; }],
  ['completion missing scanner exit', m => { delete m.events[1].rawExitCode; }],
  ['completion wrong nonzero scanner exit', m => { m.events[3].rawExitCode = 0; }],
  ['completion wrong observed status', m => { m.events[3].status = 'pass'; }],
  ['incomplete event rewritten as pass', m => { m.events[7].rawExitCode = 0; m.events[7].status = 'pass'; }],
  ['event missing UTC', m => { delete m.events[0].atUtc; }],
  ['event UTC is not canonical', m => { m.events[0].atUtc = '2000-01-01T00:00:00.950+00:00'; }],
  ['event UTC calendar rollover', m => { m.events[0].atUtc = '2000-02-31T00:00:00.950Z'; }],
  ['event timestamp is malformed', m => { m.events[0].atUtc = 'not-a-date'; }],
  ['event completion UTC differs from observedAt', m => { m.events[1].atUtc = '2000-01-01T00:00:01.020Z'; }],
  ['event has negative elapsed duration', m => { m.events[0].elapsedMs = -1; }],
  ['nonzero origin offset', m => { m.events[0].elapsedMs = 1; }],
  ['event missing monotonic duration', m => { delete m.events[0].elapsedMs; }],
  ['event fractional elapsed duration', m => { m.events[1].elapsedMs = 50.1; }],
  ['event nonfinite duration', m => { m.events[1].elapsedMs = Infinity; }],
  ['event reverse monotonic clock', m => { m.events[2].elapsedMs = 49; }],
  ['event reverse UTC clock', m => { m.events[2].atUtc = '2000-01-01T00:00:00.900Z'; }],
  ['event measured completion too early', m => { m.events[1].elapsedMs = 10; }],
  ['zero-length event cannot claim one millisecond of execution', m => {
    m.scenes[0].durationMs = 1;
    m.scenes[0].observedAt = m.events[0].atUtc;
    m.events[1].atUtc = m.events[0].atUtc;
    m.events[1].elapsedMs = 0;
  }],
  ['event measured completion too late', m => { m.events[1].elapsedMs = 100; }],
  ['inconsistent cross-case elapsed gap', m => { m.events[2].elapsedMs = 51; m.events[3].elapsedMs = 101; }],
  ['inconsistent cross-case UTC gap', m => { m.events[2].atUtc = '2000-01-01T00:00:01.100Z'; }]
];

test('timeline schema structurally freezes events while semantic checks reconcile both clocks', () => {
  const candidate = syntheticManifest();
  assert.equal(manifestSchemaCheck(candidate), true);
  // These structural failures must be rejected by the schema independently
  // of the capture implementation's projection or chronology validator.
  for (const mutate of [
    m => { m.events[0].stdout = 'SYNTHETIC_TEST_SECRET'; },
    m => { m.events[0].argv.push('--raw'); },
    m => { m.events[6].argv[5] = '50'; },
    m => { m.events[7].rawExitCode = 0; },
    m => { m.events.pop(); }
  ]) {
    const bad = clone(candidate); mutate(bad);
    assert.equal(manifestSchemaCheck(bad), false);
  }
  // Valid field types and enum values are not sufficient: a fabricated
  // timeline can still contradict the corresponding measured scene.
  const contradictory = clone(candidate);
  contradictory.events[2].elapsedMs = 500;
  contradictory.events[3].elapsedMs = 550;
  assert.equal(manifestSchemaCheck(contradictory), true);
  assert.throws(() => validateManifest(contradictory));
});

test('renderer and manifest validator reject forged, missing, contradictory or unsafe execution events', async t => {
  for (const [name, mutate] of eventMutations) {
    await t.test(name, () => {
      const candidate = syntheticManifest();
      mutate(candidate);
      assert.throws(() => validateManifest(candidate));
      assert.throws(() => renderManifest(candidate));
    });
  }
});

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
  assert.match(html, /(?:pac(?:ed|ing)|(?:result|editorial) hold)/i);
  assert.match(html, /replay/i);
  assert.match(html, /(?:screen recording|live process)/i);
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

// A narrow DOM/clock harness executes the static viewer script with an
// independent, explicitly synthetic timeline. This is a behavioral unit test,
// not a browser layout or accessibility certification, and no artifact is
// written or delivered. Browser QA separately uses actual captured evidence.
function runSyntheticViewer(manifest) {
  const html = renderManifest(manifest);
  const byId = new Map();
  class Element {
    constructor(tag, attributes = '') {
      this.tagName = tag.toUpperCase();
      this.dataset = {};
      this.attrs = new Map();
      this.listeners = new Map();
      this.children = [];
      this._text = '';
      this.classList = {
        add: value => this.setAttribute('class', [this.getAttribute('class'), value].filter(Boolean).join(' ')),
        remove: value => this.setAttribute('class', (this.getAttribute('class') || '').split(' ').filter(x => x !== value).join(' ')),
        toggle: (value, force) => {
          const add = force ?? !(this.getAttribute('class') || '').split(' ').includes(value);
          if (add) this.classList.add(value); else this.classList.remove(value);
          return add;
        }
      };
      for (const m of attributes.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) this.attrs.set(m[1], m[2] ?? '');
    }
    setAttribute(key, value) { this.attrs.set(key, String(value)); }
    getAttribute(key) { return this.attrs.get(key) ?? null; }
    hasAttribute(key) { return this.attrs.has(key); }
    removeAttribute(key) { this.attrs.delete(key); }
    get hidden() { return this.hasAttribute('hidden'); }
    set hidden(value) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
    get value() { return this.getAttribute('value') ?? ''; }
    set value(value) { this.setAttribute('value', value); }
    get max() { return this.getAttribute('max') ?? ''; }
    set max(value) { this.setAttribute('max', value); }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(value) { if (value) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    set textContent(value) { this._text = String(value); this.children = []; }
    append(...items) {
      this.children.push(...items.map(value => {
        if (typeof value === 'string') {
          const child = new Element('#text'); child.textContent = value; return child;
        }
        return value;
      }));
    }
    replaceChildren(...items) { this._text = ''; this.children = []; this.append(...items); }
    addEventListener(event, listener) { this.listeners.set(event, listener); }
    fire(event, properties = {}) {
      const listener = this.listeners.get(event);
      assert.ok(listener, 'expected listener for ' + event);
      listener({ target: this, preventDefault() {}, ...properties });
    }
  }
  for (const m of html.matchAll(/<([a-z][a-z0-9-]*)\b([^<>]*\bid="([^"]+)"[^<>]*)>/gi)) {
    byId.set(m[3], new Element(m[1], m[2]));
  }
  const get = id => {
    const element = byId.get(id);
    assert.ok(element, 'expected DOM element #' + id);
    return element;
  };
  get('evidence-data').textContent = html.match(/<script\b[^>]*id="evidence-data"[^>]*>([A-Za-z0-9+/=]+)<\/script>/)[1];
  const script = html.match(/<script id="replay-script">([\s\S]*?)<\/script>/)[1];
  let now = 0;
  const callbacks = new Map();
  let handle = 0;
  const schedule = fn => { callbacks.set(++handle, fn); return handle; };
  const context = {
    document: { getElementById: get, createElement: tag => new Element(tag) },
    TextDecoder, Uint8Array, atob,
    performance: { now: () => now },
    setInterval: schedule, clearInterval: id => callbacks.delete(id),
    requestAnimationFrame: schedule, cancelAnimationFrame: id => callbacks.delete(id)
  };
  new vm.Script(script).runInNewContext(context);
  assert.equal(get('load-error').hidden, true, 'valid evidence rendered without script error');
  assert.equal(get('replay').hidden, false, 'valid evidence reveals replay');
  const tick = ms => { now += ms; for (const fn of [...callbacks.values()]) fn(now); };
  const seek = ms => { get('seek').value = String(ms / 1000); get('seek').fire('input'); };
  return { get, tick, seek };
}

function syntheticViewerManifest() {
  const manifest = syntheticManifest();
  // Use nontrivial measured durations and real-looking gaps, so the viewer
  // cannot pass by treating fixed scene lengths as measured execution.
  const base = Date.parse('2000-01-01T00:00:00.000Z');
  const durations = [2000, 1750, 3250, 1500];
  let position = 0;
  for (const [i, scene] of manifest.scenes.entries()) {
    scene.durationMs = durations[i];
    position += durations[i];
    scene.observedAt = new Date(base + position).toISOString();
    position += 250 + i * 125;
  }
  manifest.events = syntheticEvents(manifest.scenes);
  return manifest;
}

test('execution viewer reveals first case only as the observed exit is reached', () => {
  const manifest = syntheticViewerManifest();
  const { get, tick } = runSyntheticViewer(manifest);
  const progress = () => Number(get('case-progress').value);
  assert.equal(Number(get('case-progress').max), 4);
  assert.equal(progress(), 0);
  assert.equal(get('command').textContent.trim(), manifest.events[0].argv.join(' '));
  assert.equal(get('running-progress').hidden, false);
  assert.equal(get('running-progress').hasAttribute('value'), false, 'running progress is indeterminate');
  assert.equal(get('result-panel').hidden, true);
  assert.equal(get('detail-panel').hidden, true);
  assert.equal(get('gate-list').children.length, 0);
  assert.equal(get('raw-exit').textContent, '');
  const firstActivity = get('activity-log').textContent;
  assert.match(firstActivity, /SNT-F001|start|inspect/i);
  get('play-toggle').fire('click');
  tick(1000);
  assert.equal(progress(), 0, 'mid-execution cannot advance completed case count');
  assert.equal(get('result-panel').hidden, true);
  assert.equal(get('detail-panel').hidden, true);
  assert.match(get('execution-elapsed').textContent, /1\.000 s/, 'measured running elapsed');
  assert.equal(get('activity-log').textContent, firstActivity, 'no invented intermediate activity');
  tick(1000);
  assert.equal(progress(), 1);
  assert.equal(get('result-panel').hidden, false);
  assert.equal(get('detail-panel').hidden, false);
  assert.equal(get('running-progress').hidden, true);
  assert.match(get('execution-elapsed').textContent, /2\.000 s/, 'execution elapsed freezes at observed completion');
  assert.match(get('status').textContent, /PASS/i);
  assert.match(get('raw-exit').textContent, /0/);
  assert.equal(get('gate-list').children.length, 9, 'all reported checks revealed together on exit');
  assert.notEqual(get('activity-log').textContent, firstActivity, 'actual completion event appended');
  get('play-toggle').fire('click');
});

test('execution viewer preserves ordered exits, real case progress and safe rewind through all scenarios', () => {
  const m = syntheticViewerManifest();
  const { get, seek } = runSyntheticViewer(m);
  const actualEnd = m.events.at(-1).elapsedMs;
  const holdMs = (Number(get('seek').max) * 1000 - actualEnd) / 4;
  assert.ok(Number.isFinite(holdMs) && holdMs >= 0, 'playback separates any editorial hold from capture time');
  for (const [i, scene] of m.scenes.entries()) {
    const start = m.events[2 * i].elapsedMs + holdMs * i;
    const end = m.events[2 * i + 1].elapsedMs + holdMs * i;
    const midpoint = Math.floor((end - start) / 2);
    seek(start + midpoint);
    assert.ok(get('execution-elapsed').textContent.includes((midpoint / 1000).toFixed(3) + ' s'));
    assert.equal(Number(get('case-progress').value), i, 'only completed invocations may count');
    assert.equal(get('command').textContent.trim(), m.events[2 * i].argv.join(' '));
    assert.equal(get('result-panel').hidden, true);
    assert.equal(get('detail-panel').hidden, true);
    assert.equal(get('gate-list').children.length, 0);
    assert.equal(get('running-progress').hasAttribute('value'), false);
    seek(end);
    assert.equal(Number(get('case-progress').value), i + 1);
    assert.equal(get('result-panel').hidden, false);
    assert.equal(get('detail-panel').hidden, false);
    assert.match(get('status').textContent, new RegExp(scene.status, 'i'));
    assert.match(get('raw-exit').textContent, new RegExp('\\b' + scene.rawExitCode + '\\b'));
    assert.equal(get('gate-list').children.length, 9);
    if (i < m.scenes.length - 1) {
      seek(end + holdMs + 100);
      assert.equal(Number(get('case-progress').value), i + 1, 'inter-case gap cannot advance case progress');
    }
  }
  assert.equal(get('summary-list').children.filter(x => x.className === 'summary-card').length, 4, 'appendix contains four known results at completion');
  assert.equal(get('summary-empty').hidden, true);
  seek(0);
  assert.equal(Number(get('case-progress').value), 0, 'rewind restores case counter');
  assert.equal(get('result-panel').hidden, true);
  assert.equal(get('detail-panel').hidden, true);
  assert.equal(get('gate-list').children.length, 0);
  assert.equal(get('raw-exit').textContent, '');
  assert.equal(get('summary-list').children.filter(x => x.className === 'summary-card').length, 0, 'rewind cannot disclose any unobserved completion');
  assert.equal(get('summary-empty').hidden, false, 'empty appendix placeholder shown');
  get('replay').fire('keydown', { key: 'End' });
  assert.equal(Number(get('case-progress').value), 4);
  get('replay').fire('keydown', { key: 'Home' });
  assert.equal(Number(get('case-progress').value), 0);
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
    const duplicateEvent = candidate.replace('"type":"start"', '"type":"SYNTHETIC_TEST_SECRET","type":"start"');
    const duplicateElapsed = candidate.replace('"elapsedMs":0', '"elapsedMs":999999,"elapsedMs":0');
    assert.notEqual(duplicateEvent, candidate);
    assert.notEqual(duplicateElapsed, candidate);
    for (const malformed of [
      JSON.stringify({ ...syntheticManifest(), rawText: 'SYNTHETIC_TEST_SECRET' }),
      duplicateMode, escapedMode, duplicateEvent, duplicateElapsed, '{broken', Buffer.from([0xc3, 0x28])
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
