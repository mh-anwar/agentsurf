#!/usr/bin/env bash
set -eu
dir="$HOME/.cache/agentsurf-bench/wpt"
rev=b9f139053e1c7d62c34eebadc7e465ff931937cf
git init -q "$dir"
cd "$dir"
git config remote.origin.url https://github.com/web-platform-tests/wpt.git
git config remote.origin.promisor true
git config remote.origin.partialclonefilter blob:none
git sparse-checkout init --cone
git sparse-checkout set resources common css/support html/resources \
  html/interaction/focus/the-autofocus-attribute/resources trusted-types/support \
  html/browsers/browsing-the-web/remote-context-helper/resources \
  dom/nodes dom/events dom/collections dom/traversal dom/ranges dom/lists dom/abort \
  html/dom html/semantics/forms html/semantics/scripting-1 html/semantics/interactive-elements \
  html/semantics/resources html/syntax/parsing html/webappapis/dynamic-markup-insertion \
  html/browsers/history custom-elements shadow-dom css/selectors css/css-cascade domparsing \
  url encoding streams xhr/formdata FileAPI webstorage
git fetch --depth=1 --filter=blob:none origin "$rev"
git checkout --detach "$rev"
