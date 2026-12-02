#!/usr/bin/env bash
# Usage: scripts/test.sh [module-dir...]
# Runs the unit tests (see test-baseline.sh) and fails if a test that passes in the recorded baseline
# (docs/platform/gateway-baseline/results.tsv) fails, skips or is missing now. Tests that fail in the
# baseline are not checked: most of them depend on the machine (DNS, IPv6 loopback, backing services).
# A test that regresses in the full run is run again on its own, up to 3 times, because a few upstream
# tests are timing-sensitive (the ones not yet rewritten are listed in the appendix of
# docs/platform/plans/engine-refactor.md); it counts only if it fails every time. Each one forgiven is printed by name.
# A package that failed only because of such tests is not a regression either.
# RESULTS=<dir> reuses the output of an earlier run instead of running the suite.
# BASELINE=<file> compares against another baseline (verify.sh passes a renamed one).
set -euo pipefail
cd "$(dirname "$0")/.."
baseline=${BASELINE:-$PWD/../../docs/platform/gateway-baseline/results.tsv}
# test-baseline.sh runs offline, so fetch every module the tests need first
go mod download
for mod in $(go work edit -json | jq -r '.Use[].DiskPath'); do
  (cd "$mod" && go list -test -deps ./... > /dev/null)
done
out=${RESULTS:-}
if [ -z "$out" ]; then
  out=$(mktemp -d)
  scripts/test-baseline.sh "$out" "$@"
fi
regressions=$(awk -F'\t' -v mods="$*" '
  BEGIN { n = split(mods, m, " "); for (i = 1; i <= n; i++) want[m[i]] = 1 }
  NR == FNR { now[$1 FS $2 FS $3] = $4; next }
  $4 == "pass" && (n == 0 || $1 in want) {
    key = $1 FS $2 FS $3
    if (!(key in now)) print key FS "missing"
    else if (now[key] != "pass") print key FS now[key]
  }' "$out/results.tsv" "$baseline")
# passes_alone runs one test by itself up to 3 times and succeeds on the first pass.
passes_alone() {
  local attempt
  for attempt in 1 2 3; do
    if (cd "$1" && env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" \
      GOPATH="$(go env GOPATH)" GOCACHE="$(go env GOCACHE)" GOMODCACHE="$(go env GOMODCACHE)" \
      GOTOOLCHAIN="${GOTOOLCHAIN:-auto}" GOPROXY=off CGO_ENABLED=1 \
      go test -count=1 -run "^$3\$" "$2" > /dev/null 2>&1); then
      return 0
    fi
  done
  return 1
}
confirmed=
packages=
flaky=
while IFS=$'\t' read -r mod pkg test result; do
  [ -n "$mod" ] || continue
  if [ "$test" = "-" ] && [ "$result" = "fail" ]; then
    packages+="$mod"$'\t'"$pkg"$'\n'
  elif [ "$result" = "fail" ] && passes_alone "$mod" "$pkg" "$test"; then
    echo "flaky, passed on its own: $pkg $test" >&2
    flaky+="$mod"$'\t'"$pkg"$'\n'
  else
    confirmed+="$mod"$'\t'"$pkg"$'\t'"$test"$'\t'"$result"$'\n'
  fi
done <<< "$regressions"
# a failed package counts unless flaky tests explain it: at least one, and no test of it confirmed
while IFS=$'\t' read -r mod pkg; do
  [ -n "$mod" ] || continue
  if grep -qxF "$mod"$'\t'"$pkg" <<< "$flaky" && ! grep -qF "$mod"$'\t'"$pkg"$'\t' <<< "$confirmed"; then
    continue
  fi
  confirmed+="$mod"$'\t'"$pkg"$'\t'-$'\t'fail$'\n'
done <<< "$packages"
if [ -n "$confirmed" ]; then
  echo "Regressions against the baseline (module, package, test, result now):" >&2
  printf '%s' "$confirmed" >&2
  echo "Raw output: $out/raw" >&2
  exit 1
fi
echo "No regressions against the baseline. Results: $out/results.tsv"
