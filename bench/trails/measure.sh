#!/usr/bin/env bash
# The measurement of docs/research/TRAILS.md. Stop it and start it again with the same arguments: it goes on where it was.
#   bench/trails/measure.sh <pinned build of agentsurf.mjs> <out dir>
set -euo pipefail
cd "$(dirname "$0")/../.."
build=$1 out=$2
run() { node bench/trails/run.ts "$1" --build "$build" --out "$out" --shards 3 "${@:2}"; }
run teach --rounds 2
run run --arms empty,repair,ahead --repeats 3
# harm: only where a memory was told at all, or the arms cannot differ
told=$(node -e "const r=require('fs').readFileSync('$out/results.jsonl','utf8').trim().split('\\n').map(JSON.parse);console.log([...new Set(r.filter(x=>x.shown).map(x=>x.task))].join(','))")
[ -z "$told" ] || run run --arms stale --repeats 3 --tasks "$told"
for other in repair ahead stale; do echo; echo "## $other against empty"; run report --base empty --other $other; done > "$out/report.md"
echo "done: $out/report.md"
