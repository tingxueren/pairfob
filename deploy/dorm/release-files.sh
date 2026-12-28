#!/usr/bin/env bash
set -euo pipefail
action=${1:?pack|verify}
directory=${2:?release directory}
case "$action" in
  pack|verify) release=$(basename "$directory") ;;
  *) exit 2 ;;
esac
[[ ! -L $directory ]]
cd "$directory"
unexpected=$(find . ! -type d ! -type f -print)
[[ -z $unexpected ]]
[[ $(cat RELEASE_ID) == "$release" ]]
jq -e --arg id "$release" '
  .product == "pairfob" and .release_id == $id and
  (.commit | test("^[0-9a-f]{40}$")) and
  (.version + "." + .built_at + "." + .commit[0:12] == ($id | ltrimstr("preview.")))' manifest.json >/dev/null
if command -v sha256sum >/dev/null; then hash=(sha256sum); else hash=(shasum -a 256); fi
assets='{}'
sums=''
for target in darwin-arm64 linux-amd64 linux-arm64; do
  path="$target/pairfob"
  [[ -s $path ]]
  sha=$("${hash[@]}" "$path" | awk '{print $1}')
  assets=$(jq -c --arg target "$target" --arg path "$path" --arg sha "$sha" '.[$target] = {path:$path,sha256:$sha}' <<< "$assets")
  sums+="$sha  $path"$'\n'
  if [[ $action == pack ]]; then printf '%s  pairfob\n' "$sha" > "$path.sha256"; fi
  [[ $(cat "$path.sha256") == "$sha  pairfob" ]]
done
if [[ $action == pack ]]; then
  printf '%s' "$sums" > SHA256SUMS
  jq --argjson assets "$assets" '.assets=$assets' manifest.json > manifest.tmp
  mv manifest.tmp manifest.json
fi
[[ -f LICENSE && -f NOTICE && $(cat SHA256SUMS) == "${sums%$'\n'}" ]]
[[ $(find . -print | wc -l) -eq 15 ]]
jq -e --argjson assets "$assets" '.assets == $assets' manifest.json >/dev/null
