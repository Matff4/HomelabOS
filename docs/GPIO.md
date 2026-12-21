# GPIO Core and CPU Fan on Raspberry Pi 4

GPIO Core is a backend-only marketplace plugin. CPU Fan runs continuously while installed, including when its widget is closed. Removing the widget leaves cooling active. Removing the plugin releases tach and leaves the exported PWM channel at full duty.

## Board setup

This profile uses a four-wire fan with PWM on BCM 18, tach on BCM 15 and two falling edges per revolution. Check that the existing wiring presents Pi-compatible logic levels and that no serial console or other process is driving either pin. Stop any previous fan controller at the handover. This profile dedicates PWM0 to cooling and disables analog audio.

Use the [Raspberry Pi overlay reference](https://github.com/raspberrypi/firmware/blob/master/boot/overlays/README) for the pin and function mapping. Back up `/boot/firmware/config.txt`, change `dtparam=audio=on` to `dtparam=audio=off`, and add these lines at the end on a Pi 4.

```ini
[pi4]
dtoverlay=pwm,pin=18,func=2
[all]
```

With the updated HomelabOS installed and the service user in the gpio group, run the following from the Pi.

```bash
cd /opt/homelabos
sudo install -m 755 scripts/install/pwm0.sh /usr/local/sbin/homelabos-pwm
sudo install -m 644 scripts/install/homelabos-pwm.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable homelabos-pwm
sudo reboot
```

The boot service checks pin routing and exports the Pi 4 PWM0 channel at full duty. The [Linux PWM interface](https://docs.kernel.org/driver-api/pwm.html#using-pwms-with-the-sysfs-interface) uses nanoseconds. A 40,000 ns period requests 25 kHz. The API runs as the normal kiosk user and accesses the prepared channel via `/run/homelabos-pwm/pwm0`. The current Pi profile supports hardware PWM on BCM 18 only.

## Operation

1. Check `systemctl status homelabos-pwm` and `pinctrl get 18`. Expect an active service and PWM0 routing.
2. Install **GPIO Core** and then **CPU Fan** from the store. Select **Edit → + → CPU Fan** to show RPM, CPU temperature, duty and control buttons.
3. Check `/api/plugins/gpio-core/pins`, `/api/plugins/cpu-fan/status` and `/api/plugins/cpu-fan/health`. Verify that changing duty changes the tach reading. The displayed frequency is the requested value.

Automatic control samples every two seconds and ramps from 25% at 45 °C to 100% at 75 °C. It keeps a 25% minimum below 45 °C. Missing temperature readings, no tach pulses on real hardware, and temperatures of 75 °C or above request full power. If the driver rejects a write the worker retries full duty and reports an error. Monitor the physical fan independently during commissioning.

`POST /api/plugins/cpu-fan/control` accepts `{"duty": 50}` for a manual override between 25 and 100 or `{"duty": null}` to resume automatic control. Overrides reset at plugin restart. The worker applies requests on the next sample. The widget offers Auto, 25%, 50%, 75% and 100%.

## Providing or consuming a service

Plugins run as trusted Python in the API process. Install packages only from sources you trust. Pin ownership coordinates cooperating plugins and does not sandbox Python.

A provider defines an APIRouter and a context manager `service_for(plugin_id)`. A backend-only provider declares `"components": []`. A consumer lists provider IDs in `dependencies` and defines a synchronous `setup(services)`. It may return a cleanup function. The loader closes the consumer first and then exits its service contexts on failure, removal, update or shutdown.

For example, declare `"dependencies": ["gpio-core"]`. The following example would control a digital output on a separate, pre-wired pin.

```python
from fastapi import APIRouter

router = APIRouter()

def setup(services):
    global output
    output = services["gpio-core"].output(17)

@router.post("/toggle")
async def toggle():
    output.value = not output.value
    return {"active": bool(output.value)}
```

For a tach waveform carrying PWM, CPU Fan enables `carrier=True` to count dense bursts while rejecting isolated spikes. The service also provides `falling_edge(pin, callback, debounce_us=0, carrier=False)` with a pull-up and optional burst filtering using kernel timestamps and `pwm(pin, frequency, duty_percent=100)`. Set a PWM device's `value` from 0 to 1 after allocation. A second claim on an occupied pin fails and partial setup is released. Use `HOMELABOS_DEV=1` for simulated devices.
