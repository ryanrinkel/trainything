#!/usr/bin/env bash
#
# The bundle scan: everything under site/public/ is about to be public, so
# refuse to go on if any of it holds something that looks private. A tripwire
# for a future mistake, run by site/deploy.sh and by the demo's gate.
#
#   bash site/scan.sh            # exit 0 when clean, 1 with the hits listed
#
set -euo pipefail
SITE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PUBLIC="$SITE/public"
status=0

hit() {
  echo "scan: $1" >&2
  status=1
}

# Fixed strings that have no business in a public file.
PATTERNS=("$HOME" "Bearer " "api_key" "COUNT_TOKEN" "digitalocean" "keys.json" "127.0.0.1:4747")
for pattern in "${PATTERNS[@]}"; do
  if found="$(grep -rlIF -- "$pattern" "$PUBLIC" 2>/dev/null)"; then
    hit "\"$pattern\" in: $(echo "$found" | tr '\n' ' ')"
  fi
done

# Anything shaped like an API key.
if found="$(grep -rlIE -- 'sk-[A-Za-z0-9_-]{20,}' "$PUBLIC" 2>/dev/null)"; then
  hit "something shaped like an API key in: $(echo "$found" | tr '\n' ' ')"
fi

# The owner's address is on the landing page on purpose (the contact link) and
# nowhere else: not in the demo bundle, not in a stylesheet.
EMAIL="$(git -C "$SITE" config user.email || true)"
if [ -n "$EMAIL" ]; then
  if found="$(grep -rlIF -- "$EMAIL" "$PUBLIC" 2>/dev/null | grep -vxF "$PUBLIC/index.html")"; then
    hit "the owner's email address in: $(echo "$found" | tr '\n' ' ')"
  fi
fi

# Source maps would publish the source tree's paths.
if found="$(find "$PUBLIC" -name '*.map' -print | head -5)" && [ -n "$found" ]; then
  hit "source maps: $(echo "$found" | tr '\n' ' ')"
fi

[ "$status" -eq 0 ] && echo "scan: clean ($(find "$PUBLIC" -type f | wc -l) files)"
exit "$status"
