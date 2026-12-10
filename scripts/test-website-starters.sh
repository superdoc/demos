#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

for directory in homepage-examples/homepage-*/; do
  npm --prefix "$directory" install --no-package-lock --no-audit --no-fund
  if [[ -d "${directory}examples/review-server" ]]; then
    node --test "${directory}test/smoke.test.mjs"
  else
    npm --prefix "$directory" run build
  fi
done

pnpm --dir tests exec playwright test --config playwright.website-starters.config.ts
