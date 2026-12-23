#!/usr/bin/env bash
# Copy a built greece-china-pos dist/ into the personal site output at /POS.
# Usage: scripts/mount-pos.sh <pos-dist> <site-dist>/POS
# The staff POS stays unlisted: this tags its HTML noindex and does not add /analytics.js.
set -euo pipefail

src=${1:?pos dist directory}
dest=${2:?site dist/POS directory}
site_root=$(dirname "$dest")

if [[ ! -f "$src/index.html" ]]; then
  echo "POS build has no index.html at $src" >&2
  exit 1
fi

rm -rf "$dest"
mkdir -p "$dest"
cp -a "$src"/. "$dest"/

if [[ ! -f "$dest/index.html" ]]; then
  echo "mount failed: $dest/index.html is missing" >&2
  exit 1
fi

# The POS is a static tree. GitHub Pages serves that file for /POS/
# and only uses a root 404.html when no file matches.
if grep -q 'Naijei Jiang' "$dest/index.html"; then
  echo "refusing to mount: $dest/index.html is the personal site, not the POS" >&2
  exit 1
fi

if ! grep -q '/POS/' "$dest/index.html"; then
  echo "refusing to mount: asset URLs are not under /POS/ (build with VITE_BASE_PATH=/POS/)" >&2
  exit 1
fi

# Relative links inside the mounted app must not climb into the site shell.
if grep -Eq 'href="\.\./|src="\.\./' "$dest/index.html"; then
  echo "refusing to mount: index.html links outside /POS/" >&2
  exit 1
fi

# Keep the staff POS out of search results.
if ! grep -qi 'noindex' "$dest/index.html"; then
  if ! grep -qi '</head>' "$dest/index.html"; then
    echo "refusing to mount: $dest/index.html has no </head> to add the noindex tag" >&2
    exit 1
  fi
  node --input-type=module - "$dest/index.html" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const path = process.argv[2]
const html = readFileSync(path, 'utf8')
writeFileSync(path, html.replace(/<\/head>/i, '  <meta name="robots" content="noindex, nofollow">\n  </head>'))
JS
fi

echo "mounted $(find "$dest" -type f | wc -l) files at $dest"
if [[ -f "$site_root/404.html" ]]; then
  echo "root 404.html exists; /POS/index.html is a real file and is not that fallback"
fi
