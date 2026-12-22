# HomelabOS

Touchscreen kiosk for Raspberry Pi — monitor your homelab from a dedicated panel.

See the [operator guide and plugin directory](docs/OPERATIONS.md), [agent pairing and Proxmox setup](docs/PVE.md), and [web-only vPro-KVM pilot](docs/VPRO_PILOT.md).

## Install on fresh Raspberry Pi OS Lite (64-bit)

Flash SD card, then SSH in:

```bash
curl -fsSL https://raw.githubusercontent.com/Matff4/HomelabOS/refs/heads/master/install.sh | sudo bash
```

The script installs dependencies, clones to `/opt/homelabos`, enables `homelabos.service` + kiosk, and adds the **`homelabos-update`** command.

Reboot to start the kiosk on the attached display:

```bash
sudo reboot
```

## Updates

```bash
homelabos-update
homelabos-update --quiet-boot
homelabos-update --dev-vnc      # mirror kiosk display via VNC (development)
homelabos-update --no-dev-vnc   # remove VNC
```

## Agents and Proxmox VE

Pair one [HomelabOS Agent](https://github.com/Matff4/HomelabOS-Agent) in a management LXC or VM through **Dashboard Settings → Agents**. The Pi accepts outbound agent connections on TCP 8443 (HOMELABOS_AGENT_PORT). Only allow trusted agent hosts to reach this port. Keep the existing dashboard and VNC on a trusted administration network. The kiosk and installed plugins are trusted code. Enrollment and PVE views require the loopback console or a local SSH tunnel.

The Proxmox VE marketplace package includes cluster, node and guest widgets plus a fullscreen inventory. The agent stores the PVE token. Core holds recent snapshots in memory. Devices become offline after 60 seconds without reports. Revocation removes access and the latest report. The authority, TLS keys and device registry under data/agents are excluded from dashboard backups. Protect them separately or re-pair after recovery. Keep the system clocks synchronized. Set AGENT_BIN to a native built agent to include the TLS interoperability test in pytest.

## Display sleep

In **Dashboard Settings → Display**, choose how long the kiosk waits before dimming and sleeping. By default it dims to 20% after two idle minutes and sleeps after five. Tap once to wake. [Display setup and recovery](docs/DISPLAY.md) covers HDMI DDC/CI and software blanking.

## SmartPDU

[SmartPDU and Database Core](docs/SMART_PDU.md) provide USB metering, 30 days of rack power history and a local, confirmed rack power cycle.

## Pi 4 fan and GPIO

See [GPIO Core and CPU Fan](docs/GPIO.md) for hardware PWM setup, widget controls and the plugin service interface.

## Dev VNC

Mirrors the exact Cage/Chromium kiosk output using **wayvnc** (Wayland-native).

```bash
homelabos-update --dev-vnc
```

Connect with TigerVNC or RealVNC Viewer to `<pi-ip>:5900` — sign in as `homelabos`. Read the generated password on the Pi with `sudo cat /opt/homelabos/data/dev-vnc.password`. Keep this development service on a trusted LAN. The Wayland session is owned by your Unix user (eg `pi`).

```bash
sudo /opt/homelabos/scripts/dev-vnc.sh status
```

## Development (local machine)

See [DEVELOPMENT.md](DEVELOPMENT.md), [docs/CONTRACTS.md](docs/CONTRACTS.md), and [docs/PLUGIN_AUTHOR.md](docs/PLUGIN_AUTHOR.md).

```bash
python scripts/dev.py
```

Open http://localhost:8000

## Developer install on Pi (from a clone)

```bash
git clone https://github.com/Matff4/HomelabOS.git
cd HomelabOS
sudo bash install.sh              # copies to /opt/homelabos
sudo bash install.sh --in-place   # run directly from clone
```

See [ROADMAP.md](ROADMAP.md).
