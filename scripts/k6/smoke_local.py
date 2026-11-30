"""Run one k6 journey against a loopback stub with throwaway identities, not M8."""

import argparse
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from secrets import token_urlsafe
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from uuid import uuid4


class JourneyStub(BaseHTTPRequestHandler):
    timeout = 3  # Keep shutdown bounded if a local connection stalls.

    def log_message(self, *_args):
        pass

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def dispatch(self):
        stub = self.server
        prefix = "/api/v1"
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 <= length <= 4096:
            self.reply(400, {})
            return
        body = json.loads(self.rfile.read(length)) if length else {}
        if not isinstance(body, dict):
            self.reply(400, {})
            return
        parts = self.path.split("/")
        trip = stub.trip
        reference = {"tipo": "VIAJE", "id": trip}
        detail = {"notificacionId": stub.notice, "referencia": reference}
        if (stub.steps == 0 and self.command == "POST" and len(parts) == 6
                and parts[:4] == ["", "api", "v1", "viajes"] and parts[-1] == "qr"):
            trip = parts[-2]
            actor, status, response = "client", 201, {"viajeId": trip, "token": stub.qr}
            valid = bool(trip) and body == {"clienteId": stub.client_id, "validezSegundos": 30}
        elif stub.steps == 1 and self.command == "POST" and self.path == prefix + "/qr/validaciones":
            actor, status, response = "service", 200, {"viajeId": trip, "valido": True}
            valid = body == {"viajeId": trip, "token": stub.qr}
        elif stub.steps == 2 and self.command == "POST" and self.path == prefix + "/notificaciones":
            actor, status, response = "operator", 202, detail
            valid = (body.get("referencia") == reference and body.get("destinatarioId") == stub.client_id
                     and body.get("canal") == "EMAIL" and body.get("recipient") == f"k6+{trip}@example.invalid")
        elif stub.steps == 3 and self.command == "GET" and self.path == prefix + f"/notificaciones/{stub.notice}":
            actor, status, response, valid = "operator", 200, detail, not body
        else:
            self.reply(404, {})
            return
        if self.headers.get("Authorization") != f"Bearer {stub.tokens[actor]}":
            self.reply(401, {})
            return
        if not valid:
            self.reply(400, {})
            return
        stub.trip, stub.steps = trip, stub.steps + 1
        self.reply(status, response)

    def do_POST(self):
        try:
            self.dispatch()
        except ValueError:
            self.reply(400, {})

    do_GET = do_POST


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    k6 = shutil.which("k6")
    if not k6:
        parser.error("Install k6 and put it on PATH before running this smoke test.")

    with HTTPServer(("127.0.0.1", 0), JourneyStub) as stub, TemporaryDirectory(prefix="k6-smoke-local-") as scratch:
        stub.client_id, stub.notice = str(uuid4()), str(uuid4())
        stub.tokens = {actor: token_urlsafe(24) for actor in ("client", "service", "operator")}
        stub.qr, stub.trip, stub.steps = token_urlsafe(24), None, 0
        config = Path(scratch) / "config.json"
        config.write_text("{}", encoding="utf-8")
        env = {
            "PATH": os.environ.get("PATH", ""), "BASE_URL": f"http://127.0.0.1:{stub.server_port}",
            "CLIENT_ID": stub.client_id, "K6_QR_TOKEN": stub.tokens["client"],
            "K6_SERVICE_TOKEN": stub.tokens["service"], "K6_NOTIFICATION_TOKEN": stub.tokens["operator"],
        }
        worker = Thread(target=stub.serve_forever, daemon=True)
        worker.start()
        try:
            result = subprocess.run(
                [k6, "run", "--no-usage-report", "--quiet", "--address=", "--config", str(config),
                 "--vus", "1", "--iterations", "1", str(Path(__file__).with_name("mixed.js").resolve())],
                env=env, timeout=15,
            )
        except (OSError, subprocess.TimeoutExpired):
            print("Could not complete the local k6 smoke test.", file=sys.stderr)
            return 1
        finally:
            stub.shutdown()
            worker.join()
        if result.returncode or stub.steps != 4:
            print("The simulated journey did not complete all four requests.", file=sys.stderr)
            return 1
        print("Simulated journey verified: 4 requests; no real API or email.")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
