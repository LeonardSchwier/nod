#!/bin/bash
set -eu
exec 3<>/dev/tcp/127.0.0.1/7583
cat <&3 &
reader=$!
cat >&3 || true
kill "$reader" 2>/dev/null || true
