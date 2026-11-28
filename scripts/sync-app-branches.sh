#!/usr/bin/env bash
# Condense builds an application from a branch root, not a subfolder.
# This republishes each service folder as its own branch (history preserved):
#   generator/      -> app/generator   (custom input connector)
#   apps/sanitize/  -> app/sanitize    (custom transform)
#   apps/detect/    -> app/detect      (custom transform)
#   apps/incident/  -> app/incident    (custom transform)
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
for pair in generator:generator apps/sanitize:sanitize apps/detect:detect apps/incident:incident apps/safety:safety apps/api:api; do
  dir=${pair%%:*}; name=${pair##*:}
  git subtree split --prefix="$dir" -b "app/$name" >/dev/null
  git push origin "app/$name"
done
