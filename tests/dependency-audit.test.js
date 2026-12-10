const assert = require('assert/strict');
const { checkAudit } = require('../scripts/check-dependency-audit');

function reportWith(severity) {
  const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
  const vulnerabilities = {};
  if (severity) {
    counts[severity] = 1;
    counts.total = 1;
    vulnerabilities['sample-package'] = {
      name: 'sample-package',
      severity,
      via: ['sample-dependency'],
      nodes: ['node_modules/sample-package']
    };
  }
  return { auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: counts } };
}

assert.equal(checkAudit(reportWith(), 0), 'No known dependency findings.');
assert.throws(() => checkAudit(reportWith(), 1), /contradicts/);
for (const severity of ['info', 'low', 'moderate', 'high', 'critical']) {
  for (const status of [0, 1]) {
    assert.throws(
      () => checkAudit(reportWith(severity), status),
      /reported findings: sample-package/
    );
  }
}
for (const status of [2, null]) {
  assert.throws(() => checkAudit(reportWith(), status), /execution failed/);
}
for (const report of [null, {}, { error: { message: 'registry unavailable' } },
    { ...reportWith(), auditReportVersion: 1 }]) {
  assert.throws(() => checkAudit(report, 0), /Invalid npm audit report/);
}
assert.throws(() => checkAudit({ ...reportWith(), metadata: {} }, 0), /Malformed/);
const malformed = reportWith('high');
malformed.vulnerabilities['sample-package'].via = [];
assert.throws(() => checkAudit(malformed, 1), /Malformed/);
console.log('Dependency audit gate tests passed.');
