// Acceptance test only. No app imports or synthetic Matrix/LiveKit responses.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { createServer } from 'node:tls';
import { first, front, snapshot } from './login.mjs';
import { measure } from './output.mjs';

// TLS termination for LiveKit WSS and the authorization service's room API.
// Keep the packaged CSP and browser certificate checks intact.
async function relay() {
  const peers = new Set();
  const server = createServer({ cert: readFileSync('/tls/server.crt'), key: readFileSync('/tls/server.key') }, socket => {
    const upstream = connect(7880, '127.0.0.1');
    const close = () => { socket.destroy(); upstream.destroy(); peers.delete(close); };
    peers.add(close);
    for (const peer of [socket, upstream]) peer.on('error', close).on('close', close);
    socket.pipe(upstream).pipe(socket);
  });
  server.listen(7884, '127.0.0.1');
  await once(server, 'listening');
  return () => { server.close(); for (const close of peers) close(); };
}

const button = (p, name) => p.getByRole('button', { name, exact: true });
const click = (p, name) => button(p, name).click();
const status = (p, hasText) => p.locator('p[role=status]').filter({ hasText }).waitFor();
const ops = p => p.locator('button[title="Operations"]').click();
const select = p => p.locator('button[title="Flight"]').click();
const fanOption = p => p.getByRole('checkbox', { name: 'Extra fan suppression' });
const uid = name => `@${name}:hf.test`;

// The only fixture state outside the UI is the existing organization and a
// later membership loss. Never return the desktop's credentials to the driver.
async function organization(page, id, room = null) {
  return page.evaluate(async ({ id, room }) => {
    const record = await window.hailfreq.invoke('tokens:load', { serverId: id });
    const path = room ? `rooms/${encodeURIComponent(room)}/leave` : 'createRoom';
    const r = await fetch(`${record.homeserverUrl}/_matrix/client/v3/${path}`, {
      method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${record.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(room ? {} : {
        preset: 'private_chat', name: 'Test Org', creation_content: { type: 'm.space' },
        invite: ['@bravo:hf.test', '@charlie:hf.test'],
      }),
    });
    if (!r.ok) throw Error('Organization request failed');
    return room ? true : (await r.json()).room_id;
  }, { id, room });
}

async function accept(p, text) {
  const invite = button(p, 'Accept invite').locator('..').filter({ hasText: text });
  await click(invite, 'Accept invite');
  await invite.waitFor({ state: 'hidden' });
}

async function circuit(p, name, member) {
  await p.getByText('Create a private circuit', { exact: true }).click();
  await p.getByPlaceholder('Circuit name').fill(name);
  if (member) await p.getByRole('checkbox', { name: uid(member), exact: true }).check();
  const previous = await p.locator('fieldset [role=status]').allTextContents();
  await click(p, 'Create & invite');
  const result = p.locator('fieldset [role=status]').filter({ hasText: 'Send this room ID' });
  if (previous.length) await p.getByText(previous[0], { exact: true }).waitFor({ state: 'hidden' });
  const id = (await result.innerText()).split(': ')[1];
  assert.match(id, /^!\S+$/);
  await p.getByText('Create a private circuit', { exact: true }).click();
  return id;
}

async function assign(cap, org, flag, crew, orders) {
  await cap.getByText('Assign crew', { exact: true }).click();
  await cap.getByLabel('Organization', { exact: true }).selectOption(org);
  for (const name of ['alpha', 'bravo', 'charlie']) {
    await cap.getByLabel(`Ship for ${uid(name)}`).fill(name === 'alpha' ? 'Flag' : 'Escort');
  }
  const field = cap.getByLabel(`Circuit for ${uid('bravo')}`);
  await field.fill(crew);
  await field.locator('..').getByRole('checkbox').check();
  await click(cap, `Use ${crew} for remaining Escort crew`);
  await cap.getByLabel('Choose crew room', { exact: true }).selectOption(flag);
  await cap.getByLabel('Choose orders room', { exact: true }).selectOption(orders);
  await click(cap, 'Activate roster');
  await status(cap, 'Roster activated.');
}

// Observe capture and decoded PCM. One press deliberately connects the same
// worklets late. Both transmitters use Chromium's fake device.
async function observe(page) {
  await page.evaluate(() => {
    const inputs = new Set(), probes = new Map(), incoming = new Set(), peers = new Set();
    const clones = new Set();
    const processed = new Set();
    // Chromium dispatches an ErrorEvent named 'error' to onprocessorerror.
    // Inject that notification on the node feeding the current output.
    const connect = AudioWorkletNode.prototype.connect;
    let outputProcessor, priorityProcessor;
    window.failPriority = () => priorityProcessor.dispatchEvent(new ErrorEvent('error'));
    // Audio rendering runs independently of JS graph construction. Force the
    // tail to start with no input, then attach RNNoise after the clock advances.
    let holdInput = false;
    window.holdNextInput = () => { holdInput = true; };
    AudioWorkletNode.prototype.connect = function (...args) {
      if (holdInput && args[0] instanceof AudioWorkletNode) {
        holdInput = false;
        const start = this.context.currentTime;
        window.inputDelayed = () => this.context.currentTime - start >= 0.05;
        window.attachInput = () => {
          if (!window.inputDelayed() || outputProcessor !== args[0]) throw Error('Wrong graph');
          connect.apply(this, args);
          delete window.inputDelayed;
          delete window.attachInput;
        };
        return args[0];
      }
      const result = connect.apply(this, args);
      if (args[0] instanceof GainNode) priorityProcessor = this;
      if (args[0] instanceof MediaStreamAudioDestinationNode) outputProcessor = this;
      return result;
    };
    window.failOutputProcessor = () => {
      outputProcessor.dispatchEvent(new ErrorEvent('error'));
      const { capture, publishing, filtered, senders } = window.radioProbe();
      return !capture && !publishing && !filtered && !senders;
    };
    const destination = AudioContext.prototype.createMediaStreamDestination;
    AudioContext.prototype.createMediaStreamDestination = function () {
      const node = destination.call(this);
      for (const track of node.stream.getAudioTracks()) processed.add(track);
      return node;
    };
    const clone = MediaStreamTrack.prototype.clone;
    MediaStreamTrack.prototype.clone = function () {
      const copy = clone.call(this);
      if (inputs.has(this) || clones.has(this)) clones.add(copy);
      if (processed.has(this)) processed.add(copy);
      return copy;
    };
    const attached = new Set();
    // Local PTT publishes a clone and LiveKit analyses it too. Count only
    // tracks actually delivered by a WebRTC receiver, never a local analyser.
    const describe = RTCPeerConnection.prototype.setRemoteDescription;
    RTCPeerConnection.prototype.setRemoteDescription = function (...args) {
      if (!peers.has(this)) {
        peers.add(this);
        this.addEventListener('track', ({ track }) => {
          if (track.kind === 'audio') incoming.add(track);
        });
      }
      return describe.apply(this, args);
    };
    const devices = navigator.mediaDevices;
    const get = devices.getUserMedia.bind(devices);
    let calls = 0;
    devices.getUserMedia = async options => {
      if (options?.audio) calls++;
      const stream = await get(options);
      for (const track of stream.getAudioTracks()) inputs.add(track);
      return stream;
    };
    const source = AudioContext.prototype.createMediaStreamSource;
    AudioContext.prototype.createMediaStreamSource = function (stream) {
      const node = source.call(this, stream);
      const track = stream.getAudioTracks()[0];
      if (incoming.has(track)) {
        // LiveKit pre-allocates receiver slots. A track event by itself is
        // not evidence that audio ever reached the application mixer.
        attached.add(track);
        const probe = this.createAnalyser();
        node.connect(probe);
        probes.set(node, { probe, track });
        const disconnect = node.disconnect.bind(node);
        node.disconnect = (...args) => { if (!args.length) probes.delete(node); return disconnect(...args); };
      }
      return node;
    };
    window.radioProbe = () => {
      const sounds = new Set();
      for (const { probe, track } of probes.values()) {
        const data = new Float32Array(probe.fftSize);
        probe.getFloatTimeDomainData(data);
        if (data.some(v => Math.abs(v) > 0.0005)) sounds.add(track.id);
      }
      // A live mic clone can feed a filter without ever reaching the network.
      // Inspect actual negotiated sender tracks, not just the local graph.
      const senders = [...peers].filter(p => p.signalingState !== 'closed')
        .flatMap(p => p.getSenders().map(s => s.track))
        .filter(t => t?.kind === 'audio' && t.readyState === 'live' && t.enabled);
      return { calls, senders: senders.length, filteredSenders: senders.filter(t => processed.has(t)).length,
        outputs: processed.size, capture: [...inputs, ...clones].some(t => t.readyState === 'live'),
        filtered: [...processed].some(t => t.readyState === 'live'),
        liveClone: [...clones].some(t => t.readyState !== 'ended'),
        publishing: [...clones].some(t => t.readyState === 'live' && t.enabled),
        received: attached.size, sources: probes.size, sounds: sounds.size };
    };
  });
}

async function join(p) {
  const before = await p.evaluate(() => window.radioProbe());
  assert(!before.capture);
  await click(p, 'Check assignment');
  await status(p, 'Assignment verified');
  await click(p, 'Join muted');
  await status(p, 'Connected · encrypted');
  await button(p, 'Use microphone').waitFor();
  const after = await p.evaluate(() => window.radioProbe());
  assert.equal(after.calls, before.calls);
  assert(!after.capture && !after.publishing && !after.filtered && !after.senders);
}
async function talk(p, route) {
  await button(p, `Hold to talk · ${route}`).hover();
  await p.mouse.down();
  await p.getByText('TRANSMITTING', { exact: true }).waitFor();
  await p.waitForFunction(() => window.radioProbe().publishing);
}
const sound = (p, count) => p.waitForFunction(n => {
  const { sources, sounds } = window.radioProbe();
  return sources === n && sounds === n;
}, count, { polling: 30 });

export async function run(stations, launch) {
  const close = await relay();
  const bridges = [];
  let stage = 'sign in';
  const pages = stations.map(s => s.page);
  const [cap, pilot, gunner] = pages;
  let portal;
  try {
    for (let i = 0; i < stations.length; i++) bridges.push(await front());
    const accounts = await Promise.all(stations.map((s, i) => first(s, bridges[i])));
    await Promise.all(pages.map(observe));
    stage = 'organization';
    await Promise.all(pages.map(ops));
    const org = await organization(cap, accounts[0].id);
    await Promise.all([pilot, gunner].map(p => accept(p, org)));
    stage = 'create operation';
    await cap.locator('button[title="New Operation"]').click();
    await cap.getByPlaceholder('Operation Alpha, Exercise Bravo…').fill('Flight');
    await cap.getByPlaceholder('Objectives, area of operations, notes…').fill('Private exercise');
    await click(cap, 'Create operation');
    await click(cap, '＋ Invite crew');
    for (const name of ['bravo', 'charlie']) {
      stage = `invite ${name}`;
      await cap.getByPlaceholder('Search users…').fill(name);
      await click(button(cap, '＋ Add').locator('..').filter({ hasText: uid(name) }), '＋ Add');
    }
    await click(cap, 'Invite 2');
    stage = 'accept operation';
    await Promise.all([pilot, gunner].map(async p => { await accept(p, 'Flight'); await select(p); }));
    await click(cap, 'Ship radio');
    console.log('Operations: organization joined, operation created and invitations accepted');
    stage = 'private circuits';
    const flag = await circuit(cap, 'Flag crew');
    const crew = await circuit(pilot, 'Escort crew', 'charlie');
    await accept(gunner, crew);
    const orders = await circuit(cap, 'Orders', 'bravo');
    await accept(pilot, orders);

    stage = 'activate';
    await assign(cap, org, flag, crew, orders);
    console.log('Roster: two ships, three seats, private crew and orders rooms activated');
    for (const [i, p] of pages.entries()) {
      stage = `join ${stations[i].name}`;
      await join(p);
    }
    stage = 'radio overlay';
    const hud = p => p.getByRole('checkbox', { name: 'Show radio overlay', exact: true });
    const displayed = (p, text) => p.getByRole('img', { name: text, exact: true }).waitFor({timeout: 5000});
    for (const p of [cap, pilot]) {
      assert(!await hud(p).isChecked({timeout: 2500}));
      await hud(p).check();
      await displayed(p, 'MIC OFF');
    }
    await pilot.getByLabel('Overlay position').selectOption('Bottom left');
    await displayed(pilot, 'MIC OFF');
    stage = 'global PTT setup';
    for (const p of pages) await button(p, 'Set up global PTT').waitFor({ timeout: 3000 });
    await click(pilot, 'Set up global PTT');
    assert.equal(await pilot.getByLabel('Global orders shortcut').count(), 0);
    await click(pilot, 'Cancel');
    // Replace only the desktop service, never the packaged helper, preload or media path.
    portal = spawn('/usr/bin/python3', ['-IBu', '/portal_stub.py'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const replies = createInterface({ input: portal.stdout })[Symbol.asyncIterator]();
    const key = line => portal.stdin.write(line + '\n');
    const bind = async (page, routes) => {
      await click(page, 'Set up global PTT');
      await click(page, 'Enable global PTT');
      await button(page, 'Disable global PTT').waitFor();
      assert.equal((await replies.next()).value, `bound ${routes}`);
    };
    assert.equal((await replies.next()).value, 'ready');
    await bind(cap, 'crew orders');
    assert.deepEqual(await cap.locator('fieldset kbd').allTextContents(), ['F8', 'F9']);
    key('crew down');
    await cap.getByText('Held · muted', { exact: true }).waitFor();
    assert.equal(await cap.evaluate(() => window.radioProbe().calls), 0);
    key('crew up');
    await cap.getByText('Held · muted', { exact: true }).waitFor({ state: 'hidden' });
    console.log('Global PTT: private portal, publish-only choices and muted key check without capture');
    stage = 'monitor orders';
    const sends = () => bridges.map(b => b.counts.encrypted);
    assert.deepEqual(sends(), [2, 1, 0]);
    for (const p of pages) assert.equal(await p.evaluate(() => window.radioProbe().calls), 0);
    await click(pilot, 'Listen to orders');
    await button(pilot, 'Stop listening to orders').waitFor();
    assert.equal(await gunner.locator('article').count(), 1);
    assert.equal(await button(gunner, 'Listen to orders').count(), 0);
    console.log('Radio: encrypted muted entry, no capture, orders only available to pilot');
    for (const p of [cap, gunner]) {
      stage = 'enable synthetic microphone';
      await click(p, 'Use microphone');
      if (p === cap) await displayed(p, 'MUTED');
      await click(p, 'Unmute');
    }
    stage = 'background orders';
    await displayed(cap, 'READY');
    await pilot.bringToFront();
    // Playwright emulates document focus. Ask the packaged main process instead.
    await cap.waitForFunction(async () => !(await window.hailfreq.invoke('app:windowFocused')), null, { polling: 50 });
    key('orders down');
    await sound(pilot, 1);
    await displayed(cap, 'TX ORDERS');
    await displayed(pilot, 'MIC OFF · Orders: alpha');
    key('crew down');
    key('crew up');
    await measure(true, false);
    assert.equal(await gunner.evaluate(() => window.radioProbe().received), 0);
    key('orders up');
    await displayed(cap, 'READY');
    await displayed(pilot, 'MIC OFF');
    await cap.waitForFunction(() => !window.radioProbe().publishing && !window.radioProbe().liveClone);
    await sound(pilot, 0);
    await measure(false, false);
    stage = 'global hold loss';
    key('orders down');
    await sound(pilot, 1);
    await displayed(cap, 'TX ORDERS');
    await hud(cap).uncheck();
    await cap.getByRole('img', { name: 'TX ORDERS' }).waitFor({state:'detached'});
    assert.equal(await cap.evaluate(() => window.radioProbe().senders), 1);
    await measure(true, false);
    key('close');
    await cap.getByText(/Global PTT stopped/).waitFor();
    await cap.waitForFunction(() => !window.radioProbe().publishing && !window.radioProbe().liveClone);
    await sound(pilot, 0);
    await measure(false, false);
    console.log('Global PTT: background orders decoded, competing crew key ignored, release and session loss silenced output');
    stage = 'crew and orders';
    await hud(cap).check();
    await displayed(cap, 'READY');
    await talk(cap, 'crew');
    await displayed(cap, 'TX CREW');
    await cap.mouse.up();
    await cap.getByText('TRANSMITTING', { exact: true }).waitFor({ state: 'hidden' });
    await talk(cap, 'orders');
    await sound(pilot, 1);
    await measure(true, false);
    assert.equal(await gunner.evaluate(() => window.radioProbe().received), 0);
    await talk(gunner, 'crew');
    await sound(pilot, 2);
    await displayed(pilot, 'MIC OFF · Crew: charlie · Orders: alpha');
    stage = 'listener mix';
    const mixPanel = p => p.getByText('Radio mix', { exact: true });
    const field = (p,name) => p.getByLabel(name, { exact: true });
    const volume = async (name, value) => {
      const slider = field(pilot,name);
      await slider.evaluate((el,v) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
        el.dispatchEvent(new Event('input', { bubbles:true }));
      },value);
      assert.equal(await slider.inputValue(),String(value));
    };
    await mixPanel(pilot).click({ timeout: 2500 });
    const priority=field(pilot,'Orders priority');
    const crewMute=field(pilot,'Mute @charlie:hf.test locally');
    const ordersMute=field(pilot,'Mute @alpha:hf.test locally');
    assert(await priority.isChecked());
    const reduced=await measure(true,true);
    await priority.uncheck();
    const full=await measure(true,true);
    assert(reduced.crew < .65*full.crew && reduced.crew > .2*full.crew);
    assert(reduced.orders > .65*full.orders);
    await priority.check();
    await volume('Crew reduction', 100);
    await measure(true,false);
    await ordersMute.check();
    const restored=await measure(false,true);
    assert(restored.crew > .65*full.crew);
    await ordersMute.uncheck();
    await volume('Orders volume', 0);
    await measure(false,true);
    await volume('Orders volume', 100);
    await volume('Crew reduction', 0);
    await crewMute.check();
    await measure(true,false);
    await crewMute.uncheck();
    await volume('@charlie:hf.test volume',50);
    const personal=await measure(true,true);
    assert(personal.crew < .75*full.crew && personal.crew > .3*full.crew);
    await volume('@charlie:hf.test volume',100);
    await volume('Crew volume',0);
    await measure(true,false);
    await volume('Crew volume',100);
    await volume('Radio master',0);
    await measure(false,false);
    await volume('Radio master',100);
    await volume('Crew balance',-100);
    await volume('Orders balance',100);
    const {stereo:[[ol,or],[cl,cr]]}=await measure(true,true);
    console.log(`Mix: orders L/R=${ol}/${or} crew L/R=${cl}/${cr}`);
    assert(ol<30 && or>100 && cl>100 && cr<30);
    await click(pilot,'Reset radio mix');
    await measure(true,true);
    await cap.mouse.up();
    await sound(pilot,1);
    const recoveredLevel=await measure(false,true);
    assert(recoveredLevel.crew > .65*full.crew);
    await talk(cap,'orders');
    await sound(pilot,2);
    const again=await measure(true,true);
    assert(again.crew < .65*full.crew);
    await pilot.evaluate(() => window.failPriority());
    await pilot.getByText(/Automatic reduction unavailable/).waitFor();
    const fallback = await measure(true, true);
    assert(fallback.crew > .65 * full.crew);
    await volume('Crew balance',-25);
    await volume('Orders volume',85);
    await volume('@charlie:hf.test volume',80);
    await ordersMute.check();
    await mixPanel(pilot).click();
    console.log('Mix: command priority, speaker mute and level, master, stereo and recovery passed');
    assert.equal(await gunner.evaluate(() => window.radioProbe().received), 0);
    await click(pilot, 'Stop listening to orders');
    await button(pilot, 'Listen to orders').waitFor();
    await sound(pilot, 1);
    await measure(false, true);
    await displayed(pilot, 'MIC OFF · Crew: charlie');
    await hud(pilot).uncheck();
    await pilot.getByRole('img', { name: /MIC OFF/ }).waitFor({state:'detached'});
    console.log('HUD: mic off, muted, ready, both TX routes, dual RX, reposition, monitor drop and disable during PTT');
    console.log('Media: two simultaneous decoded sources at pilot, no orders at gunner, crew survives monitor drop');
    await cap.mouse.up();
    await gunner.mouse.up();
    for (const p of [cap, gunner]) await p.waitForFunction(() => !window.radioProbe().publishing);
    await sound(pilot, 0);
    await measure(false, false);
    stage = 'restart pilot';
    assert(!await fanOption(pilot).isChecked());
    await fanOption(pilot).check();
    assert.equal(await pilot.evaluate(() => window.radioProbe().calls), 0);
    const ended = once(stations[1].child, 'exit');
    stations[1].child.kill();
    await ended;
    bridges[1].restart();
    const reopened = await launch('bravo', true);
    assert.notEqual(reopened.child.pid, stations[1].child.pid);
    const back = pages[1] = reopened.page;
    await observe(back);
    assert.deepEqual(await snapshot(reopened, bridges[1]), accounts[1]);
    assert(bridges[1].counts.whoami && !bridges[1].counts.attempts);
    await ops(back);
    await select(back);
    await status(back, 'Disconnected · microphone off');
    assert.equal(await back.evaluate(() => window.radioProbe().calls), 0);
    stage = 'restart join';
    await join(back);
    assert(!await hud(back).isChecked());
    assert(await fanOption(back).isChecked());
    assert(!await fanOption(cap).isChecked());
    stage = 'restore mix';
    await mixPanel(back).click();
    assert.equal(await field(back,'Crew balance').inputValue(),'-25');
    assert.equal(await field(back,'Orders volume').inputValue(),'85');
    assert.equal(await field(back,'@charlie:hf.test volume').inputValue(),'80');
    assert(await field(back,'Mute @alpha:hf.test locally').isChecked());
    assert(await field(back,'Orders priority').isChecked());
    await click(back,'Reset radio mix');
    assert(!await field(back,'Mute @alpha:hf.test locally').isChecked());
    assert.equal(await field(back,'Crew balance').inputValue(),'0');
    assert.equal(await field(back,'Orders volume').inputValue(),'100');
    assert.equal(await field(back,'@charlie:hf.test volume').inputValue(),'100');
    await mixPanel(back).click();
    stage = 'restart monitor';

    await click(back, 'Listen to orders');
    await button(back, 'Stop listening to orders').waitFor();
    await talk(cap, 'orders');
    await sound(back, 1);
    await bind(gunner, 'crew');
    key('crew down');
    await sound(back, 2);
    await measure(true, true);

    assert.deepEqual(sends(), [2, 0, 0]); // Pilot request counters reset on restart.
    assert.equal(await back.evaluate(() => window.radioProbe().calls), 0);
    assert.equal(await gunner.evaluate(() => window.radioProbe().received), 0);
    console.log('Restart: same pilot device rejoined muted, both original talkers decoded again');
    assert.equal(bridges[1].counts.attempts, 0);
    stage = 'membership loss';
    await organization(gunner, accounts[2].id, org);
    await status(gunner, 'Station interrupted');
    await gunner.waitForFunction(() => !window.radioProbe().capture);
    key('crew up');
    const [denial] = await Promise.all([
      gunner.waitForResponse(r => r.url().endsWith('/lk-auth/station') && r.request().method() === 'POST'),
      click(gunner, 'Check assignment'),
    ]);
    assert.equal(denial.status(), 403);
    // The pilot's crew changed: this station must fail closed, including its
    // monitor. The commander's own two audiences have not changed.
    await status(back, 'Station interrupted');
    await sound(back, 0);
    await cap.getByText('TRANSMITTING', { exact: true }).waitFor();
    assert.equal(await cap.evaluate(() => window.radioProbe().senders), 1);
    await cap.mouse.up();
    await click(cap, 'Leave');
    await cap.waitForFunction(() => !window.radioProbe().capture);
    console.log('Revocation: held crew PTT stopped, recheck denied (403), affected pilot disconnected, commander stayed on air');
    stage = 'new private crew';
    const solo = await circuit(back, 'Relief crew');
    await cap.getByText('Assign crew', { exact: true }).click();
    await cap.getByLabel(`Ship for ${uid('charlie')}`).fill('');
    await cap.getByLabel(`Circuit for ${uid('charlie')}`).fill('');
    await cap.getByLabel(`Circuit for ${uid('bravo')}`).fill(solo);
    await click(cap, 'Activate roster');
    await status(cap, 'Roster activated.');
    stage = 'rotation';
    await join(cap);
    await join(back);
    assert.deepEqual(sends(), [4, 1, 0]);
    await click(back, 'Listen to orders');
    await button(back, 'Stop listening to orders').waitFor();
    stage = 'filtered orders';
    const filter = fanOption(cap);
    assert(!await filter.isChecked());
    const before = await cap.evaluate(() => window.radioProbe().calls);
    await filter.check();
    assert.equal(await cap.evaluate(() => window.radioProbe().calls), before);
    await click(cap, 'Use microphone');
    await button(cap, 'Unmute').waitFor();
    assert(await filter.isDisabled());
    assert(!await cap.evaluate(() => window.radioProbe().filtered));
    await click(cap, 'Unmute');
    await talk(cap, 'crew');
    await cap.waitForFunction(() => window.radioProbe().filteredSenders === 1);
    const firstPress = await cap.evaluate(() => window.radioProbe());
    assert.equal(firstPress.senders, 1);
    await cap.mouse.up();
    const released = () => cap.waitForFunction(() => {
      const { liveClone, filtered, senders } = window.radioProbe();
      return !liveClone && !filtered && !senders;
    });
    await released();
    stage = 'delayed filter connection';
    await cap.evaluate(() => window.holdNextInput());
    await talk(cap, 'orders');
    await cap.waitForFunction(() => window.inputDelayed?.());
    await cap.evaluate(() => window.attachInput());
    await sound(back, 1);
    const nextPress = await cap.evaluate(() => window.radioProbe());
    assert(nextPress.outputs > firstPress.outputs && nextPress.senders === 1 && nextPress.filteredSenders === 1);
    await measure(true, false);
    await cap.mouse.up();
    await released();
    await sound(back, 0);
    await measure(false, false);
    console.log('Fan suppression: opt-in without capture, delayed filter input decoded, PTT release ended both tracks');
    stage = 'processor failure';
    await talk(cap, 'crew');
    await cap.waitForFunction(() => window.radioProbe().filteredSenders === 1);
    await cap.mouse.up();
    await released();
    await talk(cap, 'orders');
    await sound(back, 1);
    assert(await cap.evaluate(() => window.failOutputProcessor()));
    await status(cap, 'Fan filter stopped');
    await sound(back, 0);
    await measure(false, false);
    await cap.mouse.up();
    console.log('Filter safety: saved opt-in, distinct filtered crew/orders senders, injected processor error stopped capture and output');
    await click(back, 'Leave');
    await cap.waitForFunction(() => !window.radioProbe().capture);
    assert.equal(await gunner.evaluate(() => window.radioProbe().received), 0);
    console.log('Rotation: reduced roster rejoined muted with three fresh encrypted sends; pilot decoded new orders');
    stage = 'pilot logout';
    const [logout] = await Promise.all([
      back.waitForResponse(r => r.url().endsWith('/logout') && r.request().method() === 'POST'),
      click(back, 'Log out'),
    ]);
    assert.equal(logout.status(), 200);
    await back.getByLabel('Username').waitFor();
    assert(!existsSync(`${reopened.profile}/credentials/${accounts[1].id}.enc`));
    assert(await back.evaluate(async serverId => {
      const empty = await window.hailfreq.invoke('tokens:load', { serverId }) === null;
      return empty && !Object.keys(localStorage).some(k => k.startsWith('hf.station.mix.')) && !(await indexedDB.databases()).some(db => db.name?.startsWith('hf-v1-'));
    }, accounts[1].id));
    console.log('Logout: homeserver confirmed sign-out, credential and both Matrix databases removed');
  } catch (err) {
    const line = err.stack?.match(/radio\.mjs:(\d+):/)?.[1];
    console.log(`FAIL: radio stage=${stage} line=${line} kind=${err.name}`);
    for (const p of pages) {
      const diagnostic = await p.evaluate(() => {
        const text = document.body.innerText;
        return { ui: ['Radio stopped', 'No station.', 'Station interrupted', 'check assignment to rejoin', 'Connected · encrypted', 'Roster activated',
          'Ship radio', 'Matrix invitations', 'No operations yet', 'Setup failed', 'Could not join', 'rate limit', 'Circuit sync incomplete',
          'Invite to Flight', 'No matching', 'TRANSMITTING'].filter(x => text.includes(x)), audio: window.radioProbe?.() };
      }).catch(() => null);
      console.log('State:', JSON.stringify(diagnostic));
    }
    throw Error('Radio exercise failed');
  } finally {
    portal?.kill();
    for (const { server } of bridges) { server.close(); server.closeAllConnections(); }
    close();
  }
}