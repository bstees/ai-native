#!/usr/bin/env node
const fs = require('fs');
const { spawnSync } = require('child_process');

function checkAudit(report, status) {
  if (![0, 1].includes(status)) throw new Error('npm audit execution failed');
  if (!report || report.error || report.auditReportVersion !== 2 ||
      !report.vulnerabilities || Array.isArray(report.vulnerabilities) ||
      typeof report.vulnerabilities !== 'object') throw new Error('Invalid npm audit report');
  const findings = Object.entries(report.vulnerabilities);
  const counts = report.metadata?.vulnerabilities;
  const severities = ['info', 'low', 'moderate', 'high', 'critical'];
  if (!counts || counts.total !== findings.length || severities.some(s =>
      !Number.isInteger(counts[s]) || counts[s] < 0 ||
      counts[s] !== findings.filter(([, v]) => v?.severity === s).length) ||
      findings.some(([name,v]) => !v || v.name !== name || !severities.includes(v.severity) ||
        !Array.isArray(v.via) || !v.via.length || !Array.isArray(v.nodes) || !v.nodes.length)) {
    throw new Error('Malformed audit findings or counts');
  }
  if (findings.length) {
    throw new Error(`Dependency audit reported findings: ${findings.map(([name]) => name).sort().join(', ')}`);
  }
  if (status !== 0) throw new Error('Audit exit status contradicts empty findings');
  return 'No known dependency findings.';
}

if (require.main === module) {
  try {
    const run = spawnSync('npm', ['audit', '--json'], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    fs.writeFileSync('dependency-audit.json', run.stdout || '{}');
    if (run.error || run.signal) throw new Error('npm audit process could not complete');
    const report = JSON.parse(run.stdout);
    console.log(checkAudit(report, run.status));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { checkAudit };
