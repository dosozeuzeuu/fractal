#!/usr/bin/env bash
# Vercel build: the public site at /, the app (wallet, claim, receipt, terminal) at /app.html.
# Before the mainnet contracts exist (no contracts/deployments/4663.json), app pages show a launch screen.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
rm -rf dist apps/web/dist apps/site/dist
# FRACTAL_NET=local builds against a local chain instead (for testing this pipeline).
NET="${FRACTAL_NET:-mainnet}"
CHAIN=$([ "$NET" = local ] && echo 31337 || echo 4663)
if [ -f "contracts/deployments/$CHAIN.json" ]; then
  if [ "$NET" = local ]; then node apps/web/scripts/config.mjs local /api/bundler; else node apps/web/scripts/config.mjs mainnet; fi
  (cd apps/web && npx tsc --noEmit && npx vite build)
else
  echo "No mainnet deployment yet: building app pages as launch screens."
  rm -f apps/web/public/config.json
  (cd apps/web && VITE_PREVIEW=1 npx vite build)
fi
mkdir -p dist
cp -R apps/web/dist/. dist/
mv dist/index.html dist/app.html
# The app's own index (black-and-white landing at /, app pages by path) serves every page.
# From the anime site only the wallet deploy page is kept.
cp dist/app.html dist/index.html
cp apps/site/public/deploy.html dist/deploy.html
test -f dist/deploy.html && test -f dist/app.html && test -f dist/index.html
echo "dist ready: $(du -sh dist | cut -f1)"
