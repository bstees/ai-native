package report

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestReportStatusesAndNoExcerpts(t *testing.T) {
	for _, tt := range []struct {
		complete               bool
		severity, fail, status string
		code                   int
	}{{true, "", "", "pass", 0}, {true, "review", "", "review", 1}, {true, "block", "", "block", 2}, {false, "block", "", "incomplete", 3}, {false, "", "runtime_preflight_failed", "block", 2}} {
		r := New("scan")
		r.Coverage.Complete = tt.complete
		r.Failure = tt.fail
		for _, id := range preflightIDs {
			r.TestOutcomes = append(r.TestOutcomes, Check{ID: id, Outcome: "passed"})
		}
		if tt.fail != "" {
			r.TestOutcomes[0].Outcome = "failed"
		} else {
			r.RuleIdentity = RuleIdentity{SchemaVersion: 1, SHA256: Hash([]byte("rules")), Count: 3}
		}
		if tt.complete {
			r.Coverage.FilesSeen = 1
			r.Coverage.FilesScanned = 1
		}

		if tt.severity != "" {
			r.Findings = append(r.Findings, Finding{ID: Hash([]byte("inert-private-fixture")), RuleID: "SNT-R001", Severity: tt.severity, Path: SafePath("safe\n\u202efile"), Line: 1, Column: 1})
		}
		r.Finish()
		if r.Status != tt.status || r.ExitCode() != tt.code {
			t.Fatal(r.Status)
		}
		var b bytes.Buffer
		if e := Write(&b, r, "json"); e != nil {
			t.Fatal(e)
		}
		var back Result
		if e := json.Unmarshal(b.Bytes(), &back); e != nil || back.SchemaVersion != 1 || back.Findings == nil || back.Skipped == nil || back.TestOutcomes == nil {
			t.Fatalf("invalid report: %v", e)
		}
		if strings.Contains(b.String(), "inert-private-fixture") || strings.Contains(b.String(), "\u202e") {
			t.Fatal("raw finding text or invisible character leaked")
		}
		b.Reset()
		if e := Write(&b, r, "human"); e != nil || !strings.Contains(b.String(), "not a guarantee of safety") {
			t.Fatal("missing coverage disclaimer")
		}
	}
}

func TestRejectInconsistentReports(t *testing.T) {
	valid := func() Result {
		r := New("scan")
		r.RuleIdentity = RuleIdentity{SchemaVersion: 1, SHA256: Hash([]byte("rules")), Count: 3}
		r.Coverage.Complete = true
		r.Coverage.FilesSeen = 2
		r.Coverage.FilesScanned = 2
		for _, id := range preflightIDs {
			r.TestOutcomes = append(r.TestOutcomes, Check{ID: id, Outcome: "passed"})
		}
		r.Finish()
		return r
	}
	if e := valid().Validate(); e != nil {
		t.Fatal(e)
	}
	for _, f := range []func(*Result){
		func(r *Result) { r.Coverage.FilesScanned = 1 },
		func(r *Result) { r.Coverage.SkippedCount = 1 },
		func(r *Result) { r.TestOutcomes[0] = r.TestOutcomes[1] },
		func(r *Result) { r.TestOutcomes[0].Outcome = "failed" },
		func(r *Result) { r.RuleIdentity.SHA256 = "" },
		func(r *Result) { r.Failure = "runtime_preflight_failed" },
	} {
		r := valid()
		f(&r)
		var b bytes.Buffer
		if e := Write(&b, r, "json"); e == nil || b.Len() != 0 {
			t.Fatal("inconsistent report serialized")
		}
	}
}
