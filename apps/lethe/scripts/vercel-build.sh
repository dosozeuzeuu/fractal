#!/usr/bin/env bash
# Vercel build for Lethe (project root: apps/lethe). One app: the site at /, the app pages beside it.
# Before the Elysium vault exists (no contracts/deployments/99901.json), app pages show a launch screen.
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$APP/../.." && pwd)"
cd "$APP"
rm -rf dist
# LETHE_NET=local builds against a local chain instead (for testing this pipeline).
NET="${LETHE_NET:-elysium}"
CHAIN=$([ "$NET" = local ] && echo 31337 || echo 99901)
if [ -f "$ROOT/contracts/deployments/$CHAIN.json" ]; then
  if [ "$NET" = local ]; then node scripts/config.mjs local /api/bundler; else node scripts/config.mjs elysium; fi
  # HyperEVM pool, once deployed (contracts/deployments/999.json).
  if [ "$NET" != local ] && [ -f "$ROOT/contracts/deployments/999.json" ]; then node scripts/config.mjs hyperevm; else rm -f public/config-hyperevm.json; fi
  npx tsc --noEmit && npx vite build
else
  echo "No Elysium deployment yet: building app pages as launch screens."
  rm -f public/config.json
  VITE_PREVIEW=1 npx vite build
fi
test -f dist/index.html && test -f dist/deploy.html && test -f dist/404.html
echo "dist ready: $(du -sh dist | cut -f1)"
