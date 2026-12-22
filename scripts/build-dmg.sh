#!/usr/bin/env bash
# Builds freecode-<version>.dmg for Intel and Apple Silicon Macs. Needs Node 18+ and an internet connection (npm downloads Electron).
set -euo pipefail
cd "$(dirname "$0")/.."
command -v node >/dev/null || { echo "Node.js is required (https://nodejs.org)"; exit 1; }
echo "==> Installing dependencies"
npm install
echo "==> Running tests"
npm test
echo "==> Building the .dmg (a few minutes on an Intel laptop)"
npm run dist
echo
echo "Done. Installers:"; ls -1 dist/*.dmg
