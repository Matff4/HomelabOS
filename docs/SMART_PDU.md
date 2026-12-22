# SmartPDU on HomelabOS

Install **Database Core**, then **SmartPDU**. Add **Rack Power**, **Power History**, and optionally **Cycle rack** from Edit → +. The firmware runs separately on the battery-backed Arduino Micro. Installing the plugin does not flash a board.

## Monitoring

The plugin opens `/dev/serial/by-id/usb-Arduino_LLC_Arduino_Micro-if00` at 115200 baud on Linux. The service user needs dialout membership. Close other serial monitors before use. The worker polls `status` every five seconds, independently of dashboard visibility, and reconnects after USB loss. Development mode never opens hardware.

The live widget displays watts, volts, amps, cumulative kWh, frequency, power factor and battery voltage. Disconnected or invalid readings are marked unavailable. Samples are stored every 15 seconds for 30 days. Charts show interval averages and peaks for 15 minutes, an hour, a day, a week or 30 days. An empty chart means no samples have arrived for that range. Older firmware supports read-only monitoring, with relay state unknown.

- `GET /api/plugins/smart-pdu/status` returns the last reading, its Unix timestamp and connection state.
- `GET /api/plugins/smart-pdu/history?range=1h` returns time buckets with sample counts, average watts and low/high watts.
- `GET /api/plugins/smart-pdu/health` reports communication or meter errors.

## USB troubleshooting

Check the status timestamp twice, at least five seconds apart. A cached reading can coexist with `online: false`. Use `ls -l /dev/serial/by-id/` to confirm the path and check dialout access. Seeing the Micro in `lsusb` only confirms enumeration. If telemetry stalls, check the plugin health and kernel USB log. Avoid opening a second serial monitor while the plugin owns the port.

The watchdog firmware uses an eight-second hardware watchdog and a 25 ms Wire timeout. After an OLED timeout it keeps metering and retries display initialization after one minute. The original outage did not establish the OLED as the cause. Treat controller resets and firmware changes as separate maintenance operations. Never use a rack cycle to recover monitoring.

## Power cycle

**The entire rack loses power immediately, including the Pi.** Stop workloads and save changes before confirming. The Linux sync request flushes pending writes on the Pi. It does not shut down the servers or Pi gracefully.

The shortcut works on the loopback kiosk. A tap requests a single-use token and opens a confirmation dialog. Cancel leaves the relay alone. Confirmation expires in 30 seconds. On confirmation, the backend queries status again and requires the exact `SmartPDU/2 CYCLE20` marker and an ON output. It sends a single fixed `cycle 20 confirm` command, with no automatic retries or off/toggle fallback. The controller drives D10 high to open the normally closed relay, waits 20 seconds on its own clock and returns D10 low. It performs no USB, sensor or OLED operations while the relay is open.

Treat VNC access to the kiosk as physical console access. Only use trusted plugins on a trusted network. The local browser guard does not isolate malicious code already running on the Pi. Verify actual relay operation separately during a maintenance window with noncritical loads.

## Database Core

Declare `"dependencies": ["database-core"]`. In `setup(services)`, save the transaction factory from `services["database-core"]`. Use a fresh transaction per operation, including inside worker threads.

```python
def setup(services):
    global transaction
    transaction = services["database-core"]
    with transaction() as db:
        db.execute("CREATE TABLE IF NOT EXISTS readings (ts INTEGER PRIMARY KEY, watts REAL)")
```

Each consumer gets its own SQLite file under `data/databases/<plugin-id>.sqlite3`. Successful transactions commit and errors roll back. Each plugin manages its own schema and retention. Updates and uninstalls preserve data. HomelabOS backups include consistent SQLite snapshots.
