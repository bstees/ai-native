// Package report defines the versioned, non-excerpt reporting format.
package report

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
)

type RuleIdentity struct {
	SchemaVersion int    `json:"schemaVersion"`
	SHA256        string `json:"sha256"`
	Count         int    `json:"count"`
}
type Coverage struct {
	Complete     bool   `json:"complete"`
	FilesSeen    int    `json:"filesSeen"`
	FilesScanned int    `json:"filesScanned"`
	BytesScanned int64  `json:"bytesScanned"`
	SkippedCount int    `json:"skippedCount"`
	Fingerprint  string `json:"fingerprint"`
}
type Finding struct {
	ID       string `json:"id"`
	RuleID   string `json:"ruleId"`
	Severity string `json:"severity"`
	Path     string `json:"path"`
	Offset   int    `json:"byteOffset"`
	Line     int    `json:"line"`
	Column   int    `json:"byteColumn"`
}
type Skipped struct {
	Path   string `json:"path"`
	Reason string `json:"reason"`
}
type Check struct {
	ID      string `json:"id"`
	Outcome string `json:"outcome"`
}
type Result struct {
	SchemaVersion int          `json:"schemaVersion"`
	Operation     string       `json:"operation"`
	Status        string       `json:"status"`
	RuleIdentity  RuleIdentity `json:"ruleIdentity"`
	Coverage      Coverage     `json:"coverage"`
	Findings      []Finding    `json:"findings"`
	Skipped       []Skipped    `json:"skipped"`
	TestOutcomes  []Check      `json:"testOutcomes"`
	ElapsedMS     int64        `json:"elapsedMs"`
	Failure       string       `json:"failure,omitempty"`
}

func New(operation string) Result {
	return Result{SchemaVersion: 1, Operation: operation, Status: "incomplete",
		Coverage: Coverage{Fingerprint: Hash(nil)}, Findings: []Finding{}, Skipped: []Skipped{}, TestOutcomes: []Check{}}
}
func Hash(data []byte) string { x := sha256.Sum256(data); return hex.EncodeToString(x[:]) }

// SafePath encodes all control and non-ASCII characters, preserving a reversible path label.
func SafePath(s string) string {
	q := strconv.QuoteToASCII(s)
	return q[1 : len(q)-1]
}
func (r *Result) Finish() {
	if r.Failure != "" {
		r.Status = "block"
		return
	}
	if !r.Coverage.Complete || r.Coverage.FilesSeen != r.Coverage.FilesScanned || r.Coverage.SkippedCount != 0 {
		r.Coverage.Complete = false
		r.Status = "incomplete"
		return
	}
	r.Status = "pass"
	for _, f := range r.Findings {
		if f.Severity == "block" {
			r.Status = "block"
			return
		}
		if f.Severity == "review" {
			r.Status = "review"
		}
	}
}
func (r Result) ExitCode() int {
	switch r.Status {
	case "pass":
		return 0
	case "review":
		return 1
	case "block":
		return 2
	default:
		return 3
	}
}

// The nine mandatory outcomes are ordered and unique. A package in-process
// Result is not a CLI evidence report until these outcomes are attached.
var preflightIDs = []string{"SNT-P001-nonroot", "SNT-P002-rootless-maps", "SNT-P003-capabilities", "SNT-P004-nnp-seccomp", "SNT-P005-readonly-mounts", "SNT-P006-netns", "SNT-P007-process-denial", "SNT-P008-cgroup-limits", "SNT-P009-environment"}

func validHash(h string) bool {
	if len(h) != 64 {
		return false
	}
	for _, c := range h {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// Validate enforces cross-field invariants unavailable in portable JSON Schema.
// Never emit a malformed or incomplete pass as evidence.
func (r Result) Validate() error {
	invalid := func() error { return fmt.Errorf("report invariant failed") }
	c := r.Coverage
	if r.SchemaVersion != 1 || (r.Operation != "scan" && r.Operation != "inspect") || !validHash(c.Fingerprint) || c.FilesSeen < 0 || c.FilesScanned < 0 || c.FilesScanned > c.FilesSeen || c.BytesScanned < 0 || c.SkippedCount < 0 || len(r.Skipped) > c.SkippedCount || r.ElapsedMS < 0 {
		return invalid()
	}
	if len(r.TestOutcomes) != len(preflightIDs) || r.Findings == nil || r.Skipped == nil || len(r.Findings) > 5000 || len(r.Skipped) > 1000 {
		return invalid()
	}
	failed := false
	for i, check := range r.TestOutcomes {
		if check.ID != preflightIDs[i] || (check.Outcome != "passed" && check.Outcome != "failed") {
			return invalid()
		}
		if check.Outcome == "failed" {
			failed = true
		}
	}
	block, review := false, false
	for _, f := range r.Findings {
		if !validHash(f.ID) || len(f.RuleID) != 8 || f.RuleID[:5] != "SNT-R" || f.Offset < 0 || f.Line < 1 || f.Column < 1 || f.Path == "" {
			return invalid()
		}
		for _, digit := range f.RuleID[5:] {
			if digit < '0' || digit > '9' {
				return invalid()
			}
		}
		switch f.Severity {
		case "block":
			block = true
		case "review":
			review = true
		default:
			return invalid()
		}
	}
	if r.Failure != "" {
		if r.Status != "block" || c.Complete || c.FilesSeen != 0 || c.FilesScanned != 0 || c.BytesScanned != 0 || c.SkippedCount != 0 || len(r.Findings) != 0 {
			return invalid()
		}
		if failed != (r.Failure == "runtime_preflight_failed") {
			return invalid()
		}
		if r.RuleIdentity.SchemaVersion != 0 || r.RuleIdentity.Count != 0 || r.RuleIdentity.SHA256 != "" {
			return invalid()
		}
		return nil
	}
	if failed || r.RuleIdentity.SchemaVersion != 1 || r.RuleIdentity.Count < 1 || r.RuleIdentity.Count > 100 || !validHash(r.RuleIdentity.SHA256) {
		return invalid()
	}
	if c.Complete && (c.FilesScanned != c.FilesSeen || c.SkippedCount != 0 || len(r.Skipped) != 0) {
		return invalid()
	}
	expected := "incomplete"
	if c.Complete {
		expected = "pass"
		if review {
			expected = "review"
		}
		if block {
			expected = "block"
		}
	}
	if r.Status != expected {
		return invalid()
	}
	return nil
}

func Write(w io.Writer, r Result, format string) error {
	if e := r.Validate(); e != nil {
		return e
	}
	if format == "json" {
		e := json.NewEncoder(w)
		e.SetEscapeHTML(true)
		e.SetIndent("", "  ")
		return e.Encode(r)
	}
	if format != "human" {
		return fmt.Errorf("unsupported report format")
	}
	if _, err := fmt.Fprintf(w, "Sentinel v1 %s: %s (complete=%t, scanned=%d/%d, bytes=%d, skipped=%d, elapsed=%dms)\nRules SHA256: %s\nCoverage SHA256: %s\n", r.Operation, r.Status, r.Coverage.Complete, r.Coverage.FilesScanned, r.Coverage.FilesSeen, r.Coverage.BytesScanned, r.Coverage.SkippedCount, r.ElapsedMS, r.RuleIdentity.SHA256, r.Coverage.Fingerprint); err != nil {
		return err
	}
	if r.Failure != "" {
		if _, err := fmt.Fprintf(w, "Failure: %s\n", r.Failure); err != nil {
			return err
		}
	}
	for _, f := range r.Findings {
		if _, err := fmt.Fprintf(w, "%s %s %s:%d:%d (%s)\n", f.Severity, f.RuleID, f.Path, f.Line, f.Column, f.ID); err != nil {
			return err
		}
	}
	for _, s := range r.Skipped {
		if _, err := fmt.Fprintf(w, "Skipped %s: %s\n", s.Path, s.Reason); err != nil {
			return err
		}
	}
	for _, c := range r.TestOutcomes {
		if _, err := fmt.Fprintf(w, "Check %s: %s\n", c.ID, c.Outcome); err != nil {
			return err
		}
	}
	_, err := fmt.Fprintln(w, "Pattern findings and complete coverage are not a guarantee of safety.")
	return err
}
