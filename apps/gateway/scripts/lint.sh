#!/usr/bin/env bash
# Usage: scripts/lint.sh [module-dir...] [-- extra golangci-lint flags]
# Runs golangci-lint (.golangci.yml) on each workspace module named in go.work, or on the ones named,
# through its Docker image, so nothing is installed and nothing is added to go.mod (owner's D6,
# 2026-12-01). Only code changed after the commit named in .golangci.yml (new-from-rev) is reported;
# `-- --new-from-rev=` turns that filter off (to compare a file split's issues before and after).
# The CI job in .github/workflows/gateway.yml runs the same version.
set -euo pipefail
cd "$(dirname "$0")/.."
version=v2.15.0
root=$(git rev-parse --show-toplevel)
# a worktree's .git points into the main checkout's .git, which the container needs for history
common=$(cd "$(git rev-parse --git-common-dir)" && pwd)
modules=()
extra=()
while [ $# -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; extra=("$@"); break; fi
  modules+=("$1"); shift
done
if [ ${#modules[@]} -eq 0 ]; then
  mapfile -t modules < <(sed -n 's|^[[:space:]]*\./\([^[:space:]]*\)$|\1|p' go.work)
fi
modcache=${GOMODCACHE:-$HOME/go/pkg/mod}
buildcache=$HOME/.cache/go-build
mkdir -p "$modcache" "$buildcache"
status=0
for mod in "${modules[@]}"; do
  echo "== $mod"
  # as the host user, so the caches stay the user's and git accepts the checkout's owner
  # capped, so a large module fails the lint instead of pushing the machine out of memory (an
  # out-of-memory kill on 2026-12-02 took down another session's tmux; LINT_MEMORY overrides)
  docker run --rm --memory "${LINT_MEMORY:-4g}" --memory-swap "${LINT_MEMORY:-4g}" --user "$(id -u):$(id -g)" \
    -v "$root:$root" -v "$common:$common" \
    -v "$modcache:/tmp/gomod" -v "$buildcache:/tmp/go-build" \
    -e HOME=/tmp -e GOMODCACHE=/tmp/gomod -e GOCACHE=/tmp/go-build -e GOTOOLCHAIN=auto \
    -e GOLANGCI_LINT_CACHE=/tmp/go-build/golangci-lint \
    -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
    -w "$PWD/$mod" \
    "golangci/golangci-lint:$version" golangci-lint run --config "$PWD/.golangci.yml" "${extra[@]}" ./... || status=1
done
exit $status
