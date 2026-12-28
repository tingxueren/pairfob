#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export GOTOOLCHAIN=go1.27.5
version=$(awk -F '"' '/^version = / {print $2}' herdr-plugin.toml)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
commit=$(git rev-parse HEAD)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
release="$version.$stamp.${commit:0:12}"
case "${1:-}" in
  --preview) release="preview.$release" ;;
  '') [[ -z $(git status --porcelain) ]] || { echo '正式构建需要干净的已提交源码。' >&2; exit 1; } ;;
  *) echo 'usage: bash deploy/dorm/build-release.sh [--preview]' >&2; exit 2 ;;
esac
mkdir -p dist/dorm
out="$PWD/dist/dorm/$release"
mkdir "$out"
cp LICENSE NOTICE "$out/"
printf '%s\n' "$release" > "$out/RELEASE_ID"
flags="-s -w -X main.version=$version -X main.commit=tingxueren/$commit@$stamp -X main.dormRelease=$release"
for target in darwin-arm64 linux-amd64 linux-arm64; do
  mkdir "$out/$target"
  CGO_ENABLED=0 GOOS="${target%-*}" GOARCH="${target#*-}" go build -trimpath -ldflags "$flags" -o "$out/$target/pairfob" ./cmd/pairfob
done
if [[ $release != preview.* ]]; then
  [[ $(git rev-parse HEAD) == "$commit" && -z $(git status --porcelain) ]] || { echo '构建期间源码变化，拒绝生成清单。' >&2; exit 1; }
fi
jq -n --arg version "$version" --arg release "$release" --arg commit "$commit" --arg built "$stamp" \
  '{product:"pairfob",version:$version,release_id:$release,commit:$commit,built_at:$built,assets:{}}' > "$out/manifest.json"
bash deploy/dorm/release-files.sh pack "$out"
echo "$out"
