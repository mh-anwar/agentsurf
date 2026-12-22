#!/bin/sh
# Runs a command with the libraries Playwright's WebKit needs: scripts/with-webkit.sh npm test
# On NixOS they come from nixpkgs (scripts/webkit.nix); elsewhere `npx playwright install-deps webkit` puts them in place.
set -e
[ -e /etc/NIXOS ] || exec "$@"
here=$(cd "$(dirname "$0")" && pwd)
env=${XDG_CACHE_HOME:-$HOME/.cache}/agentsurf-webkit-env
nix-build "$here/webkit.nix" -o "$env" >/dev/null
exec "$env/bin/with-webkit" "$@"
