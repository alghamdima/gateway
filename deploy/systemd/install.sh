#!/bin/sh
# Installs the internal jobs' schedule from the checkout (deploy/systemd/README.md): the job runner, its
# service template and one timer per job, then starts every timer. Safe to run again after a change.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
install -m 0755 "$here/lemru-job" /usr/local/bin/lemru-job
install -m 0644 "$here/lemru-job@.service" /etc/systemd/system/
for timer in "$here"/lemru-job-*.timer; do
  install -m 0644 "$timer" /etc/systemd/system/
done
# a timer removed from the checkout is stopped and removed here too
for installed in /etc/systemd/system/lemru-job-*.timer; do
  [ -e "$installed" ] || continue
  name=$(basename "$installed")
  if [ ! -e "$here/$name" ]; then
    systemctl disable --now "$name" || true
    rm -f "$installed"
  fi
done
systemctl daemon-reload
for timer in "$here"/lemru-job-*.timer; do
  systemctl enable --now "$(basename "$timer")"
done
systemctl list-timers 'lemru-*' --no-pager
