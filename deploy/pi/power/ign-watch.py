#!/usr/bin/env python3
"""Ignition watch for the DIY power kit (no CarPiHAT).

The kit (docs/install/desk.md, 4.3b) is a delay-off timer relay feeding a
12 V -> 5 V 5 A buck into the Pi's USB-C, plus a 12 V automotive relay whose
normally-closed contact (87a) grounds one GPIO while the ignition is OFF.
With the pull-up on, the pin reads:

    high  = ignition on (relay energised, contact open)
    low   = ignition off (relay at rest, contact grounds the pin)

Nothing wired reads high, so a bench Pi with no kit never shuts itself down.

After the ignition has been off for OFF_MINUTES without a break, this asks
logind to power off (the slate user may, deploy/pi/power/51-slate-power.rules).
The timer relay is set a few minutes longer than OFF_MINUTES, so the Pi is
halted cleanly before its 5 V goes away. A quick stop shorter than OFF_MINUTES
changes nothing.

Settings: /etc/slate-cockpit/power.conf (KEY=VALUE), written by
setup-diy-power.sh: IGN_GPIO (BCM number, default 17 = header pin 11) and
OFF_MINUTES (default 20). `--self-test` checks the decision logic only.
"""
import subprocess
import sys
import time

CONF = "/etc/slate-cockpit/power.conf"
POLL_S = 2.0


def read_conf(path=CONF):
    conf = {"IGN_GPIO": "17", "OFF_MINUTES": "20"}
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                conf[k.strip()] = v.strip().strip('"')
    except FileNotFoundError:
        pass
    return int(conf["IGN_GPIO"]), float(conf["OFF_MINUTES"])


class Decider:
    """Pure: feed (now, ignition_on), get True once it is time to power off."""

    def __init__(self, off_minutes):
        self.off_s = off_minutes * 60
        self.off_since = None

    def step(self, now, ign_on):
        if ign_on:
            self.off_since = None
            return False
        if self.off_since is None:
            self.off_since = now
        return now - self.off_since >= self.off_s


def self_test():
    d = Decider(1)                       # 60 s
    assert d.step(0, True) is False
    assert d.step(10, False) is False    # off starts at 10
    assert d.step(69, False) is False
    assert d.step(50, True) is False     # back on: clock resets
    assert d.step(60, False) is False    # off again from 60
    assert d.step(119, False) is False
    assert d.step(120, False) is True
    gpio, mins = read_conf("/nonexistent")
    assert (gpio, mins) == (17, 20.0)
    print("ok")


def main():
    if "--self-test" in sys.argv:
        self_test()
        return
    gpio, off_minutes = read_conf()
    from gpiozero import Button          # python3-gpiozero (+ python3-lgpio on a Pi 5)
    sense = Button(gpio, pull_up=True)   # "pressed" = pin low = ignition off
    d = Decider(off_minutes)
    last = None
    print(f"ign-watch: GPIO{gpio}, power off after {off_minutes:g} min with the ignition off", flush=True)
    while True:
        ign_on = not sense.is_pressed
        if ign_on != last:
            print(f"ign-watch: ignition {'on' if ign_on else 'off'}", flush=True)
            last = ign_on
        if d.step(time.monotonic(), ign_on):
            print("ign-watch: ignition off long enough, powering off", flush=True)
            subprocess.run(["systemctl", "poweroff"], check=False)
            time.sleep(60)               # don't ask again while it goes down
        time.sleep(POLL_S)


if __name__ == "__main__":
    main()
