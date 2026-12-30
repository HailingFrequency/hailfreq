// Run only inside run.sh's disposable namespace. The packaged main process
// disallows Node inspection, so drive its renderer over private loopback CDP.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  // Use the same executable/profile as a shortcut launch, not another CDP page.
  async function reopenFromTray() {
    const marker = randomUUID();
    await page.evaluate(id => { window.reopenMarker = id; }, marker);
    // CDP emulates document visibility and Page.close destroys WebContents.
    // Observe the native window via only the lab's private KWin session.
    assert(Number.isSafeInteger(child.pid));
    function kwin(path, iface, method, ...args) {
      const rpc = spawnSync('busctl', ['--user', 'call', 'org.kde.KWin', path,
        'org.kde.kwin.' + iface, method, ...args], { timeout: 3000, encoding: 'utf8' });
      assert.equal(rpc.status, 0);
      return rpc.stdout.trim();
    }
    async function mapped(close = false) {
      const tag = 'org.hailfreq.Test' + randomUUID().replaceAll('-', '');
      const script = `${home}/${tag}.js`;
      writeFileSync(script, `
        const windows = workspace.windowList().filter(w => w.pid == ${child.pid});
        if (${close}) windows.forEach(w => w.closeWindow());
        callDBus('org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting', 'unloadScript',
          '${tag}' + (windows.length ? 'yes' : 'no'));
      `);
      for (const suffix of ['yes', 'no']) {
        const flag = `${home}/${tag}${suffix}.js`;
        writeFileSync(flag, '// flag');
        assert.match(kwin('/Scripting','Scripting','loadScript','ss',flag,tag+suffix), /^i [0-9]+$/);
      }
      const id = kwin('/Scripting', 'Scripting', 'loadScript', 's', script);
      assert.match(id, /^i [0-9]+$/);
      kwin(`/Scripting/Script${id.slice(2)}`, 'Script', 'run');
      for (let n = 0; n < 10; n++) {
        await new Promise(resolve => setTimeout(resolve, 60));
        for (const suffix of ['yes', 'no']) {
          if (kwin('/Scripting','Scripting','isScriptLoaded','s',tag+suffix) === 'b false') return suffix === 'yes';
        }
      }
      assert.fail('No compositor reply');
    }
    assert(await mapped(true));
    async function waitMapped(expected) {
      for (let i = 0; i < 15; i++) if (await mapped() === expected) return;
      assert.fail('Unexpected native window visibility');
    }
    await waitMapped(false);
    console.log('PASS: close left the original renderer hidden');
    const next = spawn(child.spawnfile, child.spawnargs.slice(1), {
      env: { ...process.env, HOME: home }, stdio: 'ignore',
    });
    children.push(next);
    const [code, signal] = await Promise.race([
      once(next, 'exit'),
      new Promise(resolve => setTimeout(resolve, 5000, [null, 'timeout']).unref()),
    ]);
    if (signal || code !== 0) console.log('FAIL: shortcut did not hand off to the existing instance');
    assert.equal(signal, null);
    assert.equal(code, 0);
    await waitMapped(true);
    assert.equal(await page.evaluate(() => window.reopenMarker), marker);
    assert.equal(child.exitCode, null);
    console.log('PASS: same-profile shortcut restored the original renderer without reload');
  }
  return { name, page, profile, child, reopenFromTray };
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
} catch (err) {
  console.log(`FAIL: smoke line=${err.stack?.match(/smoke[.]mjs:(\d+)/)?.[1] ?? 0}`);
  console.log(`FAIL: packaged exercise, renderer errors=${errors.length}`);
  process.exitCode = 1;
} finally {
  for (const child of children) child.kill();
}

async function dummy(alpha, bravo) {
  await alpha.reopenFromTray();
  assert.equal(await alpha.page.getByLabel('Server URL').inputValue(), 'alpha.invalid');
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
  // A destroyed (not merely hidden) window must not strand a tray-only owner
  // that prevents any subsequent launch from opening a window.
  const exited = once(bravo.child, 'exit');
  await bravo.page.close();
  const [code] = await Promise.race([
    exited, new Promise(resolve => setTimeout(resolve, 4000, [null]).unref()),
  ]);
  if (code !== 0) console.log('FAIL: destroyed main window left no usable session');
  assert.equal(code, 0);
  console.log('PASS: destroyed window released the profile');
  console.log('PASS: two packaged clients, isolated profiles, preload IPC and first-run UI');
}
