"""Run a local service factory and exit when its launcher closes stdin."""
from importlib import import_module
import socket
import sys
from threading import Thread

import uvicorn


class LocalServer(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets)
        if self.started:
            print("local-v1-ready", flush=True)


module, factory = sys.argv[1].split(":")
port = int(sys.argv[2])
app = getattr(import_module(module), factory)()
server = LocalServer(uvicorn.Config(app, access_log=False, log_level="warning"))


def wait_for_launcher():
    sys.stdin.read()
    server.should_exit = True


with socket.socket() as listener:
    listener.bind(("127.0.0.1", port))
    Thread(target=wait_for_launcher, daemon=True).start()
    server.run(sockets=[listener])
