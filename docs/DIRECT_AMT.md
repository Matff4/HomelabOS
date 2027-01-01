# Direct Intel AMT pilot

Core 1.7 and the separate vpro-amt package serve the console at `/plugins/vpro-amt/`. Management uses WS-Man over 16993. The plugin handles Intel redirection authentication and reads RGB565 video over 16995. It checks the configured certificate fingerprint on both sockets before sending credentials. A dedicated TLS context supports the firmware’s legacy server hello. There is no global TLS change. Standalone mode uses no MeshCentral service or login. The optional virtual drive uses its separately installed disc codec.

## Local pilot authentication

Preserve the previous gateway binary, service units, environment, state and private MeshCentral database before changing modes. Check for active console sessions and ISO redirection. Build the Go gateway in scripts/vpro-kvm for the Pi and install its updated hos-kvm.service. Keep the existing private bind, HTTPS configuration and alias. The old installer targets the MeshCentral deployment and should not be re-run for local pilot mode.

1. As root run `python3 scripts/vpro-kvm/make-test-admin.py` once. The root-only file `/root/hos-test-admin` contains the generated random password and the authenticator setup key. Add the key to a TOTP app using SHA-1, six digits and a 30-second period. Keep both machines' clocks synchronized. Treat the file like both factors. Do not copy it into chat or a repository.
2. Add `HOS_LOCAL_ADMIN=1` to `/etc/hos-kvm/gateway.env`. Reload systemd, disable and stop hos-mesh, then restart hos-kvm. The local mode fails closed when the verifier is missing. It hides and blocks the original KVM routes. The optional old plugin can stay installed for rollback.
3. Sign in as `test-admin` with the random password and current authenticator code. Used codes cannot be reused in the same service lifetime. This is a temporary gateway account. It grants no Raspberry Pi OS login. Migrate to a permanent identity provider before retiring it. The verifier is suitable only for the generated high-entropy secret.

## Host configuration

Install vPro AMT from Marketplace. Provision one entry per host from the core working directory as the HomelabOS service user. Independently verify the firmware certificate fingerprint over a trusted management connection. Both ports must use the same certificate. Do not use the example IP for a live deployment.

```sh
.venv/bin/python scripts/provision-amt.py node-01 --ip 192.168.10.31 --fingerprint VERIFIED_SHA256
```

The password is entered interactively and stored in the encrypted vpro-amt record. Repeat the command to rotate credentials. Close active sessions before removing a record with `scripts/provision-amt.py node-01 --remove`. Verify AMT's TLS listener and KVM service are enabled. The plugin never changes those settings. Intel documents the [listener](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/HTMLDocuments/WS-Management_Class_Reference/AMT_RedirectionService.htm) and [KVM service](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/HTMLDocuments/WS-Management_Class_Reference/CIM_KVMRedirectionSAP.htm) separately.

Choose a controller and Connect. Video opens in view-only mode. Enable input to focus the display and use the keyboard, mouse or function-key strip. Hard reset and hard off interrupt guests immediately. Power commands require a short-lived confirmation. Serial redirection is unavailable. Fit and zoom cannot restore pixels omitted by firmware.

## Shared recovery images

In **vPro AMT**, select a host and open **ISO library**. Upload an ISO 9660 image once, or select an existing one. The private library on the Pi holds 8 GiB. Each image must be smaller than 2 GiB and contain whole 2048-byte sectors. Keep the tab open during upload.

**Attach for 8 hours** presents a read-only virtual DVD at the next boot. Wait for **attached** before booting. Choose the DVD in the firmware boot menu yourself. Attaching never sends power commands or changes boot order. You can choose 48 hours before attaching. **Extend to 48 hours** resets the deadline to 48 hours from the click.

The Pi keeps serving the image after browser disconnect or logout. Reopen the library on the same host to see the expiry or detach. Each host has one drive and can use the same image simultaneously. In-use images cannot be deleted. Disconnecting AMT, restarting the gateway or core, updating the plugin or losing Pi power ends redirection. There is no automatic remount. Wait for installations to finish before maintenance.

### Installing the drive worker

Use vPro AMT 0.4.0 with the matching core routes and rebuilt gateway. Enable Intel storage redirection and its TLS listener on the target. On the Pi, keep the existing private library in /var/lib/hos-kvm. Install scripts/vpro-kvm/ider.cjs to /usr/local/lib/hos-kvm/ider.cjs alongside the existing ider/node and ider/amt-ider-module.js. For a fresh install with the pinned 1.3.2 source package staged, install-ider.sh copies the worker, runtime and license without starting MeshCentral. Run the installed worker test with the --direct flag from the worker directory. The plugin authenticates directly against the pinned controller over TLS. Only the authenticated worker stream passes through the internal loopback WebSocket.

## Reading the console

**Last POST** shows the newest firmware progress entry found in the last 32 Intel AMT log records, with the controller timestamp in UTC. It can describe an earlier boot. A setup event indicates that firmware reached that stage. It cannot establish that the screen is visible. The viewer omits the indicator if no relevant event is available. The [Intel event log API](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/HTMLDocuments/WS-Management_Class_Reference/AMT_MessageLog.htm) requires event log read access.

An all-black frame is a working video transport with no visible image. Leave it connected while changing displays. If a physical monitor makes UEFI visible but a headless plug does not, try an EDID emulator that can learn the working monitor and retain it without the monitor connected. GRUB and the Linux display driver start too late to change UEFI setup. Do not retry a power command just because the screen is black.

Power status and video travel over separate connections. A status timeout shows **Power unknown**. An inventory timeout leaves a successful power reading intact. On a lost video connection the viewer can reconnect in view-only mode without replaying inputs or power actions. Refresh the browser page after updating an already open viewer.

The Power menu queries available transitions each time it opens. Disconnect video and reopen Power if a transition is missing or rejected. Hard reset uses AMT state 10. Power cycle uses state 5 on the selected host only and requires a separate confirmation. Neither action operates the rack PDU. A failed reset never triggers an automatic power cycle. Firmware code 2 is an unspecified rejection, including unsupported transitions.

For BIOS setup choose **Power → Power on to UEFI** on a shut-down host. **Hard reset to UEFI** immediately interrupts a running host and all guests. After confirmation the plugin checks host state and boot capabilities, selects the single-use role **before** the [Intel boot settings write](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/HTMLDocuments/WS-Management_Class_Reference/AMT_BootSettingData.htm), and checks BIOSSetup readback before sending power. A previously cleared BIOSSetup flag can remain true. Uncleared options still block a new override. An accepted request does not prove that the BIOS honored it.

The viewer closes its stream before sending a power action and polls for the result on the Pi. If it was connected, it attempts to restore video in view-only mode after startup or reset. Cancel stops video retries. Power commands never repeat automatically.

The viewer starts in **Fit** and centers the image in the space available above the keyboard, including in fullscreen. **Zoom area** switches to view only. Drag a rectangle around a section or click to center it. Drag the enlarged image to pan. Enable input again when ready to control the host.

On HD and larger frames the driver asks for the [Intel RFB capture state](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/WordDocuments/RFB_Extensions.htm). When AMT reports reduced capture, the driver requests native capture once per connection if the mode allows it. This can increase bandwidth. It never writes the controller's [saved capture policy](https://software.intel.com/sites/manageability/AMT_Implementation_and_Reference_Guide/HTMLDocuments/WS-Management_Class_Reference/IPS_KVMRedirectionSettingData.htm).

If letters look broken, try a lower output resolution or a larger Linux console font. For an 8 × 16 font, [setfont -d](https://manpages.debian.org/trixie/kbd/setfont.8.en.html) repeats each pixel in both directions before AMT captures the screen. Run once from a readable root shell on the host. Adjust tty1 if the display uses a different virtual terminal. Keep the saved font until restored.

```sh
setfont -C /dev/tty1 -O /run/hos-font.psf && setfont -C /dev/tty1 -d /run/hos-font.psf
# Restore in the same boot
setfont -C /dev/tty1 /run/hos-font.psf
```

This affects the Linux console only. For firmware and boot menus, try an HDMI emulator that advertises at most 1920 × 1080 at the next planned boot.

## Rollback

End direct sessions, remove HOS_LOCAL_ADMIN from the environment, enable and start hos-mesh, then restart hos-kvm. Verify the original login and vPro-KVM tile before removing the pilot files. To revert the entire binary, restore the saved gateway, environment and unit together. Revoke temporary credentials on both controllers when testing ends and update or remove their encrypted records. Retire the temporary administrator verifier and root-only setup file once the replacement login works.
