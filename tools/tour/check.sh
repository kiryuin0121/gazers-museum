#!/bin/sh
# 全経路の歩きの検査を、画面の比ごとに並行に流す。使い方: sh tools/tour/check.sh
cd "$(dirname "$0")/../.." || exit 1
status=0
pids=""
for aspect in 0.46 1.33 1.78 2.4; do
  bun tools/tour/check.ts --aspect=$aspect > "${TMPDIR:-/tmp}/tour-$aspect.txt" 2>&1 &
  pids="$pids $!"
done
for pid in $pids; do wait "$pid" || status=1; done
for aspect in 0.46 1.33 1.78 2.4; do echo "== $aspect"; cat "${TMPDIR:-/tmp}/tour-$aspect.txt"; done
exit $status
