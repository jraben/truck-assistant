#!/usr/bin/env bash
# Set up the DIY power kit (no CarPiHAT): docs/install/desk.md, 4.3b.
#
#   sudo ./deploy/pi/power/setup-diy-power.sh [--gpio 17] [--off-minutes 20]
#   sudo ./deploy/pi/power/setup-diy-power.sh --disable
#
# install.sh runs it with --from-install when POWER_BOARD=diy is set, or when
# /etc/slate-cockpit/power.conf already exists (a re-run keeps your values).
# Idempotent.
#
# It does three things:
#   1. writes /etc/slate-cockpit/power.conf (IGN_GPIO, OFF_MINUTES)
#   2. sets usb_max_current_enable=1 in the boot config, because a plain 5 V
#      buck can't negotiate 5 A over USB-PD and the Pi 5 would otherwise hold
#      its USB ports to 600 mA in total (CarPlay dongle + SSD need more).
#      Only right if the buck really gives 5 A: see the parts list.
#   3. installs and starts slate-ign-watch.service
set -euo pipefail

APP=/opt/slate-cockpit
CONF=/etc/slate-cockpit/power.conf
GPIO="" MINUTES="" DISABLE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --gpio) GPIO="$2"; shift 2 ;;
    --off-minutes) MINUTES="$2"; shift 2 ;;
    --disable) DISABLE=1; shift ;;
    --from-install) shift ;;
    *) echo "unknown option: $1"; exit 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || { echo "run with sudo"; exit 1; }

if [ "$DISABLE" = 1 ]; then
  systemctl disable --now slate-ign-watch 2>/dev/null || true
  rm -f "$CONF"
  echo "   DIY ignition watch off. usb_max_current_enable is left as it is in the boot config."
  exit 0
fi

# Keep earlier values unless new ones were given.
if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  . "$CONF"
fi
GPIO="${GPIO:-${IGN_GPIO:-17}}"
MINUTES="${MINUTES:-${OFF_MINUTES:-20}}"
case "$GPIO" in ''|*[!0-9]*) echo "--gpio must be a BCM number"; exit 2 ;; esac
case "$GPIO" in 2|3) echo "   note: GPIO$GPIO is the I2C bus; GPIO17 (header pin 11) is the usual choice." ;; esac
case "$MINUTES" in ''|*[!0-9.]*) echo "--off-minutes must be a number"; exit 2 ;; esac

install -d -m 0755 /etc/slate-cockpit
printf 'IGN_GPIO=%s\nOFF_MINUTES=%s\n' "$GPIO" "$MINUTES" > "$CONF"
chmod 0644 "$CONF"

apt-get install -y -qq python3-gpiozero python3-lgpio >/dev/null 2>&1 \
  || apt-get install -y -qq python3-gpiozero >/dev/null
getent group gpio >/dev/null || groupadd --system gpio
id -nG slate | grep -qw gpio || usermod -aG gpio slate

BOOT=/boot/firmware/config.txt
[ -f "$BOOT" ] || BOOT=/boot/config.txt
if [ -f "$BOOT" ]; then
  if grep -q '^usb_max_current_enable=1' "$BOOT"; then
    :
  else
    sed -i '/^usb_max_current_enable=/d' "$BOOT"
    printf '\n[all]\n# Truck Assistant DIY power kit: the 5 A buck feeds USB-C without USB-PD.\nusb_max_current_enable=1\n' >> "$BOOT"
    echo "   set usb_max_current_enable=1 in $BOOT (takes effect after a reboot)"
  fi
else
  echo "   note: no boot config found; set usb_max_current_enable=1 by hand"
fi

install -m 0644 "$APP/deploy/pi/power/slate-ign-watch.service" /etc/systemd/system/slate-ign-watch.service
systemctl daemon-reload
systemctl enable slate-ign-watch >/dev/null
systemctl restart slate-ign-watch
echo "   DIY ignition watch on: GPIO$GPIO (header pin $([ "$GPIO" = 17 ] && echo 11 || echo '?')), power off after $MINUTES min with the ignition off."
echo "   Set the timer relay to $(awk "BEGIN{print $MINUTES+3}") min or more."
