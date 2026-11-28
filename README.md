# hilawe.dash

This is the page published at hilawe.dash on Dash Platform. A browser opens it at
https://hilawe.dash.site/, and the Dash Sites extension opens it as `hilawe.dash`. It
covers my Dash work only. The full professional page and the CV are kept separately.

## Where the page comes from

The page is generated, not written by hand. Its facts come from my private career record
in the general-questions repository (`profile/record/`), and its prose and section list
from `profile/site/dash/content.yaml` there. The builder checks each prose block against
the public record entries it rests on, and it refuses to build a page that would show
anything the record keeps private. `site/index.html` here is the built copy, so an edit
made directly to it is lost at the next export.

## Updating the page

1. Edit the record or `profile/site/dash/content.yaml` in general-questions.
2. Rebuild the page and copy it here:

       ~/Code/general-questions/profile/site/dash/export.sh

3. Read the diff, open `site/index.html` in a browser, and commit.
4. Push to GitHub. The `publish` workflow publishes the page as hilawe.dash, as described
   in the next section. After a publish, the run's summary shows the receipt and what the
   command line reports as spent.

To publish by hand instead, run `./publish.sh`. It publishes the page as it is in the
current commit, never the working copy, and refuses if site/ holds anything but that one
page. It prints the estimated cost and asks before spending anything. Then it publishes
with `--prune` and appends the result, with the commit, to `published.log`. Commit that
file afterward. `NETWORK=testnet ./publish.sh` tries the same steps on testnet first.
Do not run it while the workflow is publishing.

## Publishing from GitHub

`.github/workflows/publish.yml` builds the dash-sites command line at a pinned commit and
takes `site/index.html` from the commit under test, refusing it unless it is the only file
in `site/`, a regular file, under 1,048,576 bytes, with exactly `<!doctype html>` on its
first line and `</html>` on its last. A pull request, or a manual run on a branch other
than main, then gets a preview with no key. Its summary shows whether hilawe.dash already
serves this build and the estimate if every chunk is uploaded.

A push to main, or a manual run on main, compares the build with what hilawe.dash serves.
When the name already serves this build, the workflow reads the page back from Platform
through the same proved read as the record it checks, so both belong to one release,
checks that the bytes match, and writes nothing. Otherwise it checks the key, checks that
the commit is still the head of main, publishes, and then reads the name back until it
serves the new revision and Platform returns exactly the staged page. Because the decision
compares builds, a push that changes only this README can also restore a site that was
taken down or replaced from the builder, once the ownership and key checks pass. Each
decision rests on one proved read, which the dash-sites library accepts only within its
freshness window. A Platform node that lags within that window can make a run write the
same build again, which costs a new site record, or wait for the next run to restore a
takedown. Main can also move while Platform processes a write, and a run can fail after
the site record has changed, for example when the read-back cannot reach Platform. Publish
runs go one at a time and up to 100 can wait their turn, so a re-run of an old commit does
not cancel the run for the newest one. If GitHub cancels a run because that queue is full,
run it again once a place opens.

The key is a wallet login stored as the secret `DASH_SITES_SESSION` in the `dash-mainnet`
environment. The environment's branch rule lets only jobs on main use it, so previews,
pull requests (including those from forks), and workflows on other branches cannot read
the secret. Before signing, `tools/dash-publish.mjs` refuses a login for another network,
contract, or identity, and a key that is not limited to the dash-sites contract, is not
the key the login names, has no budget or end date, ends within the hour, or shows less
budget or balance than the estimate. The command line rounds the budget and balance down
to five decimals, so that check errs toward refusing. The private key is registered with
the runner as a secret, so the log hides it, and it is written only to a new private
directory that is removed after the publish. A key limited to the dash-sites contract can
publish, replace, or take down this identity's sites and delete their stored files. It
cannot register names or move DASH. The workflow never deletes old chunks. "Delete files no
site uses" in the builder, `gc` as below, or a manual publish with `--prune` deletes the
ones no site uses.

Setting it up, once:

1. Create the environment and allow only main to use it. Do this before storing the
   secret, because a workflow that names a missing environment creates it with no limits:

       gh api -X PUT repos/hilawe/hilawe-dash-site/environments/dash-mainnet \
         -F 'deployment_branch_policy[protected_branches]=false' \
         -F 'deployment_branch_policy[custom_branch_policies]=true'
       gh api -X POST repos/hilawe/hilawe-dash-site/environments/dash-mainnet/deployment-branch-policies \
         -f name=main -f type=branch

2. Build the dash-sites command line at the commit the workflow pins (`DASH_SITES_REF`):

       git clone https://github.com/PastaPastaPasta/dash-sites.git ~/Code/dash-sites
       cd ~/Code/dash-sites && git checkout --detach f807eb1dd0e7dc98370a4908baa44bd0332a0c69
       npm ci && npx tsc -b && npm run bundle -w @dash-sites/cli
       export DASH_SITES_CLI=~/Code/dash-sites/packages/cli/bundle/dash-sites.mjs

3. Sign in for the workflow, in a directory of its own so a later sign-in from this
   computer does not replace the workflow's key:

       DASH_SITES_CONFIG_DIR=~/.config/dash-sites-github \
         node "$DASH_SITES_CLI" login --network mainnet --name hilawe

   Scan the code with DashPay and approve it. The request proposes a budget of 0.2 DASH and
   an end date 90 days out, and DashPay lets you change both. The pinned estimate for the
   current page is 0.00448374 DASH if every chunk is uploaded, so 0.1 DASH covers about
   twenty updates at today's size and fees. A later end date means renewing less often.

4. Store the login as the environment secret. The commands first confirm that only main
   may use the environment and that the file holds one login the workflow would accept,
   print nothing from it even with shell tracing on, and delete the file only if the
   secret was stored:

       (
         set +x
         set -e -o pipefail
         repo=hilawe/hilawe-dash-site
         env="repos/$repo/environments/dash-mainnet"
         login=~/.config/dash-sites-github/session.mainnet.json
         gh api "$env" | jq -e '.deployment_branch_policy == {protected_branches: false, custom_branch_policies: true}' >/dev/null
         gh api "$env/deployment-branch-policies" | jq -e '.total_count == 1 and .branch_policies[0].name == "main" and .branch_policies[0].type == "branch"' >/dev/null
         payload=$(jq -ces '
           def usable:
             type == "object" and .v == 1 and .network == "mainnet" and
             .contractId == "GCSi8NkjXyRpLC7FsEnCfx5ntmWZ16bD2t9zc4JiT4X3" and
             .identityId == "2SM7bNMQBgH6ncWoxxxgPTM6Bir3wBsymnTSxrRfk2CY" and
             (.keyId | type == "number" and isfinite and . >= 0 and . == floor) and
             (.expiresAt | type == "number" and isfinite and . > ((now + 3600) * 1000)) and
             (.privateKey | type == "string" and test("\\A[0-9a-f]{64}\\z"));
           if length == 1 and (.[0] | usable) then .[0]
           else error("not one usable mainnet login for hilawe.dash") end
         ' "$login")
         gh secret set DASH_SITES_SESSION --env dash-mainnet -R "$repo" <<<"$payload"
         rm -- "$login"
       )

   Keep `connection.mainnet` in that directory. It identifies this connection to the
   wallet, so a later sign-in from the same directory replaces this key.

5. Run the workflow from the Actions tab (publish, then Run workflow), or push to main.

When the budget runs low or the end date is near, repeat steps 3 and 4. The wallet
disables the key it gave the same connection before, so the old key stops working once
Platform records the wallet's update. A sign-in from the builder in a browser is a
different connection and leaves the workflow's key alone. To stop publishing from GitHub,
remove the connection in DashPay (More, Tools, Connections), which asks the wallet to
disable the key on Platform, and delete the secret with
`gh secret delete DASH_SITES_SESSION --env dash-mainnet -R hilawe/hilawe-dash-site`.
DashPay may list this connection the same way as a sign-in from the builder, so check
which one it is before removing it.

The workflow follows the design of the Dash Sites workflow in Pasta's dashhq repository.

## Setting up the dash-sites tool, once

The tool is https://github.com/PastaPastaPasta/dash-sites. Clone and build it, then sign
in with the DashPay wallet:

    git clone https://github.com/PastaPastaPasta/dash-sites.git ~/Code/dash-sites
    cd ~/Code/dash-sites && npm ci && npm run build
    export DASH_SITES_CLI=~/Code/dash-sites/packages/cli/bundle/dash-sites.mjs
    node "$DASH_SITES_CLI" login --network mainnet

The login gives the tool a key that can only write Dash Sites documents, with the
spending limit and end date set on the wallet's approval screen. The wallet's own keys
stay in the wallet. `node "$DASH_SITES_CLI" whoami --network mainnet` shows the signed-in
identity, its names, and what is left of the allowance, and
`node "$DASH_SITES_CLI" preview site` serves the folder locally the way a gateway would.

## Replacing, removing, and taking down

- Replace the site: publish again under the same name. The new release replaces the old
  one when it is written. Publishing reuses the chunks already stored and pays to write
  the missing chunks and the site record.
- Remove one file: publish the folder again without it. The file leaves the site at once,
  but its stored copy stays on Platform until it is deleted, as below.
- Take the site down: run `node "$DASH_SITES_CLI" unpublish --name hilawe --network mainnet`,
  or use "Take down" in the builder at https://dash.site/new. The name stays mine.
- Delete stored files that no site uses, and get most of their storage fee back: run
  `node "$DASH_SITES_CLI" gc --network mainnet --dry-run` to list what would go and the
  refund, then the same command without `--dry-run`. It deletes nothing until every site
  record is at least 25 hours old, so a browser or gateway still serving the previous
  release keeps its files. The builder's "Delete files no site uses" does the same.

Storage costs about 0.3 DASH per megabyte, paid once, so this page costs well under a
hundredth of a DASH. A delete refunds the storage fee less what Platform has already paid
out to masternodes (about 99.9 percent comes back after a day, 94.9 percent after a year),
and each deleted part also pays a small processing fee, so roughly three quarters of the
original cost comes back.

The first version at hilawe.dash was uploaded through the builder as three files (the
page, its stylesheet, and a YAML content file). The page carries its own styles, so the
other two are not needed, and `publish.sh` refuses to publish anything but the page. The
first publish from here drops them from the site. Run `gc` a day later to delete their
stored copies.
