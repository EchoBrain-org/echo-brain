"""Exercise the two native clients against disposable ADMS workbooks."""
import argparse
from contextlib import ExitStack, closing
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory, mkdtemp
from threading import Thread

ROOT = Path(__file__).resolve().parents[2]
DESKTOP = ROOT / "product/echo-desktop"
FIELD = ROOT / "product/echo-field"
NOTE = "Slip B-02, CP01 R-210, listed 4, counted 3, 0 damaged"
ADJUST = NOTE.replace("B-02", "B-03")
MERGED = "Slip 701CP03R 210 listed for counted 30 damaged"
ACCOUNT = {
    "organization_id": "org_00000000-0000-4000-8000-000000000001",
    "principal_id": "prn_00000000-0000-4000-8000-000000000001",
    "identity_binding_id": "oib_00000000-0000-4000-8000-000000000001",
    "membership_id": "mem_22222222-2222-4222-8222-222222222222",
}


def run(*args, cwd=ROOT, env=None):
    subprocess.run(args, cwd=cwd, env=env, check=True)


def serve(stack, server):
    stack.callback(server.server_close)
    stack.callback(server.shutdown)
    Thread(target=server.serve_forever, daemon=True).start()
    return server.server_port


def field_fixture(home, context, note):
    import fixture

    class FieldHandler(fixture.Handler):
        context_id = context

        def post(self, body):
            if self.path != "/v1/person/native-reviews":
                super().post(body)
                if self.path == "/test":
                    fixture.PEOPLE["A"].update(ACCOUNT)
                return
            if not self.authorized() or not fixture.submissions:
                self.send(401)
                return
            capture = json.loads(fixture.submissions[-1])
            if capture["text"] != note or capture["audience"] != {"kind": "only_me"}:
                self.send(400)
                return
            with closing(HTTPConnection("127.0.0.1", int((home / "field-port").read_text()), timeout=10)) as client:
                client.request("POST", "/field", body)
                response = client.getresponse()
                self.send(response.status, json.load(response))

    server = fixture.make_server()
    server.RequestHandlerClass = FieldHandler
    return server


def receiving(port, path, data=None):
    headers = {"Origin": f"http://127.0.0.1:{port}"}
    if data is not None:
        headers["Content-Type"] = "application/octet-stream"
    with closing(HTTPConnection("127.0.0.1", port, timeout=10)) as client:
        client.request("POST" if data is not None else "GET", "/receiving/" + path, data, headers)
        response = client.getresponse()
        if response.status != 200:
            raise RuntimeError(f"ADMS receiving {path} returned HTTP {response.status}")
        return json.load(response)


def verify(adms, evidence, device=None, note=NOTE):
    from adms import echo
    from adms.registry import WorkspaceRegistry
    from adms.server import create_server
    from tests import test_receipts as stub

    context = "ctx_" + echo.digest(note)
    stub.REF, stub.NOTE = "note:" + context, note
    stub.AUTHORITY, stub.MEMBERSHIP = "https://authority.example", ACCOUNT["membership_id"]
    stub.PIN = ("--expected-membership-id", stub.MEMBERSHIP, "--expected-authority", stub.AUTHORITY)
    cli = stub.FakeEcho()

    def person(*args):
        # Desktop creates the note in the fixture. Bind ADMS to that exact receipt.
        if not device and args[0] == "open":
            receipt, = home.glob("saved-*.json")
            saved = json.loads(receipt.read_text())
            if saved["audience"] != {"kind": "only_me"} or saved["association_project_ids"]:
                raise RuntimeError("Expected a private Desktop capture")
            stub.REF = "note:" + saved["context_id"]
        return cli(*args)

    echo.person = person
    os.environ["ADMS_ECHO_RECEIPTS"] = "1"
    with ExitStack() as stack:
        base = Path(stack.enter_context(TemporaryDirectory(prefix="echo-documents-"))).resolve()
        home = base / "home"
        home.mkdir(mode=0o700)
        (home / "account.json").write_text(json.dumps(ACCOUNT))
        registry = WorkspaceRegistry(base / "adms", None)
        port = serve(stack, create_server(0, registry, None))
        tracker = receiving(port, "import?name=conveyor.csv", (adms / "examples/receiving/conveyor.csv").read_bytes())
        args = ["node", "tools/verify-documents/driver.mjs"]
        name = "desktop"
        if device:
            (home / "phone-note").write_text(note)
            name = {NOTE: "field", MERGED: "field-clarification", ADJUST: "field-adjust"}[note]
            serve(stack, field_fixture(home, context, note))
            args.extend([device, name])
        run(*args, env={**os.environ, "ECHO_HOME": str(home), "ECHO_DESKTOP_USER_DATA": str(base / "ui"),
                        "DRIFT_PORT": str(port), "PROOF_WORKBOOK": tracker["path"], "PROOF_DIR": str(evidence), "PROOF_NOTE": note})

        saved = receiving(port, f"trackers/{tracker['id']}")
        row, = saved["receipts"]
        slip, part, required, damaged = {
            "desktop": ("B-02", "CP01 / R-210", 10, 1),
            "field": ("B-02", "CP01 / R-210", 10, 0),
            "field-clarification": ("701", "CP03 / R-210", 8, 0),
            "field-adjust": ("B-03", "CP01 / R-210", 10, 1),
        }[name]
        balance = saved["balances"][part]
        if (row["slip"], row["key"], row["listed"], row["counted"], row["damaged"],
                balance["usable"], balance["needed"]) != (slip, part, 4, 3, damaged, 3 - damaged, required - 3 + damaged):
            raise RuntimeError("Reopened workbook disagrees with the approved delivery")
        (evidence / f"{name}.json").write_text(json.dumps({"delivery": row, "balance": balance}, indent=2))
        print(f"{name} verified on disk. One delivery, {balance['usable']} usable, {balance['needed']} needed.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--adms", type=Path, default=os.getenv("ECHO_ADMS_ROOT", ROOT.parent / "ADMS"))
    parser.add_argument("--doctor", action="store_true")
    args = parser.parse_args()
    adms = args.adms.expanduser().resolve()
    if not (adms / "adms/native_review.py").is_file():
        parser.error("Supply --adms PATH to the ADMS checkout with native review support.")
    if sys.platform != "darwin":
        parser.error("Full verification needs macOS with an iPhone 16 simulator.")
    if not (DESKTOP / "node_modules/.bin/playwright").exists() or not (ROOT / "node_modules/.bin/vitest").exists():
        parser.error("Run npm ci at the root and in product/echo-desktop.")
    if (adms / ".venv/bin/python").exists() and Path(sys.prefix).resolve() != (adms / ".venv").resolve():
        python = str(adms / ".venv/bin/python")
        os.execv(python, [python, "-B", *sys.argv])
    sys.path[:0] = [str(adms), str(FIELD / "FieldUITests")]
    run(sys.executable, "-B", "-c", "import adms.native_review, tests.test_receipts", cwd=adms)
    run("xcrun", "--find", "xcodebuild")
    runtimes = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "runtimes", "-j"]))
    if not any(r["isAvailable"] and r["name"].startswith("iOS ") for r in runtimes["runtimes"]):
        parser.error("Install an iOS runtime in Xcode to run the Field simulator.")
    if args.doctor:
        print("Document verification prerequisites are ready.")
        return

    evidence = Path(mkdtemp(prefix="echo-verify-documents-")).resolve()
    print(f"Evidence directory: {evidence}", flush=True)
    run(sys.executable, "-B", "-m", "unittest", "tests.test_native_review", cwd=adms)
    run("npm", "run", "build:workspaces")
    run("node", "tools/build.mjs", "--person-client")
    run("node_modules/.bin/vitest", "run", "packages/organization-api/test/native-review-v1.test.ts",
        "services/organization-authority/test/presentation/person-tools-http-application.test.ts",
        "tests/person-client/person-native-review.test.ts")
    run("npm", "run", "build", cwd=DESKTOP)
    run("node_modules/.bin/vitest", "run", "test/unit/folder-review.test.ts", "test/unit/ask-follow-ups.test.ts",
        "test/unit/document-intent.test.ts", "test/unit/capture.test.ts", "test/unit/views.test.ts",
        cwd=DESKTOP)
    run("node_modules/.bin/playwright", "test", "test/e2e/document-review.spec.ts",
        "test/e2e/capture-review.spec.ts", "test/e2e/folder-review-boundary.spec.ts", "--forbid-only", "--workers=1", "--output",
        evidence / "desktop-tests", cwd=DESKTOP, env={**os.environ, "ECHO_CI_REPORT_DIR": str(evidence)})
    verify(adms, evidence)
    with ExitStack() as stack:
        device = subprocess.check_output(["xcrun", "simctl", "create", "ECHO document verification",
                                           "com.apple.CoreSimulator.SimDeviceType.iPhone-16"], text=True).strip()
        stack.callback(run, "xcrun", "simctl", "delete", device)
        run("xcrun", "simctl", "bootstatus", device, "-b")
        verify(adms, evidence, device)
        verify(adms, evidence, device, MERGED)
        verify(adms, evidence, device, ADJUST)
    print(f"Native previews, verified receipts and iPhone capture passed. Evidence: {evidence}")


if __name__ == "__main__":
    main()
