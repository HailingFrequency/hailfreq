// Test driver only; not bundled in the client. All credentials stay inside the sandbox.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';

const synapse = process.env.LAB_SYNAPSE;
assert.match(synapse, /^http:\/\/127\.0\.0\.1:\d+$/);
const nonce = randomUUID();

// Normal TLS validation, with the throwaway CA trusted only by the temporary profiles.
export function trust(home) {
  const db = `${home}/.pki/nssdb`;
  mkdirSync(db, { recursive: true, mode: 0o700 });
  const run = (...args) => execFileSync('certutil', ['-d', `sql:${db}`, ...args], { stdio: 'ignore' });
  run('-N', '--empty-password');
  run('-A', '-t', 'C,,', '-n', 'Lab', '-i', '/tls/root.crt');
}

// Separate TLS listeners for attribution, forwarding unchanged to the SAME Synapse.
// Browser requests, including startup requests before a CDP attach, are counted here.
export async function front() {
  const fresh = () => ({ attempts: 0, login: 0, signed: 0, backup: 0, secret: 0, sync: 0, whoami: 0, encrypted: 0 });
  let current = fresh();
  const server = https.createServer({ cert: readFileSync('/tls/server.crt'), key: readFileSync('/tls/server.key') }, (req, res) => {
    // Capture the generation at request time. A delayed pre-exit long poll
    // must not count toward the restarted client's initial sync.
    const counts = current;
    const path = req.url.split('?')[0];
    const station = process.env.LAB_RADIO === '1' && path === '/lk-auth/station';
    if (!station && !path.startsWith('/_matrix/') && path !== '/.well-known/matrix/client') return res.writeHead(404).end();
    if (req.method === 'POST' && path.endsWith('/login')) counts.attempts++;
    const upstream = http.request(station ? 'http://127.0.0.1:8088' : synapse, {
      method: req.method, path: station ? '/station' : req.url, headers: req.headers,
    }, reply => {
      const status = reply.statusCode;
      if (status === 200) {
        if (req.method === 'PUT' && path.includes('/send/m.room.encrypted/')) counts.encrypted++;
        if (req.method === 'POST' && path.endsWith('/login')) counts.login++;
        if (req.method === 'POST' && path.endsWith('/keys/device_signing/upload')) counts.signed++;
        if (req.method === 'POST' && path.endsWith('/room_keys/version')) counts.backup++;
        if (req.method === 'PUT' && path.endsWith('/account_data/m.secret_storage.default_key')) counts.secret++;
        if (req.method === 'GET' && path.endsWith('/sync')) {
          reply.once('end', () => { if (reply.complete) counts.sync++; });
        }
        if (req.method === 'GET' && path.endsWith('/account/whoami')) counts.whoami++;
      }
      res.writeHead(status, reply.headers);
      reply.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server, url: `https://127.0.0.1:${server.address().port}`,
    get counts() { return current; },
    restart() { current = fresh(); },
  };
}

export async function snapshot({ name, page, profile }, bridge) {
  const user = `@${name}:hf.test`;
  await page.getByRole('button', { name: 'Log out', exact: true }).waitFor();
  await page.locator('header').getByText(user, { exact: true }).first().waitFor();
  const { servers } = JSON.parse(readFileSync(`${profile}/settings.json`));
  assert.equal(servers.length, 1);
  const { id, serverUrl, userId } = servers[0];
  assert.equal(userId, user);
  assert.equal(serverUrl, bridge.url);
  assert.match(id, /^[0-9a-f-]{36}$/);
  const file = `${profile}/credentials/${id}`;
  assert(!existsSync(file + '.json'));
  const info = statSync(file + '.enc');
  assert(info.size > 0 && (info.mode & 0o777) === 0o600);
  // Return only an opaque per-run comparison, not credentials or device keys.
  const identity = await page.evaluate(async ({ id, user, nonce, url }) => {
    const record = await window.hailfreq.invoke('tokens:load', { serverId: id });
    if (record?.setupPending !== false || record.lastLoginMethod !== 'local' || record.userId !== user ||
        record.homeserverUrl !== url || !record.deviceId || !record.accessToken ||
        !record.localDevice?.fingerprint || !record.localDevice.key) return null;
    const stores = (await indexedDB.databases()).map(db => db.name);
    if (!['::matrix-sdk-crypto', '::matrix-sdk-crypto-meta'].every(suffix =>
      stores.some(name => name.startsWith('hf-v1-') && name.endsWith(suffix)))) return null;
    const data = [nonce, user, record.deviceId, record.localDevice.fingerprint, record.localDevice.key, record.accessToken];
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data))))];
  }, { id, user, nonce, url: bridge.url });
  assert(identity);
  for (let i = 0; i < 100 && !bridge.counts.sync; i++) await delay(100);
  assert(bridge.counts.sync > 0);
  return { id, identity };
}

export async function first(station, bridge) {
  const { name, page } = station;
  let stage = 'registration';
  let network = 'none';
  page.on('requestfailed', request => {
    const code = request.failure()?.errorText;
    if (/^net::ERR_[A-Z_]+$/.test(code)) network = code;
  });
  try {
    const password = randomUUID();
    const r = await fetch(`${synapse}/_matrix/client/v3/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      body: JSON.stringify({ username: name, password, inhibit_login: true, auth: { type: 'm.login.dummy' } }),
    });
    assert(r.ok);
    const registered = await r.json();
    assert(registered.user_id === `@${name}:hf.test` && !registered.access_token && !registered.device_id);
    stage = 'server discovery';
    await page.getByLabel('Server URL').fill(bridge.url);
    await page.getByRole('button', { name: 'Add server' }).click();
    await page.getByLabel('Username').fill(name);
    stage = 'password login';
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    stage = 'recovery screen';
    const saved = page.getByRole('heading', { name: 'Save your Recovery Key' });
    await saved.or(page.getByRole('heading', { name: 'Encryption setup failed' })).waitFor({ timeout: 25000 });
    assert(await saved.isVisible());
    // Disposable account: confirm without reading, copying or recording the recovery key.
    stage = 'encryption confirmation';
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Continue to Hailfreq' }).click();
    // Home first renders before loading audio preferences; wait for the real wizard.
    stage = 'audio wizard';
    await page.getByRole('button', { name: 'Skip setup', exact: true }).click();
    stage = 'home and persistence';
    const result = await snapshot(station, bridge);
    const { login, signed, secret, backup } = bridge.counts;
    assert(bridge.counts.attempts === 1 && login === 1 && signed && secret && backup);
    console.log(`${name}: password login, cross-signing, secret storage, backup, home and sync passed`);
    return result;
  } catch (err) {
    const line = err.stack?.match(/login\.mjs:(\d+):/)?.[1];
    const hint = await page.evaluate(() => {
      const text = document.body.innerText;
      return ['Encryption setup failed', 'Failed to fetch', 'Failed to load', 'Setting up encryption keys',
        'Unlock your OS keyring', 'Local encryption store unavailable', 'Matrix well-known discovery failed',
        'WebAssembly', 'M_FORBIDDEN', 'M_UNAUTHORIZED', 'M_LIMIT_EXCEEDED', 'M_UNKNOWN', 'Sign in',
        'Welcome to Hailfreq', 'Log out', 'Saved device unavailable'].find(s => text.includes(s)) ?? 'other';
    }).catch(() => 'closed');
    console.log(`FAIL: ${name} stage=${stage} line=${line} UI=${hint} transport=${network}`, bridge.counts);
    throw Error();
  }
}

export async function exercise(alpha, bravo, launch) {
  const a = await front();
  const b = await front();
  try {
    const results = await Promise.allSettled([first(alpha, a), first(bravo, b)]);
    assert(results.every(r => r.status === 'fulfilled'));
    const [before, other] = results.map(r => r.value);
    assert(before.id !== other.id);
    assert(await bravo.page.evaluate(async serverId => (await window.hailfreq.invoke('tokens:load', { serverId })) === null, before.id));
    const ended = once(alpha.child, 'exit');
    alpha.child.kill();
    await ended;
    a.restart();
    const reopened = await launch('alpha', true);
    assert.notEqual(reopened.child.pid, alpha.child.pid);
    const after = await snapshot(reopened, a);
    assert.deepEqual(after, before);
    assert(a.counts.whoami && !a.counts.attempts && !a.counts.signed && !a.counts.backup && !a.counts.secret);
    assert(bravo.child.exitCode === null && bravo.child.signalCode === null);
    console.log('alpha: restart login attempts=0, fresh whoami and sync succeeded');
    console.log('alpha: cold restart, same device and fingerprint, whoami and sync without login passed');
  } catch (err) {
    const line = err.stack?.match(/login\.mjs:(\d+):/)?.[1];
    console.log(`FAIL: exercise line=${line}`);
    console.log('alpha: request counts', a.counts);
    console.log('bravo: request counts', b.counts);
    throw Error();
  } finally {
    for (const { server } of [a, b]) { server.close(); server.closeAllConnections(); }
  }
}
