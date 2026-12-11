#!/usr/bin/env bash
#
# The one way to deploy the site: build the demo queue into public/try/, scan
# everything that is about to be public, then hand public/ and functions/ to
# Cloudflare Pages.
#
#   bash site/deploy.sh             # build, scan, deploy
#   bash site/deploy.sh --dry-run   # build and scan only
#
set -euo pipefail
SITE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SITE/.."

pnpm build:try
bash site/scan.sh

if grep -q 'database_id = "00000000-0000-0000-0000-000000000000"' site/wrangler.toml; then
  echo "deploy: the demo's D1 database has no id yet. Once:" >&2
  echo "  cd site && npx wrangler d1 create trainything-try      # put the id it prints in wrangler.toml" >&2
  echo "  npx wrangler d1 execute trainything-try --remote --file=schema.sql" >&2
  exit 1
fi

[ "${1:-}" = "--dry-run" ] && { echo "deploy: dry run, stopping before the upload"; exit 0; }
cd "$SITE"
npx wrangler pages deploy --commit-dirty=true
