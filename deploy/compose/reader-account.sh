#!/usr/bin/env bash
# reader-account.sh <account> <file> [check | key | remove]
#
# An account that can do one thing over ssh: print one file. Another machine
# reads a server's status that way, or fetches its newest backup, and holds a
# key that is good for nothing else here.
#
#   reader-account.sh castle-status /var/lib/castle-status/status.json
#       makes the account, or makes it right again, and says whether sshd
#       treats it as it should (docs/status.md has the reasons, line by line)
#   ... check     says that and changes nothing
#   ... key       takes one public key from standard input and lets it in
#   ... remove    takes the account away, with what was made for it; the file
#                 and its directory stay, as root's alone
#
# It needs OpenSSH 9.2 or newer, which Debian 13 has, and can be run again.
set -euo pipefail
# Letters are a to z and text is compared byte by byte, whatever the language
# of the one who runs this.
export LC_ALL=C

die(){ echo "reader-account: $*" >&2; exit 1; }

account="${1:-}"; file="${2:-}"; what="${3:-make}"
[[ $# -ge 2 && $# -le 3 ]] || die "usage: reader-account.sh <account> <file> [check | key | remove]"
[[ "$account" =~ ^castle-[a-z]{2,20}$ ]] || die "the account is named castle-<letters>"
[[ "$file" =~ ^/var/lib/castle-[a-z]{2,20}/[a-z0-9][a-z0-9._-]{0,60}$ ]] \
  || die "the file is given by its whole path, /var/lib/castle-<letters>/<name>"
(( EUID == 0 )) || die "this is root's to run"

keys="/etc/ssh/$account.keys"
block="/etc/ssh/sshd_config.d/00-$account.conf"
# There from the moment sshd has been told of the block, until the machine
# starts again (a sshd that starts reads the block by itself).
told="/run/reader-account/$account"
prints="/usr/bin/cat $file"
takes_none="${account^^}_TAKES_NONE"; takes_none="${takes_none//-/_}"

# An account of this name that is there already is one of these only if it
# has what this gives one: the file's directory as its home and /bin/sh as
# its shell. Any other is somebody's, and is left as it is.
if entry="$(getent passwd "$account")"; then
  IFS=: read -r _ _ _ _ _ home shell <<<"$entry"
  [[ "$home" == "$(dirname "$file")" && "$shell" == /bin/sh ]] \
    || die "there is an account $account already that this did not make (home $home, shell $shell): it is left as it is"
fi

# What sshd is told about the account, and what it has to say back.
settings(){
  cat <<EOF
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
AuthorizedKeysFile $keys
ForceCommand $prints
PermitTTY no
DisableForwarding yes
AllowTcpForwarding no
AllowStreamLocalForwarding no
AllowAgentForwarding no
X11Forwarding no
PermitTunnel no
PermitUserRC no
AcceptEnv $takes_none
MaxSessions 1
UnusedConnectionTimeout 30
EOF
}

# The block comes to its place whole: under another name, which sshd does not
# read, until it is all there.
put(){ # <text>
  install -m 644 /dev/stdin "$block.new" <<<"$1"
  mv -f "$block.new" "$block"
}

# sshd reads its configuration anew where it runs. One that its socket
# started (ssh.socket) cannot be told to: it tries to listen for itself,
# cannot, and ends, at times after systemd has called the reload done. It is
# restarted, and systemd refuses a unit that is restarted too often in a short
# time: then there is no sshd for the next connection. So sshd is told once of
# a block, not at every run, and one that systemd would not restart is started
# afresh. One that does not run reads the block when it starts.
reread(){
  systemctl -q is-active ssh.service || return 0
  if ! systemctl -q is-active ssh.socket; then
    systemctl reload ssh 2>/dev/null && return 0
  fi
  systemctl restart ssh 2>/dev/null && return 0
  systemctl reset-failed ssh.service ssh.socket 2>/dev/null || true
  if systemctl -q is-enabled ssh.socket 2>/dev/null; then systemctl start ssh.socket; else systemctl start ssh.service; fi \
    || die "sshd does not run and could not be started. See to it before this session ends: systemctl status ssh"
  echo "reader-account: systemd refused to restart sshd again so soon, and it was started afresh" >&2
}

slices(){ # the drop-in directories that hold this account's limit
  local d
  for d in /etc/systemd/system/user-*.slice.d; do
    [[ -e "$d/$account.conf" ]] && echo "$d"
  done
  return 0
}

# What sshd makes of its files as they are now, for a connection that this
# machine makes to itself, held against the block; and whether the account,
# with the groups sshd would give it, can read the file.
check(){
  local answer is want
  mkdir -p /run/sshd   # sshd wants it there even to answer, and takes it along when it stops
  # sshd names a setting in lower case and keeps the value as it was written.
  want="$(settings | while read -r name value; do echo "${name,,} $value"; done | sort)"
  answer="$(sshd -T -C "user=$account,host=localhost,addr=127.0.0.1,laddr=127.0.0.1,lport=22" 2>&1)" || {
    echo "sshd does not say how it treats $account, but this:" >&2
    echo "$answer" >&2
    return 1
  }
  is="$(grep -E "^($(cut -d' ' -f1 <<<"$want" | paste -sd'|')) " <<<"$answer" | sort)" || is=""
  if [[ "$is" != "$want" ]]; then
    echo "sshd does not treat $account as the block says. It has (<) where the block has (>):" >&2
    diff <(echo "$is") <(echo "$want") >&2 || true
    return 1
  fi
  setpriv --reuid "$account" --regid "$account" --init-groups test -r "$file" || {
    echo "sshd treats $account as the block says, but the account cannot read $file: it is not there, or not its group's to read" >&2
    return 1
  }
  echo "the block is in effect"
}

make(){
  local uid d wanted before
  getent group "$account" >/dev/null || groupadd --system "$account"
  getent passwd "$account" >/dev/null \
    || useradd --system --gid "$account" --home-dir "$(dirname "$file")" --no-create-home --shell /bin/sh "$account"
  # A password field that no password matches: a key is the only way in.
  usermod --password '*' "$account"
  touch "$keys"
  chmod 644 "$keys"
  # sshd tests its configuration with the block in it; the test needs
  # /run/sshd, which goes away when sshd is stopped. A block that fails the
  # test is not left for the next start to stumble on: what was there before
  # is put back, or nothing, if there was nothing.
  mkdir -p /run/sshd
  wanted="$(echo "Match User $account"; settings | sed 's/^/    /')"
  before=""; [[ ! -e "$block" ]] || before="$(cat "$block")"
  if [[ "$before" == "$wanted" ]]; then
    sshd -t || die "sshd's configuration does not pass its own test, and not for this block, which is as it was: nothing was changed"
  else
    if [[ -n "$before" ]]; then
      echo "reader-account: $block was not as this writes it. It loses (<) and gets (>):" >&2
      diff <(echo "$before") <(echo "$wanted") >&2 || true
    fi
    rm -f "$told"
    put "$wanted"
    if ! sshd -t; then
      if [[ -n "$before" ]]; then
        put "$before"
        die "sshd does not take the block: the one from before is there again"
      fi
      rm -f "$block"
      die "sshd does not take the block, and it was removed again"
    fi
  fi
  if [[ ! -e "$told" ]]; then
    reread
    mkdir -p "${told%/*}"
    : > "$told"
  fi
  # Everything the account has running at one time: two answers under way.
  uid="$(id -u "$account")"
  d="/etc/systemd/system/user-$uid.slice.d"
  mkdir -p "$d"
  printf '[Slice]\nTasksMax=12\n' > "$d/$account.conf"
  systemctl daemon-reload
  check
}

key(){
  local line kind blob comment rest print
  if ! getent passwd "$account" >/dev/null || [[ ! -e "$block" || ! -e "$keys" ]]; then die "make the account first"; fi
  IFS= read -r line || true
  read -r kind blob comment rest <<<"$line"
  [[ "$kind" =~ ^(ssh-ed25519|sk-ssh-ed25519@openssh\.com|ecdsa-sha2-nistp(256|384|521))$ \
     && "$blob" =~ ^[A-Za-z0-9+/]{60,700}={0,2}$ && "${comment:-x}" =~ ^[A-Za-z0-9@._-]{1,64}$ && -z "${rest:-}" ]] \
    || die "that is not one line of a public key file (ssh-ed25519 AAAA... name): nothing was added"
  print="$(ssh-keygen -l -f /dev/stdin <<<"$kind $blob" 2>/dev/null)" \
    || die "ssh-keygen does not read that as a key: nothing was added"
  # In the file already: on a line that is not commented out, as a word of its own.
  if awk -v blob="$blob" '!/^[[:space:]]*#/ { for (i = 1; i <= NF; i++) if ($i == blob) found = 1 } END { exit !found }' "$keys"; then
    echo "that key is in $keys already"
  else
    # A last line that was left without its end would take the new one onto itself.
    [[ ! -s "$keys" || -z "$(tail -c 1 "$keys")" ]] || echo >> "$keys"
    # The line says of this key what the block says of the account.
    echo "restrict,command=\"$prints\" $kind $blob${comment:+ $comment}" >> "$keys"
    echo "added to $keys"
  fi
  echo "its fingerprint: $(cut -d' ' -f2 <<<"$print")"
}

remove(){
  local d left sound=1
  while read -r d; do
    [[ -n "$d" ]] || continue
    rm -f "$d/$account.conf"; rmdir --ignore-fail-on-non-empty "$d"
  done < <(slices)
  systemctl daemon-reload
  rm -f "$keys" "$told"
  if [[ -e "$block" ]]; then
    rm -f "$block"
    mkdir -p /run/sshd
    if sshd -t; then reread; else sound=0; fi
  fi
  loginctl terminate-user "$account" 2>/dev/null || true   # what is left of its sessions
  sleep 2
  # The group's number goes back to be given to another: what the group
  # could read is root's alone from here on.
  for left in "$file" "$(dirname "$file")"; do
    [[ ! -e "$left" || "$(stat -c %G "$left")" != "$account" ]] || chgrp root "$left"
  done
  if getent passwd "$account" >/dev/null; then userdel "$account"; fi   # takes its group with it
  if getent group "$account" >/dev/null; then groupdel "$account"; fi
  echo "$account is gone; $file and its directory stay, as root's alone"
  (( sound )) || die "sshd's configuration does not pass its own test, and not for this account's block, which is gone. sshd was not told, and will not start again as things are: see to it"
}

case "$what" in
  make|check|key|remove) "$what" ;;
  *) die "usage: reader-account.sh <account> <file> [check | key | remove]" ;;
esac
