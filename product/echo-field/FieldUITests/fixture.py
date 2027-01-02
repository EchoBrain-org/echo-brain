import base64
import datetime
import html
import json
import secrets
import socket
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

HOST, PORT = "127.0.0.1", 45710
PROJECT_ID = "prj_173204b6-3dc1-481d-b131-0026ef251242"
ORGANIZATION = f"org_{uuid.uuid4()}"
state_lock = threading.Condition()
PEOPLE = {}
handoffs = {}
submissions = []
mode = "deliver"
person = "A"


def expiry():
    return (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=15)).isoformat(
        timespec="milliseconds"
    ).replace("+00:00", "Z")


def make_person(name):
    expires = expiry()
    return {
        "organization_id": ORGANIZATION,
        "principal_id": f"prn_{uuid.uuid4()}",
        "membership_id": f"mem_{uuid.uuid4()}",
        "display_name": f"Field Tester {name}",
        "membership_type": "employee",
        "identity_binding_id": f"oib_{uuid.uuid4()}",
        "session_family_id": f"psf_{uuid.uuid4()}",
        "access_token": name * 43,
        "refresh_token": name.lower() * 43,
        "access_expires_at": expires,
        "refresh_expires_at": expires,
        "hard_reauthentication_at": expires,
    }


class Handler(BaseHTTPRequestHandler):
    context_id = "ctx_" + "a" * 64

    def log_message(self, *_):
        pass

    def send(self, status, value=None, mime="application/json"):
        body = json.dumps(value).encode() if mime == "application/json" and value is not None else value or b""
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def authorized(self):
        return self.headers.get("Authorization") == f"Bearer {PEOPLE[person]['access_token']}"

    def drop_connection(self):
        self.connection.shutdown(socket.SHUT_RDWR)
        self.close_connection = True

    def do_GET(self):
        with state_lock:
            self.get()

    def get(self):
        path = urlsplit(self.path).path
        if path == "/test":
            self.send(200, submissions)
        elif path.startswith("/browser/") and path.removeprefix("/browser/") in handoffs:
            handoff = handoffs.pop(path.removeprefix("/browser/"))
            session = base64.urlsafe_b64encode(json.dumps(PEOPLE[person]).encode()).decode().rstrip("=")
            page = f"""<!doctype html><title>Echo Field test sign-in</title>
<form id="handoff" method="post" action="{html.escape(handoff['url'])}">
<input type="hidden" name="token" value="{html.escape(handoff['token'])}">
<input type="hidden" name="session" value="{session}">
<button>Continue as Field Tester</button>
</form>"""
            self.send(200, page.encode(), "text/html; charset=utf-8")
        elif path == "/v2/person/projects" and self.authorized():
            if mode == "offline":
                self.drop_connection()
                return
            self.send(200, {
                "schema_version": 2, "kind": "echo-project-list-v2", "next_cursor": None,
                "items": [] if mode == "withdrawn" else [
                    {"schema_version": 2, "kind": "echo-project-summary-v2", "project_id": PROJECT_ID,
                     "name": "Site Survey", "created_at": expiry(), "role": "member", "status": "active"}
                ],
            })
        else:
            self.send(404)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        with state_lock:
            self.post(body)

    def post(self, body):
        global mode, person
        if self.path == "/test":
            settings = json.loads(body)
            mode, person = settings["mode"], settings["person"]
            if settings.get("reset"):
                submissions.clear()
                PEOPLE.update({name: make_person(name) for name in ("A", "B")})
            state_lock.notify_all()
            self.send(200, submissions)
        elif self.path == "/v2/session/oidc/begin":
            begin = json.loads(body)
            if begin.get("kind") != "existing_identity_login":
                self.send(400)
                return
            handoff = str(uuid.uuid4())
            handoffs[handoff] = begin["loopback_handoff"]
            self.send(201, {"authorization_url": f"http://{HOST}:{PORT}/browser/{handoff}", "expires_at": expiry()})
        elif self.path == "/v2/session/revocations":
            self.send(204)
        elif self.path == "/v2/session/refresh" and mode in ("revoked", "renew"):
            session = PEOPLE[person]
            if json.loads(body) != {"refresh_token": session["refresh_token"]}:
                self.send(401)
                return
            session.update(access_token=secrets.token_urlsafe(32), refresh_token=secrets.token_urlsafe(32))
            if mode == "renew":
                mode = "deliver"
            self.send(200, session)
        elif self.path == "/v1/person/native-reviews" and self.authorized():
            data = json.loads(body)
            session = PEOPLE[person]
            action = data["command"]["action"]
            revision = "8803f321-6293-4216-9e29-75e9bc4b16a0"
            if data["context_id"] != self.context_id:
                self.send(400)
                return
            if action == "approve" and mode == "lose_approval_response":
                mode = "already_saved"
                self.drop_connection()
                return
            note = json.loads(submissions[-1])["text"] if submissions else ""
            corrected = "58f69a14-f66c-4c32-ae75-fc86d54a48cd"
            if note.startswith("Slip B-03"):
                view = {"title": "Receiving tracker"}
                if action == "open":
                    view.update(kind="draft", id=revision, detail="Record delivery", lines=["Usable · 0 → 3"],
                                fields=[{"key": "damaged", "label": "Damaged", "value": "0"}])
                elif data["command"] == {"action": "correct", "id": revision, "values": {"damaged": "1"}}:
                    view.update(kind="draft", id=corrected, detail="Record delivery", lines=["Usable · 0 → 2"])
                elif data["command"] == {"action": "approve", "id": corrected}:
                    view.update(kind="saved", detail="Saved and verified on disk", lines=["Usable · 2", "Needed · 8"])
                else:
                    self.send(400)
                    return
            elif note.startswith("Slip 701CP03R"):
                counts = {"listed": "4", "counted": "3", "damaged": "0"}
                values = {"slip": "701", "key": "CP03 / R-210", **counts}
                view = {"title": "Receiving tracker"}
                if action == "open":
                    view.update(kind="form", id=revision, detail="Did you mean these counts for “counted 30 damaged”?",
                                fields=[{"key": k, "label": k, "value": "" if k in counts else v,
                                         **({"suggestion": v} if k in counts else {})} for k, v in values.items()])
                elif data["command"] == {"action": "correct", "id": revision, "values": values}:
                    view.update(kind="draft", id=corrected, detail="Record delivery",
                                lines=["Short · 1", "Usable · 0 → 3", "Needed · 8 → 5"])
                elif data["command"] == {"action": "approve", "id": corrected}:
                    view.update(kind="saved", detail="Saved and verified on disk", lines=["Usable · 3", "Needed · 5"])
                else:
                    self.send(400)
                    return
            elif action == "open" and mode == "already_saved":
                view = {"kind": "saved", "title": "Already saved", "detail": "1 receiving line verified on disk.",
                        "lines": ["Receipt B-02"]}
            elif action == "open":
                view = {"kind": "draft", "title": "Receiving tracker", "id": revision,
                        "detail": "Record delivery", "lines": ["Usable · 0 → 3"]}
            elif action == "approve" and data["command"]["id"] == revision:
                view = {"kind": "saved", "title": "Receiving tracker", "detail": "Saved and verified on disk",
                        "lines": ["Usable · 3", "Needed · 7"]}
            else:
                self.send(400)
                return
            self.send(200, {"status": "done", "view": view, "membership_id": session["membership_id"],
                            "organization_id": session["organization_id"]})
        elif self.path == "/v3/person/updates" and self.authorized():
            submissions.append(body.decode())
            state_lock.wait_for(lambda: mode != "slow")
            if mode in ("offline", "drop_upload"):
                self.drop_connection()
                return
            if mode in ("revoked", "renew"):
                self.send(401)
                return
            if mode == "forbidden":
                self.send(403)
                return
            capture = json.loads(body)
            self.send(202, {
                "schema_version": 3, "kind": "echo-person-update-receipt-v3", "state": "received",
                "request_id": capture["request_id"] if mode == "deliver" else str(uuid.uuid4()),
                "context_id": self.context_id, "received_at": expiry(),
                "association_project_ids": capture["association_project_ids"], "audience": capture["audience"],
            })
        else:
            self.send(401)


def make_server(port=PORT):
    PEOPLE.update({name: make_person(name) for name in ("A", "B")})
    return ThreadingHTTPServer((HOST, port), Handler)


if __name__ == "__main__":
    make_server().serve_forever()
