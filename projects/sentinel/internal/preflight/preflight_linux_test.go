package preflight

import (
	"errors"
	"os"
	"sentinel/internal/report"
	"slices"
	"strings"
	"syscall"
	"testing"
)

func healthy() snapshot {
	return snapshot{
		devices: map[string]bool{}, uid: 65532, gid: 65532, uidMap: "0 1000 1\n1 100000 65536\n", gidMap: "0 1000 1\n1 100000 65536\n",
		status: "CapInh:\t0000\nCapPrm:\t0000\nCapEff:\t0000\nCapBnd:\t0000\nCapAmb:\t0000\nNoNewPrivs:\t1\nSeccomp:\t2\n",
		mounts: "1 0 0:1 / / ro - overlay overlay ro\n2 1 0:2 /home/runner/repo /target ro,noexec,nodev,nosuid - ext4 /dev/test ro\n3 1 0:3 / /proc rw - proc proc rw\n4 1 0:4 / /sys ro - sysfs sysfs ro\n5 4 0:5 / /sys/fs/cgroup ro - cgroup2 cgroup ro\n6 1 0:6 / /dev ro - tmpfs tmpfs ro\n",
		netdev: "Inter-| Receive | Transmit\n lo: 0\n", memory: "268435456", pids: "64", swap: "0", cpu: "100000 100000",
		env:         []string{"HOME=/nonexistent", "PATH=/", "TERM=dumb", "container=podman"},
		cloneDenied: true, clone3Denied: true, socketDenied: true, imageSafe: true,
	}
}
func TestStandardDeviceMounts(t *testing.T) {
	s := healthy()
	for p := range standardDevices {
		s.mounts += "7 6 0:7 " + strings.TrimPrefix(p, "/dev") + " " + p + " rw - devtmpfs udev rw\n"
		s.devices[p] = true
	}
	s.mounts += "8 4 0:8 / /sys/dev/block ro - tmpfs tmpfs ro\n"
	s.mounts += "9 3 0:9 /null /proc/kcore ro - devtmpfs udev rw\n"
	s.devices["/proc/kcore"] = true
	if checks, ok := evaluate(s); !ok {
		t.Fatalf("expected safe standard devices: %+v", checks)
	}
}
func TestGateSnapshot(t *testing.T) {
	if checks, ok := evaluate(healthy()); !ok {
		t.Fatalf("healthy synthetic snapshot rejected: %+v", checks)
	}
	tests := []struct {
		name   string
		change func(*snapshot)
	}{
		{"uid root", func(s *snapshot) { s.uid = 0 }},
		{"host root map", func(s *snapshot) { s.uidMap = "0 0 4294967295" }},
		{"capability", func(s *snapshot) { s.status += ""; s.status = "CapEff: 1" }},
		{"unset nnp", func(s *snapshot) { s.status = "NoNewPrivs: 0" }},
		{"extra writable tmpfs", func(s *snapshot) { s.mounts += "5 1 0:5 / /dev/shm rw - tmpfs shm rw\n" }},
		{"host mount", func(s *snapshot) { s.mounts += "5 1 0:5 / /host ro - ext4 /dev/test ro\n" }},
		{"target missing", func(s *snapshot) { s.mounts = "1 0 0:1 / / ro - overlay overlay ro" }},
		{"target executable", func(s *snapshot) {
			s.mounts = "1 0 0:1 / / ro - overlay overlay ro\n2 1 0:2 / /target ro,nodev,nosuid - ext4 /dev/test ro\n"
		}},
		{"arbitrary proc mount", func(s *snapshot) { s.mounts += "7 3 0:7 /private /proc/secret rw - ext4 /dev/test rw\n" }},
		{"arbitrary sys mount", func(s *snapshot) { s.mounts += "7 4 0:7 /private /sys/secret ro - ext4 /dev/test ro\n" }},
		{"fake devpts", func(s *snapshot) { s.mounts += "7 6 0:7 /private /dev/pts rw - ext4 /dev/test rw\n" }},
		{"fake device", func(s *snapshot) {
			s.mounts += "7 6 0:7 /null /dev/null rw - ext4 /dev/test rw\n"
			s.devices["/dev/null"] = true
		}},
		{"wrong device identity", func(s *snapshot) { s.mounts += "7 6 0:7 /null /dev/null rw - devtmpfs udev rw\n" }},
		{"wrong device root", func(s *snapshot) {
			s.mounts += "7 6 0:7 /zero /dev/null rw - devtmpfs udev rw\n"
			s.devices["/dev/null"] = true
		}},
		{"arbitrary device", func(s *snapshot) {
			s.mounts += "7 6 0:7 /sda /dev/sda rw - devtmpfs udev rw\n"
			s.devices["/dev/sda"] = true
		}},
		{"writable proc mask", func(s *snapshot) {
			s.mounts += "7 3 0:7 /null /proc/kcore rw - devtmpfs udev rw\n"
			s.devices["/proc/kcore"] = true
		}},
		{"fake hostname", func(s *snapshot) { s.mounts += "7 1 0:7 /private/hostname /etc/hostname ro - ext4 /dev/test ro\n" }},
		{"unsafe executable", func(s *snapshot) { s.imageSafe = false }},
		{"swap unbounded", func(s *snapshot) { s.swap = "max" }},
		{"network", func(s *snapshot) { s.netdev += "eth0: 1\n" }},
		{"process", func(s *snapshot) { s.cloneDenied = false }},
		{"clone3", func(s *snapshot) { s.clone3Denied = false }},
		{"socket", func(s *snapshot) { s.socketDenied = false }},
		{"unbounded", func(s *snapshot) { s.memory = "max" }},
		{"unbounded pids", func(s *snapshot) { s.pids = "max" }},
		{"unbounded cpu", func(s *snapshot) { s.cpu = "max 100000" }},
		{"secret env", func(s *snapshot) { s.env = append(s.env, "TEST_SECRET=not-a-real-secret") }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := healthy()
			tt.change(&s)
			if _, ok := evaluate(s); ok {
				t.Fatal("unsafe snapshot passed")
			}
		})
	}
}

// The actual container probe binary is compiled from these tests, never from
// scanned content. This test runs only for the explicit confinement probe image.
func TestActualConfinement(t *testing.T) {
	// separate implementation below; native tests never attempt OS changes
	if !slices.Contains(os.Args, "-test.run=^TestActualConfinement$") {
		t.Skip("actual container probe not selected")
	}
	checks, ok := Run()
	t.Logf("actual preflight checks: %+v", checks)
	if !ok {
		// The probe uses an empty synthetic target. Log shape, not host paths or
		// source data. Hash unknown mount destinations so unexpected secret names
		// do not enter evidence.
		for _, line := range strings.Split(strings.TrimSpace(read("/proc/self/mountinfo")), "\n") {
			f := strings.Fields(line)
			if len(f) < 10 {
				continue
			}
			split := 6
			for split < len(f) && f[split] != "-" {
				split++
			}
			if split+3 >= len(f) {
				continue
			}
			root, p, fs, source := f[3], f[4], f[split+1], f[split+2]
			known := []string{"/", "/target", "/proc", "/proc/asound", "/proc/bus", "/proc/fs", "/proc/irq", "/proc/sys", "/proc/sysrq-trigger", "/proc/acpi", "/proc/scsi", "/proc/kcore", "/proc/keys", "/proc/latency_stats", "/proc/sched_debug", "/proc/timer_list", "/proc/timer_stats", "/sys", "/sys/firmware", "/sys/fs/selinux", "/sys/devices/virtual/powercap", "/sys/dev/block", "/dev/null", "/dev/zero", "/dev/full", "/dev/random", "/dev/urandom", "/dev/tty", "/sys/fs/cgroup", "/dev", "/dev/pts", "/dev/mqueue", "/dev/shm", "/etc/hostname", "/etc/hosts", "/etc/resolv.conf", "/run/.containerenv", "/tmp", "/run", "/var/tmp"}
			if !slices.Contains(known, p) {
				p = "unknown:" + report.Hash([]byte(p))
			}
			rclass := "other"
			if root == "/" || isOneOf(root, "/null", "/zero", "/full", "/random", "/urandom", "/tty") {
				rclass = root
			} else if storageGenerated(root, "hostname") || storageGenerated(root, ".containerenv") {
				rclass = "generated"
			} else if strings.Contains(root, "/userdata/") {
				rclass = "userdata-shape"
			} else if knownProcRoot(root) {
				rclass = "proc-subpath"
			}
			src := "other"
			if strings.HasPrefix(source, "/dev/") {
				src = "device"
			} else if isOneOf(source, "tmpfs", "proc", "sysfs", "cgroup", "cgroup2", "overlay", "fuse-overlayfs", "fuse.fuse-overlayfs", "mqueue", "devpts", "shm", "udev", "devtmpfs") {
				src = source
			}
			if !isOneOf(fs, "tmpfs", "proc", "sysfs", "cgroup2", "overlay", "fuse-overlayfs", "fuse.fuse-overlayfs", "mqueue", "devpts", "ext4", "xfs", "btrfs", "devtmpfs") {
				fs = "other"
			}
			t.Logf("mount dest=%s fs=%s src=%s root=%s ro=%t knownChar=%t", p, fs, src, rclass, opt(f[5], "ro"), deviceNodes()[p])
		}
		t.Logf("cgroup memory=%q swap=%q pids=%q cpu=%q", strings.TrimSpace(read("/sys/fs/cgroup/memory.max")), strings.TrimSpace(read("/sys/fs/cgroup/memory.swap.max")), strings.TrimSpace(read("/sys/fs/cgroup/pids.max")), strings.TrimSpace(read("/sys/fs/cgroup/cpu.max")))
		for _, name := range []string{"uid", "gid"} {
			for _, line := range strings.Split(strings.TrimSpace(read("/proc/self/"+name+"_map")), "\n") {
				f := strings.Fields(line)
				if len(f) == 3 {
					t.Logf("%s map inside=%s outsideZero=%t count=%s", name, f[0], f[1] == "0", f[2])
				}
			}
		}
		t.Fatalf("container preflight rejected")
	}
	// This dedicated synthetic target is mode 0777, so the mount must deny
	// actual creation with EROFS rather than merely relying on Unix DAC.
	info, e := os.Stat("/target")
	if e != nil || !info.IsDir() || info.Mode().Perm() != 0777 {
		t.Fatalf("synthetic target not deliberately mode-writable")
	}
	f, e := os.OpenFile("/target/sentinel-write-canary", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e == nil {
		f.Close()
	}
	if !errors.Is(e, syscall.EROFS) {
		t.Errorf("expected EROFS on writable-by-mode target, got %v", e)
	}
	for _, p := range []string{"/sentinel-write-canary", "/tmp/sentinel-write-canary", "/run/sentinel-write-canary", "/dev/shm/sentinel-write-canary"} {
		f, e := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if e == nil {
			f.Close()
			t.Errorf("write unexpectedly succeeded: %s", p)
		}
		if e != nil && !errors.Is(e, syscall.EROFS) && !errors.Is(e, syscall.EACCES) && !errors.Is(e, syscall.EPERM) && !errors.Is(e, syscall.ENOENT) {
			t.Errorf("unexpected write probe result for %s: %v", p, e)
		}
	}
	fd, e := syscall.Socket(syscall.AF_INET, syscall.SOCK_STREAM, 0)
	if e == nil {
		syscall.Close(fd)
		t.Error("socket creation unexpectedly succeeded")
	} else if !errors.Is(e, syscall.EPERM) {
		t.Errorf("unexpected socket result: %v", e)
	}
	// Only a benign copy of this trusted test binary could run if the
	// policy were broken. It performs no tests and exits immediately.
	proc, e := os.StartProcess("/sentinel", []string{"/sentinel", "-test.run=^$"}, &os.ProcAttr{Files: []*os.File{os.Stdin, os.Stdout, os.Stderr}})
	if e == nil {
		proc.Wait()
		t.Error("new subprocess unexpectedly succeeded")
	} else if !errors.Is(e, syscall.EPERM) {
		t.Errorf("unexpected process result: %v", e)
	}

}

func knownProcRoot(root string) bool {
	return isOneOf(root, "/asound", "/bus", "/fs", "/irq", "/sys", "/sysrq-trigger")
}
