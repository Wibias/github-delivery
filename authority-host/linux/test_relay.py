import json
import os
import socket
import struct
import threading
import time
import unittest
from types import SimpleNamespace
from relay import authorized_peer, handle_connection, parse_frame, read_frame, relay_request, remote_command, run_bounded_ssh, PROTOCOL, MAX


def frame(value):
    body = json.dumps(value).encode()
    return struct.pack('<I', len(body)) + body


class RelayContract(unittest.TestCase):
    def setUp(self):
        self.config = {'host': 'authority.example', 'user': 'operator', 'port': 22}
        self.request = frame({'protocol': PROTOCOL, 'id': 'test', 'method': 'status', 'params': {}})

    def test_real_kernel_peer_uid(self):
        a, b = socket.socketpair()
        with a, b:
            self.assertEqual(authorized_peer(a, os.getuid()), os.getuid() != 0)
            self.assertFalse(authorized_peer(a, os.getuid() + 1))
            self.assertFalse(authorized_peer(a, 0))

    def test_no_arbitrary_command_or_destination(self):
        self.assertIn('StrictHostKeyChecking=yes', remote_command(self.config))
        self.assertIn('ForwardAgent=no', remote_command(self.config))
        self.assertEqual(remote_command(self.config)[-1], 'github-delivery-authority-bridge')
        for host in ['-x', 'host;evil', 'a b']:
            with self.assertRaises(ValueError):
                remote_command({**self.config, 'host': host})

    def test_request_response_exact_and_no_retry(self):
        calls = []
        expected = frame({'protocol': PROTOCOL, 'id': 'test', 'ok': True, 'result': {'status': 'ready'}})
        def runner(args, **kw):
            calls.append((args, kw['input']))
            return SimpleNamespace(stdout=expected)
        self.assertEqual(relay_request(self.request, self.config, runner), expected)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][1], self.request)
        wrong = frame({'protocol': PROTOCOL, 'id': 'other', 'ok': True})
        with self.assertRaises(ValueError):
            relay_request(self.request, self.config, lambda *a, **k: SimpleNamespace(stdout=wrong))

    def test_actual_subprocess_bounds(self):
        import sys
        args = [sys.executable, '-c', 'import sys; sys.stdin.buffer.read(); sys.stdout.buffer.write(b"x" * 300000)']
        with self.assertRaisesRegex(ValueError, 'response_too_large'):
            run_bounded_ssh(args, input=b'x', stdout=None, stderr=None, timeout=2, cwd='/', env={}, check=True)
        args = [sys.executable, '-c', 'import sys,time; sys.stdin.buffer.read(); time.sleep(2)']
        with self.assertRaisesRegex(ValueError, 'transport_timeout'):
            run_bounded_ssh(args, input=b'x', stdout=None, stderr=None, timeout=0.1, cwd='/', env={}, check=True)

    def test_malformed_requests_do_not_escape_or_relay(self):
        if os.getuid() == 0:
            self.skipTest('the relay intentionally denies root clients')
        calls = []
        expected = frame({'protocol': PROTOCOL, 'id': 'test', 'ok': True})
        def runner(args, **kw):
            calls.append(kw['input'])
            return SimpleNamespace(stdout=expected)
        invalid = [frame({'protocol': PROTOCOL, 'id': 'x', 'method': method, 'params': {}}) for method in ([], {})]
        body = b'{"protocol":"github-delivery-authority/1","id":"x","method":"status","params":{"nested":' + b'[' * 2000 + b'0' + b']' * 2000 + b'}}'
        invalid.append(struct.pack('<I', len(body)) + body)
        for malformed in invalid + [self.request]:
            a, b = socket.socketpair()
            with b:
                b.sendall(malformed)
                handle_connection(a, os.getuid(), self.config, runner)
                self.assertEqual(b.recv(MAX), expected if malformed == self.request else b'')
        self.assertEqual(calls, [self.request])

    def test_frame_deadline_across_header_and_body(self):
        a, b = socket.socketpair()
        stop = threading.Event()
        def trickle():
            for char in self.request:
                if stop.wait(0.025):
                    return
                try:
                    b.sendall(bytes([char]))
                except OSError:
                    return
        with a, b:
            worker = threading.Thread(target=trickle)
            worker.start()
            start = time.monotonic()
            try:
                with self.assertRaises((TimeoutError, ValueError)):
                    read_frame(a, timeout=0.15)
                self.assertLess(time.monotonic() - start, 0.6)
            finally:
                stop.set()
                worker.join(timeout=1)

    def test_invalid_framing_and_method(self):
        for invalid in [self.request[:-1], struct.pack('<I', MAX + 1), frame({'protocol': PROTOCOL, 'id': 'x', 'method': 'showControlCenter', 'params': {}})]:
            with self.assertRaises(ValueError):
                parse_frame(invalid)


if __name__ == '__main__':
    unittest.main()
