# Sentinel threat model

Trust the reviewed Sentinel source, verified Go archive, local Podman engine,
kernel, runner operator and caller-selected path. Treat all scanned bytes,
names, code comments, skills, prompts and agent instructions as potentially
hostile **data**, not instructions. Nothing from a target is built, loaded as a
plugin, sent externally, or executed.

```mermaid
flowchart LR
  H[Scoped host directory] -->|ro nosuid nodev noexec| C
  P[stdin] --> C
  subgraph C[Rootless scratch container]
    R[Reviewed rules] --> S[Bounded scanner]
    G[Mandatory OS preflight] --> S
  end
  S -->|metadata, no excerpts| O[Private report]
  C -. no sockets .-> N[Network]
  C -. no new processes .-> X[Subprocess]
```

| Threat | Control / evidence | Residual limitation |
|---|---|---|
| Injection or malicious executable in target | No execution or interpretation; all files inert; target noexec/nodev/nosuid/ro | Rule matches can miss transformed/novel semantic content |
| Unexpected host reads/writes | Only selected directory; no broad roots, environment inheritance or host socket; read-only root and no writable tmpfs; path-constrained os.Root; reject links/nonregular files, detectable races; synthetic write probes | Host can mutate a live bind mount; compare identity/size/mtime but not cryptographic snapshot; prefer stable checkout |
| Network exfiltration | Private no-network namespace, explicit socket-denying seccomp; no proxy env | A malicious host/engine can defeat the container boundary |
| New subprocesses | Default-deny syscall allowlist, legacy clone only with CLONE_THREAD; clone3/fork/vfork denied; actual trusted probe tests OS enforcement | Initial OCI exec and same-PID replacement exec are distinct from new processes; no shell and noexec target also limit execution, but no claim of total RCE prevention |
| Elevated identity/capabilities | Rootless engine, nomap excludes caller host identity, fixed UID/GID 65532, no host root maps, capabilities zero, NNP, seccomp status | Flags alone are not proof; require kernel-visible checks and actual probes. Private files not readable by the subordinate identity are incomplete; never change target permissions. |
| CPU/memory/exhaustion | Finite cgroup v2 memory/pids/CPU and bounded input/entry/depth/output limits | Host process/build resources separate; large files and incomplete inventories must not pass |
| Sensitive report leakage | No excerpts, relative escaped path only, hashed identity, stdout | Path names and hashes may be sensitive; keep evidence private, no broad report publishing |

The launcher pins local Podman 4.9.3 for the separately reviewed runner and
does not use arbitrary images or remote engines. It creates a fresh scratch
image with no external base, no shell, reviewed rule bytes, static
CGO-disabled pinned Go build, and explicit syscall policy. Runtime validates
non-root mapping, caps, NNP, seccomp, read-only mount structure, loopback-only
network, kernel-denial checks and delegated resource ceilings before reading
rules or input. Safe invalid-argument clone/clone3/socket probes cannot
create a process or network endpoint; actual confinement tests also attempt
a benign new process and benign socket creation under the production policy.
Neither source review, mocked snapshots, cross-compile nor a missing shell
can establish actual confinement. The runner, kernel and OCI runtime
versions and independent probe results must be recorded before readiness.
Do not weaken a flag or relax preflight merely to make a test pass.

No live hostile tests, broad host mount, container escape experiments,
kernel security setting changes, automatic remediation, dynamic rule
execution, external skills install or runtime interception are in scope.
