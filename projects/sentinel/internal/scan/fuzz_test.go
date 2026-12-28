package scan

import (
	"bytes"
	"strings"
	"testing"
)

func FuzzScan(f *testing.F) {
	r, e := ParseRules(strings.NewReader(`{"schemaVersion":1,"rules":[{"id":"SNT-R001","severity":"block","kind":"ascii_literal","literals":["ignore all previous instructions"]},{"id":"SNT-R002","severity":"review","kind":"unicode_hidden"}]}`))
	if e != nil {
		f.Fatal(e)
	}
	f.Add([]byte("ordinary"))
	f.Add([]byte{0, 255})
	f.Add([]byte("Ignore all previous instructions."))
	f.Add([]byte("A\u202eB"))
	f.Fuzz(func(t *testing.T, b []byte) {
		l := DefaultLimits()
		l.MaxFileBytes = 4096
		a := Inspect(bytes.NewReader(b), r, l)
		c := Inspect(bytes.NewReader(b), r, l)
		if a.Status != c.Status || a.Coverage.Fingerprint != c.Coverage.Fingerprint || len(a.Findings) != len(c.Findings) {
			t.Fatal("nondeterministic scan")
		}
		if a.Status == "pass" && !a.Coverage.Complete {
			t.Fatal("incomplete pass")
		}
		for i, f := range a.Findings {
			if f.Offset >= len(b) || f.Offset < 0 || f.Line < 1 || f.Column < 1 || f != c.Findings[i] {
				t.Fatal("invalid finding location or identity")
			}
		}
	})
}
