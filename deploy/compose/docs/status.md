# Status for the overview

`./castlectl status` prints one JSON document that says how this server is.
The overview ([`../../overview/`](../../overview/README.md)) reads it from every
server and shows them on one page. Nothing here lets anyone change a server
from outside: the document is written on the server, and one account can read
it and do nothing else.

## What is in it

| Field | Says |
|-------|------|
| `generated_at` | when the document was written |
| `platform` | Caddy, Keycloak, its database and, with the bundled nameserver, `dns`: each `healthy`, `starting` or `unhealthy` |
| `sign_in_certificate_ends` | until when the certificate is valid that the sign-in host hands out |
| `instances` | every codename that runs or has a certificate: `tenant`, `canary` or `cert-only`, its health, and until when the certificate is valid that is handed out for it. For a tenant also the twelve characters `upgrade` prints for its image, and its summary. A codename with a database or uploads on the host is a tenant also when its castle is gone, and is then `unhealthy` |
| `newest_backup` | when the newest bundle in `BACKUP_DIR` was written |
| `host` | whether a restart is waiting, how many systemd units have failed, how full the disk with the volumes is, and whether the renewal and backup timers are active |

A tenant's summary is what its castle prints for `castle-cli task summary`:
for each project its id, how many findings are drafts and how many are
published by severity, the comments of the last seven days by what their
author is (client, staff or manager) and when something last happened; and the
newest fifty of those comments, each with its time, project, finding and that
role.

Every value is a number, `true` or `false`, a time, a codename, twelve
characters of a digest or one of a fixed list of words. No name, title or text
is in the document, and none is read to make it. A value that could not be
read is `null`, never a value that reads as fine.

What the document does say is which codenames are tenants. Treat the file, and
a key that can read it, like the list of your clients.

A tenant's castle is not taken at its word. At most a megabyte of what it
prints is read, and the summary is rebuilt field by field (`summary.jq`). If
anything in it is not what a summary has, that tenant's `summary` is `null`
and the rest of the document is as usual. A summary carries at most 500
projects; an instance with more says so instead of printing one.

The document itself is made in one place (`status.jq`) from what `castlectl`
gathers, and stays under a megabyte, which is what the overview reads of an
answer. Where it would not, the largest summaries are `null` first. A pool
name that is not of a codename's shape (a lower-case letter, then up to 30
lower-case letters, digits or hyphens) is not asked about and is not in the
document. Whenever something is left out, `castlectl` says how much on its
standard error, which the timer's unit writes to the journal
(`journalctl -u castle-status`).

A tenant's summary and the certificate served for a name are answers from
outside `castlectl`, and each can keep it waiting. Together they have two
minutes of a run (`STATUS_SECONDS`, 120). Past that the remaining ones are not
asked for and are `null`, and the run says how many, so that a server on which
much is slow still gives a status in time.

If the engine does not say what runs, or the pool's names cannot be read,
there is no document: the run fails, the file stays as it was, and its age
shows.

```bash
./castlectl status | jq .
```

## Writing it every five minutes

Once, as root, in `deploy/compose`:

```bash
getent group castle-status >/dev/null || groupadd --system castle-status
install -d -m 2750 -o root -g castle-status /var/lib/castle-status
cp systemd/castle-status.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now castle-status.timer
systemctl start castle-status.service
ls -l /var/lib/castle-status/
```

The last line shows `status.json`: root's, readable by the group
`castle-status` and by nobody else. The directory's mode gives every file in
it that group. Each run writes a new file and puts it in the old one's place in
one step. A run that fails, or has not ended after four minutes, leaves the
file as it was and nothing beside it; its `generated_at` then grows old, and
the overview says so after fifteen minutes.

## The account that reads it

`reader-account.sh` makes an account that can do one thing over ssh: print
one file. It needs OpenSSH 9.2 or newer, which Debian 13 has, and it can be
run again: it makes what is not there yet and makes right what is not as it
should be. As root, in `deploy/compose`:

```bash
./reader-account.sh castle-status /var/lib/castle-status/status.json
```

It ends with `the block is in effect`.

An account of that name that is there already is taken for this one only if
its home is the file's directory and its shell `/bin/sh`. Any other is left as
it is, and the script says so and stops.

What sshd is told about the account is a block of its own,
`/etc/ssh/sshd_config.d/00-castle-status.conf`. It comes to its place whole.
sshd tests its configuration with the block in it (the test needs `/run/sshd`,
which goes away when sshd is stopped), and a block that fails the test is
taken out again: the one from before is put back, if there was one. A block
that was there and is not as the script writes it is written anew, and the
script shows what it loses and what it gets.

A sshd that runs is then told to read its configuration anew, once for a
block and not at every run. Where its socket starts it (`ssh.socket`) that
takes a restart, which the script does by itself: such a sshd ends when it is
sent a reload. systemd refuses a unit that is restarted too often in a short
time, and should it refuse this one, the script starts sshd afresh and says
so. One that does not run reads the block when it starts. Sessions that are
open stay open; all the same, see that a second one gets in before you close
the one you are in.

At its end the script asks sshd what it gives the account, holds that against
the block (what the block says, and nothing that another block set before
it), and sees that the account can read the file. The same question, at any
time, changing nothing:

```bash
./reader-account.sh castle-status /var/lib/castle-status/status.json check
```

It prints `the block is in effect`, or what is not as it should be:

- `forcecommand none` and the rest at their defaults: sshd refused the block,
  and it was removed again rather than left for the next restart to stumble
  over; or the main `sshd_config` does not include
  `/etc/ssh/sshd_config.d/*.conf`.
- single lines that differ: another `Match` block that also fits this account
  is read before this one, and sshd keeps the first value it meets for each
  setting. The file's name puts it first among the drop-ins; a block in the
  main file above its `Include` line, or a drop-in whose name sorts before
  `00-castle-status.conf`, has to make way.
- the account cannot read the file: the file is not there yet (the timer
  above writes it), or it or its directory is not the group's to read.
- what sshd itself says, when its configuration does not pass its own test.

The question is put for a connection that this server makes to itself, and
answered from sshd's files as they are now. A `Match` block of your own that
names other addresses is not asked about, nor is a setting outside the block
that keeps the account out altogether (`AllowUsers`) or lets other keys in
than the ones in its keys file (`AuthorizedKeysCommand`,
`TrustedUserCAKeys`). Whether a key gets in, and what comes back, shows from
the other machine.

The account signs in with a key and in no other way: its password field is
one that no password matches. Whatever the other side asks for, the session
runs that one command: no terminal, no forwarding, no other program, and no
environment of the other side's choosing (`AcceptEnv` names a variable that
nobody sets, in place of the ones the main file takes). A connection that asks
for nothing is closed after half a minute. The shell is `/bin/sh` because sshd
starts the command through the account's shell. Its keys are in a file of
root's, so the account cannot give itself another, and it can write nowhere in
its directory.

Everything the account has running at one time is held to twelve processes,
which is two answers under way: systemd places each of its ssh sessions in the
account's slice (on Debian, `libpam-systemd` does that), and the script puts
that limit on the slice of this account and of no other. Someone who has a key and keeps
connections open, reading nothing, can hold that much and no more; while they
do, the next connection is refused, and the overview shows the server as one
that gives no status.

### Giving the overview a key

The machine that runs the overview makes a key
([`../../overview/README.md`](../../overview/README.md)). Its public half is
one line, the contents of `~/.ssh/castle-status.pub` there:

```bash
./reader-account.sh castle-status /var/lib/castle-status/status.json key
```

The script waits for that line: paste it and press Enter. It takes a line that
is a key and nothing else, writes it into `/etc/ssh/castle-status.keys` behind
`restrict` and the one command the key is for, and prints the key's
fingerprint. `ssh-keygen -lf ~/.ssh/castle-status.pub` on the other machine
prints the same one.

What is written says of this key what the block says of the account: a
second lock on the same door. Should another block, read before this one,
change single settings for the account, this key still gets no terminal and
no forwarding. Should sshd not read the block at all, it does not look in
this keys file either, and the key opens nothing.

That machine also needs this server's host key, to know that it is asking the
right server. Read it here, where it cannot have been swapped on the way:

```bash
cat /etc/ssh/ssh_host_ed25519_key.pub
```

### Taking a key away

Delete its line from `/etc/ssh/castle-status.keys`. The next connection with
that key is refused; nothing has to be reloaded.

To stop publishing the status altogether (this can be run again as well, and
takes away only what the steps above made):

```bash
systemctl disable --now castle-status.timer
rm -f /etc/systemd/system/castle-status.{service,timer}
systemctl daemon-reload
f=/var/lib/castle-status/status.json
./reader-account.sh castle-status $f remove
rm -rf /var/lib/castle-status
```

`remove` takes the account, its keys, its block and its limit away, and tells
sshd. The file and its directory it leaves, as root's alone: the group goes
with the account, and its number is free for another. An account of that name
that the script did not make it does not touch.
