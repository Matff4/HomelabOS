"""One pin registry for the real board and the development simulator."""

from __future__ import annotations

import logging
from pathlib import Path
from threading import RLock
from typing import Any

from core.hal.edges import FallingEdgeInput
from core.hal.pwm import HardwarePWM

logger = logging.getLogger(__name__)


class MockPWMDevice:
    def __init__(self, pin, initial_dc):
        self.pin = pin
        self.value = initial_dc / 100
        self.closed = False

    def close(self):
        self.closed = True


class MockDigitalInput:
    def __init__(self, pin, callback):
        self.pin = pin
        self.callback = callback
        self.closed = False

    def close(self):
        self.closed = True


class HardwareRegistry:
    def __init__(self):
        self.pins: dict[int, dict[str, Any]] = {}
        self._lock = RLock()

    def _claim(self, pin, owner, mode, create):
        if type(pin) is not int or not 2 <= pin <= 27:
            raise ValueError("Expected a BCM pin from 2 to 27")
        with self._lock:
            if pin in self.pins:
                raise RuntimeError(f"GPIO{pin} is owned by {self.pins[pin]['owner']}")
            device = create()
            self.pins[pin] = {"owner": owner, "mode": mode, "obj": device}
            return device

    def setup_pwm(self, pin: int, owner: str, freq: int, initial_dc: float):
        if not 1 <= freq <= 100_000 or not 0 <= initial_dc <= 100:
            raise ValueError("Invalid PWM frequency or duty cycle")
        return self._claim(pin, owner, "PWM", lambda: self._pwm(pin, freq, initial_dc))

    def setup_interrupt(self, pin: int, owner: str, callback, debounce_us=0, carrier=False):
        return self._claim(pin, owner, "INTERRUPT", lambda: self._input(pin, callback, debounce_us, carrier))

    def setup_output(self, pin: int, owner: str):
        return self._claim(pin, owner, "OUTPUT", lambda: self._output(pin))

    def allocations(self):
        with self._lock:
            return [{"pin": pin, "owner": entry["owner"], "mode": entry["mode"]}
                    for pin, entry in self.pins.items()]

    def release_pin(self, pin: int, owner: str):
        with self._lock:
            entry = self.pins.get(pin)
            if entry and entry["owner"] == owner:
                entry["obj"].close()
                del self.pins[pin]

    def cleanup_all(self):
        for row in self.allocations():
            try:
                self.release_pin(row["pin"], row["owner"])
            except Exception:
                logger.exception("Could not release GPIO%s", row["pin"])


class MockHardwareRegistry(HardwareRegistry):
    def _pwm(self, pin, frequency, initial_dc):
        return MockPWMDevice(pin, initial_dc)

    def _input(self, pin, callback, debounce_us, carrier):
        return MockDigitalInput(pin, callback)

    def _output(self, pin):
        return MockPWMDevice(pin, 0)


class GpioHardwareRegistry(HardwareRegistry):
    def _pwm(self, pin, frequency, initial_dc):
        if pin != 18:
            raise ValueError("The Pi 4 PWM0 configuration uses GPIO18")
        return HardwarePWM(Path("/run/homelabos-pwm/pwm0"), frequency, initial_dc)

    def _input(self, pin, callback, debounce_us, carrier):
        return FallingEdgeInput(pin, callback, debounce_us, carrier)

    def _output(self, pin):
        from gpiozero import DigitalOutputDevice

        return DigitalOutputDevice(pin, initial_value=False)


_registry: HardwareRegistry | None = None


def get_hal(*, mock: bool) -> HardwareRegistry:
    global _registry
    if _registry is None:
        _registry = MockHardwareRegistry() if mock else GpioHardwareRegistry()
    return _registry


def reset_hal() -> None:
    global _registry
    if _registry is not None:
        _registry.cleanup_all()
    _registry = None
