#!/bin/sh
set -eu
exec unshare --user --map-current-user --keep-caps --net sh -ec 'ip link set lo up; exec node "$@"' sh "$@"
