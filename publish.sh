#!/usr/bin/env bash
# Publish site/index.html, as it is in the current commit, as hilawe.dash.
#
# The commit is fixed before anything is quoted or spent, and the page is taken
# from that commit into a temporary folder, so what is quoted, what is published,
# and what published.log records are the same bytes. The estimate uses the same
# options as the publish. Nothing is spent without a yes at the prompt.
#
# Needs the dash-sites command-line tool, signed in with
#   dash-sites login --network mainnet
# Set DASH_SITES_CLI to the built bundle (.../packages/cli/bundle/dash-sites.mjs)
# if dash-sites is not on your PATH. NETWORK=testnet publishes to testnet instead.
set -euo pipefail
cd "$(dirname "$0")"
NAME="hilawe"
NETWORK="${NETWORK:-mainnet}"
PAGE="site/index.html"

fail() { echo "publish: $*" >&2; exit 1; }

if [ -n "${DASH_SITES_CLI:-}" ]; then
  CLI=(node "$DASH_SITES_CLI")
elif command -v dash-sites >/dev/null 2>&1; then
  CLI=(dash-sites)
else
  fail "dash-sites not found. Build it (see README) and set DASH_SITES_CLI."
fi

top="$(git rev-parse --show-toplevel 2>/dev/null)" || fail "not inside a git working tree"
[ "$top" = "$(pwd -P)" ] || fail "publish.sh must sit at the top of its repository"
commit="$(git rev-parse --verify --quiet HEAD)" || fail "there is no commit to publish"
# Each probe's own exit status is checked, since an empty answer from a failed
# command would otherwise read as a clean tree.
status="$(git status --porcelain -- site)" || fail "git status failed"
[ -z "$status" ] || fail "site/ has uncommitted changes. Commit them first."
listed="$(git ls-tree -r --name-only "$commit" -- site)" || fail "git ls-tree failed"
[ "$listed" = "$PAGE" ] || fail "the commit's site/ must hold exactly $PAGE, and it holds: ${listed:-nothing}"
entry="$(git ls-tree "$commit" -- "$PAGE")" || fail "git ls-tree failed"
mode="${entry%% *}"
[ "$mode" = 100644 ] || [ "$mode" = 100755 ] || fail "$PAGE is not a regular file in the commit"

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/site"
git show "$commit:$PAGE" > "$stage/site/index.html"
[ -s "$stage/site/index.html" ] || fail "$PAGE is empty in the commit"

OPTIONS=(--name "$NAME" --network "$NETWORK" --prune)
"${CLI[@]}" publish "$stage/site" "${OPTIONS[@]}" --dry-run
read -r -p "Publish $PAGE from commit ${commit:0:7} as $NAME.dash on $NETWORK? [y/N] " answer
case "$answer" in
  y|Y) ;;
  *) echo "Nothing published."; exit 0 ;;
esac
out="$("${CLI[@]}" publish "$stage/site" "${OPTIONS[@]}")"
echo "$out"
printf '%s %s %s\n%s\n\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$NETWORK" "$commit" "$out" >> published.log
echo "Recorded in published.log. Commit it to keep the history."
