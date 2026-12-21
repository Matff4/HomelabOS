#!/usr/bin/env bash
# Opt-in boot service for Raspberry Pi 4, dtoverlay=pwm,pin=18,func=2.
# Only expose the designated channel to the unprivileged kiosk.
set -euo pipefail
pinctrl get 18 | grep -qi 'PWM0' || { echo "GPIO18 is not routed to PWM0"; exit 1; }
for chip in /sys/class/pwm/pwmchip*; do
  [[ "$(readlink -f "$chip/device")" == */fe20c000.pwm ]] || continue
  channel="$chip/pwm0"
  if [[ ! -d "$channel" ]]; then
    echo 0 > "$chip/export"
  fi
  # The kernel uses nanoseconds. Start at full speed before the API loads.
  if [[ $(cat "$channel/duty_cycle") -gt 40000 ]]; then
    echo 40000 > "$channel/duty_cycle"
  fi
  echo 40000 > "$channel/period"
  echo 40000 > "$channel/duty_cycle"
  echo 1 > "$channel/enable"
  chgrp gpio "$channel/duty_cycle" "$channel/period" "$channel/enable"
  chmod g+rw "$channel/duty_cycle" "$channel/period" "$channel/enable"
  ln -sfn "$channel" /run/homelabos-pwm/pwm0
  exit 0
done
echo "Pi 4 PWM controller not found"
exit 1
