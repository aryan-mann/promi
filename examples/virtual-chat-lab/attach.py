"""PTY for hc's own VT client. This process attaches a viewer, not a shell."""
import fcntl, json, os, pty, select, signal, struct, sys, termios

hc, addr, cols, rows = sys.argv[1:]
def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', int(rows), int(cols), 0, 0))

pid, fd = pty.fork()
if not pid:
    resize(0, cols, rows)
    os.execv(hc, [hc, 'attach', '--history', '300', addr])
try:
    buffer = b''
    while True:
        ready, _, _ = select.select([0, fd], [], [])
        if fd in ready:
            data = os.read(fd, 16384)
            if not data: break
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
        if 0 in ready:
            block = os.read(0, 65536)
            if not block: break
            buffer += block
            while b'\n' in buffer:
                line, buffer = buffer.split(b'\n', 1)
                event = json.loads(line)
                if 'size' in event: resize(fd, *event['size'])
                if 'input' in event or 'binary' in event:
                    data = event['binary'].encode('latin-1') if 'binary' in event else event['input'].encode()
                    while data: data = data[os.write(fd, data):]
except (OSError, BrokenPipeError):
    pass
finally:
    os.close(fd)
    try: os.kill(pid, signal.SIGHUP)
    except ProcessLookupError: pass
    os.waitpid(pid, 0)
