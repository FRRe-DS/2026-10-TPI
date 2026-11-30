"""Disposable loopback API for the real mixed k6 workload; never connects to M8."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
from secrets import token_urlsafe
from threading import Thread
from time import monotonic, process_time
from uuid import uuid4


def rss_bytes():
    try:
        return int(Path("/proc/self/statm").read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE")
    except (AttributeError, IndexError, OSError, ValueError):
        return None


class SimulatedAPI(HTTPServer):
    # Single-threaded request handling keeps trip transitions atomic, even with many VUs.
    request_queue_size = 1024

    def __init__(self, vus):
        self.clients = {str(uuid4()): token_urlsafe(18) for _ in range(vus)}
        self.service = token_urlsafe(24)
        self.operator = token_urlsafe(24)
        self.trips = {}
        self.notifications = {}
        self.qr_counts = {"generated": 0, "validated": 0}
        self.notification_counts = {"accepted": 0, "consulted": 0}
        super().__init__(("127.0.0.1", 0), JourneyHandler)

    def environment(self):
        return {
            "BASE_URL": f"http://127.0.0.1:{self.server_port}",
            "K6_CLIENT_POOL": json.dumps([{"clientId": client_id, "token": token}
                                          for client_id, token in self.clients.items()]),
            "K6_SERVICE_TOKEN": self.service,
            "K6_NOTIFICATION_TOKEN": self.operator,
        }

    def respond(self, method, path, auth, body):
        parts = path.split("/")
        prefix = "/api/v1"
        if (method == "POST" and len(parts) == 6 and parts[:4] == ["", "api", "v1", "viajes"]
                and parts[-1] == "qr"):
            trip, client = parts[-2], body.get("clienteId")
            expected = self.clients.get(client) if isinstance(client, str) else None
            if not expected or auth != f"Bearer {expected}":
                return 401, {}
            if not trip or trip in self.trips or body.get("validezSegundos") != 30:
                return 400, {}
            qr = token_urlsafe(18)
            self.trips[trip] = (client, qr)
            self.qr_counts["generated"] += 1
            return 201, {"viajeId": trip, "token": qr}
        if method == "POST" and path == prefix + "/qr/validaciones":
            if auth != f"Bearer {self.service}":
                return 401, {}
            trip = body.get("viajeId")
            state = self.trips.get(trip) if isinstance(trip, str) else None
            if not state or state[1] is None or body.get("token") != state[1]:
                return 400, {}
            self.trips[trip] = (state[0], None)
            self.qr_counts["validated"] += 1
            return 200, {"viajeId": trip, "valido": True}
        if method == "POST" and path == prefix + "/notificaciones":
            if auth != f"Bearer {self.operator}":
                return 401, {}
            ref = body.get("referencia")
            trip = ref.get("id") if isinstance(ref, dict) else None
            state = self.trips.get(trip) if isinstance(trip, str) else None
            if (not state or state != (body.get("destinatarioId"), None) or ref.get("tipo") != "VIAJE"
                    or body.get("canal") != "EMAIL" or body.get("rol") != "CLIENTE"
                    or body.get("recipient") != f"k6+{trip}@example.invalid"):
                return 400, {}
            notice = str(uuid4())
            detail = {"notificacionId": notice, "referencia": {"tipo": "VIAJE", "id": trip}}
            del self.trips[trip]
            self.notifications[notice] = detail
            self.notification_counts["accepted"] += 1
            return 202, detail
        if method == "GET" and len(parts) == 5 and parts[:4] == ["", "api", "v1", "notificaciones"]:
            if auth != f"Bearer {self.operator}":
                return 401, {}
            detail = self.notifications.pop(parts[-1], None)
            if detail is None:
                return 404, {}
            self.notification_counts["consulted"] += 1
            return 200, detail
        return 404, {}


class JourneyHandler(BaseHTTPRequestHandler):
    timeout = 3

    def log_message(self, *_args):
        pass

    def dispatch(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 <= length <= 4096:
                raise ValueError
            body = json.loads(self.rfile.read(length)) if length else {}
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            status, response = 400, {}
        else:
            status, response = self.server.respond(self.command, self.path, self.headers.get("Authorization"), body)
        data = json.dumps(response).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass  # A VU can disconnect when its stage ends.

    do_GET = do_POST = dispatch


@contextmanager
def simulated_api(vus):
    with SimulatedAPI(vus) as server:
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        worker.start()
        try:
            yield server
        finally:
            server.shutdown()
            worker.join()


def measure_simulation(vus, execute):
    with simulated_api(vus) as server:
        rss_initial = rss_bytes()
        cpu_start, started = process_time(), monotonic()
        result = execute(server.environment())
        wall_elapsed = monotonic() - started
        cpu_percent = 100 * (process_time() - cpu_start) / wall_elapsed if wall_elapsed > 0 else None
        rss_final = rss_bytes()
    return result, {
        "source": "local_simulator_process",
        "status": "observed" if None not in (cpu_percent, rss_initial, rss_final) else "partial",
        "metrics": {
            "cpu_average_percent": cpu_percent,
            "memory_rss_bytes": {"initial": rss_initial, "final": rss_final},
            "qr": server.qr_counts,
            "notifications": server.notification_counts,
        },
    }
