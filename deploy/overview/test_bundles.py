"""What bundles.py does with what a server sends: ssh is a stand-in, as in test_overview.py."""

import contextlib
import datetime
import errno
import fcntl
import io
import os
import pathlib
import re
import signal
import subprocess
import sys
import tempfile
import time
import unittest
import unittest.mock

import bundles
import overview
from test_overview import LOG, SERVER, stub

HERE = pathlib.Path(__file__).parent
AT = datetime.datetime(2026, 12, 1, 8, 0, 0, tzinfo=overview.UTC)
DAY = datetime.timedelta(days=1)
HEADER = f"printf '{bundles.AGE.decode()[:-1]}\\n'"


class Kept(unittest.TestCase):
    """A directory for one server's bundles, and a server to fetch them from."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.here = pathlib.Path(directory.name)
        self.kept = self.here / "kept"
        self.kept.mkdir(mode=0o700)
        self.key = self.here / "bundle-key"
        self.key.touch(mode=0o600)
        self.sent = self.here / "sent"
        self.server = dict(
            SERVER, bundles={"user": "castle-bundle", "key": str(self.key), "directory": str(self.kept), "keep": 2}
        )

    def sends(self, content):
        """The far side prints these bytes."""
        self.sent.write_bytes(content)
        stub(self, f"exec cat {self.sent}")

    def names(self):
        return sorted(os.listdir(self.kept))


class Fetching(Kept):
    def refused(self, why, at=AT):
        before = self.names()
        with self.assertRaises(overview.NoAnswer) as raised:
            bundles.fetch(self.server, at)
        self.assertIn(why, str(raised.exception))
        self.assertEqual(self.names(), before)

    def test_a_bundle_is_kept_as_it_came_for_this_user_alone(self):
        content = bundles.AGE + os.urandom(300_000)
        self.sends(content)
        name, size = bundles.fetch(self.server, AT)
        self.assertRegex(name, r"\Acastle-backup-20261201-080000-[0-9a-f]{16}\.tar\.age\Z")
        self.assertEqual(size, len(content))
        self.assertEqual(self.names(), [name])
        self.assertEqual((self.kept / name).read_bytes(), content)
        self.assertEqual(os.stat(self.kept / name).st_mode & 0o777, 0o600)

    def test_the_same_bundle_is_not_kept_twice(self):
        self.sends(bundles.AGE + b"one")
        first, _ = bundles.fetch(self.server, AT)
        self.assertEqual(bundles.fetch(self.server, AT + DAY), (None, len(bundles.AGE) + 3))
        self.assertEqual(self.names(), [first])

    def test_a_new_bundle_is_kept_beside_the_old_and_the_oldest_go(self):
        for day, word in enumerate((b"one", b"two", b"three")):
            self.sends(bundles.AGE + word)
            bundles.fetch(self.server, AT + day * DAY)
        self.assertEqual(len(self.names()), 3)
        others = ("castle-backup-fetched-20261125-214438.tar.age", "castle-backup-20261340-256199-0123456789abcdef.tar.age")
        for name in others:
            (self.kept / name).write_bytes(b"not this program's")
        gone = bundles.prune(str(self.kept), 2)
        self.assertEqual(len(gone), 1)
        self.assertTrue(gone[0].startswith("castle-backup-20261201-"))
        left = self.names()
        self.assertEqual(len(left), 4)
        self.assertLessEqual(set(others), set(left))
        self.assertEqual(bundles.prune(str(self.kept), 2), [])

    def test_a_bundle_is_not_kept_under_an_earlier_time_than_one_that_is_here(self):
        """The oldest go by the times in the names: a clock that is behind must not make the newest the oldest."""
        at = AT + datetime.timedelta(seconds=30)
        self.sends(bundles.AGE + b"one")
        first, _ = bundles.fetch(self.server, at)
        self.sends(bundles.AGE + b"two")
        for behind in (at - DAY, at - datetime.timedelta(seconds=30), at - datetime.timedelta(microseconds=1)):
            self.refused("clock", behind)
        self.assertEqual(self.names(), [first])
        # Within the same second is not behind: two that were kept in one second are as old as each other.
        second, _ = bundles.fetch(self.server, at + datetime.timedelta(microseconds=999_999))
        self.assertEqual(sorted([first, second]), self.names())
        self.sends(bundles.AGE + b"three")
        third, _ = bundles.fetch(self.server, at + datetime.timedelta(seconds=1))
        self.sends(bundles.AGE + b"four")
        self.refused("clock", at + datetime.timedelta(microseconds=500_000))  # behind the newest, not behind the oldest
        self.assertEqual(bundles.prune(str(self.kept), 1), sorted([first, second]))
        self.assertEqual(self.names(), [third])

    def test_what_does_not_begin_as_an_age_file_is_not_kept(self):
        for content in (b"", b"age", b"\n" + bundles.AGE, b"age-encryption.org/v2\n" + b"x" * 100, b'{"summary_version": 1}'):
            with self.subTest(content=content[:24]):
                self.sends(content)
                self.refused("not a bundle")

    def test_what_is_not_a_bundle_is_not_read_further(self):
        # Neither ever ends: that the test goes on says it was stopped at its first bytes that do not fit.
        for start in ("printf x", f"printf '{bundles.AGE.decode()[:-1]}x'"):
            with self.subTest(start):
                stub(self, f"{start}; exec sleep infinity")
                self.refused("not a bundle")

    def test_a_bundle_that_comes_a_byte_at_a_time_is_a_bundle(self):
        read = os.read
        with unittest.mock.patch.object(bundles.os, "read", lambda stream, _: read(stream, 1)):
            self.sends(bundles.AGE + b"one")
            name, size = bundles.fetch(self.server, AT)
            self.sends(bundles.AGE[:-1] + b"x")
            self.refused("not a bundle", AT + DAY)
        self.assertEqual((self.kept / name).read_bytes(), bundles.AGE + b"one")
        self.assertEqual(size, len(bundles.AGE) + 3)

    def test_more_than_a_bundle_may_be_is_not_read_to_the_end(self):
        self.addCleanup(setattr, bundles, "BUNDLE_BYTES", bundles.BUNDLE_BYTES)
        bundles.BUNDLE_BYTES = 100_000
        self.sends(bundles.AGE + b"x" * 100_000)
        self.refused("too large")
        stub(self, f"{HEADER}; while :; do echo 0123456789abcdef0123456789abcdef; done")
        self.refused("too large")
        self.sends(bundles.AGE + b"x" * (100_000 - len(bundles.AGE)))
        self.assertIsNotNone(bundles.fetch(self.server, AT)[0])

    def test_a_server_that_does_not_finish_is_not_waited_for(self):
        self.addCleanup(setattr, bundles, "BUNDLE_SECONDS", bundles.BUNDLE_SECONDS)
        bundles.BUNDLE_SECONDS = 1
        stub(self, f"{HEADER}; exec sleep infinity")  # it never ends: that the test goes on is the proof
        self.refused("in time")

    def test_a_server_with_no_bundle_or_no_way_in_says_which(self):
        stub(self, "echo 'cat: /var/lib/castle-bundle/newest.tar.age: No such file or directory' >&2; exit 1")
        self.refused("none to give yet")
        stub(self, f"{LOG}printf 'castle-bundle@203.0.113.10: Permission denied (publickey).\\r\\n' >> \"$log\"; exit 255")
        self.refused("does not take this key")
        stub(self, f"{LOG}printf 'Host key verification failed.\\r\\n' >> \"$log\"; exit 255")
        self.refused("another host key")
        stub(self, "exit 255")
        self.refused("no connection")
        # A bundle that was not sent to its end, by an ssh that was stopped, is not one.
        stub(self, f"{HEADER}; kill -KILL $$")
        self.refused("no connection")

    def test_it_asks_as_the_bundle_account_with_the_bundle_key(self):
        stub(self, f"for a in \"$@\"; do printf '%s\\n' \"$a\"; done > {self.sent}.asked; {HEADER}")
        bundles.fetch(self.server, AT)
        asked = pathlib.Path(f"{self.sent}.asked").read_text().splitlines()
        self.assertEqual(asked[asked.index("-l") + 1], "castle-bundle")
        self.assertIn(f"IdentityFile={self.key}", asked)
        self.assertNotIn("IdentityFile=/keys/status", asked)
        self.assertIn("UserKnownHostsFile=/keys/known_hosts", asked)
        self.assertEqual(asked[-2:], ["--", "203.0.113.10"])


class Visiting(Kept):
    def test_it_says_what_came_and_what_it_let_go_of(self):
        names = []
        for day, word in enumerate((b"one", b"two", b"three")):
            self.sends(bundles.AGE + word)
            lines, well = bundles.visit(self.server, AT + day * DAY)
            self.assertTrue(well)
            names.append(lines[0].split()[1])
            self.assertEqual(lines[0], f"kept {names[-1]} ({len(bundles.AGE) + len(word)} bytes)")
            self.assertEqual(lines[1:], [f"let go of {names[0]}"] if day == 2 else [])
        self.assertEqual(self.names(), names[1:])

    def test_a_newest_backup_that_stays_the_same_is_said_and_then_is_a_failure(self):
        self.sends(bundles.AGE + b"one")
        self.assertTrue(bundles.visit(self.server, AT)[1])
        self.assertEqual(bundles.visit(self.server, AT + overview.BACKUP_AGE), (["nothing new"], True))
        late = AT + overview.BACKUP_AGE + datetime.timedelta(seconds=1)
        self.assertEqual(bundles.visit(self.server, late), (["nothing new since 2026-12-01 08:00 UTC"], False))
        self.sends(bundles.AGE + b"two")
        self.assertTrue(bundles.visit(self.server, late)[1])

    def test_a_key_or_a_directory_that_cannot_be_used_is_said_and_nobody_is_asked(self):
        stub(self, f"touch {self.here}/asked")
        said = {}
        self.key.chmod(0o640)
        said["an open key"] = bundles.visit(self.server, AT)
        self.key.unlink()
        said["no key"] = bundles.visit(self.server, AT)
        self.key.touch(mode=0o600)
        self.kept.chmod(0o770)
        said["an open directory"] = bundles.visit(self.server, AT)
        self.kept.rmdir()
        said["no directory"] = bundles.visit(self.server, AT)
        self.assertEqual(
            said,
            {
                "an open key": ([f"no bundle: the key at {self.key} is open to others, and ssh refuses such a key"], False),
                "no key": ([f"no bundle: there is no key at {self.key}"], False),
                "an open directory": ([f"no bundle: the directory at {self.kept} is not this user's alone to write to"], False),
                "no directory": ([f"no bundle: there is no directory at {self.kept}"], False),
            },
        )
        self.assertFalse((self.here / "asked").exists())

    def test_two_runs_do_not_put_bundles_in_one_directory_at_one_time(self):
        self.sends(bundles.AGE + b"one")
        other = os.open(self.kept, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, other)
        fcntl.flock(other, fcntl.LOCK_EX)
        self.assertEqual(bundles.visit(self.server, AT), (["no bundle: another run is fetching into the same directory"], False))
        self.assertEqual(self.names(), [])
        fcntl.flock(other, fcntl.LOCK_UN)
        self.assertTrue(bundles.visit(self.server, AT)[1])

    def test_what_a_run_that_was_stopped_left_half_is_taken_away_by_the_next(self):
        (self.kept / f"{bundles.HALF}left").write_bytes(bundles.AGE + b"x" * 1000)
        self.sends(bundles.AGE + b"one")
        lines, well = bundles.visit(self.server, AT)
        self.assertTrue(well)
        self.assertEqual(self.names(), [lines[0].split()[1]])

    def test_a_disk_that_does_not_take_the_bundle_is_said_and_nothing_is_left(self):
        self.sends(bundles.AGE + b"one")
        full = OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))
        with unittest.mock.patch("bundles.os.fsync", side_effect=full):
            said = bundles.visit(self.server, AT)
        self.assertEqual(said, ([f"no bundle: this machine could not keep it ({os.strerror(errno.ENOSPC)})"], False))
        self.assertEqual(self.names(), [])


class Running(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.here = pathlib.Path(directory.name)
        for name in ("key", "known_hosts", "bundle-key"):
            (self.here / name).touch(mode=0o600)
        for name in ("bundles", "others"):
            (self.here / name).mkdir(mode=0o700)
        self.example = (HERE / "overview.example.toml").read_text(encoding="utf-8")
        self.sent = self.here / "sent"
        self.sent.write_bytes(bundles.AGE + b"a bundle")
        for stop in (signal.SIGTERM, signal.SIGHUP):  # main() says what these do; a test leaves them as they were
            self.addCleanup(signal.signal, stop, signal.getsignal(stop))

    def configuration(self, text):
        for there, here in (
            ("/home/overview/.ssh/castle-status", f"{self.here}/key"),
            ("/home/overview/.config/castle-overview/known_hosts", f"{self.here}/known_hosts"),
            ("/home/overview/overview/index.html", f"{self.here}/index.html"),
            ("/home/overview/.ssh/castle-bundle", f"{self.here}/bundle-key"),
            ("/home/overview/castle-backups", f"{self.here}/bundles"),
        ):
            text = text.replace(there, here)
        path = self.here / "overview.toml"
        path.write_text(text, encoding="utf-8")
        path.chmod(0o600)
        return str(path)

    def run_it(self, text):
        said = io.StringIO()
        with unittest.mock.patch("sys.argv", ["bundles.py", "--config", self.configuration(text)]):
            with contextlib.redirect_stdout(said), self.assertRaises(SystemExit) as ended:
                bundles.main()
        return ended.exception.code, said.getvalue()

    def test_every_server_with_the_table_is_asked_and_the_run_says_what_came(self):
        stub(self, f"exec cat {self.sent}")
        code, said = self.run_it(self.example)
        self.assertEqual(code, 0)
        self.assertRegex(said, r"\Acastle-1: kept castle-backup-[0-9]{8}-[0-9]{6}-[0-9a-f]{16}\.tar\.age \(30 bytes\)\n\Z")
        self.assertEqual(self.run_it(self.example), (0, "castle-1: nothing new\n"))
        stub(self, "exit 255")
        self.assertEqual(self.run_it(self.example), (1, "castle-1: no bundle: no connection\n"))

    def test_a_server_without_the_table_is_left_alone(self):
        stub(self, "exit 255")
        without = self.example.split("# That server's newest backup")[0]
        self.assertEqual(self.run_it(without), (0, ""))

    def test_a_server_that_gives_none_does_not_keep_the_next_from_being_asked(self):
        stub(self, f"exec cat {self.sent}")
        second = self.example.split("# One table for every castle server.")[1]
        second = second.replace('name = "castle-1"', 'name = "castle-2"').replace("/home/overview/castle-backups", f"{self.here}/others")
        first = self.example.replace("/home/overview/.ssh/castle-bundle", f"{self.here}/no-key")
        code, said = self.run_it(first + "\n" + second)
        self.assertEqual(code, 1)
        self.assertRegex(said, rf"\Acastle-1: no bundle: there is no key at {re.escape(str(self.here))}/no-key\ncastle-2: kept castle-backup-\S+ \(30 bytes\)\n\Z")
        self.assertEqual(len(os.listdir(self.here / "others")), 1)

    def test_a_configuration_that_does_not_fit_ends_the_run_before_anyone_is_asked(self):
        stub(self, f"touch {self.here}/asked")
        with self.assertRaises(SystemExit) as ended:
            with unittest.mock.patch("sys.argv", ["bundles.py", "--config", self.configuration(self.example.replace("keep = 30", "keep = 0"))]):
                bundles.main()
        self.assertRegex(str(ended.exception.code), r"\Abundles: .*`bundles.keep` is not a number of bundles\Z")
        self.assertFalse((self.here / "asked").exists())

    def test_a_run_that_is_told_to_stop_leaves_nothing_half_and_nobody_waiting(self):
        """As systemd stops a unit, or a closing terminal the program in it."""
        kept = self.here / "bundles"
        for number, stop in enumerate((signal.SIGTERM, signal.SIGHUP)):
            with self.subTest(stop=stop.name):
                on_path = self.here / f"path-{number}"
                on_path.mkdir()
                waiting = self.here / f"waiting-{number}"
                ssh = on_path / "ssh"
                ssh.write_text(f"#!/bin/sh\n{HEADER}\necho $$ > {waiting}\nexec sleep infinity\n", encoding="utf-8")
                ssh.chmod(0o755)
                run = subprocess.Popen(
                    [sys.executable, str(HERE / "bundles.py"), "--config", self.configuration(self.example)],
                    env=os.environ | {"PATH": f"{on_path}:{os.environ['PATH']}"},
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                )
                self.addCleanup(run.kill)

                def fetching():
                    return waiting.exists() and waiting.read_text().strip() and any(name.startswith(bundles.HALF) for name in os.listdir(kept))

                # The clock is no part of the judgement: the run is stopped once it is seen to be
                # fetching. The limit only keeps a run that never gets there from being waited for.
                limit = time.monotonic() + 300
                while not fetching():
                    if run.poll() is not None or time.monotonic() > limit:
                        self.fail(f"the run did not come to be fetching: {run.poll()}")
                    time.sleep(0.01)
                run.send_signal(stop)
                printed, complained = run.communicate()
                self.assertEqual((run.returncode, printed, complained), (128 + stop, b"", b""))
                self.assertEqual(os.listdir(kept), [])
                with self.assertRaises(ProcessLookupError):
                    os.kill(int(waiting.read_text()), 0)


if __name__ == "__main__":
    unittest.main()
