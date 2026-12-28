// Package scan treats all input as inert bytes. It never loads target instructions,
// executes target files, follows symlinks intentionally, or opens network connections.
package scan

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"sentinel/internal/report"
)

const MaxRuleBytes = 256 * 1024
const maxFindings = 5000
const maxSkipDetails = 1000
const maxEntries = 50000
const maxDepth = 64

type Limits struct {
	MaxFileBytes  int64
	MaxFiles      int
	MaxTotalBytes int64
}

func DefaultLimits() Limits { return Limits{2 << 20, 20000, 128 << 20} }
func (l Limits) Valid() bool {
	d := DefaultLimits()
	return l.MaxFileBytes > 0 && l.MaxFileBytes <= d.MaxFileBytes && l.MaxFiles > 0 && l.MaxFiles <= d.MaxFiles && l.MaxTotalBytes > 0 && l.MaxTotalBytes <= d.MaxTotalBytes
}

type Rule struct {
	ID       string   `json:"id"`
	Severity string   `json:"severity"`
	Kind     string   `json:"kind"`
	Literals []string `json:"literals,omitempty"`
}
type Rules struct {
	SchemaVersion int    `json:"schemaVersion"`
	Rules         []Rule `json:"rules"`
	identity      report.RuleIdentity
}

var idPattern = regexp.MustCompile("^SNT-R[0-9]{3}$")

// uniqueKeys rejects duplicate keys at every level and all trailing JSON.
func uniqueKeys(d *json.Decoder, depth int) error {
	if depth > 20 {
		return errors.New("nested rules")
	}
	t, e := d.Token()
	if e != nil {
		return e
	}
	switch t {
	case json.Delim('{'):
		seen := map[string]bool{}
		for d.More() {
			key, e := d.Token()
			if e != nil {
				return e
			}
			s, ok := key.(string)
			if !ok || seen[s] {
				return errors.New("duplicate rule key")
			}
			seen[s] = true
			if e = uniqueKeys(d, depth+1); e != nil {
				return e
			}
		}
		_, e = d.Token()
		return e
	case json.Delim('['):
		for d.More() {
			if e = uniqueKeys(d, depth+1); e != nil {
				return e
			}
		}
		_, e = d.Token()
		return e
	}
	return nil
}
func ParseRules(rd io.Reader) (Rules, error) {
	var out Rules
	data, err := io.ReadAll(io.LimitReader(rd, MaxRuleBytes+1))
	if err != nil || len(data) > MaxRuleBytes || !utf8.Valid(data) {
		return out, errors.New("invalid or oversized rules")
	}
	tokens := json.NewDecoder(bytes.NewReader(data))
	if uniqueKeys(tokens, 0) != nil {
		return out, errors.New("malformed or duplicate rule JSON")
	}
	if _, err = tokens.Token(); err != io.EOF {
		return out, errors.New("trailing rule JSON")
	}
	// JSON field names are case-sensitive in the declarative schema; encoding/json
	// otherwise accepts case-insensitive aliases. Enforce exact field names.
	var raw map[string]json.RawMessage
	if err = json.Unmarshal(data, &raw); err != nil || len(raw) != 2 || raw["schemaVersion"] == nil || raw["rules"] == nil {
		return out, errors.New("invalid rule envelope")
	}
	var ruleObjects []map[string]json.RawMessage
	if err = json.Unmarshal(raw["rules"], &ruleObjects); err != nil {
		return out, errors.New("invalid rules list")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err = d.Decode(&out); err != nil || out.SchemaVersion != 1 || len(out.Rules) < 1 || len(out.Rules) > 100 {
		return Rules{}, errors.New("invalid rules schema")
	}
	seen := map[string]bool{}
	for i, r := range out.Rules {
		fields := ruleObjects[i]
		if fields["id"] == nil || fields["severity"] == nil || fields["kind"] == nil {
			return Rules{}, errors.New("invalid rule keys")
		}
		if len(fields) != 3 && len(fields) != 4 {
			return Rules{}, errors.New("invalid rule fields")
		}
		if !idPattern.MatchString(r.ID) || seen[r.ID] || (r.Severity != "block" && r.Severity != "review") {
			return Rules{}, errors.New("invalid rule identity")
		}
		seen[r.ID] = true
		switch r.Kind {
		case "ascii_literal":
			if fields["literals"] == nil || len(fields) != 4 || len(r.Literals) < 1 || len(r.Literals) > 30 {
				return Rules{}, errors.New("invalid literal count")
			}
			literals := map[string]bool{}
			for _, s := range r.Literals {
				if len(s) < 3 || len(s) > 128 {
					return Rules{}, errors.New("invalid literal length")
				}
				for _, b := range []byte(s) {
					if b < 32 || b > 126 {
						return Rules{}, errors.New("non-ASCII literal")
					}
				}
				key := strings.ToLower(s)
				if literals[key] {
					return Rules{}, errors.New("duplicate literal")
				}
				literals[key] = true
			}
		case "unicode_hidden":
			if fields["literals"] != nil || len(fields) != 3 {
				return Rules{}, errors.New("unicode rule cannot have literals")
			}
		default:
			return Rules{}, errors.New("unsupported rule kind")
		}
	}
	sort.Slice(out.Rules, func(i, j int) bool { return out.Rules[i].ID < out.Rules[j].ID })
	out.identity = report.RuleIdentity{SchemaVersion: 1, SHA256: report.Hash(data), Count: len(out.Rules)}
	return out, nil
}
func (r Rules) Identity() report.RuleIdentity { return r.identity }

type scanner struct {
	rules     Rules
	limits    Limits
	result    report.Result
	digest    hash.Hash
	entries   int
	bytesRead int64
	exhausted bool
}

func newScanner(op string, r Rules, l Limits) *scanner {
	s := &scanner{rules: r, limits: l, result: report.New(op), digest: sha256.New()}
	s.result.RuleIdentity = r.Identity()
	s.result.Coverage.Complete = l.Valid() && r.identity.Count > 0
	if !s.result.Coverage.Complete {
		s.result.Failure = "invalid_rules_or_limits"
	}
	return s
}
func (s *scanner) skip(p, reason string) {
	s.result.Coverage.Complete = false
	s.result.Coverage.SkippedCount++
	if len(s.result.Skipped) < maxSkipDetails {
		s.result.Skipped = append(s.result.Skipped, report.Skipped{Path: report.SafePath(p), Reason: reason})
	}
}
func (s *scanner) finish(start time.Time) report.Result {
	s.result.ElapsedMS = time.Since(start).Milliseconds()
	s.result.Coverage.Fingerprint = hex.EncodeToString(s.digest.Sum(nil))
	s.result.Finish()
	return s.result
}
func asciiLower(b []byte) []byte {
	out := append([]byte(nil), b...)
	for i, c := range out {
		if c >= 'A' && c <= 'Z' {
			out[i] = c + 32
		}
	}
	return out
}
func (s *scanner) scanBytes(label string, data []byte) {
	if !utf8.Valid(data) {
		s.skip(label, "non_utf8")
		return
	}
	if int64(len(data)) > s.limits.MaxTotalBytes-s.result.Coverage.BytesScanned {
		s.skip(label, "total_byte_limit")
		s.exhausted = true
		return
	}
	s.result.Coverage.FilesScanned++
	s.result.Coverage.BytesScanned += int64(len(data))
	fingerprint := report.Hash(data)
	fmt.Fprintf(s.digest, "%d:%s:%s\n", len(label), label, fingerprint)
	type hit struct {
		rule Rule
		off  int
	}
	hits := []hit{}
	positions := map[int]bool{}
	saturated := false
	add := func(r Rule, off int) {
		if positions[off] {
			return
		}
		positions[off] = true
		if len(hits)+len(s.result.Findings) >= maxFindings {
			saturated = true
			return
		}
		hits = append(hits, hit{r, off})
	}
	lower := asciiLower(data)
	for _, r := range s.rules.Rules {
		positions = map[int]bool{}
		if r.Kind == "unicode_hidden" {
			for i, x := range string(data) {
				if unicode.Is(unicode.Cf, x) || (unicode.IsControl(x) && x != '\n' && x != '\r' && x != '\t') {
					add(r, i)
					if saturated {
						break
					}
				}
			}
		} else {
			for _, literal := range r.Literals {
				q := asciiLower([]byte(literal))
				for at := 0; at < len(data); {
					idx := bytes.Index(lower[at:], q)
					if idx < 0 {
						break
					}
					add(r, at+idx)
					at += idx + 1
					if saturated {
						break
					}
				}
				if saturated {
					break
				}
			}
		}
		if saturated {
			break
		}
	}
	// Calculate locations in one linear pass, not quadratic repeated scans.
	sort.Slice(hits, func(i, j int) bool {
		if hits[i].off != hits[j].off {
			return hits[i].off < hits[j].off
		}
		return hits[i].rule.ID < hits[j].rule.ID
	})
	line, col, prev := 1, 1, 0
	for _, h := range hits {
		for prev < h.off {
			if data[prev] == '\n' {
				line++
				col = 1
			} else {
				col++
			}
			prev++
		}
		id := report.Hash([]byte(fmt.Sprintf("%s\x00%s\x00%s\x00%d", h.rule.ID, label, fingerprint, h.off)))
		s.result.Findings = append(s.result.Findings, report.Finding{ID: id, RuleID: h.rule.ID, Severity: h.rule.Severity, Path: report.SafePath(label), Offset: h.off, Line: line, Column: col})
	}
	if saturated {
		s.skip(label, "finding_limit")
		s.exhausted = true
	}
}
func Inspect(rd io.Reader, r Rules, l Limits) report.Result {
	start := time.Now()
	s := newScanner("inspect", r, l)
	if s.result.Failure != "" {
		return s.finish(start)
	}
	s.result.Coverage.FilesSeen = 1
	max := min(l.MaxFileBytes, l.MaxTotalBytes)
	data, err := io.ReadAll(io.LimitReader(rd, max+1))
	if err != nil {
		s.skip("stdin", "read_error")
	} else if int64(len(data)) > max {
		s.skip("stdin", "file_byte_limit")
	} else {
		s.scanBytes("stdin", data)
	}
	return s.finish(start)
}

// rootFromFD builds an anchored os.Root through the OS-provided descriptor
// link to our still-open file, never through a name supplied by the target.
func rootFromFD(f *os.File, before fs.FileInfo) (*os.Root, error) {
	prefix := "/proc/self/fd/"
	if runtime.GOOS == "darwin" {
		prefix = "/dev/fd/"
	}
	r, e := os.OpenRoot(prefix + strconv.FormatUint(uint64(f.Fd()), 10))
	if e != nil {
		return nil, e
	}
	now, e := r.Stat(".")
	if e != nil || !same(before, now) {
		r.Close()
		return nil, errors.New("directory identity changed")
	}
	return r, nil
}
func openChildDir(r *os.Root, name string, before fs.FileInfo) (*os.Root, error) {
	// Always one component, so the kernel O_NOFOLLOW applies to the only target name.
	if name == "" || name == "." || name == ".." || strings.Contains(name, "/") {
		return nil, errors.New("invalid component")
	}
	f, e := r.OpenFile(name, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	opened, e := f.Stat()
	if e != nil || !same(before, opened) || !opened.IsDir() {
		return nil, errors.New("directory changed")
	}
	return rootFromFD(f, opened)
}
func openScanRoot(dir string) (*os.Root, error) {
	absolute, e := filepath.Abs(dir)
	if e != nil {
		return nil, e
	}
	f, e := os.OpenFile("/", os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW, 0)
	if e != nil {
		return nil, e
	}
	before, e := f.Stat()
	if e != nil {
		f.Close()
		return nil, e
	}
	r, e := rootFromFD(f, before)
	f.Close()
	if e != nil {
		return nil, e
	}
	for _, component := range strings.Split(strings.TrimPrefix(absolute, "/"), "/") {
		if component == "" {
			continue
		}
		info, e := r.Lstat(component)
		if e != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			r.Close()
			return nil, errors.New("invalid root component")
		}
		child, e := openChildDir(r, component, info)
		r.Close()
		if e != nil {
			return nil, e
		}
		r = child
	}
	return r, nil
}
func Scan(dir string, r Rules, l Limits) report.Result {
	start := time.Now()
	s := newScanner("scan", r, l)
	if s.result.Failure != "" {
		return s.finish(start)
	}
	root, e := openScanRoot(dir)
	if e != nil {
		s.skip(".", "invalid_root")
		return s.finish(start)
	}
	defer root.Close()
	before, e := root.Stat(".")
	if e != nil {
		s.skip(".", "root_stat_error")
		return s.finish(start)
	}
	s.walk(root, ".", 0)
	final, e := openScanRoot(dir)
	if e != nil {
		s.skip(".", "root_changed")
	} else {
		after, e := final.Stat(".")
		final.Close()
		if e != nil || !same(before, after) {
			s.skip(".", "root_changed")
		}
	}
	return s.finish(start)
}
func same(a, b fs.FileInfo) bool {
	return os.SameFile(a, b) && a.Mode() == b.Mode() && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}
func (s *scanner) walk(root *os.Root, name string, depth int) {
	if s.exhausted {
		return
	}
	if depth > maxDepth {
		s.skip(name, "depth_limit")
		return
	}
	before, err := root.Lstat(".")
	if err != nil {
		s.skip(name, "stat_error")
		return
	}
	if !before.IsDir() {
		s.skip(name, "directory_changed")
		return
	}
	f, err := root.OpenFile(".", os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		s.skip(name, "directory_open_error")
		return
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !same(before, opened) {
		s.skip(name, "directory_changed")
		return
	}
	var children []fs.DirEntry
	for {
		part, err := f.ReadDir(128)
		s.entries += len(part)
		if s.entries > maxEntries {
			s.skip(name, "entry_limit")
			s.exhausted = true
			return
		}
		children = append(children, part...)
		if err == io.EOF {
			break
		}
		if err != nil {
			s.skip(name, "directory_read_error")
			return
		}
	}
	sort.Slice(children, func(i, j int) bool { return children[i].Name() < children[j].Name() })
	for _, child := range children {
		p := path.Join(name, child.Name())
		if s.exhausted {
			break
		}
		info, err := root.Lstat(child.Name())
		if err != nil {
			s.skip(p, "stat_error")
			continue
		}
		switch {
		case info.Mode()&os.ModeSymlink != 0:
			s.result.Coverage.FilesSeen++
			s.skip(p, "symlink")
			if s.result.Coverage.FilesSeen > s.limits.MaxFiles {
				s.exhausted = true
			}
		case info.IsDir():
			sub, e := openChildDir(root, child.Name(), info)
			if e != nil {
				s.skip(p, "directory_open_error")
				continue
			}
			s.walk(sub, p, depth+1)
			sub.Close()
			after, e := root.Lstat(child.Name())
			if e != nil || !same(info, after) {
				s.skip(p, "directory_changed")
			}
		case info.Mode().IsRegular():
			s.readFile(root, child.Name(), p, info)
		default:
			s.result.Coverage.FilesSeen++
			s.skip(p, "non_regular")
			if s.result.Coverage.FilesSeen > s.limits.MaxFiles {
				s.exhausted = true
			}
		}
	}
	after, err := root.Lstat(".")
	if err != nil || !same(before, after) {
		s.skip(name, "directory_changed")
	}
}
func (s *scanner) readFile(root *os.Root, name, p string, before fs.FileInfo) {
	s.result.Coverage.FilesSeen++
	if s.result.Coverage.FilesSeen > s.limits.MaxFiles {
		s.skip(p, "file_count_limit")
		s.exhausted = true
		return
	}
	remaining := s.limits.MaxTotalBytes - s.bytesRead
	if before.Size() > s.limits.MaxFileBytes {
		s.skip(p, "file_byte_limit")
		return
	}
	if before.Size() > remaining {
		s.skip(p, "total_byte_limit")
		s.exhausted = true
		return
	}
	f, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		s.skip(p, "file_open_error")
		return
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !same(before, opened) {
		s.skip(p, "file_changed")
		return
	}
	max := min(s.limits.MaxFileBytes, remaining)
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	s.bytesRead += int64(len(data))
	if err != nil {
		s.skip(p, "read_error")
		return
	}
	if int64(len(data)) > max {
		s.skip(p, "file_byte_limit")
		return
	}
	after, err := root.Lstat(name)
	if err != nil || !same(before, after) || int64(len(data)) != before.Size() {
		s.skip(p, "file_changed")
		return
	}
	s.scanBytes(p, data)
}
