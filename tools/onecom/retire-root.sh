#!/bin/bash
# Runs ON one.com, piped over SSH by .github/workflows/retire-onecom.yml:  bash -s -- <list|retire|restore> <tracker|fitness>
# Takes the old InvestTracker (or Fitness Buddy) copy off the root of labanos.dk. Only the files named below are touched: never a folder
# (cellar/, di/ and .well-known/ live next to them), never .htaccess, never a file that isn't on the list.
# The log is public, so it prints the names listed here and only type, size and date of the rest.
set -euo pipefail

ACTION="${1:-list}"
SET="${2:-tracker}"
WEBROOT="${WEBROOT:-/customers/2/3/7/cib30a83y/webroots/www}"

# The PHP files of the last one.com deploy (commit 29390bb) and the frontend files the repo has had at its root.
TRACKER="auth.php auth_check.php db_migrate.php meta.php notes.php portfolio.php portfolio_history.php portfolios.php
screener.php sql.php transactions.php valuations.php watchlist_items.php watchlists.php
index.html app.js chart.js components.js constants.js detail.js insights.js markets.js screener.js ticker.js
valuations.js watchlist.js"
# What fitness_buddy's old deploy-php.yml uploaded (config.local.php holds a Gemini key).
FITNESS="illustrations.php regenerate.php auto-illustrate.php fb_auth_check.php models.php image.php config.local.php
compose-workout.php"

case "$SET" in
  tracker) FILES="$TRACKER" ;;
  fitness) FILES="$FITNESS" ;;
  *) echo "::error::unknown file set"; exit 1 ;;
esac
BACKUPS="${BACKUPS:-$HOME/$SET-root-backups}"

cd "$WEBROOT"
[ -d cellar/app ] || { echo "::error::cellar/app not found here: wrong folder, stopping"; exit 1; }
case "$(mkdir -p "$BACKUPS" && cd "$BACKUPS" && pwd -P)/" in
  "$(pwd -P)"/*) echo "::error::the backup folder is inside the web root, stopping"; exit 1 ;;
esac
chmod 700 "$BACKUPS"

# index.html must be the old tracker page; anything else there is somebody else's.
ours() {
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  [ "$1" != index.html ] || grep -q '<title>Portfolio</title>' index.html
}

found=""
for f in $FILES; do if ours "$f"; then found="$found $f"; fi; done

case "$ACTION" in
  list)
    echo "Old $SET files in the web root:"; for f in $found; do echo "  $f"; done
    echo "Other files in the web root, not touched:"
    find . -maxdepth 1 -type f -printf '%f\n' | sort | while IFS= read -r p; do
      case " $(echo $found) " in *" $p "*) continue ;; esac
      case " $(echo $TRACKER $FITNESS) .htaccess " in *" $p "*) name="$p" ;; *) name="(unnamed) .${p##*.}" ;; esac
      echo "  $name, $(stat -c '%s bytes, %y' -- "$p" | cut -c1-32)"
    done
    ;;
  retire)
    [ -n "$found" ] || { echo "Nothing to remove."; exit 0; }
    dir="$BACKUPS/$(date -u +%Y%m%d-%H%M%S)"; mkdir "$dir"
    # Copy and compare everything first; remove only when the whole backup is good.
    for f in $found; do cp -p "$f" "$dir/$f"; cmp -s "$f" "$dir/$f" || { echo "::error::backup of $f differs, nothing removed"; exit 1; }; done
    for f in $found; do rm -f -- "$f"; echo "removed $f"; done
    # An empty page, so the root shows nothing instead of a file listing.
    [ -e index.html ] || { : > index.html; chmod 644 index.html; }
    echo "Backup: ${dir##*/} ($(ls "$dir" | wc -l) files)"
    ;;
  restore)
    dir=$(ls -d "$BACKUPS"/*/ 2>/dev/null | sort | tail -1)
    [ -n "$dir" ] || { echo "::error::no backup found"; exit 1; }
    for p in "$dir"*; do
      f="${p##*/}"
      if [ -s "$f" ]; then echo "::warning::$f exists, left alone"; else cp -p "$p" "$f"; echo "restored $f"; fi
    done
    ;;
  *) echo "::error::unknown action"; exit 1 ;;
esac
