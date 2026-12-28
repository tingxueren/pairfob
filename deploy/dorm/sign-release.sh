#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
action=${1:?sign|verify}
release=${2:?release ID}
[[ $action == sign || $action == verify ]] || exit 2
[[ $release =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]{8}T[0-9]{6}Z\.[0-9a-f]{12}$ ]] || { echo '不是正式 release ID。' >&2; exit 1; }
out="$PWD/dist/dorm/$release"
bash deploy/dorm/release-files.sh verify "$out"
[[ $(jq -r .commit "$out/manifest.json") == "$(git rev-parse HEAD)" && -z $(git status --porcelain) ]]
export PAIRFOB_ALLOW_UNSIGNED_MACOS=1 PAIRFOB_MACOS_SELF_SIGNED=0
source scripts/macos-signing.sh
binary="$out/darwin-arm64/pairfob"
if [[ $action == sign ]]; then
  pairfob_prepare_macos_signing
  pairfob_sign_macos_binary "$binary"
  bash deploy/dorm/release-files.sh pack "$out"
fi
pairfob_verify_adhoc_binary "$binary" "$PAIRFOB_MACOS_IDENTIFIER"
