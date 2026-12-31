# HomelabOS

Touchscreen kiosk for Raspberry Pi — monitor your homelab from a dedicated panel.

See the [operator guide and plugin directory](docs/OPERATIONS.md), [HTTPS management portal and QDevice](docs/PORTAL.md), [Proxmox setup and optional agent pairing](docs/PVE.md), and [web-only vPro-KVM pilot](docs/VPRO_PILOT.md).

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

## Proxmox VE and optional collectors

Install **Proxmox VE 2** with core 1.5 or later. Open **Dashboard Settings → Proxmox VE** on the kiosk or via a loopback SSH tunnel. The plugin reads one cluster directly over HTTPS. Existing node pins are preserved. An upgrade from 1.x requires entering the token on the Pi. See [connection and migration](docs/PVE.md).

Install **Agents** separately only to accept collector connections. This adds the Agents settings tile and TCP 8443 listener. Keep dashboard and VNC on a trusted administration network. Use the kiosk or SSH tunnel to change installed plugins. Installed backend code has the privileges of the Pi service account.

## Display sleep

In **Dashboard Settings → Display**, choose how long the kiosk waits before dimming and sleeping. By default it dims to 20% after two idle minutes and sleeps after five. Tap once to wake. [Display setup and recovery](docs/DISPLAY.md) covers HDMI DDC/CI and software blanking.

## DHCP Server

The [wired DHCPv4 app](docs/DHCP.md) manages the Ethernet pool, gateway, DNS server and leases. Install its host helper once before use. Saving an initial configuration leaves the DHCP server off.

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
