#!/bin/sh
# Fail if a oneshot unit's ExecStart one-liner is not valid shell.
# systemd wraps it in single quotes, so a quote inside silently breaks the unit.
set -e
here=$(cd "$(dirname "$0")" && pwd)
for f in "$here"/live/includes.chroot/etc/systemd/system/*.service; do
  F="$f" python3 - "$f" <<'PY'
import os, re, sys
s = open(os.environ["F"]).read()
m = re.search(r"ExecStart=/bin/sh -c '(.*)'\s*\n", s, re.S)
body = m.group(1) if m else ""
if "'" in body or "\\" in body:
    sys.exit("quote or backslash inside ExecStart in " + os.environ["F"])
open("/tmp/nos-unit-check.sh", "w").write(body)
PY
  sh -n /tmp/nos-unit-check.sh
done
echo "units ok"
