import json
import socket
import threading
import unittest
from http.client import HTTPConnection

import fixture


class FixtureTest(unittest.TestCase):
    def test_projects_load_while_another_connection_is_idle(self):
        server = fixture.make_server(port=0)
        self.addCleanup(server.server_close)
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(server.shutdown)

        with socket.create_connection(server.server_address, timeout=2):
            client = HTTPConnection(*server.server_address, timeout=2)
            self.addCleanup(client.close)
            headers = {"Authorization": f"Bearer {fixture.PEOPLE['A']['access_token']}"}
            client.request("GET", "/v2/person/projects", headers=headers)
            with client.getresponse() as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(json.load(response)["items"][0]["name"], "Site Survey")


if __name__ == "__main__":
    unittest.main()
