#!/bin/bash
# Runs ON one.com, piped over SSH by .github/workflows/deploy-root.yml, which puts PAGE_TGZ_B64=<tar.gz of labanos-root/>
# in front of it. Writes exactly two things in the web root: index.html and collection-assets/. Everything else there
# (cellar/, di/, .well-known/, .htaccess …) is left alone.
set -euo pipefail

WEBROOT="${WEBROOT:-/customers/2/3/7/cib30a83y/webroots/www}"
MARK='name="generator" content="labanos-root"'

cd "$WEBROOT"
[ -d cellar/app ] || { echo "::error::cellar/app not found here: wrong folder, stopping"; exit 1; }
if [ -s index.html ] && ! grep -q "$MARK" index.html; then
  echo "::error::index.html is somebody else's page, stopping"; exit 1
fi

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
printf '%s' "$PAGE_TGZ_B64" | base64 -d | tar xzf - -C "$tmp"
grep -q "$MARK" "$tmp/index.html" || { echo "::error::the new page is incomplete, stopping"; exit 1; }

mkdir -p collection-assets
cp "$tmp"/collection-assets/* collection-assets/
chmod 755 collection-assets; chmod 644 collection-assets/*
# Last, and by rename, so a visitor never gets half a page.
cp "$tmp/index.html" .index.html.new; chmod 644 .index.html.new; mv -f .index.html.new index.html
cmp "$tmp/index.html" index.html
echo "Collection page is in place ($(wc -c < index.html) bytes, $(ls collection-assets | wc -l) assets)."
