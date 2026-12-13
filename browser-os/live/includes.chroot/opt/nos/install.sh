#!/bin/sh
# Install the running live system onto a whole disk.
# Usage: install.sh /dev/vda
# Wipes the target. Prints STEP: lines the bridge turns into progress.
set -eu

DEV=${1:?usage: install.sh /dev/disk}
LOG=/tmp/nos-install.log
: > "$LOG"
step() { echo "STEP: $*"; echo "STEP: $*" >> "$LOG"; }
say()  { echo "$*"; echo "$*" >> "$LOG"; }

[ -b "$DEV" ] || { say "not a block device: $DEV"; exit 2; }

LIVE=""
for d in /lib/live/mount/medium /run/live/medium; do
  [ -d "$d/live" ] && LIVE=$d && break
done
[ -n "$LIVE" ] || { say "no live medium found: not running from the ISO"; exit 3; }
SQFS=$LIVE/live/filesystem.squashfs
[ -f "$SQFS" ] || { say "missing $SQFS"; exit 4; }

# never touch the medium we are booted from
MEDSRC=$(findmnt -no SOURCE "$LIVE" 2>/dev/null || true)
if [ -n "$MEDSRC" ] && [ "$(readlink -f "$DEV")" = "$(readlink -f "$MEDSRC")" ]; then
  say "refusing to install onto the live boot medium ($MEDSRC)"; exit 5
fi
if grep -q "^$(readlink -f "$DEV")" /proc/mounts 2>/dev/null; then
  say "refusing: $DEV has mounted filesystems"; exit 6
fi

SIZE=$(blockdev --getsize64 "$DEV")
[ "$SIZE" -ge 6442450944 ] || { say "target too small ($SIZE bytes, need 6 GiB)"; exit 7; }

case "$DEV" in
  *[0-9]) P="${DEV}p" ;;
  *)      P="$DEV" ;;
esac

step "unmounting and wiping $DEV"
umount "${P}"1 "${P}"2 "${P}"3 2>/dev/null || true
swapoff -a 2>/dev/null || true
wipefs -a "$DEV" >/dev/null

step "partitioning (1 MiB bios_grub, 512 MiB ESP, rest root)"
parted -s "$DEV" mklabel gpt
parted -s "$DEV" mkpart bios 1MiB 2MiB
parted -s "$DEV" set 1 bios_grub on
parted -s "$DEV" mkpart ESP fat32 2MiB 514MiB
parted -s "$DEV" set 2 esp on
parted -s "$DEV" mkpart root ext4 514MiB 100%
partprobe "$DEV" 2>/dev/null || true
udevadm settle --timeout=10 2>/dev/null || true
for i in $(seq 1 20); do [ -b "${P}3" ] && break; sleep 1; done
[ -b "${P}3" ] || { parted -s "$DEV" print; say "partitions did not appear"; exit 8; }

step "making filesystems"
mkfs.vfat -F32 -n NOSESP "${P}2" >/dev/null
mkfs.ext4 -F -q -L nOS "${P}3"

step "copying the live system (this takes a few minutes)"
mkdir -p /target
mount "${P}3" /target
unsquashfs -f -d /target "$SQFS" >/tmp/nos-unsquash.log 2>&1 || {
  tail -20 /tmp/nos-unsquash.log; say "unsquashfs failed"; exit 9; }

# an installed system must not look like a live medium to live-boot;
# do this before /run is bind-mounted or it wipes the live system's mounts
rm -rf /target/lib/live /target/run/live

mkdir -p /target/boot/efi
mount "${P}2" /target/boot/efi

step "writing fstab"
ROOT_UUID=$(blkid -s UUID -o value "${P}3")
ESP_UUID=$(blkid -s UUID -o value "${P}2")
cat > /target/etc/fstab <<EOF
UUID=$ROOT_UUID / ext4 defaults 0 1
UUID=$ESP_UUID /boot/efi vfat umask=0077 0 2
EOF
rm -f /target/etc/fstab.d/* 2>/dev/null || true

step "preparing chroot"
for d in dev dev/pts proc sys run; do
  mkdir -p "/target/$d"
  mount --bind "/$d" "/target/$d"
done

step "installing the bootloader (BIOS)"
chroot /target grub-install --target=i386-pc --recheck "$DEV" >/tmp/nos-grub.log 2>&1 || {
  tail -20 /tmp/nos-grub.log; say "grub BIOS install failed"; exit 10; }

step "installing the bootloader (UEFI)"
if chroot /target grub-install --target=x86_64-efi --efi-directory=/boot/efi \
     --bootloader-id=nOS >/tmp/nos-grub-efi.log 2>&1; then
  say "UEFI bootloader installed"
else
  say "UEFI install skipped: $(tail -1 /tmp/nos-grub-efi.log 2>/dev/null)"
fi

step "regenerating the initramfs"
chroot /target update-initramfs -u -k all >/tmp/nos-initrd.log 2>&1 || {
  tail -20 /tmp/nos-initrd.log; say "update-initramfs failed"; exit 11; }

step "writing the grub menu"
chroot /target grub-mkconfig -o /boot/grub/grub.cfg >/tmp/nos-grubcfg.log 2>&1 || {
  tail -20 /tmp/nos-grubcfg.log; say "grub-mkconfig failed"; exit 12; }


step "cleaning up"
sync
for d in dev/pts dev proc sys run; do umount "/target/$d" 2>/dev/null || true; done
umount /target/boot/efi 2>/dev/null || true
umount /target 2>/dev/null || true

step "done"
say "nOS installed on $DEV"
