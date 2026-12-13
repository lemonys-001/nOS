#!/bin/sh
# Unattended install: boot the ISO with the word nos.install on the kernel cmdline.
# Always installs onto /dev/vda, powers off on success, stays up on failure.
exec >/dev/console 2>&1
set -u
echo "AUTOINSTALL: start at $(date +%T) cmdline=[$(cat /proc/cmdline)]"
grep -qw nos.install /proc/cmdline || { echo "AUTOINSTALL: not requested"; exit 0; }
echo "AUTOINSTALL: script=$(ls -l /opt/nos/autoinstall.sh 2>&1) installer=$(ls -l /opt/nos/install.sh 2>&1)"
if /bin/sh /opt/nos/install.sh /dev/vda; then
  echo "AUTOINSTALL-OK"
  sync
  systemctl poweroff
else
  RC=$?
  echo "AUTOINSTALL-FAIL:$RC"
  echo "AUTOINSTALL: log follows"
  cat /tmp/nos-install.log 2>/dev/null || echo "(no install log)"
  echo "AUTOINSTALL: staying up for inspection"
fi
