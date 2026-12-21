"""Raspberry Pi 4 PWM0 on GPIO18, routed by the pwm device-tree overlay."""

from pathlib import Path


class HardwarePWM:
    def __init__(self, channel: Path, frequency: int, initial_dc: float):
        self.channel = channel
        self.period_ns = round(1_000_000_000 / frequency)
        if not (channel / "enable").is_file():
            raise RuntimeError("PWM0 unavailable. Run the GPIO18 PWM setup before using cpu-fan.")
        if (channel / "polarity").read_text().strip() != "normal":
            raise RuntimeError("PWM0 must use normal polarity")
        # A previous period may be longer than the new one. Do not write an
        # invalid duty, or momentarily disable a running fan on service restart.
        period = int((channel / "period").read_text())
        if period != self.period_ns:
            if int((channel / "duty_cycle").read_text()) > self.period_ns:
                self._write("duty_cycle", self.period_ns)
            self._write("period", self.period_ns)
        self.value = initial_dc / 100
        self._write("enable", 1)

    def _write(self, field: str, value: int):
        (self.channel / field).write_text(str(value), encoding="ascii")

    @property
    def value(self) -> float:
        return int((self.channel / "duty_cycle").read_text()) / self.period_ns

    @value.setter
    def value(self, duty: float):
        if not 0 <= duty <= 1:
            raise ValueError("PWM duty must be in [0, 1]")
        self._write("duty_cycle", round(self.period_ns * duty))

    def close(self):
        # The boot service owns the export. Leave cooling at full duty.
        self.value = 1.0
