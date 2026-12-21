"""GPIO character-device input with monotonic kernel timestamps."""

import logging
from threading import Event, Thread

logger = logging.getLogger(__name__)


class PulseFilter:
    """Reject bounce and optionally recover a fan tach signal carrying PWM."""

    def __init__(self, quiet_us, carrier=False):
        self.quiet_ns = quiet_us * 1000
        self.carrier = carrier
        self.last = None
        self.bucket = None
        self.edges = 0
        self.dense_until = 0

    def accept(self, timestamp_ns, falling=True):
        if self.carrier:
            # At partial duty the Pi sees many edges per high half-cycle.
            # Ignore isolated spikes between bursts. At continuous high
            # duty there is no carrier, so count ordinary falling edges.
            bucket = timestamp_ns // 500_000
            if bucket != self.bucket:
                self.bucket = bucket
                self.edges = 0
            self.edges += 1
            if self.edges == 6:
                self.dense_until = timestamp_ns + 40_000_000
            elif timestamp_ns < self.dense_until or not falling:
                return False
        previous = self.last
        self.last = timestamp_ns
        return previous is None or timestamp_ns - previous >= self.quiet_ns


class FallingEdgeInput:
    def __init__(self, pin, callback, debounce_us, carrier):
        import gpiod
        from gpiod.line import Bias, Direction, Edge

        self.stop = Event()
        self.callback = callback
        self.filter = PulseFilter(debounce_us, carrier)
        self.falling = gpiod.EdgeEvent.Type.FALLING_EDGE
        self.request = gpiod.request_lines(
            "/dev/gpiochip0",
            consumer="HomelabOS",
            event_buffer_size=1024,
            config={pin: gpiod.LineSettings(
                direction=Direction.INPUT,
                bias=Bias.PULL_UP,
                edge_detection=Edge.BOTH if carrier else Edge.FALLING,
            )},
        )
        self.reader = Thread(target=self._read, name=f"gpio-{pin}", daemon=True)
        try:
            self.reader.start()
        except Exception:
            self.request.release()
            raise

    def _read(self):
        while not self.stop.is_set():
            try:
                if not self.request.wait_edge_events(timeout=0.1):
                    continue
                # Drain batches for noisy lines without waking for every edge.
                if self.filter.quiet_ns and self.stop.wait(0.01):
                    break
                while not self.stop.is_set():
                    for event in self.request.read_edge_events(max_events=512):
                        if self.filter.accept(event.timestamp_ns, event.event_type == self.falling):
                            self.callback()
                    if not self.request.wait_edge_events(timeout=0):
                        break
            except Exception:
                logger.exception("GPIO edge reader failed")
                self.stop.wait(1)

    def close(self):
        self.stop.set()
        self.reader.join()
        self.request.release()
