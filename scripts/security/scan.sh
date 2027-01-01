#!/usr/bin/env bash
# Scan a staged snapshot. Never include the local profile, build output or .git.
set -euo pipefail
umask 077
if [[ ${1:-} == trivy-runtime ]]; then
  archive=$(realpath -e -- "${2:?Provide a local docker save archive}")
  [[ -f $archive && -s $archive ]] || exit 2
fi
cd "$(dirname "$0")/../.."
work=$(mktemp -d "${TMPDIR:-/tmp}/hf-security.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/source"
git checkout-index --all --prefix="$work/source/"
cd "$work/source"
export PIP_DISABLE_PIP_VERSION_CHECK=1 SEMGREP_SEND_METRICS=off

# All native downloads are upstream Linux x86-64 releases, verified before use.
binary() {
  local tool=$1 release=$2 asset=$3 sha=$4
  curl -q -fsSL --proto '=https' --retry 2 --max-time 180 \
    "https://github.com/$release/$asset" -o "$work/download"
  printf '%s  %s\n' "$sha" "$work/download" | sha256sum --strict -c -
  if [[ $asset == *.tar.gz ]]; then
    tar -xzf "$work/download" -C "$work" -- "$tool"
  else
    install -m 700 "$work/download" "$work/$tool"
  fi
}

pytool() {
  local name=${1%%==*}
  python3 -m venv "$work/$name" || return 2
  "$work/$name/bin/python" -m pip install --quiet "$1" || return 2
  shift
  "$work/$name/bin/$name" "$@"
}

case "${1:-}" in
  fast)
    binary gitleaks gitleaks/gitleaks/releases/download/v8.30.1 gitleaks_8.30.1_linux_x64.tar.gz \
      551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
    "$work/gitleaks" dir --redact=100 --no-banner --no-color .
    pytool zizmor==1.34.0 --offline --no-progress .github/workflows
    status=0
    pytool bandit==1.9.4 -r -lll --format json -o "$work/bandit.json" . || status=$?
    # Report locations, not source lines. Don't mask nonzero tool exits.
    test -s "$work/bandit.json"
    jq -r '.results[] | [.test_id, .filename, .line_number] | @tsv' "$work/bandit.json"
    test "$status" -eq 0
    jq -e '(.metrics | length > 1) and (.results == []) and (.errors == [])' "$work/bandit.json" >/dev/null
    ;;
  semgrep)
    pytool semgrep==1.190.0 scan --config scripts/security/semgrep.yml --metrics=off \
      --disable-version-check --strict --error --no-git-ignore client/src server
    ;;
  checkov)
    status=0
    pytool checkov==3.4.20 -d . --framework dockerfile github_actions --skip-download \
      --compact --output json >"$work/checkov.json" || status=$?
    test -s "$work/checkov.json"
    jq -r '.[] | .check_type, .summary, (.results.failed_checks[] | [.check_id, .file_path] | @tsv)' "$work/checkov.json"
    test "$status" -eq 0
    jq -e 'length == 2 and all(.[]; .summary.passed > 0 and .summary.failed == 0 and .summary.parsing_errors == 0)' "$work/checkov.json" >/dev/null
    ;;
  osv)
    binary osv-scanner google/osv-scanner/releases/download/v2.8.1 osv-scanner_linux_amd64 \
      57f5f728d1d2e5fe74c38e9e900d3ce707316b206360cfc3a798eb997d183b1f
    mkdir -p "$work/locks/bridge" "$work/locks/builder"
    cp server/bridge/requirements.lock "$work/locks/bridge/requirements.txt"
    cp server/bridge/builder.lock "$work/locks/builder/requirements.txt"
    "$work/osv-scanner" scan source --lockfile "$work/locks/bridge/requirements.txt" \
      --lockfile "$work/locks/builder/requirements.txt" --lockfile client/package-lock.json \
      --lockfile server/livekit-auth/package-lock.json --lockfile server/tests/requirements.txt \
      --lockfile scripts/security/requirements.txt
    ;;
  trivy|trivy-image|trivy-runtime|install-trivy)
    binary trivy aquasecurity/trivy/releases/download/v0.77.0 trivy_0.77.0_Linux-64bit.tar.gz \
      c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6
    if [[ $1 == install-trivy ]]; then
      mkdir -m 700 "${RUNNER_TEMP:?}/hf-tools"
      install -m 700 "$work/trivy" "$RUNNER_TEMP/hf-tools/trivy"
      exit 0
    fi
    flags=(--timeout 10m --no-progress --severity "HIGH,CRITICAL" --exit-code 10)
    if [[ $1 == trivy ]]; then
      "$work/trivy" fs "${flags[@]}" --scanners vuln,misconfig .
    elif [[ $1 == trivy-runtime ]]; then
      # Local release check: inspect the exact saved image, not the base tag.
      "$work/trivy" image "${flags[@]}" --scanners vuln --input "$archive"
    else
      # CI scans the pinned builder without running a build or using a Docker socket.
      builder=$(awk '$1 == "FROM" && $3 == "AS" && $4 == "toolchain" {print $2}' server/livekit-auth/Dockerfile)
      [[ $builder =~ ^docker\.io/node:[0-9]+-alpine@sha256:[0-9a-f]{64}$ ]] || exit 2
      "$work/trivy" image "${flags[@]}" --scanners vuln --image-src remote "$builder"
    fi
    ;;
  scorecard)
    binary scorecard ossf/scorecard/releases/download/v5.7.0 scorecard_5.7.0_linux_amd64.tar.gz \
      3b08ec0a8681806c3e744ec9210742a502c7d66f06f25523b70f7128738235d3
    "$work/scorecard" --local=. --format=json \
      --checks=Token-Permissions,Dangerous-Workflow,Pinned-Dependencies,Dependency-Update-Tool,Fuzzing,Security-Policy \
      >"$work/scorecard.json"
    test -s "$work/scorecard.json"
    jq -r '.checks[] | [.name,.score,.reason] | @tsv' "$work/scorecard.json"
    jq -e '(.checks | length == 6) and all(.checks[]; .score >= 0)' "$work/scorecard.json" >/dev/null
    ;;
  *) echo 'Usage: bash scripts/security/scan.sh {fast|semgrep|checkov|osv|trivy|trivy-image|trivy-runtime ARCHIVE|install-trivy|scorecard}' >&2; exit 2 ;;
esac
