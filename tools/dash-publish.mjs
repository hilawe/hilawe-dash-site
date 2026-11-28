#!/usr/bin/env node
// Plans and publishes site/ as a Dash Platform name, for .github/workflows/publish.yml.
//
//   node tools/dash-publish.mjs plan --site <dir> --name <label> --network <net> --identity <id>
//       Builds the folder with the dash-sites checkout in DASH_SITES_DIR, checks the build matches the
//       command line's dry run, and compares it with what the name serves now. When the name already
//       serves this build, it also reads the page back from Platform, through the same proved read as
//       the record it checks, and fails unless the bytes match.
//       Needs no key.
//   node tools/dash-publish.mjs publish --site <dir> --name <label> --network <net> --identity <id>
//       Requires the GitHub Actions environment variables. Plans again, and when the page differs from the live one, publishes
//       it with the wallet login in DASH_SITES_SESSION. Before signing it checks that the login holds a
//       key limited to the dash-sites contract, with a budget and an end date, that may pay for this
//       publish, and that this commit is still the head of main. Afterward it reads the name back and
//       fails unless the name serves the new revision and Platform returns exactly the staged page.
//
// The login is the session file that "dash-sites login" saves. Its private key is registered as a
// secret with the runner, it is written only to a new private directory for the command line to read,
// and that directory is removed afterward. No refusal message quotes a value read from the login.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CREDITS_PER_DASH = 100_000_000_000n;
// The dash-sites data contract on each network, pinned here so a dash-sites update cannot move it.
export const CONTRACTS = {
  mainnet: 'GCSi8NkjXyRpLC7FsEnCfx5ntmWZ16bD2t9zc4JiT4X3',
  testnet: 'CjzpdgCPJdLgVZdUu8SNacWVnrhDv34LstjPdBeJ4dT',
};
// A key must stay valid this long after the check, so it cannot expire partway through a publish.
export const EXPIRY_MARGIN_MS = 60 * 60 * 1000;
// Reading the name back after a publish: attempts, and the wait between them (shortened by the tests).
const READ_BACK_ATTEMPTS = 5;
const READ_BACK_WAIT_MS = Number(process.env.DASH_PUBLISH_RETRY_MS ?? 15_000);
const KEY_PATTERN = /^[0-9a-f]{64}$/;

/** Parses an amount of DASH as the command line prints it ("0.00448 DASH") into credits, exactly. */
export function toCredits(text) {
  const match = typeof text === 'string' ? /^(\d+)(?:\.(\d{1,11}))? DASH$/.exec(text) : null;
  if (!match) throw new Error(`not an amount of DASH: ${JSON.stringify(text)}`);
  return BigInt(match[1]) * CREDITS_PER_DASH + BigInt((match[2] ?? '').padEnd(11, '0'));
}

export function fromCredits(credits) {
  const whole = credits / CREDITS_PER_DASH;
  const part = (credits % CREDITS_PER_DASH).toString().padStart(11, '0').replace(/0+$/, '');
  return `${whole}.${part.padEnd(5, '0')} DASH`;
}

/** Reads the wallet login. Returns the session and the reasons to refuse it, none of which quotes the login. */
export function readSession(text, { network, identity, now = Date.now() }) {
  let session;
  try {
    session = JSON.parse(text);
  } catch {
    return { problems: ['the login is not JSON; store the whole session file that "dash-sites login" saved'] };
  }
  if (session === null || typeof session !== 'object' || Array.isArray(session)) {
    return { problems: ['the login is not a JSON object'] };
  }
  const problems = [];
  if (session.v !== 1) problems.push('the login is not a version 1 session file');
  if (session.network !== network) problems.push(`the login is not for ${network}`);
  if (session.contractId !== CONTRACTS[network]) problems.push(`the login is not for the dash-sites contract ${CONTRACTS[network]}`);
  if (session.identityId !== identity) problems.push(`the login does not belong to ${identity}`);
  if (!Number.isInteger(session.keyId) || session.keyId < 0) problems.push('the login has no key id');
  if (typeof session.privateKey !== 'string' || !KEY_PATTERN.test(session.privateKey)) problems.push('the login has no private key in the expected form');
  if (typeof session.expiresAt !== 'number' || !Number.isFinite(session.expiresAt)) problems.push('the login has no end date');
  else if (!(session.expiresAt > now + EXPIRY_MARGIN_MS)) problems.push('the login ends within the next hour, or has ended');
  return { session, problems };
}

/** An amount exactly as the command line prints it: a string with five decimals, rounded down. */
const isAmount = (value) => typeof value === 'string' && /^\d+\.\d{5} DASH$/.test(value);

/** Reasons to refuse publishing with the key that "dash-sites whoami" describes; empty when it may. */
export function keyProblems(whoami, { network, identity, name, keyId, estimate, now = Date.now() }) {
  const problems = [];
  if (whoami.network !== network) problems.push(`the key is for ${whoami.network}, not ${network}`);
  if (whoami.source !== 'wallet-session') problems.push(`the key came from ${whoami.source}, not the stored wallet login`);
  if (whoami.identityId !== identity) problems.push(`the key belongs to ${whoami.identityId}, not ${identity}`);
  if (whoami.keyId !== keyId) problems.push('the key in use is not the key the login names');
  if (!Array.isArray(whoami.names) || !whoami.names.includes(`${name}.dash`)) problems.push(`the identity does not own ${name}.dash`);
  // The command line refuses a key limited to any other contract, so a limited key here is limited to dash-sites.
  if (whoami.bound !== true) problems.push('the key is not limited to the dash-sites contract; store a wallet login, never an unlimited key');
  if (!isAmount(whoami.totalBudget)) problems.push('the key reports no budget in the expected form');
  else if (toCredits(whoami.totalBudget) < estimate) problems.push(`the key's whole budget of ${whoami.totalBudget} is below what this publish may cost`);
  if (whoami.expiresAt === undefined) problems.push('the key has no end date');
  else if (!(Date.parse(whoami.expiresAt) > now + EXPIRY_MARGIN_MS)) problems.push(`the key ends at ${whoami.expiresAt}, within the next hour or earlier`);
  // The command line rounds the budget and balance down to 5 decimals, so these checks err toward refusing.
  if (!isAmount(whoami.remainingBudget)) problems.push('the key reports no remaining budget in the expected form');
  else if (toCredits(whoami.remainingBudget) < estimate) problems.push(`the key has ${whoami.remainingBudget} left and this publish may cost ${fromCredits(estimate)}; approve a new login with a larger budget`);
  if (!isAmount(whoami.balance)) problems.push('the identity reports no balance in the expected form');
  else if (toCredits(whoami.balance) < estimate) problems.push(`the identity holds ${whoami.balance} and this publish may cost ${fromCredits(estimate)}; top it up`);
  return problems;
}

/** Compares the build with what the name serves. Throws when the name is not one this workflow may publish. */
export function comparePlan({ name, network, identity, built, dryRun, live }) {
  if (built.content !== dryRun.content) {
    throw new Error(`this build gives ${built.content} but the command line's dry run gives ${dryRun.content}`);
  }
  if (live.status !== 'ok' && live.status !== 'no-site') throw new Error(`${name}.dash resolves with status ${live.status}`);
  if (live.ownerId !== identity) throw new Error(`${name}.dash is owned by ${live.ownerId}, not ${identity}`);
  if (typeof built.content !== 'string' || !built.content) throw new Error('the build gave no content identifier');
  if (live.status === 'ok' && (typeof live.site?.content !== 'string' || !live.site.content || !Number.isSafeInteger(live.site.revision) || live.site.revision < 1)) {
    throw new Error(`${name}.dash resolved with an incomplete site record`);
  }
  const liveContent = live.status === 'ok' ? live.site.content : undefined;
  return {
    name,
    network,
    identity,
    content: built.content,
    estimate: built.estimate.toString(),
    bytes: built.bytes,
    storedBytes: built.storedBytes,
    chunks: built.chunks,
    live: { status: live.status, revision: live.site?.revision ?? null, content: liveContent ?? null },
    upToDate: liveContent === built.content,
  };
}

/**
 * The environment for the command line. It never sees the login variable, which it does not read, nor a
 * key variable, which would make it sign with that key instead of the checked login.
 */
export function childEnv(env) {
  const out = { ...env, NODE_NO_WARNINGS: '1' };
  delete out.DASH_SITES_SESSION;
  delete out.DASH_SITES_KEY;
  return out;
}

/** Runs the dash-sites command line (ds.cli) and parses its JSON answer. */
export function cli(ds, argv, env = process.env) {
  const run = spawnSync(process.execPath, [ds.cli, ...argv], { encoding: 'utf8', env: childEnv(env), stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`dash-sites ${argv[0]} failed with exit ${run.status ?? run.signal}`);
  try {
    return JSON.parse(run.stdout);
  } catch {
    throw new Error(`dash-sites ${argv[0]} did not answer with JSON`);
  }
}

/**
 * Reads the name once, and the page through that same answer, then compares both with what is expected.
 * The record checked and the bytes compared come from one proved read, so they belong to one release.
 * Returns undefined when the name serves the expected revision and build and Platform returns exactly
 * the staged page, and otherwise a short description of what it found.
 */
export async function checkRelease(ds, { name, network, identity, site }, expected) {
  const core = await import(pathToFileURL(ds.core).href);
  const { EvoReader } = await import(pathToFileURL(ds.evo).href);
  const reader = await EvoReader.connect(core.readerConfig(network));
  const live = await core.resolveName(reader, name, { preload: true });
  if (live.status !== 'ok' || live.ownerId !== identity) return `status ${live.status}, owner ${live.ownerId}`;
  if (live.site?.revision !== expected.revision) return `revision ${live.site?.revision}`;
  if (live.site?.content !== expected.content || live.content?.scheme !== 'dash-manifest') return `content ${live.site?.content}`;
  const source = core.siteChunks(reader, live);
  const manifest = await core.loadManifest(live.content, source);
  const { bytes } = await core.readFile(manifest, '/index.html', source);
  if (!Buffer.from(bytes).equals(readFileSync(join(site, 'index.html')))) return 'a page that differs from the staged one';
  return undefined;
}

function dashSites() {
  const dir = process.env.DASH_SITES_DIR;
  if (!dir) throw new Error('set DASH_SITES_DIR to a built dash-sites checkout');
  const root = resolve(dir);
  const paths = {
    cli: join(root, 'packages/cli/bundle/dash-sites.mjs'),
    core: join(root, 'packages/core/dist/index.js'),
    evo: join(root, 'packages/core/dist/evo.js'),
    files: join(root, 'packages/cli/dist/files.js'),
  };
  for (const path of Object.values(paths)) if (!existsSync(path)) throw new Error(`${path} is missing; build the checkout first`);
  return paths;
}

function args(argv, spec) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.startsWith('--') ? argv[i].slice(2) : undefined;
    if (!key || !spec.includes(key)) throw new Error(`unknown argument ${argv[i]}`);
    if (argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value`);
    out[key] = argv[i + 1];
  }
  for (const key of spec) if (out[key] === undefined) throw new Error(`--${key} is required`);
  if (!CONTRACTS[out.network]) throw new Error(`--network must be ${Object.keys(CONTRACTS).join(' or ')}`);
  return out;
}

function summary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  else console.error(markdown);
}

function output(key, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

function annotate(level, message) {
  console.log(process.env.GITHUB_ACTIONS === 'true' ? `::${level}::${message}` : `${level}: ${message}`);
}

const table = (rows) => ['| | |', '|---|---|', ...rows.map(([k, v]) => `| ${k} | ${v} |`)].join('\n');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function makePlan(ds, opts) {
  const dryRun = cli(ds, ['publish', opts.site, '--name', opts.name, '--network', opts.network, '--dry-run']);
  const live = cli(ds, ['resolve', opts.name, '--network', opts.network]);
  const core = await import(pathToFileURL(ds.core).href);
  const files = await import(pathToFileURL(ds.files).href);
  if (core.networkConfig(opts.network).contractId !== CONTRACTS[opts.network]) {
    throw new Error(`the dash-sites checkout uses contract ${core.networkConfig(opts.network).contractId} on ${opts.network}, not ${CONTRACTS[opts.network]}`);
  }
  // The same options the command line uses for a plain publish (no --spa, --brotli or --external).
  const bundle = core.buildSite(await files.readSiteDirectory(opts.site), { spa: false });
  const result = comparePlan({
    name: opts.name,
    network: opts.network,
    identity: opts.identity,
    built: { content: bundle.contentUri, estimate: core.estimateCredits(bundle), bytes: bundle.stats.bytes, storedBytes: bundle.stats.storedBytes, chunks: bundle.stats.chunks },
    dryRun,
    live,
  });
  if (result.upToDate) {
    // The page must read back exactly from the record that made this decision. A read that fails is tried again.
    let found;
    for (let attempt = 1; attempt <= READ_BACK_ATTEMPTS; attempt++) {
      try {
        found = await checkRelease(ds, opts, { revision: result.live.revision, content: result.content });
        if (found === undefined) break;
      } catch (error) {
        found = error?.message ?? String(error);
      }
      if (attempt < READ_BACK_ATTEMPTS) await sleep(READ_BACK_WAIT_MS);
    }
    if (found !== undefined) throw new Error(`${opts.name}.dash names this build, but reading it back gave ${found}`);
  }
  summary(`### ${result.name}.dash on ${result.network}\n\n${table([
    ['Owner', `\`${result.identity}\``],
    ['Page', `${result.bytes.toLocaleString('en-US')} bytes, ${result.storedBytes.toLocaleString('en-US')} stored in ${result.chunks} chunks`],
    ['Built', `\`${result.content}\``],
    ['Live', result.live.content ? `revision ${result.live.revision}, \`${result.live.content}\`` : result.live.status],
    ['Estimate if every chunk is uploaded', fromCredits(BigInt(result.estimate))],
    ['Up to date', result.upToDate ? 'yes, and Platform returns the same page, so nothing is published' : 'no'],
  ])}\n`);
  return result;
}

async function plan(argv) {
  const opts = args(argv, ['site', 'name', 'network', 'identity']);
  const result = await makePlan(dashSites(), opts);
  output('up_to_date', result.upToDate);
}

/** The commit main points at now, read from the repository this run belongs to. */
function headOfMain() {
  const url = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}`;
  const run = spawnSync('git', ['ls-remote', '--exit-code', url, 'refs/heads/main'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const sha = run.status === 0 ? run.stdout.split('\t')[0].trim() : '';
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('could not read the head of main');
  return sha;
}

async function publish(argv) {
  const opts = args(argv, ['site', 'name', 'network', 'identity']);
  if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('publish runs only in GitHub Actions; publish.sh publishes by hand');
  for (const variable of ['GITHUB_SHA', 'GITHUB_REPOSITORY', 'GITHUB_SERVER_URL', 'DASH_SITES_CONFIG_DIR']) {
    if (!process.env[variable]) throw new Error(`${variable} is not set`);
  }
  // Taken out of the environment at once, so no module, git, or command line started from here inherits it.
  const sessionText = (process.env.DASH_SITES_SESSION ?? '').trim();
  delete process.env.DASH_SITES_SESSION;
  delete process.env.DASH_SITES_KEY;
  try {
    // Register the private key as a secret first, so the runner hides it in anything printed later.
    const key = JSON.parse(sessionText)?.privateKey;
    if (typeof key === 'string' && KEY_PATTERN.test(key)) console.log(`::add-mask::${key}`);
  } catch {
    // An unreadable login is refused below, without quoting it.
  }
  const ds = dashSites();

  const planned = await makePlan(ds, opts);
  if (planned.upToDate) {
    annotate('notice', `${planned.name}.dash already serves this page; nothing published`);
    return;
  }

  if (!sessionText) throw new Error('DASH_SITES_SESSION is empty, so the changed page cannot be published');
  const { session, problems } = readSession(sessionText, { network: opts.network, identity: opts.identity });
  if (problems.length) throw new Error(`refused the stored login: ${problems.join('; ')}`);

  // A new directory only: one that already exists is refused here, before this run owns anything to remove.
  const configDir = process.env.DASH_SITES_CONFIG_DIR;
  mkdirSync(configDir, { mode: 0o700 });
  let published;
  try {
    writeFileSync(join(configDir, `session.${opts.network}.json`), `${JSON.stringify(session)}\n`, { mode: 0o600, flag: 'wx' });
    const whoami = cli(ds, ['whoami', '--network', opts.network]);
    const estimate = BigInt(planned.estimate);
    const refusals = keyProblems(whoami, { network: opts.network, identity: opts.identity, name: opts.name, keyId: session.keyId, estimate });
    summary(`### Key check\n\n${table([
      ['Key', `${whoami.keyId} of \`${whoami.identityId}\``],
      ['Limited to dash-sites', whoami.bound === true ? 'yes' : 'no'],
      ['Budget', `${whoami.remainingBudget ?? 'none reported'} left of ${whoami.totalBudget ?? 'no budget'}`],
      ['Ends', whoami.expiresAt ?? 'never'],
      ['Identity balance', whoami.balance ?? 'not reported'],
      ['Estimate if every chunk is uploaded', fromCredits(estimate)],
    ])}\n`);
    if (refusals.length) throw new Error(`refused to publish: ${refusals.join('; ')}`);

    // Checked last before signing, so a newer commit that landed during the checks still wins.
    const head = headOfMain();
    if (head !== process.env.GITHUB_SHA) {
      annotate('notice', `main is now at ${head}, so this run for ${process.env.GITHUB_SHA} publishes nothing`);
      summary(`Nothing published: main moved to \`${head}\` during this run.`);
      return;
    }

    const result = cli(ds, ['publish', opts.site, '--name', opts.name, '--network', opts.network]);
    summary(`### Publish receipt for ${opts.name}.dash\n\n${table([
      ['Revision', result.revision],
      ['Content', `\`${result.content}\``],
      ['Chunks uploaded', result.uploaded],
      ['Chunks reused', result.reused],
      ['Spent, as the command line reports it', result.spent],
    ])}\n`);
    // A receipt that fails these checks is reported, never answered with a second publish.
    if (result.content !== planned.content) throw new Error(`published ${result.content}, but the plan built ${planned.content}`);
    if (!Number.isSafeInteger(result.revision) || result.revision <= (planned.live.revision ?? 0)) throw new Error('the publish receipt shows no new revision');
    if (result.name !== `${opts.name}.dash`) throw new Error(`the publish receipt names ${result.name}, not ${opts.name}.dash`);
    const count = (value) => Number.isSafeInteger(value) && value >= 0;
    if (!count(result.uploaded) || !count(result.reused) || result.uploaded + result.reused !== planned.chunks) throw new Error('the publish receipt does not account for every chunk');
    if (typeof result.spent !== 'string' || !/^-?\d+\.\d{5} DASH$/.test(result.spent)) throw new Error('the publish receipt reports no amount spent');
    published = result;
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
  if (!published) return;

  // Read the name back, a few times if Platform has not caught up, until it serves this revision and page.
  let last = 'nothing read';
  for (let attempt = 1; attempt <= READ_BACK_ATTEMPTS; attempt++) {
    try {
      const found = await checkRelease(ds, opts, { revision: published.revision, content: planned.content });
      if (found === undefined) {
        annotate('notice', `${opts.name}.dash serves revision ${published.revision}, and Platform returns exactly the staged page`);
        return;
      }
      last = found;
    } catch (error) {
      last = error?.message ?? String(error);
    }
    if (attempt < READ_BACK_ATTEMPTS) await sleep(READ_BACK_WAIT_MS);
  }
  throw new Error(`published revision ${published.revision}, but reading ${opts.name}.dash back gave ${last}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, ...rest] = process.argv.slice(2);
  const run = { plan, publish }[command];
  if (!run) {
    console.error('usage: dash-publish.mjs plan|publish --site <dir> --name <label> --network <net> --identity <id>');
    process.exit(2);
  }
  run(rest).then(
    () => process.exit(0),
    (error) => {
      annotate('error', error?.message ?? String(error));
      process.exit(1);
    },
  );
}
