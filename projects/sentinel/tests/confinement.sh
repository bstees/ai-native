#!/usr/bin/env bash
# Run actual inert runtime probes with exactly the production launcher policy.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
exec "$root/bin/sentinel" self-test-confinement
