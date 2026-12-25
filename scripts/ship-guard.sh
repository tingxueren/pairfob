# Guards for pairfob artifacts that may land on pairfob.com/dl.
# Sourced by release.sh and pack-origin-assets.sh.
# PAIRFOB_ALLOW_DIRTY=1 is for local fixtures only — never for pairfob.com.

pairfob_require_clean_tree() {
  local root="${1:-.}"
  if [[ "${PAIRFOB_ALLOW_DIRTY:-}" == "1" ]]; then
    return 0
  fi
  if ! command -v git >/dev/null 2>&1; then
    return 0
  fi
  if ! git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    return 0
  fi
  local dirty
  dirty="$(git -C "$root" status --porcelain)"
  if [[ -n "$dirty" ]]; then
    echo "working tree is dirty; will not compile pairfob for /dl" >&2
    echo "commit or stash, or set PAIRFOB_ALLOW_DIRTY=1 for a local artifact" >&2
    return 1
  fi
  return 0
}

# Hosted pairfob binaries are SemVer: vMAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH.
# Origin BUILD stays YYYY-MM-DD.N and is not a binary version.
pairfob_semver_ok() {
  [[ "${1:-}" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]]
}

pairfob_require_shipable_version() {
  local v="${1:-}"
  local label="${2:-VERSION}"
  if [[ "${PAIRFOB_ALLOW_DIRTY:-}" == "1" ]]; then
    return 0
  fi
  if pairfob_semver_ok "$v"; then
    return 0
  fi
  echo "$label: '$v' is not shippable semver (need vX.Y.Z or X.Y.Z)" >&2
  echo "tag this commit, set VERSION, or set PAIRFOB_ALLOW_DIRTY=1 for a local artifact" >&2
  return 1
}

pairfob_require_shipable_version_file() {
  local path="$1"
  if [[ ! -f "$path" ]]; then
    echo "missing $path (PAIRFOB_PACK_DL=1 needs a shippable dist/daemon or dist/dl)" >&2
    return 1
  fi
  local v
  v="$(tr -d '[:space:]' <"$path")"
  pairfob_require_shipable_version "$v" "$path"
}

pairfob_require_release_dir() {
  local dir="$1"
  if [[ ! -d "$dir" ]]; then
    echo "missing release directory $dir" >&2
    return 1
  fi
  pairfob_require_shipable_version_file "$dir/VERSION" || return 1

  local name path
  for name in \
    pairfob-darwin-amd64 \
    pairfob-darwin-arm64 \
    pairfob-linux-amd64 \
    pairfob-linux-arm64 \
    VERSION \
    SHA256SUMS; do
    path="$dir/$name"
    if [[ ! -f "$path" || -L "$path" ]]; then
      echo "release directory requires a regular file: $path" >&2
      return 1
    fi
  done

  for name in pairfob-darwin-amd64 pairfob-darwin-arm64 pairfob-linux-amd64 pairfob-linux-arm64; do
    if [[ ! -x "$dir/$name" ]]; then
      echo "release binary is not executable: $dir/$name" >&2
      return 1
    fi
  done

  # pairfob-chat ships with the daemon from this version on. A directory without
  # it stays valid so releases that predate the chat host still pass the guard.
  local -a chat_names=(
    pairfob-chat-darwin-amd64
    pairfob-chat-darwin-arm64
    pairfob-chat-linux-amd64
    pairfob-chat-linux-arm64
  )
  local chat_count=0 chat_name
  for chat_name in "${chat_names[@]}"; do
    if [[ -e "$dir/$chat_name" || -L "$dir/$chat_name" ]]; then
      chat_count=$((chat_count + 1))
    fi
  done
  local allowed="pairfob-darwin-amd64 pairfob-darwin-arm64 pairfob-linux-amd64 pairfob-linux-arm64 VERSION"
  if (( chat_count > 0 )); then
    if (( chat_count != ${#chat_names[@]} )); then
      echo "incomplete pairfob-chat artifact set in $dir" >&2
      return 1
    fi
    for chat_name in "${chat_names[@]}"; do
      path="$dir/$chat_name"
      if [[ ! -f "$path" || -L "$path" ]]; then
        echo "release directory requires a regular file: $path" >&2
        return 1
      fi
      if [[ ! -x "$path" ]]; then
        echo "release binary is not executable: $path" >&2
        return 1
      fi
      allowed="$allowed $chat_name"
    done
  fi
  local expected_count=$((5 + chat_count))

  for path in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
    if [[ ! -e "$path" && ! -L "$path" ]]; then
      continue
    fi
    name="${path##*/}"
    case "$name" in
      pairfob-darwin-amd64|pairfob-darwin-arm64|pairfob-linux-amd64|pairfob-linux-arm64|pairfob-chat-darwin-amd64|pairfob-chat-darwin-arm64|pairfob-chat-linux-amd64|pairfob-chat-linux-arm64|VERSION|SHA256SUMS) ;;
      # publish-android-beta.sh stages the Android channel in dist/dl/android/beta,
      # and a pack copies only the top-level files, so a directory of that name
      # never reaches the relay's /dl.
      android)
        [[ -d "$path" && ! -L "$path" ]] && continue
        echo "unexpected release artifact: $path" >&2
        return 1
        ;;
      *)
        echo "unexpected release artifact: $path" >&2
        return 1
        ;;
    esac
  done

  if ! awk -v expected_count="$expected_count" -v allowed_names="$allowed" '
    BEGIN {
      count = split(allowed_names, names, " ")
      for (i = 1; i <= count; i++) allowed[names[i]] = 1
    }
    {
      name = $2
      sub(/^\*/, "", name)
      if (NF != 2 || length($1) != 64 || $1 ~ /[^[:xdigit:]]/ || !(name in allowed) || seen[name]++) {
        exit 1
      }
    }
    END {
      if (NR != expected_count) exit 1
      for (name in allowed) if (!seen[name]) exit 1
    }
  ' "$dir/SHA256SUMS"; then
    echo "invalid SHA256SUMS manifest in $dir" >&2
    return 1
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$dir" && sha256sum -c SHA256SUMS >/dev/null) || {
      echo "release artifact checksum verification failed in $dir" >&2
      return 1
    }
  else
    (cd "$dir" && shasum -a 256 -c SHA256SUMS >/dev/null) || {
      echo "release artifact checksum verification failed in $dir" >&2
      return 1
    }
  fi
}

# Desktop release directories are built per platform, so their artifact set is
# a known subset rather than all four. SHA256SUMS still covers VERSION and
# every binary in the directory.
pairfob_require_desktop_dir() {
  local dir="${1:-}"
  if [[ ! -d "$dir" ]]; then
    echo "missing desktop release directory $dir" >&2
    return 1
  fi
  pairfob_require_shipable_version_file "$dir/VERSION" || return 1
  if [[ ! -f "$dir/SHA256SUMS" || -L "$dir/SHA256SUMS" ]]; then
    echo "missing desktop checksums: $dir/SHA256SUMS" >&2
    return 1
  fi

  local path name count=0 allowed="VERSION"
  for path in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
    if [[ ! -e "$path" && ! -L "$path" ]]; then
      continue
    fi
    name="${path##*/}"
    case "$name" in
      VERSION|SHA256SUMS) ;;
      pairfob-desktop-darwin-amd64|pairfob-desktop-darwin-arm64|pairfob-desktop-linux-amd64|pairfob-desktop-linux-arm64)
        if [[ ! -f "$path" || -L "$path" ]]; then
          echo "desktop release requires a regular file: $path" >&2
          return 1
        fi
        if [[ ! -x "$path" ]]; then
          echo "desktop release binary is not executable: $path" >&2
          return 1
        fi
        allowed="$allowed $name"
        count=$((count + 1))
        ;;
      *)
        echo "unexpected desktop release artifact: $path" >&2
        return 1
        ;;
    esac
  done
  if (( count == 0 )); then
    echo "desktop release has no platform binary: $dir" >&2
    return 1
  fi

  if ! awk -v expected_count=$((count + 1)) -v allowed_names="$allowed" '
    BEGIN {
      count = split(allowed_names, names, " ")
      for (i = 1; i <= count; i++) allowed[names[i]] = 1
    }
    {
      name = $2
      sub(/^\*/, "", name)
      if (NF != 2 || length($1) != 64 || $1 ~ /[^[:xdigit:]]/ || !(name in allowed) || seen[name]++) {
        exit 1
      }
    }
    END {
      if (NR != expected_count) exit 1
      for (name in allowed) if (!seen[name]) exit 1
    }
  ' "$dir/SHA256SUMS"; then
    echo "invalid SHA256SUMS manifest in $dir" >&2
    return 1
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$dir" && sha256sum -c SHA256SUMS >/dev/null) || {
      echo "desktop artifact checksum verification failed in $dir" >&2
      return 1
    }
  else
    (cd "$dir" && shasum -a 256 -c SHA256SUMS >/dev/null) || {
      echo "desktop artifact checksum verification failed in $dir" >&2
      return 1
    }
  fi
}

# Resolve the 64-hex Ed25519 release public key shared by desktop build and
# publish scripts. Accepts PAIRFOB_RELEASE_PUBKEY (hex or file path) and/or
# PAIRFOB_RELEASE_PUBLIC_KEY_HEX (hex); if both are set they must agree.
# An explicitly set variable never silently falls back to the default key file.
pairfob_resolve_release_pubkey() {
  local label="${1:-release}"
  local raw_pub="${PAIRFOB_RELEASE_PUBKEY-}"
  local raw_hex="${PAIRFOB_RELEASE_PUBLIC_KEY_HEX-}"
  local has_pub=0 has_hex=0
  [[ -n "${PAIRFOB_RELEASE_PUBKEY+x}" ]] && has_pub=1
  [[ -n "${PAIRFOB_RELEASE_PUBLIC_KEY_HEX+x}" ]] && has_hex=1

  local val_pub="" val_hex=""
  if (( has_pub )); then
    if [[ -f "$raw_pub" ]]; then
      val_pub="$(tr -d '[:space:]' <"$raw_pub")"
    else
      val_pub="$(printf '%s' "$raw_pub" | tr -d '[:space:]')"
    fi
    if [[ ! "$val_pub" =~ ^[0-9a-fA-F]{64}$ ]]; then
      echo "$label: PAIRFOB_RELEASE_PUBKEY is not a valid 64-hex Ed25519 public key or key file" >&2
      return 1
    fi
    val_pub="$(printf '%s' "$val_pub" | tr '[:upper:]' '[:lower:]')"
  fi
  if (( has_hex )); then
    val_hex="$(printf '%s' "$raw_hex" | tr -d '[:space:]')"
    if [[ ! "$val_hex" =~ ^[0-9a-fA-F]{64}$ ]]; then
      echo "$label: PAIRFOB_RELEASE_PUBLIC_KEY_HEX is not a valid 64-hex Ed25519 public key" >&2
      return 1
    fi
    val_hex="$(printf '%s' "$val_hex" | tr '[:upper:]' '[:lower:]')"
  fi
  if (( has_pub && has_hex )); then
    if [[ "$val_pub" != "$val_hex" ]]; then
      echo "$label: PAIRFOB_RELEASE_PUBKEY and PAIRFOB_RELEASE_PUBLIC_KEY_HEX disagree" >&2
      return 1
    fi
    printf '%s\n' "$val_pub"
    return 0
  fi
  if (( has_pub )); then
    printf '%s\n' "$val_pub"
    return 0
  fi
  if (( has_hex )); then
    printf '%s\n' "$val_hex"
    return 0
  fi

  local default_file="$HOME/.config/pairfob/release-signing.pub"
  if [[ -f "$default_file" ]]; then
    local val_default
    val_default="$(tr -d '[:space:]' <"$default_file")"
    if [[ "$val_default" =~ ^[0-9a-fA-F]{64}$ ]]; then
      printf '%s\n' "$(printf '%s' "$val_default" | tr '[:upper:]' '[:lower:]')"
      return 0
    fi
  fi
  cat >&2 <<EOF
$label needs the Ed25519 public key that updates trust.
  PAIRFOB_RELEASE_PUBKEY=<64 hex characters, or a file containing them>
  or PAIRFOB_RELEASE_PUBLIC_KEY_HEX=<64 hex characters>
  or $default_file
Generate a key pair once with: ./scripts/release-keygen.sh
EOF
  return 1
}

# Verify that every desktop executable in a staging directory embeds the exact
# Ed25519 release public key used to sign the manifest. Because platforms can be
# built on separate machines and combined in one directory, checking the actual
# binary bytes catches mismatched keys before publication.
pairfob_require_desktop_pubkey() {
  local dir="${1:-}"
  local pubkey="${2:-}"
  pubkey="$(printf '%s' "$pubkey" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  if [[ ! "$pubkey" =~ ^[0-9a-f]{64}$ ]]; then
    echo "pairfob_require_desktop_pubkey: invalid 64-hex public key" >&2
    return 1
  fi
  if [[ ! -d "$dir" ]]; then
    echo "missing desktop release directory $dir" >&2
    return 1
  fi
  local found=0 path
  for path in "$dir"/pairfob-desktop-*; do
    if [[ ! -e "$path" && ! -L "$path" ]]; then
      continue
    fi
    found=$((found + 1))
    if ! python3 - "$path" "$pubkey" <<'PY'
import sys
path, key = sys.argv[1], sys.argv[2].encode("ascii")
with open(path, "rb") as fh:
    data = fh.read()
if key not in data:
    sys.stderr.write(f"desktop binary {path} does not embed release public key {sys.argv[2][:16]}...\n")
    sys.exit(1)
PY
    then
      return 1
    fi
  done
  if (( found == 0 )); then
    echo "desktop release has no platform binary: $dir" >&2
    return 1
  fi
}
