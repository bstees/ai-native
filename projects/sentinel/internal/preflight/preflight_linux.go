// Package preflight refuses native or weakly confined Linux execution before
// the scanner reads rules or target content. It is a gate, not an attestation
// that an arbitrary host can be trusted.
package preflight

import (
	"os"
	"strconv"
	"strings"
	"syscall"

	"sentinel/internal/report"
)

type snapshot struct {
	uid, gid                                                        int
	status, uidMap, gidMap, mounts, netdev, memory, pids, cpu, swap string
	env                                                             []string
	devices                                                         map[string]bool
	cloneDenied, clone3Denied, socketDenied, imageSafe              bool
}

func read(p string) string {
	b, e := os.ReadFile(p)
	if e != nil {
		return ""
	}
	return string(b)
}
func Run() (checks []report.Check, ok bool) {
	// These invalid-argument probes cannot create a subprocess or socket:
	// CLONE_SIGHAND without CLONE_VM is invalid, clone3 has no argument struct,
	// and AF_UNSPEC cannot create a stream socket. Require the profile's EPERM,
	// rather than accepting kernel EINVAL/EFAULT/EAFNOSUPPORT.
	_, _, cloneErr := syscall.RawSyscall(syscall.SYS_CLONE, uintptr(syscall.CLONE_SIGHAND), 0, 0)
	// Linux clone3 is 435 on the supported amd64/arm64 architectures.
	_, _, clone3Err := syscall.RawSyscall(435, 0, 0, 0)
	_, _, socketErr := syscall.RawSyscall(syscall.SYS_SOCKET, uintptr(syscall.AF_UNSPEC), uintptr(syscall.SOCK_STREAM), 0)
	return evaluate(snapshot{
		uid: os.Geteuid(), gid: os.Getegid(), status: read("/proc/self/status"),
		uidMap: read("/proc/self/uid_map"), gidMap: read("/proc/self/gid_map"),
		mounts: read("/proc/self/mountinfo"), netdev: read("/proc/net/dev"),
		memory: read("/sys/fs/cgroup/memory.max"), swap: read("/sys/fs/cgroup/memory.swap.max"), pids: read("/sys/fs/cgroup/pids.max"), cpu: read("/sys/fs/cgroup/cpu.max"),
		env: os.Environ(), devices: deviceNodes(), imageSafe: imageFilesSafe(), cloneDenied: cloneErr == syscall.EPERM, clone3Denied: clone3Err == syscall.EPERM, socketDenied: socketErr == syscall.EPERM,
	})
}
func statusField(s, key string) string {
	for _, line := range strings.Split(s, "\n") {
		if strings.HasPrefix(line, key+":") {
			return strings.TrimSpace(strings.TrimPrefix(line, key+":"))
		}
	}
	return ""
}
func capsZero(s string) bool {
	for _, k := range []string{"CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"} {
		f := statusField(s, k)
		n, e := strconv.ParseUint(f, 16, 64)
		if e != nil || n != 0 {
			return false
		}
	}
	return true
}
func mappedNoHostRoot(s string, id int) bool {
	found := false
	for _, line := range strings.Split(strings.TrimSpace(s), "\n") {
		f := strings.Fields(line)
		if len(f) != 3 {
			return false
		}
		inside, e1 := strconv.ParseUint(f[0], 10, 32)
		outside, e2 := strconv.ParseUint(f[1], 10, 32)
		count, e3 := strconv.ParseUint(f[2], 10, 32)
		if e1 != nil || e2 != nil || e3 != nil || outside == 0 || count == 0 || inside+count > 1<<32 || outside+count > 1<<32 {
			return false
		}
		if uint64(id) >= inside && uint64(id) < inside+count {
			found = true
		}
	}
	return found
}
func opt(list, key string) bool {
	for _, v := range strings.Split(list, ",") {
		if v == key {
			return true
		}
	}
	return false
}
func imageFilesSafe() bool {
	for p, mode := range map[string]os.FileMode{"/sentinel": 0555, "/rules/default.json": 0444} {
		info, e := os.Lstat(p)
		if e != nil || !info.Mode().IsRegular() || info.Mode().Perm() != mode {
			return false
		}
		stat, ok := info.Sys().(*syscall.Stat_t)
		if !ok || stat.Uid != 0 || stat.Gid != 0 {
			return false
		}
	}
	return true
}
func isOneOf(s string, allowed ...string) bool {
	for _, v := range allowed {
		if s == v {
			return true
		}
	}
	return false
}
func storageGenerated(root, name string) bool {
	// Podman v4.9.3 writes these specific files into its own container userdata
	// directory and bind mounts the individual file. Do not accept a host file
	// merely because it appears at an expected container-side destination.
	for _, driver := range []string{"overlay-containers", "vfs-containers"} {
		marker := "/" + driver + "/"
		i := strings.Index(root, marker)
		if i < 0 {
			continue
		}
		tail := strings.Split(root[i+len(marker):], "/")
		if len(tail) != 3 || len(tail[0]) != 64 || tail[1] != "userdata" || tail[2] != name {
			continue
		}
		valid := true
		for _, c := range tail[0] {
			if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
				valid = false
				break
			}
		}
		if valid {
			return true
		}
	}
	return false
}

// The rootless OCI runtime bind-mounts only these six standard character
// devices from its devtmpfs. Validate their kernel device identity, not names
// or permissions alone. All other devices and arbitrary bind mounts fail.
var standardDevices = map[string][2]uint64{
	"/dev/null": {1, 3}, "/dev/zero": {1, 5}, "/dev/full": {1, 7},
	"/dev/random": {1, 8}, "/dev/urandom": {1, 9}, "/dev/tty": {5, 0},
}
var maskedNullPaths = []string{"/proc/kcore", "/proc/keys", "/proc/latency_stats", "/proc/sched_debug", "/proc/timer_list", "/proc/timer_stats"}

func charDevice(p string, major, minor uint64) bool {
	info, e := os.Lstat(p)
	if e != nil {
		return false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st.Mode&syscall.S_IFMT != syscall.S_IFCHR {
		return false
	}
	// Linux new_encode_dev layout: 12-bit major and 20-bit minor.
	d := uint64(st.Rdev)
	return ((d>>8)&0xfff)|((d>>32)&0xfffff000) == major &&
		((d&0xff)|((d>>12)&0xffffff00)) == minor
}
func deviceNodes() map[string]bool {
	result := map[string]bool{}
	for p, number := range standardDevices {
		result[p] = charDevice(p, number[0], number[1])
	}
	for _, p := range maskedNullPaths {
		result[p] = charDevice(p, 1, 3)
	}
	return result
}
func deviceSource(fs, source string) bool {
	return (fs == "devtmpfs" && isOneOf(source, "udev", "devtmpfs")) || (fs == "tmpfs" && source == "tmpfs")
}
func mountChecks(s string, devices map[string]bool) (rootRO, targetRO, extrasOK bool) {
	if s == "" {
		return false, false, false
	}
	extrasOK = true
	seen := map[string]bool{}
	for _, line := range strings.Split(strings.TrimSpace(s), "\n") {
		f := strings.Fields(line)
		if len(f) < 10 {
			extrasOK = false
			continue
		}
		split := 6
		for split < len(f) && f[split] != "-" {
			split++
		}
		if split+3 >= len(f) {
			extrasOK = false
			continue
		}
		root, p, fs, source := f[3], f[4], f[split+1], f[split+2]
		ro := opt(f[5], "ro")
		if seen[p] {
			extrasOK = false
			continue
		}
		seen[p] = true
		valid := false
		switch p {
		case "/":
			rootRO = ro && root == "/" && isOneOf(fs, "overlay", "fuse-overlayfs", "fuse.fuse-overlayfs") && isOneOf(source, "overlay", "fuse-overlayfs", "fuse.fuse-overlayfs")
			valid = rootRO
		case "/target":
			targetRO = ro && root != "/" && strings.HasPrefix(root, "/") && isOneOf(fs, "ext4", "xfs", "btrfs") && strings.HasPrefix(source, "/dev/") && opt(f[5], "noexec") && opt(f[5], "nodev") && opt(f[5], "nosuid")
			valid = targetRO
		case "/proc":
			valid = root == "/" && fs == "proc" && source == "proc"
		case "/proc/asound", "/proc/bus", "/proc/fs", "/proc/irq", "/proc/sys", "/proc/sysrq-trigger":
			valid = ro && root == strings.TrimPrefix(p, "/proc") && fs == "proc" && source == "proc"
		case "/proc/acpi", "/proc/scsi", "/sys/firmware", "/sys/fs/selinux", "/sys/devices/virtual/powercap", "/sys/dev/block":
			valid = ro && root == "/" && fs == "tmpfs" && source == "tmpfs"
		case "/proc/kcore", "/proc/keys", "/proc/latency_stats", "/proc/sched_debug", "/proc/timer_list", "/proc/timer_stats":
			// OCI may bind-mask these files with /dev/null. It is not persistent storage.
			valid = ro && root == "/null" && deviceSource(fs, source) && devices[p]
		case "/sys":
			valid = ro && root == "/" && fs == "sysfs" && source == "sysfs"
		case "/sys/fs/cgroup":
			valid = ro && root == "/" && fs == "cgroup2" && isOneOf(source, "cgroup", "cgroup2")
		case "/dev":
			valid = ro && root == "/" && fs == "tmpfs" && source == "tmpfs"
		case "/dev/null", "/dev/zero", "/dev/full", "/dev/random", "/dev/urandom", "/dev/tty":
			valid = root == strings.TrimPrefix(p, "/dev") && deviceSource(fs, source) && devices[p]
		case "/dev/pts":
			valid = root == "/" && fs == "devpts" && source == "devpts"
		case "/dev/mqueue":
			valid = root == "/" && fs == "mqueue" && source == "mqueue"
		case "/dev/shm":
			valid = ro && root == "/" && fs == "tmpfs" && isOneOf(source, "shm", "tmpfs")
		case "/etc/hostname", "/run/.containerenv":
			name := "hostname"
			if p == "/run/.containerenv" {
				name = ".containerenv"
			}
			valid = ro && storageGenerated(root, name) && ((isOneOf(fs, "ext4", "xfs", "btrfs") && strings.HasPrefix(source, "/dev/")) || (fs == "tmpfs" && source == "tmpfs"))
		}
		if !valid {
			extrasOK = false
		}
	}
	extrasOK = extrasOK && seen["/proc"] && seen["/sys"] && seen["/sys/fs/cgroup"] && seen["/dev"]
	return
}
func onlyLoopback(s string) bool {
	seen := false
	for _, line := range strings.Split(s, "\n") {
		if i := strings.IndexByte(line, ':'); i >= 0 {
			if strings.TrimSpace(line[:i]) != "lo" {
				return false
			}
			seen = true
		}
	}
	return seen
}
func finite(s string, max uint64) bool {
	n, e := strconv.ParseUint(strings.TrimSpace(s), 10, 64)
	return e == nil && n > 0 && n <= max
}
func cpuBound(s string) bool {
	f := strings.Fields(s)
	if len(f) != 2 {
		return false
	}
	q, e := strconv.ParseUint(f[0], 10, 64)
	p, e2 := strconv.ParseUint(f[1], 10, 64)
	return e == nil && e2 == nil && q > 0 && p > 0 && q <= p
}
func envOK(env []string) bool {
	allowed := map[string]string{"HOME": "/nonexistent", "PATH": "/", "TERM": "dumb", "TZ": "UTC", "HOSTNAME": "sentinel", "container": "podman"}
	for _, raw := range env {
		k, v, ok := strings.Cut(raw, "=")
		want, known := allowed[k]
		if !ok || !known || v != want {
			return false
		}
	}
	return true
}
func evaluate(s snapshot) ([]report.Check, bool) {
	root, target, extras := mountChecks(s.mounts, s.devices)
	all := true
	checks := []report.Check{}
	add := func(id string, passed bool) {
		o := "passed"
		if !passed {
			o = "failed"
			all = false
		}
		checks = append(checks, report.Check{ID: id, Outcome: o})
	}
	add("SNT-P001-nonroot", s.uid == 65532 && s.gid == 65532)
	add("SNT-P002-rootless-maps", mappedNoHostRoot(s.uidMap, s.uid) && mappedNoHostRoot(s.gidMap, s.gid))
	add("SNT-P003-capabilities", capsZero(s.status))
	add("SNT-P004-nnp-seccomp", statusField(s.status, "NoNewPrivs") == "1" && statusField(s.status, "Seccomp") == "2")
	add("SNT-P005-readonly-mounts", root && target && extras && s.imageSafe)
	add("SNT-P006-netns", onlyLoopback(s.netdev) && s.socketDenied)
	add("SNT-P007-process-denial", s.cloneDenied && s.clone3Denied)
	add("SNT-P008-cgroup-limits", finite(s.memory, 256<<20) && finite(s.pids, 64) && cpuBound(s.cpu) && strings.TrimSpace(s.swap) == "0")
	add("SNT-P009-environment", envOK(s.env))
	return checks, all
}
