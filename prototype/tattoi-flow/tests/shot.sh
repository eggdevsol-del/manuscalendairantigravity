#!/bin/sh
# Headless-Chrome screenshot helper.
#   tests/shot.sh "<query>" out.png            phone-sized, 400 x 866
#   tests/shot.sh "<query>" out.png wide       framed view with the demo panel, 1280 x 900
# <query> is the debug entry, for example:  "?shot=home"  "?shot=kit&wall=ocean"
#   "?shot=home&sheet=quote&params=requestId:r-rory"  "?shot=my-booking&persona=theo"  "?shot=home&scene=finished"
# See CONTRACT.md, "Screenshots", for every parameter.
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
QUERY="${1:-?shot=home}"
OUT="${2:-shot.png}"
SIZE="400,866"
if [ "$3" = "wide" ]; then SIZE="1280,900"; else QUERY="$QUERY&w=400"; fi
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL="file://$(printf '%s' "$DIR/index.html" | sed 's/ /%20/g')$QUERY"
"$CHROME" --headless=new --disable-gpu --allow-file-access-from-files --screenshot="$OUT" --window-size="$SIZE" \
  --hide-scrollbars --virtual-time-budget=4000 "$URL" >/dev/null 2>&1
echo "$OUT"
