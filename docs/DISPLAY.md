# Kiosk display sleep

In **Dashboard Settings → Display**, choose **Dim after**, **Dim brightness** and **Sleep after**. Both timers count from the last input, including interactions inside widgets and fullscreen apps. Select **Never** to disable either stage. When both are enabled, dimming must come first. Defaults are 2 minutes, 20% and 5 minutes.

The first tap wakes the kiosk and is consumed. A keyboard press, wheel or click also works. A VNC mirror of the kiosk shares this behavior. Regular browser tabs stay awake. The Pi, fan controller and telemetry keep running through both stages.

Dimming uses a black overlay, so the monitor keeps its own brightness setting. Sleep adds an opaque screen. A verified monitor can also enter hardware standby over HDMI DDC/CI. A black image alone may leave the backlight on.

## Enable hardware standby on a new panel

Only enable hardware sleep after confirming that the display wakes from D6 mode 04 using mode 01 and that touch is independently powered. Some monitors stop responding while asleep. Keep a physical way to turn the panel back on during testing.

The kiosk installer installs ddcutil and loads i2c-dev. The service user needs access to the display's I²C device. The following example identifies a connected HDMI panel and reads its power mode without changing it.

```bash
port=/sys/class/drm/card1-HDMI-A-1
cat "$port/status"
bus=$(basename "$(readlink -f "$port/ddc")")
ddcutil --bus "${bus#i2c-}" --skip-ddc-checks getvcp D6 --terse
sha256sum "$port/edid"
```

Set `HOMELABOS_DDC_EDID` in `/opt/homelabos/.env` to the verified display's 64-character lowercase hash. Restart HomelabOS and the kiosk. Leave the value empty for software blanking only. The installer preserves it on updates. Core follows the DRM link only for a unique matching HDMI panel. Missing devices, failed checks and development mode use software blanking.

## Fixed LCDs that disconnect on wake

If waking the panel briefly drops the last HDMI output and restarts Chromium, set `HOMELABOS_DDC_KEEP_CONNECTED=1` alongside the verified EDID in `.env` and restart `homelabos-kiosk`. The installer preserves this option. Leave it off for hot-swappable monitors.

At kiosk startup a root-owned helper sets the matching DRM connector to `on-digital` only if exactly one connected panel matches. The LCD still enters DDC standby. Keeping the Wayland output alive preserves the open pane and temporary widget selections in memory. An actual kiosk restart still starts a fresh session.

Stopping the kiosk restores automatic detection. To disable the workaround, set the option to `0` and restart the kiosk. No boot parameters change.

## Recovery

Only the local kiosk can request DDC transitions. It renews sleep every 15 seconds. Core attempts to wake after 60 seconds without renewal, on shutdown, or when it finds a pending wake after a crash. A failed wake is retried in the background. Check `journalctl -u homelabos` for DDC activity.

For manual recovery on the verified panel, use the same bus variable as above.

```bash
ddcutil --bus "${bus#i2c-}" --skip-ddc-checks --noverify setvcp D6 01
```

If the monitor stops responding, use its physical power control and disable hardware standby by clearing the hash. Avoid D6 mode 05, which can require physical intervention.
