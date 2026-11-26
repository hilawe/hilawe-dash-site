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
4. Publish:

       ./publish.sh

   It publishes the page as it is in the current commit, never the working copy, and
   refuses if site/ holds anything but that one page. It prints the estimated cost and
   asks before spending anything. Then it publishes with `--prune` and appends the
   result, with the commit, to `published.log`. Commit that file afterward.
   `NETWORK=testnet ./publish.sh` tries the same steps on testnet first.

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
  one when it is written. Files that did not change are reused, so only new or changed
  content is paid for.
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
