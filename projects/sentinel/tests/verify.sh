#!/usr/bin/env bash
# The native/unit gate is separate from actual Podman confinement.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"

# Verify the committed source tree and the scanner's intentional incomplete
# result separately from unit/fuzz tests. A successful receipt does not mean
# the source was declared safe; raw exit 3 and all findings remain visible.
self_scan(){
 cd "$root/../.."
 local sha rc=0
 local d
 # Capture the directory path when registering cleanup below.
 sha="$(git rev-parse --verify HEAD^{commit})"
 d="$(mktemp -d "${RUNNER_TEMP:-/tmp}/sentinel-self-scan.XXXXXXXX")"
 # Keep the archive private on the host; its mounted root must be readable
 # by the disjoint rootless container UID. Never chmod the checkout.
 d="$(cd -- "$d" && pwd -P)"
 trap 'rm -rf -- "$self_scan_tmp"' EXIT
 self_scan_tmp="$d"
 umask 022
 mkdir "$d/source"
 git archive "$sha" | tar -x -C "$d/source"
 python3 -I - "$d/source" "$d/inventory.json" "$sha" <<'PYINVENTORY'
import os,sys,json,subprocess,hashlib
from pathlib import Path
root=Path(sys.argv[1]).resolve()
sha=sys.argv[3]
algorithm=subprocess.check_output(['git','rev-parse','--show-object-format'],text=True).strip()
tree={}
for entry in subprocess.check_output(['git','ls-tree','-r','-z',sha]).split(b'\0'):
    if not entry: continue
    header,name=entry.split(b'\t',1)
    mode,kind,oid=header.decode('ascii').split()
    if kind!='blob' or mode not in ('100644','100755','120000'):
        raise SystemExit('Unexpected tracked entry type')
    tree[os.fsdecode(name)]=(mode,oid)
actual=set()
for directory,dirs,files in os.walk(root,followlinks=False):
    for dname in list(dirs):
        p=Path(directory)/dname
        if p.is_symlink():
            actual.add(p.relative_to(root).as_posix());dirs.remove(dname)
    for fname in files:
        actual.add((Path(directory)/fname).relative_to(root).as_posix())
if actual!=set(tree): raise SystemExit('Archive inventory differs from exact git tree')
symlinks=[]; total=0; regular={}; coverage=hashlib.sha256()
# The scanner visits directory children by name, recursively. Hash the
# canonical regular paths in that exact order to independently prove coverage.
for name in sorted(tree,key=lambda name:tuple(os.fsencode(part) for part in name.split('/'))):
    mode,oid=tree[name]
    p=root/name
    if mode=='120000':
        if not p.is_symlink(): raise SystemExit('Tracked symlink type changed')
        data=os.fsencode(os.readlink(p)); symlinks.append(name)
        target=p.resolve(strict=True).relative_to(root).as_posix()
        if target not in tree and not any(k.startswith(target+'/') for k in tree):
            raise SystemExit('Symlink target has no canonical tracked content')
    else:
        if p.is_symlink() or not p.is_file(): raise SystemExit('Tracked regular type changed')
        if bool(p.stat().st_mode & 0o111)!=(mode=='100755'):
            raise SystemExit('Archive executable bit differs from git tree')
        data=p.read_bytes(); total+=len(data)
        label=os.fsencode(name)
        if any(c<32 or c>=127 for c in label) or b'\\' in label or b'"' in label:
            raise SystemExit('Tracked path requires unsupported report-label encoding')
        digest=hashlib.sha256(data).hexdigest()
        regular[name]={'bytes':len(data),'sha256':digest}
        coverage.update(str(len(label)).encode()+b':'+label+b':'+digest.encode()+b'\n')
    found=hashlib.new(algorithm,b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
    if found!=oid: raise SystemExit('Archive content differs from tracked blob')
if sorted(symlinks)!=sorted(['.claude/skills/model-selector','.github/copilot-instructions.md','CLAUDE.md']):
    raise SystemExit('Unexpected symlink inventory')
with open(sys.argv[2],'w') as f:
    json.dump({'sha':sha,'tracked':len(tree),'regular':len(regular),'regularBytes':total,
               'symlinks':sorted(symlinks),'files':regular,'coverageFingerprint':coverage.hexdigest()},f)
print('Exact tracked inventory verified:',sha,'tracked regular inputs:',len(regular),'intentional symlink skips:',len(symlinks))
PYINVENTORY
 (cd "$d/source" && projects/sentinel/bin/sentinel scan . --format json) >"$d/self-scan.json" || rc=$?
 printf 'RAW_SCANNER_EXIT %s\n' "$rc"
 # Validate the structured result from the unchanged CLI; never print input
 # contents or raw JSON. A missing, failed, or unaccounted result is fatal.
 node - "$d/self-scan.json" "$rc" "$d/inventory.json" "$d/source" <<'NODESELFSCAN'
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict');
const Ajv = require('./node_modules/ajv/dist/2020');
const load = p => JSON.parse(fs.readFileSync(p));
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const reportFile=process.argv[2], source=process.argv[5];
const reportBytes=fs.readFileSync(reportFile);
const report=JSON.parse(reportBytes);
const validate=new Ajv({allErrors:true,strict:false}).compile(load(path.join(source,'projects/sentinel/schemas/report.schema.json')));
assert(validate(report),'invalid structured report');
assert.equal(report.schemaVersion,1);
assert.equal(report.operation,'scan');
const inventory=load(process.argv[4]);
assert.equal(report.status,'incomplete');
assert.equal(+process.argv[3],3);
assert.equal(report.coverage.complete,false);
assert.equal(report.failure,undefined);
assert.equal(report.coverage.filesSeen,inventory.tracked);
assert.equal(report.coverage.filesScanned,inventory.regular);
assert.equal(report.coverage.bytesScanned,inventory.regularBytes);
assert.equal(report.coverage.fingerprint,inventory.coverageFingerprint);
assert.equal(report.coverage.skippedCount,inventory.symlinks.length);
assert.deepEqual(report.skipped.map(s=>[s.path,s.reason]).sort(),inventory.symlinks.map(p=>[p,'symlink']).sort());
assert.equal(report.testOutcomes.length,9);
assert(report.testOutcomes.every(check=>check.outcome==='passed'),'confinement gate failed');
const ruleBytes=fs.readFileSync(path.join(source,'projects/sentinel/rules/default.json'));
const rules=JSON.parse(ruleBytes).rules;
assert.deepEqual(report.ruleIdentity,{schemaVersion:1,sha256:hash(ruleBytes),count:rules.length});
for(const f of report.findings){
 assert(Object.hasOwn(inventory.files,f.path),'finding outside tracked regular inputs');
 const file=inventory.files[f.path], rule=rules.find(r=>r.id===f.ruleId);
 assert(rule && rule.severity===f.severity,'finding does not identify an active rule');
 assert(f.byteOffset<file.bytes,'finding offset outside tracked input');
 const data=fs.readFileSync(path.join(source,f.path));
 assert.equal(hash(data),file.sha256);
 const prefix=data.subarray(0,f.byteOffset);
 let line=1; for(const b of prefix) if(b===10) line++;
 assert.equal(f.line,line);
 assert.equal(f.byteColumn,f.byteOffset-prefix.lastIndexOf(10));
 assert.equal(f.id,hash([f.ruleId,f.path,file.sha256,String(f.byteOffset)].join('\0')));
}
console.log('Expected coverage limits accounted for: tracked symlinks intentionally not followed; incomplete is not safe.');
console.log('REPORT_SHA256 '+hash(reportBytes));
console.log('SKIPPED '+JSON.stringify(report.skipped));
console.log('REPORT_SUMMARY '+JSON.stringify({status:report.status,coverage:report.coverage,ruleIdentity:report.ruleIdentity,findings:report.findings.length,testOutcomes:report.testOutcomes}));
for (const {id,ruleId,severity,path,line,byteColumn} of report.findings) console.log('FINDING_LOCATION '+JSON.stringify({id,ruleId,severity,path,line,byteColumn}));
NODESELFSCAN
 [[ "$(git rev-parse --verify HEAD^{commit})" == "$sha" ]] || { echo 'HEAD changed during verification' >&2; exit 1; }
 echo 'Self-scan verification passed (raw scanner exit 3; not a safety verdict).'
}
case "$#" in
 0) ;;
 1) [[ "$1" == --self-scan ]] || { echo 'Usage: verify.sh [--self-scan]' >&2; exit 2; }; self_scan; exit 0;;
 *) echo 'Usage: verify.sh [--self-scan]' >&2; exit 2;;
esac
cd "$root"
export GOTOOLCHAIN=local CGO_ENABLED=0 GOENV=off GOWORK=off GOFLAGS= GOPROXY=off GOSUMDB=off
[[ "$(go version)" == "go version go1.27.5 "* ]] || { echo 'Pinned Go 1.27.5 required' >&2;exit 1; }
go test ./...
go test ./internal/scan -run=^$ -fuzz=FuzzScan -fuzztime=30s
test -z "$(go list -m all | grep -v '^sentinel$')" || { echo 'Unexpected Go dependency' >&2;exit 1; }
# Existing AI Native pinned npm dependency supplies the local schema validator.
node <<'NODE'
const fs=require('node:fs'), assert=require('node:assert/strict');
const Ajv=require('../../node_modules/ajv/dist/2020');
const ajv=new Ajv({allErrors:true,strict:false});
const load=p=>JSON.parse(fs.readFileSync(p));
for(const [schema,data] of [['rule','rules/default.json'],['fixture','testdata/cases.json']]){
 const valid=ajv.compile(load('schemas/'+schema+'.schema.json'));
 assert(valid(load(data)),JSON.stringify(valid.errors));
}
const report=ajv.compile(load('schemas/report.schema.json'));
const sample={schemaVersion:1,operation:"scan",status:"pass",ruleIdentity:{schemaVersion:1,sha256:"a".repeat(64),count:3},coverage:{complete:true,filesSeen:1,filesScanned:1,bytesScanned:4,skippedCount:0,fingerprint:"b".repeat(64)},findings:[],skipped:[],testOutcomes:[{"id":"SNT-P001-nonroot","outcome":"passed"},{"id":"SNT-P002-rootless-maps","outcome":"passed"},{"id":"SNT-P003-capabilities","outcome":"passed"},{"id":"SNT-P004-nnp-seccomp","outcome":"passed"},{"id":"SNT-P005-readonly-mounts","outcome":"passed"},{"id":"SNT-P006-netns","outcome":"passed"},{"id":"SNT-P007-process-denial","outcome":"passed"},{"id":"SNT-P008-cgroup-limits","outcome":"passed"},{"id":"SNT-P009-environment","outcome":"passed"}],elapsedMs:0};
assert(report(sample),JSON.stringify(report.errors));
for(const mutate of [
 r=>r.coverage.complete=false,
 r=>r.failure='runtime_preflight_failed',
 r=>r.coverage.skippedCount=1,
 r=>r.testOutcomes[0].outcome='failed',
 r=>r.testOutcomes[0].id=r.testOutcomes[1].id,
 r=>r.ruleIdentity.sha256='',
 r=>r.ruleIdentity.count=0
]){const bad=structuredClone(sample);mutate(bad);assert(!report(bad),'schema allowed invalid pass')}

console.log('Rule, fixture and report schemas validated.');
NODE
# Mutation evidence: perturb one matched rule in a disposable copy, prove
# independent frozen fixture fails for each mutation, never edit original.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/sentinel-mutation.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
for pair in 'SNT-R001 SNT-F002' 'SNT-R002 SNT-F003' 'SNT-R003 SNT-F005'; do
 read -r rule fixture <<< "$pair"
 mkdir "$tmp/$rule"
 cp -R go.mod internal rules testdata "$tmp/$rule/"
 python3 - "$tmp/$rule/rules/default.json" "$rule" <<'PY'
import sys,json
p,rule=sys.argv[1:]
d=json.load(open(p));d["rules"]=[r for r in d["rules"] if r["id"]!=rule]
with open(p,"w") as f:json.dump(d,f)
PY
 if (cd "$tmp/$rule";go test ./internal/scan -run "^TestFrozenFixtures/$fixture$" > "$tmp/mutation.log" 2>&1);then
  echo "Mutation survived: $rule" >&2;exit 1
 fi
 grep -q "status=pass ids=\[\]; want" "$tmp/mutation.log" || { echo "Unexpected mutation failure: $rule" >&2;cat "$tmp/mutation.log" >&2;exit 1; }
 echo "Frozen fixture killed mutation: $rule"
done
echo 'Native verification passed. Actual Podman tests are a separate mandatory gate.'
