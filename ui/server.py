"""Runs in the container, outside the test machine.

Boots the test machine (QEMU with Ubuntu's 7.0 kernel), serves the web page,
passes button clicks to agent.py inside the machine and its reports back to
every open browser. Uses only Python's standard library.
"""
import json
import os
import queue
import subprocess
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = 8765
UI = Path(__file__).parent
KERNEL = "7.0.0-43-generic"
ACTIONS = {"plug", "unplug", "crash", "load", "flood"}
KEEP = {"latency": 120, "console": 80}      # history for browsers that join later


class Machine:
    def __init__(self):
        self.proc = None
        self.lock = threading.Lock()
        self.browsers = set()
        self.history = []
        self.timeline = []

    def publish(self, event):
        text = json.dumps(event, separators=(",", ":"))
        with self.lock:
            kind = event["type"]
            same = [i for i, (k, _) in enumerate(self.history) if k == kind]
            if len(same) >= KEEP.get(kind, 1):
                del self.history[same[0]]
            self.history.append((kind, text))
            for browser in self.browsers:
                browser.put(text)

    def join(self):
        browser = queue.Queue()
        with self.lock:
            for _, text in self.history:
                browser.put(text)
            self.browsers.add(browser)
        return browser

    def leave(self, browser):
        with self.lock:
            self.browsers.discard(browser)

    def step(self, name, begin):
        self.timeline.append({"name": name, "seconds": round(time.time() - begin, 1)})
        self.publish({"type": "startup", "steps": self.timeline, "host_kernel": os.uname().release})

    def run_forever(self):
        while True:
            with self.lock:
                self.history.clear()
            self.timeline = []
            begin = time.time()
            subprocess.run(["make", "-s", "BUILD=/out", "BTF=/opt/vmlinux.btf"], cwd="/proj", check=True)
            self.step("compile", begin)

            begin = time.time()
            self.proc = subprocess.Popen(
                ["vng", "--run", KERNEL, "--user", "root", "--memory", "1024M", "--cpus", "4", "--rw",
                 "--exec", "cp -r /out /tmp/out && exec python3 -u /proj/ui/agent.py"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            for line in self.proc.stdout:
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if event.get("type") == "hello":
                    self.step("boot", begin)
                self.publish(event)
            self.proc.wait()
            self.publish({"type": "down"})
            time.sleep(1)

    def act(self, message):
        self.proc.stdin.write(json.dumps(message) + "\n")
        self.proc.stdin.flush()


machine = Machine()


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(UI), **kwargs)

    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def local(self):
        """Refuse other web sites that try to press our buttons."""
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        return (host in (f"localhost:{PORT}", f"127.0.0.1:{PORT}")
                and origin in (None, f"http://{host}"))

    def do_GET(self):
        if self.path != "/events":
            return super().do_GET()
        if not self.local():
            return self.send_error(403)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        browser = machine.join()
        try:
            while True:
                try:
                    text = browser.get(timeout=10)
                    self.wfile.write(f"data: {text}\n\n".encode())
                except queue.Empty:
                    self.wfile.write(b": still here\n\n")
                self.wfile.flush()
        except OSError:
            pass
        finally:
            machine.leave(browser)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(min(length, 1000))
        if self.path != "/action" or not self.local():
            return self.send_error(403)
        try:
            message = json.loads(body)
            if message["cmd"] not in ACTIONS:
                raise ValueError
            machine.act(message)
        except (ValueError, KeyError, TypeError):
            return self.send_error(400)
        except (OSError, AttributeError):   # the machine is not up (yet)
            return self.send_error(503)
        self.send_response(204)
        self.end_headers()


if __name__ == "__main__":
    threading.Thread(target=machine.run_forever, daemon=True).start()
    ThreadingHTTPServer(("", PORT), Handler).serve_forever()
