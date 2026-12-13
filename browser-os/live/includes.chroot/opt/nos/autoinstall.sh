#!/bin/sh
# Unattended install: boot the ISO with the word nos.install on the kernel cmdline.
# Always installs onto /dev/vda, then powers the machine off.
set -u
grep -qw nos.install /proc/cmdline || exit 0
echo "AUTOINSTALL: installing to /dev/vda"
if /bin/sh /opt/nos/install.sh /dev/vda; then
  echo "AUTOINSTALL-OK"
else
  echo "AUTOINSTALL-FAIL:$?"
fi
sync
systemctl poweroff
