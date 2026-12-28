//go:build linux && (amd64 || arm64)

// Sentinel's Linux entry point. The scanner cannot read rules or input until
// the mandatory runtime preflight succeeds.
package main

import (
	"flag"
	"fmt"
	"os"
	"sentinel/internal/preflight"
	"sentinel/internal/report"
	"sentinel/internal/scan"
)

func fail(op, format, reason string, checks []report.Check) int {
	r := report.New(op)
	r.Failure = reason
	r.TestOutcomes = checks
	r.Finish()
	if e := report.Write(os.Stdout, r, format); e != nil {
		fmt.Fprintln(os.Stderr, "report failure")
		return 3
	}
	return r.ExitCode()
}
func run() int {
	args := os.Args[1:]
	if len(args) == 0 || (args[0] != "scan" && args[0] != "inspect") {
		fmt.Fprintln(os.Stderr, "usage: sentinel scan /target [--format json|human] | sentinel inspect [--format json|human]")
		return 2
	}
	op := args[0]
	args = args[1:]
	// Launcher translates the caller's explicitly chosen scan directory to /target.
	if op == "scan" {
		if len(args) == 0 || args[0] != "/target" {
			fmt.Fprintln(os.Stderr, "scan requires confined /target")
			return 2
		}
		args = args[1:]
	}
	lim := scan.DefaultLimits()
	f := flag.NewFlagSet(op, flag.ContinueOnError)
	f.SetOutput(os.Stderr)
	format := f.String("format", "human", "report format")
	f.Int64Var(&lim.MaxFileBytes, "max-file-bytes", lim.MaxFileBytes, "maximum per-file/input bytes")
	f.IntVar(&lim.MaxFiles, "max-files", lim.MaxFiles, "maximum entries scanned")
	f.Int64Var(&lim.MaxTotalBytes, "max-total-bytes", lim.MaxTotalBytes, "maximum total input bytes")
	if f.Parse(args) != nil || f.NArg() != 0 || (*format != "human" && *format != "json") {
		return 2
	}
	checks, ok := preflight.Run()
	if !ok {
		return fail(op, *format, "runtime_preflight_failed", checks)
	}
	if !lim.Valid() {
		return fail(op, *format, "invalid_limits", checks)
	}
	ruleFile, e := os.Open("/rules/default.json")
	if e != nil {
		return fail(op, *format, "rule_open_failed", checks)
	}
	rules, e := scan.ParseRules(ruleFile)
	ruleFile.Close()
	if e != nil {
		return fail(op, *format, "malformed_rules", checks)
	}
	var r report.Result
	if op == "scan" {
		r = scan.Scan("/target", rules, lim)
	} else {
		r = scan.Inspect(os.Stdin, rules, lim)
	}
	r.TestOutcomes = checks
	if err := report.Write(os.Stdout, r, *format); err != nil {
		fmt.Fprintln(os.Stderr, "report failure")
		return 3
	}
	return r.ExitCode()
}
func main() { os.Exit(run()) }
