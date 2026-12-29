"""Private pipe to one hc VT client. No shell, recording or terminal lifecycle commands."""
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))


def relay(fd):
    os.set_blocking(fd, False)
    frames = pending = b''
    painted = False
    while True:
        if not pending and len(frames) >= 2:
            length, = struct.unpack('!H', frames[:2])
            if not 2 <= length <= 16384:
                return
            if len(frames) >= length + 2:
                event, frames = frames[2:2 + length], frames[2 + length:]
                if event[0] == 1:
                    resize(fd, *struct.unpack('!HH', event[1:]))
                    continue
                if not painted or event[0] != 0:
                    return
                pending = event[1:]
        reads, writes, _ = select.select([fd] if pending else [fd, 0], [fd] if pending else [], [])
        if 0 in reads:
            block = os.read(0, 16384)
            if not block:
                return
            frames += block
        if fd in reads:
            data = os.read(fd, 16384)
            if not data:
                return
            if not painted:
                if termios.tcgetattr(fd)[3] & (termios.ICANON | termios.ECHO):
                    return
                painted = True
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
        if fd in writes:
            pending = pending[os.write(fd, pending):]


def stop(*_):
    raise SystemExit


def attach(hc, address, cols, rows):
    pid, fd = pty.fork()
    if not pid:
        resize(0, int(cols), int(rows))
        os.execv(hc, [hc, 'attach', '--history', '0', address])
    try:
        signal.signal(signal.SIGTERM, stop)
        relay(fd)
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        os.close(fd)
        # Only our unreaped attach child, never the pane's program or process group.
        for sig in (signal.SIGHUP, signal.SIGKILL):
            if os.waitpid(pid, os.WNOHANG)[0]:
                return
            os.kill(pid, sig)
            time.sleep(0.05)
        os.waitpid(pid, 0)


if sys.argv[1:] == ['--check']:
    sys.exit(0 if hasattr(pty, 'fork') and hasattr(os, 'set_blocking') and termios.TIOCSWINSZ else 1)
try:
    attach(*sys.argv[1:])
except (OSError, termios.error):
    sys.exit(1)
