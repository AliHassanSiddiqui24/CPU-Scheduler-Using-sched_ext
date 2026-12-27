#!/usr/bin/env python3
"""Record a real run into recording.js, so the page also works without Docker.

    1. start the dashboard (start-ui.cmd or ui/start.sh)
    2. python3 ui/record.py          about 4 minutes, leave the PC alone

It presses every button once in every situation and saves what the machine
really answered, cut into clips. source.js plays the clips back.
"""
import datetime
import json
import threading
import time
import urllib.request
from pathlib import Path

URL = "http://127.0.0.1:8765"
MODES = ("naive", "llc", "adaptive")
events = []                     # (time of arrival, event)
clips, lengths = {}, {}


def listen():
    with urllib.request.urlopen(URL + "/events", timeout=40) as stream:
        for line in stream:
            if line.startswith(b"data: "):
                events.append((time.time(), json.loads(line[6:])))


def press(**message):
    body = json.dumps(message).encode()
    urllib.request.urlopen(urllib.request.Request(URL + "/action", data=body), timeout=10).read()


def wait_for(begin, kind, seconds=30, **fields):
    deadline = time.time() + seconds
    while time.time() < deadline:
        for at, event in events[begin:]:
            if event["type"] == kind and all(event.get(k) == v for k, v in fields.items()):
                return
        time.sleep(0.02)
    raise SystemExit(f"No '{kind}' {fields} within {seconds} s. Nothing was saved.")


def clip(name, action=None, until=None, extra=0.0, only=None):
    """Press a button, wait for the answer and `extra` seconds, keep the events."""
    print(name, flush=True)
    begin, start = len(events), time.time()
    if action:
        press(**action)
    if until:
        wait_for(begin, **until)
    time.sleep(extra)
    lengths[name] = round(time.time() - start, 2)
    clips[name] = [[round(at - start, 2), event] for at, event in events[begin:]
                   if not only or event["type"] in only]


def situation(sched):
    clip(f"steady/{sched}/load", extra=12)
    switch = ("console", "load")
    clip("load/off", {"cmd": "load", "on": False}, {"kind": "load"}, 0.2, switch)
    time.sleep(1.5)
    clip(f"steady/{sched}/idle", extra=7)
    clip("load/on", {"cmd": "load", "on": True}, {"kind": "load"}, 0.2, switch)
    time.sleep(2)
    clip(f"flood/{sched}", {"cmd": "flood"}, {"kind": "flood", "on": False}, 1.5)


def main():
    threading.Thread(target=listen, daemon=True).start()
    wait_for(0, "latency", 60)
    time.sleep(3)
    first = {event["type"]: event for _, event in reversed(events)}
    if first["state"]["state"] != "disabled":
        raise SystemExit("Unplug the scheduler first.")
    intro = [first[kind] for kind in ("startup", "hello", "state", "console", "load")]

    situation("eevdf")
    for mode in MODES:
        plug, attached = {"cmd": "plug", "mode": mode}, {"kind": "attached"}
        clip(f"plug/{mode}", plug, attached, 5)
        situation(mode)
        if events and any(e["type"] == "unplugged" for _, e in clips[f"flood/{mode}"]):
            clip("again", plug, attached, 2)        # the kernel threw it out
        clip(f"unplug/{mode}", {"cmd": "unplug"}, {"kind": "unplugged"}, 0.4)
        clip("again", plug, attached, 2)
        clip(f"crash/{mode}", {"cmd": "crash"}, {"kind": "unplugged"}, 1)
    del clips["again"], lengths["again"]

    for _, event in (item for items in clips.values() for item in items):
        if event["type"] == "trace":                # two decimals are plenty
            for rows in (event["cpus"], event["urgent"]):
                for bar in (bar for row in rows for bar in row):
                    bar[:] = [round(x, 2) if isinstance(x, float) else x for x in bar]
    recording = {"date": datetime.date.today().strftime("%d %B %Y"), "intro": intro, "clips": clips, "lengths": lengths}
    out = Path(__file__).with_name("recording.js")
    out.write_text("// Made by record.py from a real run, do not edit.\nwindow.RECORDING = "
                   + json.dumps(recording, separators=(",", ":")) + ";\n", encoding="utf-8", newline="\n")
    print(f"{out.name}: {len(clips)} clips, {out.stat().st_size // 1000} kB")


if __name__ == "__main__":
    main()
