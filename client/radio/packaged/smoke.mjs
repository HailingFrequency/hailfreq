// Run only inside run.sh's disposable namespace. The packaged main process
// disallows Node inspection, so drive its renderer over private loopback CDP.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';

const radio = process.env.LAB_RADIO === '1';
assert.deepEqual(Object.keys(networkInterfaces()).sort(), radio ? ['hf0', 'lo'] : ['lo']);
assert.equal(existsSync('/dev/snd'), false);
assert.equal(process.env.HOME, '/tmp/bench');
assert(process.env.DBUS_SESSION_BUS_ADDRESS);
// A disposable login collection on the sandbox's own D-Bus. Never access the host wallet.
const ring = spawnSync('gnome-keyring-daemon', ['--unlock', '--components=secrets'], {
  input: randomUUID(), timeout: 6000, stdio: ['pipe', 'ignore', 'inherit'],
});
assert.equal(ring.status, 0, 'Unable to unlock temporary keyring');
const children = [];
const errors = [];
const lab = process.env.LAB_SYNAPSE ? await import('./login.mjs') : null;

async function launch(name, restarting = false) {
  const home = `/tmp/bench/${name}`;
  const profile = `${home}/profile`;
  if (!restarting) mkdirSync(home, { mode: 0o700 });
  if (lab && !restarting) lab.trust(home);
  const child = spawn('/app/hailfreq-client', [
    `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--ozone-platform=wayland', '--disable-gpu',
    ...(radio && name === 'bravo' ? [] : ['--mute-audio']),
    '--password-store=gnome-libsecret',
    ...(radio && name === 'bravo' ? [] : ['--use-fake-device-for-media-stream']),
    ...(radio && name !== 'bravo' ? [`--use-file-for-fake-audio-capture=/tmp/bench/${name}.wav`] : []),
    ...(radio ? ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'] : []),
  ], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'ignore', 'pipe'] });
  children.push(child);
  const endpoint = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => reject(new Error(`${name} exited: ${signal ?? code}`)));
    createInterface({ input: child.stderr }).on('line', line => {
      const match = line.match(/^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/\S+)$/);
      if (match) resolve(match[1]);
    });
  });
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 10000 });
  const [context] = browser.contexts();
  context.setDefaultTimeout(10000);
  const page = context.pages()[0] ?? await context.waitForEvent('page');
  page.on('pageerror', () => errors.push(name));
  if (lab && restarting) {
    await page.waitForURL('file:///app/resources/app.asar/dist/index.html');
  } else await page.getByRole('heading', { name: 'Welcome to Hailfreq' }).waitFor();
  assert.equal(page.url(), 'file:///app/resources/app.asar/dist/index.html');
  const version = await page.evaluate(() => window.hailfreq.invoke('app:version'));
  assert.equal(version, process.env.EXPECT_VERSION);
  if (!(lab && restarting)) assert.deepEqual(JSON.parse(readFileSync(`${profile}/settings.json`, 'utf8')).servers, []);
  if (!restarting) assert.equal(await page.evaluate(() => localStorage.getItem('profile-test')), null);
  if (!restarting) await page.evaluate(id => localStorage.setItem('profile-test', id), name);
  assert.equal(await page.evaluate(() => localStorage.getItem('profile-test')), name);
  console.log(`${name}: pid=${child.pid} version=${version} ASAR and preload verified`);
  return { name, page, profile, child };
}

try {
  if (radio) await (await import('./output.mjs')).setup(children);
  const stations = [await launch('alpha'), await launch('bravo')];
  for (const { name, page } of stations) {
    await page.reload();
    const url = page.getByLabel('Server URL');
    await url.waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('profile-test')), name);
    const add = page.getByRole('button', { name: 'Add server' });
    assert(await add.isDisabled());
    await url.fill(`${name}.invalid`); // Exercise React without submitting anything.
    assert(await add.isEnabled());
  }
  for (const { name, page } of stations) {
    assert.equal(await page.getByLabel('Server URL').inputValue(), `${name}.invalid`);
  }
  const [alpha, bravo] = stations;
  if (radio) {
    const { run } = await import('./radio.mjs');
    await run([...stations, await launch('charlie')], launch);
    assert.deepEqual(errors, []);
    console.log('PASS: three packaged clients, encrypted crew and orders');
  } else if (lab) {
    await lab.exercise(alpha, bravo, launch);
    assert.deepEqual(errors, []);
    console.log('PASS: two packaged clients, real Matrix sessions and encrypted restart');
  } else await dummy(alpha, bravo);
} catch {
  console.log(`FAIL: packaged exercise, renderer errors=${errors.length}`);
  process.exitCode = 1;
} finally {
  for (const child of children) child.kill();
}

async function dummy(alpha, bravo) {
  const serverId = randomUUID();
  const fixture = {
    userId: '@demo:example.invalid', deviceId: randomUUID(), homeserverUrl: 'https://example.invalid',
    accessToken: randomUUID(), localDevice: { key: randomUUID(), fingerprint: randomUUID() },
  };
  await alpha.page.evaluate(args => window.hailfreq.invoke('tokens:save', args), { serverId, credentials: fixture });
  const bytes = readFileSync(`${alpha.profile}/credentials/${serverId}.enc`);
  assert(bytes.length && !bytes.includes(fixture.accessToken) && !bytes.includes(fixture.localDevice.key));
  assert(!existsSync(`${alpha.profile}/credentials/${serverId}.json`));
  const empty = page => page.evaluate(async serverId => (await window.hailfreq.invoke('tokens:load', { serverId })) === null, serverId);
  assert(await empty(bravo.page));
  const ended = once(alpha.child, 'exit');
  alpha.child.kill();
  await ended;
  const reopened = await launch('alpha', true);
  const matches = await reopened.page.evaluate(async ({serverId, fixture}) => {
    const saved = await window.hailfreq.invoke('tokens:load', { serverId });
    return saved?.accessToken === fixture.accessToken && saved?.localDevice?.key === fixture.localDevice.key;
  }, { serverId, fixture });
  assert(matches);
  await reopened.page.evaluate(serverId => window.hailfreq.invoke('tokens:clear', { serverId }), serverId);
  assert(await empty(reopened.page));
  console.log('Keyring: packaged save, separate profile, cold restart and clear passed');
  assert.deepEqual(errors, []);
  console.log('PASS: two packaged clients, isolated profiles, preload IPC and first-run UI');
}
