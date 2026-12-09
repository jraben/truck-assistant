#!/bin/sh
# Chromium kiosk on the 12.3" 1920x720 bar. Started by the desktop autostart
# entry (slate-kiosk.desktop). Waits for the brain, then opens the cockpit.
URL="${SLATE_URL:-http://localhost:8080/}"

# CarPlay: WebUSB to the dongle and the mic for Siri/calls are granted by the
# managed policy (/etc/chromium/policies/managed/slate-cockpit.json, from
# chromium-policy.json); autoplay so CarPlay audio plays without a tap.
# --use-fake-ui-for-media-stream auto-accepts the mic prompt in case the
# policy isn't picked up (it only skips the prompt; the real mic is used).

# Blank-screen and power-saving off: this is a dashboard.
xset s off 2>/dev/null; xset -dpms 2>/dev/null; xset s noblank 2>/dev/null

# Screen mode on the first connected output (the bar; the mirror bar is the
# last one, see kiosk-mirror.sh). The bar's EDID offers 1920x720, but the
# video=HDMI-A-1:1920x1080@60D line in cmdline.txt adds 1920x1080 and X may
# pick that instead. With no panel (on the bench) there's no EDID and X falls
# back to 1024x768. So: SLATE_SCREEN_MODE if set, else 1920x720, else
# 1920x1080, whichever the output lists first. Nothing changes if none fit.
OUT=$(xrandr --query 2>/dev/null | awk '/ connected/ {print $1; exit}')
if [ -n "$OUT" ]; then
  MODES=$(xrandr --query 2>/dev/null | awk -v o="$OUT" '$1 == o {f = 1; next} f && /^[^ ]/ {exit} f {print $1}')
  for m in ${SLATE_SCREEN_MODE:-} 1920x720 1920x1080; do
    if printf '%s\n' "$MODES" | grep -qx "$m"; then
      xrandr --output "$OUT" --mode "$m" 2>/dev/null
      break
    fi
  done
fi

i=0
until curl -fsS -o /dev/null http://localhost:8080/api/health || [ $i -ge 60 ]; do i=$((i+1)); sleep 1; done

# Parked apps (Netflix, YouTube TV, games) open in their own window: the launcher
# runs in this session because the brain service has no screen.
"$(dirname "$0")/parked-launcher.sh" &

BROWSER=$(command -v chromium || command -v chromium-browser)
exec "$BROWSER" \
  --kiosk --app="$URL" \
  --window-size=1920,720 --window-position=0,0 \
  --noerrdialogs --disable-infobars --disable-session-crashed-bubble \
  --disable-features=Translate,TranslateUI --disable-pinch --overscroll-history-navigation=0 \
  --check-for-update-interval=31536000 --no-first-run --password-store=basic \
  --autoplay-policy=no-user-gesture-required   --use-fake-ui-for-media-stream \
  --user-data-dir="$HOME/.config/slate-kiosk"
