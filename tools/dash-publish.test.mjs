import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CONTRACTS, EXPIRY_MARGIN_MS, cli, comparePlan, fromCredits, keyProblems, readSession, toCredits } from './dash-publish.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'dash-publish.mjs');
const NOW = Date.parse('2026-11-28T00:00:00Z');
const IDENTITY = '2SM7bNMQBgH6ncWoxxxgPTM6Bir3wBsymnTSxrRfk2CY';
const KEY = 'ab'.repeat(32);
const OTHER_KEY = 'cd'.repeat(32);

const session = (changes = {}) => ({
  v: 1,
  network: 'mainnet',
  contractId: CONTRACTS.mainnet,
  identityId: IDENTITY,
  keyId: 7,
  privateKey: KEY,
  expiresAt: NOW + 365 * 24 * 3600 * 1000,
  ...changes,
});

const whoami = (changes = {}) => ({
  network: 'mainnet',
  source: 'wallet-session',
  identityId: IDENTITY,
  names: ['hilawe.dash'],
  balance: '0.20000 DASH',
  keyId: 7,
  bound: true,
  totalBudget: '0.10000 DASH',
  remainingBudget: '0.09000 DASH',
  expiresAt: '2027-11-28T00:00:00.000Z',
  ...changes,
});

const PAGE_COST = 448_374_000n;
const ctx = { network: 'mainnet', identity: IDENTITY, name: 'hilawe', keyId: 7, estimate: PAGE_COST, now: NOW };
const sessionCtx = { network: 'mainnet', identity: IDENTITY, now: NOW };

test('amounts parse exactly and print back', () => {
  assert.equal(toCredits('0.00448 DASH'), 448_000_000n);
  assert.equal(toCredits('1 DASH'), 100_000_000_000n);
  assert.equal(toCredits('0.00000000001 DASH'), 1n);
  assert.equal(fromCredits(PAGE_COST), '0.00448374 DASH');
  assert.equal(fromCredits(1n), '0.00000000001 DASH');
  assert.equal(fromCredits(100_000_000_000n), '1.00000 DASH');
  for (const bad of ['0.001', '-0.10000 DASH', '0.000000000001 DASH', 'DASH', '', ' 1 DASH', undefined, ['1 DASH'], 1]) {
    assert.throws(() => toCredits(bad), /not an amount of DASH/, String(bad));
  }
});

test('a complete login is accepted', () => {
  assert.deepEqual(readSession(JSON.stringify(session()), sessionCtx).problems, []);
});

test('each wrong field of the login is refused with its own reason', () => {
  const cases = [
    [{ v: 2 }, /version 1/],
    [{ network: 'testnet' }, /not for mainnet/],
    [{ contractId: CONTRACTS.testnet }, /not for the dash-sites contract/],
    [{ identityId: 'someone-else' }, /does not belong to/],
    [{ keyId: -1 }, /no key id/],
    [{ keyId: 1.5 }, /no key id/],
    [{ privateKey: KEY.toUpperCase() }, /expected form/],
    [{ privateKey: KEY.slice(2) }, /expected form/],
    [{ expiresAt: 'soon' }, /no end date/],
    [{ expiresAt: NOW + EXPIRY_MARGIN_MS }, /within the next hour/],
    [{ expiresAt: NOW - 1 }, /within the next hour/],
  ];
  for (const [change, reason] of cases) {
    const { problems } = readSession(JSON.stringify(session(change)), sessionCtx);
    assert.equal(problems.length, 1, JSON.stringify(change));
    assert.match(problems[0], reason);
  }
});

test('a login that is not a JSON object is refused', () => {
  assert.match(readSession('not json', sessionCtx).problems[0], /not JSON/);
  assert.match(readSession('[1]', sessionCtx).problems[0], /not a JSON object/);
  assert.match(readSession('null', sessionCtx).problems[0], /not a JSON object/);
});

test('no refusal reason quotes a value from the login, even a key stored in the wrong field', () => {
  for (const field of ['network', 'contractId', 'identityId', 'v', 'keyId', 'expiresAt', 'privateKey']) {
    const value = field === 'privateKey' ? `${OTHER_KEY.slice(1)}Z` : OTHER_KEY;
    const { problems } = readSession(JSON.stringify(session({ [field]: value })), sessionCtx);
    assert.equal(problems.length, 1, field);
    assert.ok(!problems[0].includes(OTHER_KEY.slice(4, 40)), `${field}: ${problems[0]}`);
  }
});

test('a limited key with enough budget and balance may publish', () => {
  assert.deepEqual(keyProblems(whoami(), ctx), []);
  assert.deepEqual(keyProblems(whoami({ remainingBudget: '0.00449 DASH', balance: '0.00449 DASH' }), ctx), []);
  // Exactly the estimate is enough.
  assert.deepEqual(keyProblems(whoami({ remainingBudget: '0.00448 DASH', balance: '0.00448 DASH' }), { ...ctx, estimate: 448_000_000n }), []);
});

test('budget and balance shown rounded down to the estimate are refused, since they may be short', () => {
  assert.match(keyProblems(whoami({ remainingBudget: '0.00448 DASH' }), ctx)[0], /0\.00448 DASH left/);
  assert.match(keyProblems(whoami({ balance: '0.00448 DASH' }), ctx)[0], /holds 0\.00448 DASH/);
});

test('each unsafe or short key is refused with its own reason', () => {
  const cases = [
    [{ network: 'testnet' }, /for testnet, not mainnet/],
    [{ source: 'env' }, /not the stored wallet login/],
    [{ identityId: 'someone-else' }, /belongs to someone-else/],
    [{ keyId: 8 }, /not the key the login names/],
    [{ names: ['other.dash'] }, /does not own hilawe\.dash/],
    [{ names: undefined }, /does not own hilawe\.dash/],
    [{ bound: false }, /not limited to the dash-sites contract/],
    [{ bound: undefined }, /not limited to the dash-sites contract/],
    [{ totalBudget: undefined }, /no budget in the expected form/],
    [{ totalBudget: null }, /no budget in the expected form/],
    [{ totalBudget: '0.1 DASH' }, /no budget in the expected form/],
    [{ totalBudget: '0.00447 DASH', remainingBudget: '0.00447 DASH' }, /whole budget of 0\.00447 DASH/],
    [{ expiresAt: undefined }, /no end date/],
    [{ expiresAt: new Date(NOW + 30 * 60 * 1000).toISOString() }, /within the next hour/],
    [{ remainingBudget: undefined }, /no remaining budget/],
    [{ remainingBudget: ['1.00000 DASH'] }, /no remaining budget in the expected form/],
    [{ remainingBudget: '1 DASH' }, /no remaining budget in the expected form/],
    [{ balance: ['1.00000 DASH'] }, /no balance in the expected form/],
    [{ remainingBudget: '0.00447 DASH' }, /0\.00447 DASH left/],
    [{ balance: undefined }, /no balance/],
    [{ balance: '0.00447 DASH' }, /holds 0\.00447 DASH/],
  ];
  for (const [change, reason] of cases) {
    const problems = keyProblems(whoami(change), ctx);
    assert.equal(problems.length, change.totalBudget === '0.00447 DASH' ? 2 : 1, JSON.stringify(change));
    assert.match(problems[0], reason);
  }
});

const built = { content: 'dash-manifest:v1:new', estimate: PAGE_COST, bytes: 24345, storedBytes: 8140, chunks: 2 };
const live = (changes = {}) => ({ status: 'ok', ownerId: IDENTITY, site: { revision: 3, content: 'dash-manifest:v1:old' }, ...changes });
const planInput = (changes = {}) => ({ name: 'hilawe', network: 'mainnet', identity: IDENTITY, built, dryRun: { content: built.content }, live: live(), ...changes });

test('a changed page is planned for publishing, an unchanged one is not', () => {
  const changed = comparePlan(planInput());
  assert.equal(changed.upToDate, false);
  assert.equal(changed.estimate, '448374000');
  assert.deepEqual(changed.live, { status: 'ok', revision: 3, content: 'dash-manifest:v1:old' });
  assert.equal(comparePlan(planInput({ live: live({ site: { revision: 3, content: built.content } }) })).upToDate, true);
});

test('a taken-down site is planned for publishing', () => {
  const result = comparePlan(planInput({ live: { status: 'no-site', ownerId: IDENTITY } }));
  assert.equal(result.upToDate, false);
  assert.deepEqual(result.live, { status: 'no-site', revision: null, content: null });
});

test('the plan refuses a build that differs from the dry run, a name owned by another identity, and other statuses', () => {
  assert.throws(() => comparePlan(planInput({ dryRun: { content: 'dash-manifest:v1:other' } })), /dry run gives/);
  assert.throws(() => comparePlan(planInput({ live: live({ ownerId: 'someone-else' }) })), /owned by someone-else/);
  // The resolver reports no owner for an unregistered or invalid name.
  assert.throws(() => comparePlan(planInput({ live: { status: 'unregistered' } })), /resolves with status unregistered/);
  assert.throws(() => comparePlan(planInput({ live: { status: 'invalid' } })), /resolves with status invalid/);
  assert.throws(() => comparePlan(planInput({ live: live({ status: 'unsupported' }) })), /resolves with status unsupported/);
});

test('an incomplete record or build is refused rather than read as changed or unchanged', () => {
  for (const site of [undefined, { revision: 3 }, { revision: 3, content: '' }, { content: built.content }, { revision: 0, content: built.content }, { revision: '3', content: built.content }]) {
    assert.throws(() => comparePlan(planInput({ live: live({ site }) })), /incomplete site record/, JSON.stringify(site));
  }
  assert.throws(() => comparePlan(planInput({ built: { ...built, content: '' }, dryRun: { content: '' } })), /no content identifier/);
});

test('the command line process receives neither the login nor a key variable', () => {
  const probe = `console.log(JSON.stringify([
    Object.hasOwn(process.env, 'DASH_SITES_SESSION'),
    Object.hasOwn(process.env, 'DASH_SITES_KEY'),
    process.env.DASH_SITES_CONFIG_DIR,
  ]))`;
  const env = { PATH: process.env.PATH, DASH_SITES_SESSION: 'test-session', DASH_SITES_KEY: 'test-key', DASH_SITES_CONFIG_DIR: '/tmp/test-login' };
  assert.deepEqual(cli({ cli: '--eval' }, [probe], env), [false, false, '/tmp/test-login']);
});

// The publish step end to end, against a fake dash-sites checkout and a local repository standing in for GitHub.
// In the fake, the page bytes depend on the record revision the read was made through, so a check that
// takes its bytes from a different read than its record shows up as a wrong answer.

const FAKE_STATE_JS = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const s = () => JSON.parse(readFileSync(process.env.FAKE_SCENARIO, 'utf8'));
const published = () => existsSync(process.env.FAKE_STATE);
export function log(cmd) {
  const dir = process.env.DASH_SITES_CONFIG_DIR;
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({
    cmd,
    sessionFile: Boolean(dir) && existsSync(join(dir, 'session.mainnet.json')),
    sessionEnv: 'DASH_SITES_SESSION' in process.env,
    keyEnv: 'DASH_SITES_KEY' in process.env,
  }) + '\\n');
}
function counter(name) {
  const file = process.env.FAKE_STATE + '.' + name;
  const n = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
  writeFileSync(file, String(n + 1));
  return n;
}
export function nextRecord() {
  const x = s();
  const n = counter('resolves');
  return x.resolveSequence ? x.resolveSequence[Math.min(n, x.resolveSequence.length - 1)] : published() ? x.liveAfter : x.liveBefore;
}
export function pageFor(revision) {
  const x = s();
  if (counter('pages') < (x.pageFailures ?? 0)) throw new Error('page read failed');
  if (x.pages[revision] === undefined) throw new Error('no page stored for revision ' + revision);
  return x.pages[revision];
}
export function markPublished() { writeFileSync(process.env.FAKE_STATE, '1'); }
`;
const FAKE_CLI = `
import { deepStrictEqual } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { log, markPublished, nextRecord, s } from '../../core/dist/state.js';
const argv = process.argv.slice(2);
const dry = argv.includes('--dry-run');
log(dry ? 'dry-run' : argv[0]);
// The key commands must find exactly the stored login in the login directory.
if (argv[0] === 'whoami' || (argv[0] === 'publish' && !dry)) {
  deepStrictEqual(JSON.parse(readFileSync(join(process.env.DASH_SITES_CONFIG_DIR, 'session.mainnet.json'), 'utf8')), JSON.parse(s().expectedLogin));
}
const out = (value) => process.stdout.write(JSON.stringify(value));
if (argv[0] === 'publish' && dry) out({ content: s().dryRunContent ?? s().content, stats: {} });
else if (argv[0] === 'resolve') out(nextRecord());
else if (argv[0] === 'whoami') out(s().whoami);
else if (argv[0] === 'publish') { markPublished(); out(s().publishResult); }
else process.exit(3);
`;
const FAKE_CORE = `
import { appendFileSync } from 'node:fs';
import { log, nextRecord, pageFor, s } from './state.js';
appendFileSync(process.env.FAKE_STATE + '.core', JSON.stringify({ sessionEnv: 'DASH_SITES_SESSION' in process.env, keyEnv: 'DASH_SITES_KEY' in process.env }) + '\\n');
export const networkConfig = (network) => ({ network, contractId: s().contract });
export const readerConfig = (network) => ({ network });
export const buildSite = () => ({ contentUri: s().content, stats: { bytes: 4, storedBytes: 4, chunks: 1 }, chunks: new Map() });
export const estimateCredits = () => BigInt(s().estimate);
export async function resolveName() {
  log('read');
  const record = nextRecord();
  return record.status === 'ok' ? { ...record, content: { scheme: 'dash-manifest', chunks: [] } } : record;
}
export const siteChunks = (reader, resolution) => ({ revision: resolution.site.revision });
export const loadManifest = async (ref, source) => ({ revision: source.revision });
export async function readFile(manifest, path, source) {
  if (path !== '/index.html' || manifest.revision !== source.revision) throw new Error('read outside the manifest');
  return { bytes: new TextEncoder().encode(pageFor(source.revision)) };
}
`;
const FAKE_EVO = 'export class EvoReader { static async connect() { return new EvoReader(); } }';

function git(args, cwd) {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dash-publish-test-'));
  const ds = join(root, 'ds');
  for (const dir of ['packages/cli/bundle', 'packages/cli/dist', 'packages/core/dist']) mkdirSync(join(ds, dir), { recursive: true });
  writeFileSync(join(ds, 'package.json'), '{"type":"module"}');
  writeFileSync(join(ds, 'packages/cli/bundle/dash-sites.mjs'), FAKE_CLI);
  writeFileSync(join(ds, 'packages/core/dist/state.js'), FAKE_STATE_JS);
  writeFileSync(join(ds, 'packages/core/dist/index.js'), FAKE_CORE);
  writeFileSync(join(ds, 'packages/core/dist/evo.js'), FAKE_EVO);
  writeFileSync(join(ds, 'packages/cli/dist/files.js'), 'export const readSiteDirectory = async () => [];');
  mkdirSync(join(root, 'site'));
  writeFileSync(join(root, 'site/index.html'), 'PAGE');
  // A bare repository whose main is at a known commit, read the way the workflow reads GitHub.
  git(['init', '-q', '--bare', 'repo.git'], root);
  git(['init', '-q', 'work'], root);
  git(['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'x'], join(root, 'work'));
  git(['push', '-q', join(root, 'repo.git'), 'HEAD:refs/heads/main'], join(root, 'work'));
  const head = git(['rev-parse', 'HEAD'], join(root, 'work'));
  // A git on the child's PATH that records whether the login reached it, then runs the real git.
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin/git'), `#!/bin/sh\nif [ -n "\${DASH_SITES_SESSION+x}" ] || [ -n "\${DASH_SITES_KEY+x}" ]; then echo leaked >> "${join(root, 'git.log')}"; else echo clean >> "${join(root, 'git.log')}"; fi\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
  return { root, ds, head };
}

const OLD_RECORD = { status: 'ok', ownerId: IDENTITY, site: { revision: 3, content: 'dash-manifest:v1:old' } };
const NEW_RECORD = { status: 'ok', ownerId: IDENTITY, site: { revision: 4, content: 'dash-manifest:v1:new' } };
const scenario = (changes = {}) => ({
  contract: CONTRACTS.mainnet,
  content: 'dash-manifest:v1:new',
  estimate: '448374000',
  liveBefore: OLD_RECORD,
  liveAfter: NEW_RECORD,
  pages: { 3: 'OLD', 4: 'PAGE' },
  whoami: whoami({ expiresAt: new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString() }),
  publishResult: { name: 'hilawe.dash', content: 'dash-manifest:v1:new', revision: 4, uploaded: 1, reused: 0, spent: '0.00448 DASH' },
  ...changes,
});
const UNCHANGED = { liveBefore: NEW_RECORD };

function runPublish(scene, { login = JSON.stringify(session({ expiresAt: Date.now() + 365 * 24 * 3600 * 1000 })), env = {}, before } = {}) {
  const t = setup();
  writeFileSync(join(t.root, 'scenario.json'), JSON.stringify({ ...scene, expectedLogin: login || 'null' }));
  const configDir = join(t.root, 'login');
  before?.(t, configDir);
  const childEnvVars = {
    PATH: `${join(t.root, 'bin')}:${process.env.PATH}`,
    HOME: t.root,
    DASH_SITES_KEY: 'test-key-variable',
    DASH_SITES_DIR: t.ds,
    DASH_SITES_CONFIG_DIR: configDir,
    DASH_SITES_SESSION: login,
    DASH_PUBLISH_RETRY_MS: '1',
    FAKE_SCENARIO: join(t.root, 'scenario.json'),
    FAKE_STATE: join(t.root, 'published'),
    FAKE_LOG: join(t.root, 'log'),
    GITHUB_ACTIONS: 'true',
    GITHUB_SHA: t.head,
    GITHUB_REPOSITORY: join(t.root, 'repo.git'),
    GITHUB_SERVER_URL: 'file://',
    GITHUB_STEP_SUMMARY: join(t.root, 'summary.md'),
    ...env,
  };
  for (const [name, value] of Object.entries(childEnvVars)) if (value === undefined) delete childEnvVars[name];
  const run = spawnSync(process.execPath, [SCRIPT, 'publish', '--site', join(t.root, 'site'), '--name', 'hilawe', '--network', 'mainnet', '--identity', IDENTITY], {
    encoding: 'utf8',
    env: childEnvVars,
  });
  const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []);
  const log = lines(join(t.root, 'log')).map((line) => JSON.parse(line));
  const summary = existsSync(join(t.root, 'summary.md')) ? readFileSync(join(t.root, 'summary.md'), 'utf8') : '';
  const core = lines(join(t.root, 'published.core')).map((line) => JSON.parse(line));
  const gitCalls = lines(join(t.root, 'git.log'));
  return { ...run, log, cmds: log.map((entry) => entry.cmd), summary, configDir, loginLeft: existsSync(configDir), core, gitCalls, t };
}

test('a changed page is published with the login and read back', () => {
  const r = runPublish(scenario());
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.cmds, ['dry-run', 'resolve', 'whoami', 'publish', 'read']);
  assert.ok(r.stdout.includes(`::add-mask::${KEY}`));
  for (const entry of r.log) {
    assert.equal(entry.sessionEnv, false);
    assert.equal(entry.keyEnv, false);
    assert.equal(entry.sessionFile, entry.cmd === 'whoami' || entry.cmd === 'publish', JSON.stringify(entry));
  }
  assert.equal(r.loginLeft, false);
  assert.match(r.stdout, /serves revision 4, and Platform returns exactly the staged page/);
  // Neither the wrapper's own modules nor git saw the login or the key variable.
  assert.ok(r.core.length > 0);
  for (const entry of r.core) assert.deepEqual(entry, { sessionEnv: false, keyEnv: false });
  assert.deepEqual(r.gitCalls, ['clean']);
});

test('an unchanged page whose bytes Platform returns is not published and needs no login', () => {
  const r = runPublish(scenario(UNCHANGED), { login: '' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.cmds, ['dry-run', 'resolve', 'read']);
  assert.equal(r.loginLeft, false);
});

test('a page read that fails is tried again before an unchanged page is accepted', () => {
  const r = runPublish(scenario({ ...UNCHANGED, pageFailures: 2 }), { login: '' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.cmds, ['dry-run', 'resolve', 'read', 'read', 'read']);
  const stuck = runPublish(scenario({ ...UNCHANGED, pageFailures: 9 }), { login: '' });
  assert.equal(stuck.status, 1);
  assert.match(stuck.stdout, /reading it back gave page read failed/);
  assert.ok(!stuck.cmds.includes('whoami'));
});

test('an unchanged page is checked through the record it is read from', () => {
  // The decision saw revision 4; the read sees revision 5, whose page matches. That is not this build's record.
  const moved = { ...NEW_RECORD, site: { revision: 5, content: 'dash-manifest:v1:new' } };
  const r = runPublish(scenario({ resolveSequence: [NEW_RECORD, moved], pages: { 5: 'PAGE' } }), { login: '' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /reading it back gave revision 5/);
  // The first read sees revision 4, whose stored page differs, and a second lookup would find revision 5,
  // whose page matches. Taking the bytes from a second lookup would pass; one read for both refuses.
  const bound = runPublish(scenario({ resolveSequence: [NEW_RECORD, NEW_RECORD, moved], pages: { 4: 'OLD', 5: 'PAGE' } }), { login: '' });
  assert.equal(bound.status, 1);
  assert.match(bound.stdout, /reading it back gave (a page that differs|revision 5)/);
  assert.ok(!bound.cmds.includes('whoami'));
});

test('a changed page with no login fails before any key is used', () => {
  const r = runPublish(scenario(), { login: '' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /DASH_SITES_SESSION is empty/);
  assert.deepEqual(r.cmds, ['dry-run', 'resolve']);
  assert.equal(r.loginLeft, false);
});

test('an unlimited key, or a key other than the login names, is refused without publishing', () => {
  for (const change of [{ bound: false }, { keyId: 8 }, { remainingBudget: '0.00448 DASH' }]) {
    const r = runPublish(scenario({ whoami: { ...scenario().whoami, ...change } }));
    assert.equal(r.status, 1, JSON.stringify(change));
    assert.match(r.stdout, /refused to publish/);
    assert.deepEqual(r.cmds, ['dry-run', 'resolve', 'whoami']);
    assert.equal(r.loginLeft, false);
  }
});

test('a login directory that already exists is refused and left as it was', () => {
  const r = runPublish(scenario(), {
    before: (t, dir) => {
      mkdirSync(dir);
      writeFileSync(join(dir, 'session.mainnet.json'), 'someone else');
    },
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /EEXIST/);
  assert.ok(!r.cmds.includes('whoami'));
  assert.equal(readFileSync(join(r.configDir, 'session.mainnet.json'), 'utf8'), 'someone else');
});

test('a run whose commit is no longer the head of main publishes nothing', () => {
  const r = runPublish(scenario(), { env: { GITHUB_SHA: 'f'.repeat(40) } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.cmds, ['dry-run', 'resolve', 'whoami']);
  assert.match(r.summary, /Nothing published: main moved/);
  assert.equal(r.loginLeft, false);
});

test('a head of main that cannot be read stops the publish', () => {
  const r = runPublish(scenario(), { env: { GITHUB_REPOSITORY: '/nonexistent/repo.git' } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /could not read the head of main/);
  assert.ok(!r.cmds.includes('publish'));
  assert.equal(r.loginLeft, false);
});

test('a publish that returns another build fails', () => {
  const r = runPublish(scenario({ publishResult: { ...scenario().publishResult, content: 'dash-manifest:v1:other' } }));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /published dash-manifest:v1:other, but the plan built/);
  assert.equal(r.loginLeft, false);
});

test('a publish receipt that does not add up fails without a second publish', () => {
  const receipt = scenario().publishResult;
  for (const [change, reason] of [
    [{ revision: 3 }, /no new revision/],
    [{ name: 'other.dash' }, /names other\.dash/],
    [{ uploaded: 0 }, /every chunk/],
    [{ reused: -1, uploaded: 2 }, /every chunk/],
    [{ spent: undefined }, /no amount spent/],
  ]) {
    const r = runPublish(scenario({ publishResult: { ...receipt, ...change } }));
    assert.equal(r.status, 1, JSON.stringify(change));
    assert.match(r.stdout, reason);
    assert.equal(r.cmds.filter((cmd) => cmd === 'publish').length, 1);
    assert.equal(r.loginLeft, false);
  }
});

test('a read-back that never shows the new revision and page fails', () => {
  for (const [change, reason] of [
    [{ liveAfter: OLD_RECORD }, /gave revision 3/],
    [{ liveAfter: { ...NEW_RECORD, site: { revision: 4, content: 'other' } } }, /gave content other/],
    [{ liveAfter: { ...NEW_RECORD, ownerId: 'someone-else' } }, /owner someone-else/],
    [{ pages: { 3: 'OLD', 4: 'OLD' } }, /a page that differs/],
  ]) {
    const r = runPublish(scenario(change));
    assert.equal(r.status, 1, JSON.stringify(change));
    assert.match(r.stdout, reason);
    assert.equal(r.cmds.filter((cmd) => cmd === 'read').length, 5, JSON.stringify(change));
  }
});

test('a login with a key in the wrong field is refused without printing it', () => {
  const r = runPublish(scenario(), { login: JSON.stringify(session({ identityId: OTHER_KEY, expiresAt: Date.now() + 1e10 })) });
  assert.equal(r.status, 1);
  assert.ok(!(r.stdout + r.stderr).includes(OTHER_KEY.slice(4, 40)));
  assert.ok(!r.cmds.includes('whoami'));
});

test('publish refuses to run when the GITHUB_ACTIONS flag is absent or empty', () => {
  for (const flag of [undefined, '']) {
    const r = runPublish(scenario(), { env: { GITHUB_ACTIONS: flag } });
    assert.equal(r.status, 1, String(flag));
    assert.match(r.stdout + r.stderr, /only in GitHub Actions/);
    assert.deepEqual(r.cmds, []);
  }
});
