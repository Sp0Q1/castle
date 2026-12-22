#!/usr/bin/env python3
"""Fetches each server's newest backup and keeps it on this machine.

Reads the overview's configuration. For every server with a `bundles` table it
asks the account that can print the server's newest backup
(deploy/compose/docs/backup-and-upgrade.md) and writes what comes back to a
file. A bundle is encrypted to a key that is not on this machine: it is kept
here and never read. What comes back is taken for a bundle only if it begins
as an age file does and stays within the size and the time it is given.
"""

import argparse
import contextlib
import datetime
import fcntl
import hashlib
import os
import re
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import time

import overview

BUNDLE_BYTES = 8 << 30
BUNDLE_SECONDS = 3600
AGE = b"age-encryption.org/v1\n"
# A bundle is kept under the time it was kept at, in UTC, and the start of its
# sha256: the names sort by that time.
KEPT = re.compile(r"castle-backup-([0-9]{8}-[0-9]{6})-([0-9a-f]{16})\.tar\.age")
HALF = ".incoming-"


def kept(directory):
    """The bundles this program put in a directory, oldest first: when each
    was kept, its name, and the start of its sha256."""
    found = []
    for name in os.listdir(directory):
        match = KEPT.fullmatch(name)
        if match:
            with contextlib.suppress(ValueError):  # a name with a day or an hour that there is not
                at = datetime.datetime.strptime(match[1], "%Y%m%d-%H%M%S").replace(tzinfo=overview.UTC)
                found.append((at, name, match[2]))
    return sorted(found)


def ready(wanted):
    """A `bundles` table's key and directory are there, and this user's alone
    to use: or NoAnswer says which is not."""
    key, directory = wanted["key"], wanted["directory"]
    if not os.path.isfile(key):
        raise overview.NoAnswer(f"there is no key at {key}")
    if os.stat(key).st_mode & 0o077:
        raise overview.NoAnswer(f"the key at {key} is open to others, and ssh refuses such a key")
    if not os.path.isdir(directory):
        raise overview.NoAnswer(f"there is no directory at {directory}")
    held = os.stat(directory)
    if held.st_uid != os.getuid() or held.st_mode & 0o022:
        raise overview.NoAnswer(f"the directory at {directory} is not this user's alone to write to")


@contextlib.contextmanager
def alone(directory):
    """This run and no other puts bundles in the directory. What a run that
    was stopped left half written is taken away first."""
    lock = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise overview.NoAnswer("another run is fetching into the same directory") from None
        for name in os.listdir(directory):
            if name.startswith(HALF):
                os.unlink(os.path.join(directory, name))
        yield
    finally:
        os.close(lock)


def receive(argv, out, begins, most, seconds):
    """Runs a program, not through a shell, and writes what it prints to `out`
    as it comes: its exit status, how many bytes that was and their sha256.
    Stops it as soon as what it prints does not begin with `begins`, and when
    it prints more than `most` bytes or takes longer than `seconds`."""
    deadline = time.monotonic() + seconds
    start, size, digest = b"", 0, hashlib.sha256()
    with subprocess.Popen(
        argv,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LC_ALL": "C"},
        preexec_fn=overview.held,
    ) as process, selectors.DefaultSelector() as streams:
        streams.register(process.stdout, selectors.EVENT_READ)
        try:
            while True:
                left = deadline - time.monotonic()
                if left <= 0:
                    raise overview.NoAnswer("no answer in time")
                if not streams.select(left):
                    continue
                chunk = os.read(process.stdout.fileno(), 1 << 20)
                if not chunk:
                    break
                start += chunk[: len(begins) - len(start)]
                if not begins.startswith(start):
                    raise overview.NoAnswer("something that is not a bundle")
                size += len(chunk)
                if size > most:
                    raise overview.NoAnswer("an answer that is too large")
                digest.update(chunk)
                out.write(chunk)
            return process.wait(max(deadline - time.monotonic(), 1)), size, digest.hexdigest()
        except subprocess.TimeoutExpired:
            raise overview.NoAnswer("no answer in time") from None
        finally:
            process.kill()


def fetch(server, now):
    """Fetches a server's newest bundle into its directory: the name it is
    kept under, or None when this machine has that bundle already, and its
    size. Whatever else comes back leaves nothing behind."""
    wanted = server["bundles"]
    directory = wanted["directory"]
    with tempfile.NamedTemporaryFile(prefix="bundles-ssh-") as said:
        handle, half = tempfile.mkstemp(dir=directory, prefix=HALF)
        try:
            with os.fdopen(handle, "wb") as out:
                command = overview.ssh(server, wanted["user"], wanted["key"], said.name)
                exit_status, size, sha256 = receive(command, out, AGE, BUNDLE_BYTES, BUNDLE_SECONDS)
                if 0 < exit_status < 255:
                    raise overview.NoAnswer("the server has none to give yet, or could not read it")
                if exit_status != 0:
                    raise overview.gave_up(server, wanted["user"], said.name)
                if size < len(AGE):  # it began as one, and ended before it was one
                    raise overview.NoAnswer("something that is not a bundle")
                out.flush()
                os.fsync(out.fileno())
            have = kept(directory)
            if any(start == sha256[:16] for _, _, start in have):
                return None, size
            # The oldest are let go of by the times in their names, so a
            # bundle is not kept under an earlier time than one that is here.
            at = now.replace(microsecond=0)
            if have and at < have[-1][0]:
                raise overview.NoAnswer(f"this machine's clock is behind the time of the newest bundle kept here, {have[-1][1]}")
            name = f"castle-backup-{at:%Y%m%d-%H%M%S}-{sha256[:16]}.tar.age"
            os.replace(half, os.path.join(directory, name))
            return name, size
        finally:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(half)


def prune(directory, keep):
    """Leaves the newest `keep` bundles this program put there: the names it took away."""
    gone = [name for _, name, _ in kept(directory)[:-keep]]
    for name in gone:
        os.unlink(os.path.join(directory, name))
    return gone


def visit(server, now):
    """Fetches from one server and lets go of the oldest it keeps: what there
    is to say of it, and whether all is well with it. A server whose newest
    backup stays the same for longer than the overview lets a backup grow old
    is not well: its backups are not written, or not put where the account
    reads them."""
    wanted = server["bundles"]
    try:
        ready(wanted)
        with alone(wanted["directory"]):
            name, size = fetch(server, now)
            gone = prune(wanted["directory"], wanted["keep"])
            newest = kept(wanted["directory"])[-1][0]
    except overview.NoAnswer as reason:
        return [f"no bundle: {reason}"], False
    except OSError as error:
        return [f"no bundle: this machine could not keep it ({error.strerror or type(error).__name__})"], False
    if name:
        return [f"kept {name} ({size} bytes)", *(f"let go of {old}" for old in gone)], True
    if now - newest > overview.BACKUP_AGE:
        return [f"nothing new since {overview.when(newest)}"], False
    return ["nothing new"], True


def main():
    arguments = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    arguments.add_argument(
        "--config",
        default=os.path.expanduser("~/.config/castle-overview/overview.toml"),
        help="the overview's configuration (default: %(default)s)",
    )
    given = arguments.parse_args()
    # A run that is told to stop ends as one that fails does: what it was
    # writing is taken away, and the program it was reading from is stopped.
    for stop in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(stop, lambda number, _: sys.exit(128 + number))
    try:
        configured = overview.configuration(given.config)
    except overview.Misconfigured as error:
        sys.exit(f"bundles: {error}")
    if shutil.which(overview.SSH[0]) is None:
        sys.exit(f"bundles: there is no `{overview.SSH[0]}` to ask the servers with")
    well = True
    for server in configured["servers"]:
        if server["bundles"] is None:
            continue
        lines, as_it_should = visit(server, datetime.datetime.now(overview.UTC))
        for line in lines:
            print(f"{server['name']}: {line}", flush=True)
        well = well and as_it_should
    sys.exit(0 if well else 1)


if __name__ == "__main__":
    main()
