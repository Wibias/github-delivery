#!/usr/bin/env python3
"""Administrator-owned, UID-restricted relay to a separately approved authority.

This never issues grants, stores GitHub credentials, or invokes GitHub. It uses
an independently configured, SSH-authenticated Windows forced command.
"""
import json
import os
import re
import socket
import selectors
import stat
import struct
import subprocess
import sys
import time

MAX = 256 * 1024
PROTOCOL = 'github-delivery-authority/1'
RUN = '/run/github-delivery-authority'
ETC = '/etc/github-delivery-authority'
METHODS = {'status', 'authorizeBatch', 'redeemGrant'}


def trusted(path, kind, private=False):
    current = ''
    parts = path.split('/')[1:]
    for i, part in enumerate(parts):
        current += '/' + part
        info = os.lstat(current)
        last = i == len(parts) - 1
        expect = stat.S_ISREG if last and kind == 'file' else stat.S_ISDIR
        if info.st_uid != 0 or not expect(info.st_mode) or info.st_mode & 0o022:
            raise ValueError('untrusted_path')
        if private and last and info.st_mode & 0o077:
            raise ValueError('private_file_permissions')


def parse_frame(frame, request=True):
    if len(frame) < 4 or len(frame) > MAX + 4:
        raise ValueError('frame_length')
    length, = struct.unpack('<I', frame[:4])
    if length != len(frame) - 4:
        raise ValueError('frame_length')
    try:
        value = json.loads(frame[4:])
    except RecursionError as exc:
        raise ValueError('frame_nesting') from exc
    # Enforce a protocol depth cap regardless of Python's recursion limit.
    pending = [(value, 0)]
    while pending:
        node, depth = pending.pop()
        if depth > 64:
            raise ValueError('frame_nesting')
        if isinstance(node, dict):
            pending.extend((child, depth + 1) for child in node.values())
        elif isinstance(node, list):
            pending.extend((child, depth + 1) for child in node)
    if not isinstance(value, dict) or value.get('protocol') != PROTOCOL or not isinstance(value.get('id'), str) or not value['id']:
        raise ValueError('protocol')
    method = value.get('method')
    if request and (not isinstance(method, str) or method not in METHODS or not isinstance(value.get('params'), dict)):
        raise ValueError('method_denied')
    return value


def read_frame(conn, timeout=5):
    deadline = time.monotonic() + timeout

    def exact(n):
        result = bytearray()
        while len(result) < n:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError('frame_timeout')
            conn.settimeout(remaining)
            part = conn.recv(n - len(result))
            if not part:
                raise ValueError('frame_closed')
            result.extend(part)
        return bytes(result)
    header = exact(4)
    length, = struct.unpack('<I', header)
    if not 0 < length <= MAX:
        raise ValueError('frame_length')
    result = header + exact(length)
    if time.monotonic() >= deadline:
        raise ValueError('frame_timeout')
    return result


def remote_command(config):
    # No caller-supplied host, username, flags, command, or path.
    host, user, port = (config[k] for k in ('host', 'user', 'port'))
    if not isinstance(host, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]{0,252}', host):
        raise ValueError('host_invalid')
    if not isinstance(user, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}', user):
        raise ValueError('user_invalid')
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError('port_invalid')
    return ['/usr/bin/ssh', '-F', '/dev/null', '-T', '-p', str(port),
            '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
            '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no',
            '-o', f'UserKnownHostsFile={ETC}/known_hosts', '-o', 'GlobalKnownHostsFile=/dev/null',
            '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=5',
            '-o', 'PreferredAuthentications=publickey', '-o', 'GSSAPIAuthentication=no',
            '-o', 'HostbasedAuthentication=no', '-o', 'PermitLocalCommand=no',
            '-i', f'{ETC}/identity', f'{user}@{host}', 'github-delivery-authority-bridge']


def run_bounded_ssh(args, *, input, stdout, stderr, timeout, cwd, env, check):
    # Concurrent bounded pipe I/O prevents a stuck transport or oversized
    # response from consuming unbounded memory. One request, never retry.
    del stdout, stderr, check
    deadline = time.monotonic() + timeout
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, cwd=cwd, env=env) as process:
        try:
            with selectors.DefaultSelector() as selector:
                for stream in (process.stdin, process.stdout):
                    os.set_blocking(stream.fileno(), False)
                selector.register(process.stdin, selectors.EVENT_WRITE)
                selector.register(process.stdout, selectors.EVENT_READ)
                offset = 0
                output = bytearray()
                while selector.get_map():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise ValueError('transport_timeout')
                    for key, _ in selector.select(remaining):
                        stream = key.fileobj
                        if stream is process.stdin:
                            offset += os.write(stream.fileno(), input[offset:offset + 16384])
                            if offset == len(input):
                                selector.unregister(stream)
                                stream.close()
                        else:
                            chunk = os.read(stream.fileno(), 16384)
                            if not chunk:
                                selector.unregister(stream)
                            else:
                                output.extend(chunk)
                                if len(output) > MAX + 4:
                                    raise ValueError('response_too_large')
            if process.wait(timeout=max(0.001, deadline - time.monotonic())) != 0:
                raise ValueError('transport_failed')
            return subprocess.CompletedProcess(args, 0, stdout=bytes(output))
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()


def relay_request(frame, config, runner=run_bounded_ssh):
    request = parse_frame(frame)
    result = runner(remote_command(config), input=frame, stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL, timeout=115, cwd='/',
                    env={'PATH': '/usr/bin:/bin', 'LANG': 'C'}, check=True)
    response = parse_frame(result.stdout, request=False)
    if response['id'] != request['id'] or type(response.get('ok')) is not bool:
        raise ValueError('response_mismatch')
    return result.stdout


def authorized_peer(conn, allowed_uid):
    _, uid, _ = struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
    return uid == allowed_uid and uid != 0


def handle_connection(conn, uid, config, runner=run_bounded_ssh):
    with conn:
        try:
            if not authorized_peer(conn, uid):
                return
            frame = read_frame(conn)
            response = relay_request(frame, config, runner)
            conn.settimeout(5)
            conn.sendall(response)
        except (OSError, ValueError, subprocess.SubprocessError):
            # No tokens or bodies in logs. The caller treats closure as
            # failure; never retry a potentially consumed operation.
            print('authority_relay_request_failed', file=sys.stderr, flush=True)


def main():
    if os.getuid() != 0 or os.geteuid() != 0:
        raise ValueError('independent_administrator_required')
    os.umask(0o077)
    trusted(RUN, 'dir')
    trusted(f'{RUN}/trust-store.json', 'file')
    trusted(f'{ETC}/config.json', 'file', private=True)
    trusted(f'{ETC}/identity', 'file', private=True)
    trusted(f'{ETC}/known_hosts', 'file', private=True)
    trusted(os.path.realpath('/usr/bin/ssh'), 'file')
    with open(f'{ETC}/config.json', encoding='utf-8') as file:
        config = json.load(file)
    uid, gid = config['clientUid'], config['clientGid']
    if type(uid) is not int or uid <= 0 or type(gid) is not int or gid <= 0:
        raise ValueError('client_identity_required')
    remote_command(config)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
        # Never unlink a stale or unexpected endpoint. The administrator owns
        # lifecycle and must resolve an existing socket before starting us.
        server.bind(f'{RUN}/authority.sock')
        os.chown(f'{RUN}/authority.sock', 0, gid)
        os.chmod(f'{RUN}/authority.sock', 0o660)
        server.listen(4)
        while True:
            conn, _ = server.accept()
            handle_connection(conn, uid, config)


if __name__ == '__main__':
    main()
