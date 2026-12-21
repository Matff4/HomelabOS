"""HAL tests."""

from core.hal import get_hal, reset_hal


def test_mock_hal_pwm():
    reset_hal()
    hal = get_hal(mock=True)
    pwm = hal.setup_pwm(13, "demo", freq=100, initial_dc=50.0)
    pwm.value = 0.75
    assert pwm.value == 0.75
    hal.cleanup_all()
    reset_hal()


def test_tach_counts_bursts_without_counting_pwm_carrier():
    from core.hal.edges import PulseFilter

    tach = PulseFilter(1000)
    # A pulse every 10 ms with PWM edges every 40 us for half the cycle.
    times = [start + edge for start in range(0, 1000000, 10000)
             for edge in range(0, 5000, 40)]
    assert sum(tach.accept(us * 1000) for us in times) == 100
    # At full duty there is one clean falling edge per pulse.
    assert sum(tach.accept(us * 1000) for us in range(1000000, 2000000, 4700)) == 213
    unfiltered = PulseFilter(0)
    assert all(unfiltered.accept(us * 1000) for us in times)


def test_tach_ignores_isolated_noise_and_switches_to_clean_signal():
    from core.hal.edges import PulseFilter

    tach = PulseFilter(1500, carrier=True)
    for length_us in (20000, 9600, 6400):
        start = 0
        tach = PulseFilter(1500, carrier=True)
        for _ in range(50):
            times = [*range(start, start + length_us // 2, 20),
                     start + length_us // 2 + 1200, start + length_us - 800]
            assert sum(tach.accept(us * 1000) for us in times) == 1
            start += length_us
        start += 50000
        assert sum(tach.accept((start + n * 2350) * 1000, falling=n % 2 == 0)
                   for n in range(200)) == 100
