#!/bin/bash
set -u
exec 3<>/dev/tcp/127.0.0.1/7583 4<&0
cat <&3 &
reader=$!
cat <&4 >&3 &
writer=$!
wait -n "$reader" "$writer"
kill "$reader" "$writer" 2>/dev/null
exit 0
