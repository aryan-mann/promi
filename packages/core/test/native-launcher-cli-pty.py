"""UNRUN. Stdlib-only scratch CLI concurrency test; invoked by the host e2e fixture.
Never invoke against a user bundle/profile. No --open, accounts, services or builds.
"""
import contextlib
import json
import os
from pathlib import Path
import pty
import select
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import termios
import time

bundle = Path(sys.argv[1]).resolve()
node = sys.argv[2]
assert (bundle / ".promi-native-launcher-test-fixture").read_text() == "scratch-only\n"
cli = bundle / "packages/cli-runtime/cli.mjs"
children = []


def sanitized_failure(kind, _value, trace):
    # Report only fixture coordinates/type; never raw terminal output or exception values.
    line = 0
    while trace:
        if trace.tb_frame.f_code.co_filename == __file__:
            line = trace.tb_lineno
        trace = trace.tb_next
    sys.stderr.write(f"Scratch PTY fixture failure: {kind.__name__} at line {line}\n")


sys.excepthook = sanitized_failure


def interrupted(_signum, _frame):
    raise RuntimeError("Scratch PTY workflow interrupted")


signal.signal(signal.SIGTERM, interrupted)
signal.signal(signal.SIGINT, interrupted)


def snapshot(path):
    if not path.exists():
        return None
    mode = path.lstat().st_mode
    assert not stat.S_ISLNK(mode), "Fixture snapshot must not read through links"
    if path.is_dir():
        return (mode, {p.name: snapshot(p) for p in sorted(path.iterdir())})
    return (mode, path.read_bytes())


def port():
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        return server.getsockname()[1]


def environment(root):
    return {"PATH": os.environ.get("PATH", ""), "HOME": str(root / "home"),
            "PROMI_PROFILE_HOME": str(root / "profile"),
            "PROMI_SHARED_AGENTS_DIR": str(root / "shared"),
            "PROMI_RUNTIME_REGISTRY_DIR": str(root / "registry/instances"),
            "NO_COLOR": "1", "PI_OFFLINE": "1"}


def terminal(env, listen_port):
    master, slave = pty.openpty()
    child = subprocess.Popen([node, str(cli), "start", "--local", "--yes",
                              "--new-password", "--port", str(listen_port)],
                             cwd=bundle, env=env, stdin=slave, stdout=slave,
                             stderr=slave, start_new_session=True)
    os.close(slave)
    children.append(child)
    return child, master


def until(child, fd, needle):
    # Keep private output only in memory; never report a transcript on failure.
    output = b""
    deadline = time.monotonic() + 45
    while needle not in output:
        assert time.monotonic() < deadline, "Scratch CLI gate timed out"
        assert child.poll() is None, "Scratch CLI exited before gate"
        if select.select([fd], [], [], 0.1)[0]:
            output += os.read(fd, 8192)
            assert len(output) < 1024 * 1024, "Scratch CLI output exceeded bound"


def contender(env, listen_port):
    # Actual chooseStartOptions -> actual owner -> actual password/runtime writers.
    child = subprocess.Popen([node, str(cli), "start", "--local", "--yes", "--port", str(listen_port)],
                             cwd=bundle, env={**env, "PROMI_PASSWORD": "synthetic-must-not-rotate"},
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    children.append(child)
    assert child.wait(timeout=30) == 1, "Second metadata writer was not refused"


def stop_children():
    for child in children:
        if child.poll() is None:
            child.send_signal(signal.SIGTERM)
            child.wait(timeout=30)


try:
    with tempfile.TemporaryDirectory(prefix="promi-cli-pty-") as temporary, contextlib.ExitStack() as cleanup:
        cleanup.callback(stop_children)  # Stop owned writers before temporary filesystem cleanup.
        root = Path(temporary).resolve()
        normal = root / "normal"
        normal.mkdir(mode=0o700)
        env = environment(normal)
        profile = normal / "profile"
        first, fd = terminal(env, port())
        try:
            until(first, fd, b"Password: ")
            assert (profile / "launcher.lock/owner.json").is_file()
            assert not (profile / "core.lock").exists()
            assert not (profile / "password-verifier.json").exists()
            before = snapshot(profile)
            contender(env, port())
            # _serve is invoked directly, NOT through launchd/systemd. Existing timeout=0
            # avoids all user login-shell execution; no admission/auth bypass is added.
            managed = subprocess.Popen([node, str(cli), "_serve"], cwd=bundle,
                                       env={**env, "PROMI_SHELL_ENV_TIMEOUT": "0", "PROMI_PASSWORD": "synthetic-must-not-rotate"},
                                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            children.append(managed)
            assert managed.wait(timeout=30) == 1
            assert snapshot(profile) == before
            assert not (normal / "registry").exists()
            assert not (normal / "shared").exists()
            # Only synthetic input, through the real raw-mode CLI password prompt.
            os.write(fd, b"synthetic-pty-password\r")
            until(first, fd, b"Confirm password: ")
            os.write(fd, b"synthetic-pty-password\r")
            until(first, fd, b"Ready at:")
            deadline = time.monotonic() + 10
            while True:
                manifests = list((normal / "registry/instances").glob("*.json"))
                if len(manifests) == 1 and json.loads(manifests[0].read_text())["state"] == "running":
                    break
                assert time.monotonic() < deadline, "Scratch runtime never became running"
                time.sleep(0.01)
            assert (profile / "launcher.lock/owner.json").is_file()
            assert (profile / "core.lock/owner.json").is_file()
            saved = (profile / "password-verifier.json").read_bytes()
            shared = snapshot(normal / "shared")
            registry = snapshot(normal / "registry")
            contender(env, port())
            assert (profile / "password-verifier.json").read_bytes() == saved
            assert snapshot(normal / "shared") == shared
            assert snapshot(normal / "registry") == registry
            first.send_signal(signal.SIGTERM)  # Only the child created above, never owner JSON PID.
            assert first.wait(timeout=30) == 0
            assert not (profile / "launcher.lock").exists()
            assert not (profile / "core.lock").exists()
            manifests = list((normal / "registry/instances").glob("*.json"))
            assert len(manifests) == 1
            assert json.loads(manifests[0].read_text())["state"] == "stopped"
        finally:
            os.close(fd)

        # Exercise the actual _serve status write and repeated browser hook without
        # any service activation or user shell. Loaded-shell semantics remain unaudited here.
        direct = root / "direct-serve"
        direct.mkdir(mode=0o700)
        direct_env = {**environment(direct), "PROMI_SHELL_ENV_TIMEOUT": "0", "PROMI_PASSWORD": "synthetic-direct-serve", "PROMI_PORT": str(port())}
        fd, slave = pty.openpty()
        managed = subprocess.Popen([node, str(cli), "_serve"], cwd=bundle, env=direct_env,
                                   stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
        os.close(slave)
        children.append(managed)
        try:
            until(managed, fd, b"Ready at:")
            assert json.loads((direct / "profile/logs/service-environment.json").read_text())["state"] == "skipped"
            assert (direct / "profile/launcher.lock/owner.json").is_file()
            assert (direct / "profile/core.lock/owner.json").is_file()
            managed.send_signal(signal.SIGINT)
            assert managed.wait(timeout=30) == 0
            assert not (direct / "profile/launcher.lock").exists()
            assert not (direct / "profile/core.lock").exists()
        finally:
            os.close(fd)

        cancelled = root / "cancelled"
        cancelled.mkdir(mode=0o700)
        child, fd = terminal(environment(cancelled), port())
        try:
            until(child, fd, b"Password: ")
            # The prompt is printed BEFORE Node sets raw mode. Gate the actual
            # terminal flags so Ctrl-C cannot be consumed by canonical tty ISIG.
            deadline = time.monotonic() + 5
            while termios.tcgetattr(fd)[3] & (termios.ICANON | termios.ISIG):
                assert time.monotonic() < deadline, "Scratch prompt did not enter raw mode"
                time.sleep(0.001)
            os.write(fd, b"\x03")
            assert child.wait(timeout=30) == 1
            assert sorted(p.name for p in (cancelled / "profile").iterdir()) == ["native-profile.v1.json"]
            assert not (cancelled / "registry").exists()
            assert not (cancelled / "shared").exists()
        finally:
            os.close(fd)

        failed = root / "failed"
        failed.mkdir(mode=0o700)
        # Deterministic real startup failure after verifier/runtime writes, before core admission.
        with socket.socket() as occupied:
            occupied.bind(("127.0.0.1", 0))
            occupied.listen()
            child = subprocess.Popen([node, str(cli), "start", "--local", "--yes", "--port", str(occupied.getsockname()[1])],
                                     cwd=bundle, env={**environment(failed), "PROMI_PASSWORD": "synthetic-failure-only"},
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            children.append(child)
            assert child.wait(timeout=30) == 1
        assert (failed / "profile/password-verifier.json").is_file()
        assert not (failed / "profile/launcher.lock").exists()
        assert not (failed / "profile/core.lock").exists()
        manifests = list((failed / "registry/instances").glob("*.json"))
        assert len(manifests) == 1
        assert json.loads(manifests[0].read_text())["state"] == "stopped"
finally:
    # Only direct owned subprocess handles. No signal is based on data read from a profile.
    stop_children()
