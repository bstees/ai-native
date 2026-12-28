#!/usr/bin/env bash
# The native/unit gate is separate from actual Podman confinement.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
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
