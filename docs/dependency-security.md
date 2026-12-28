# Dependency security review

## CI audit policy

- The full audit gate fails on any reported finding, malformed or contradictory
  audit output, or execution failure. There are no active exceptions.
- CI preserves the full audit report, including development dependencies, as an
  artifact and separately checks production dependencies at high severity.
- CI uses read-only repository access, no saved checkout credentials, no
  deployment, and a bounded job timeout.
- Keep development servers private and avoid running builds against untrusted
  source or configuration on a privileged machine.

## Retired picomatch exception

GitHub withdrew [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)
on November 18, 2026. The previously reported five package entries all traced
to this one advisory in the development toolchain. On December 10, 2026, the
full and production-only npm audits reported zero known findings against the
committed lockfile. The exception was removed without changing dependencies.
This does not establish that the application has no vulnerabilities.

After dependency changes, run `npm run audit:dependencies`,
`npm audit --omit=dev --audit-level=high`, and `npm run verify` with the Node
version in `.nvmrc`. Review any new findings rather than bypassing the gate.
