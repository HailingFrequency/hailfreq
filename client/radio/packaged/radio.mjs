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

// Only the later, out-of-band membership loss bypasses the UI. Never return the desktop's credentials to the driver.
async function leaveOrganization(page, id, room) {
  return page.evaluate(async ({ id, room }) => {
    const record = await window.hailfreq.invoke('tokens:load', { serverId: id });
    const path = `rooms/${encodeURIComponent(room)}/leave`;
    const r = await fetch(`${record.homeserverUrl}/_matrix/client/v3/${path}`, {
      method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${record.accessToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!r.ok) throw Error('Organization request failed');
    return true;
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
  assert.equal(await p.getByPlaceholder('Circuit name').inputValue(), '');
  if(member) assert(!await p.getByRole('checkbox',{name:uid(member),exact:true}).isChecked());
  await p.getByText('Create a private circuit', { exact: true }).click();
  return id;
}

async function assign(cap, org, pilot, gunner) {
  await cap.getByText('Assign crew', { exact: true }).click();
  await cap.getByLabel('Organization', { exact: true }).selectOption(org);
  for (const ship of ['Flag', 'Escort']) {
    await cap.getByLabel('New ship name').fill(ship);
    await click(cap, 'Add ship');
  }
  // Standby is a separate drop strip, never the first ship in the grid.
  const standby = await cap.getByRole('region', { name: 'Standby', exact: true }).boundingBox();
  const firstShip = await cap.getByRole('region', { name: 'Ship Flag', exact: true }).boundingBox();
  assert(standby && firstShip && standby.y + standby.height <= firstShip.y);
  await cap.getByLabel(`Move ${uid('alpha')}`).selectOption('Flag');
  await click(cap,'Add crew to Escort');
  const add=cap.getByRole('dialog',{name:'Add crew to Escort'});
  await add.waitFor();
  assert.equal(await add.getByLabel(`Pick ${uid('alpha')}`).count(),0);
  await add.getByLabel(`Pick ${uid('charlie')}`).check();
  await click(add,'Cancel');
  assert.equal(await cap.getByLabel(`Move ${uid('charlie')}`).inputValue(),'');
  await click(cap,'Add crew to Escort');
  await add.getByLabel('Going only').check();
  assert.equal(await add.getByLabel(`Pick ${uid('charlie')}`).count(),0);
  await add.getByLabel('Find standby crew').fill('Bra');
  await add.getByLabel(`Pick ${uid('bravo')}`).check();
  const draftRole=add.getByLabel(`Draft role for ${uid('bravo')}`);
  assert.equal(await draftRole.inputValue(),'');
  await add.getByLabel('Preferred role filter').selectOption('Ship lead');
  await click(add,'Use Ship lead');
  assert.equal(await draftRole.inputValue(),'Ship lead');
  // Another client changes attendance while a selected player is hidden by search.
  await add.getByLabel('Find standby crew').fill('cha');
  await click(pilot,'Roll call');
  await click(pilot,'Maybe');
  const conflict=add.getByRole('alert').filter({hasText:'Not everyone selected is Going'});
  await conflict.waitFor();
  assert(await button(add,'Add 1 to Escort').isDisabled());
  await click(pilot,'Going');
  await conflict.waitFor({state:'hidden'});
  await click(pilot,'Fleet setup');
  await add.getByLabel('Preferred role filter').selectOption('');
  await add.getByLabel('Going only').uncheck();
  await add.getByLabel('Find standby crew').fill('cha');
  await add.getByLabel(`Pick ${uid('charlie')}`).check();
  await add.getByLabel(`Draft role for ${uid('charlie')}`).fill('Medic');
  await click(add,'Add 2 to Escort');
  assert.equal(await cap.getByLabel(`Role for ${uid('charlie')}`).inputValue(),'Medic');
  assert(!await cap.getByLabel(`Orders for ${uid('charlie')}`).isChecked());
  await cap.getByLabel(`Move ${uid('charlie')}`).selectOption('');
  assert.equal(await cap.getByLabel(`Role for ${uid('bravo')}`).inputValue(),'Ship lead');
  console.log('Desk: roll call search, standby picker, cancel, Going filter and batch roles');
  const ordersBox = cap.getByLabel(`Orders for ${uid('bravo')}`);
  assert(!await ordersBox.isChecked());
  await ordersBox.check();
  await cap.getByLabel('Room for Escort').fill('!old:hf.test');
  await cap.getByLabel(`Drag ${uid('charlie')}`).dragTo(cap.getByRole('region', {name:'Ship Escort'}));
  assert.equal(await cap.getByLabel(`Move ${uid('charlie')}`).inputValue(), 'Escort');
  assert.equal(await cap.getByLabel('Room for Escort').inputValue(), '');
  const lead=cap.getByLabel('Choose lead for Escort',{exact:true});
  const task=pilot.getByRole('region',{name:'Lead duty for Escort'});
  const sendTask=async kind=>{
    await lead.selectOption(uid('bravo'));
    await cap.getByLabel('Duty for Escort',{exact:true}).selectOption(kind);
    await click(cap,'Review delegation');
    await click(cap,'Send to lead');
    await task.locator('p').getByText(kind,{exact:true}).waitFor();
  };
  await sendTask('Captain');
  assert.equal(await gunner.getByRole('region',{name:'Lead duty for Escort'}).count(),0);
  await click(cap,'Withdraw request');
  await task.waitFor({state:'detached'});
  await sendTask('Squad lead');
  await click(task,'Review crew invites');
  await click(task,'Back');
  await click(task,'Review crew invites');
  await click(task,'Create room and invite');
  await task.getByText('Waiting for crew acceptance',{exact:true}).waitFor();
  assert(await button(task,'Send crew plan').isDisabled());
  assert.equal(await button(cap,'Accept invite').count(),0);
  await accept(gunner,'Escort crew');
  await task.getByLabel(`Proposed role for ${uid('bravo')}`).selectOption('Ship lead');
  await task.getByLabel(`Proposed role for ${uid('charlie')}`).selectOption('Gunner');
  await click(task,'Send crew plan');
  const adopt=async()=>{await click(cap,'Review crew plan');await click(cap,'Apply crew plan')};
  await adopt();
  const crew=await cap.getByLabel('Room for Escort').inputValue();
  assert.match(crew,/^!\S+$/);
  assert.equal(await cap.getByLabel(`Role for ${uid('charlie')}`).inputValue(),'Gunner');
  assert(await ordersBox.isChecked());
  assert(!await cap.getByLabel(`Orders for ${uid('charlie')}`).isChecked());
  console.log('Desk: captain withdrawal, squad lead roles, accepted private crew and handoff without pasting IDs');
  const preflight=cap.getByRole('region',{name:'Fleet preflight'});
  const activate=button(preflight,'Activate roster');
  await click(cap,'Go to roster activation ↓');
  assert(await preflight.evaluate(node=>document.activeElement===node));
  assert(await activate.isDisabled());
  await click(cap, 'Review crew room');
  await click(cap, 'Cancel invitation');
  assert.equal(await button(cap,'Create crew room').count(),0);
  await click(cap, 'Review crew room');
  await click(cap, 'Create crew room');
  const picker=kind=>cap.getByLabel(`Choose ${kind} room`,{exact:true});
  await preflight.getByText('Crew room matched',{exact:true}).waitFor();
  const flag=await picker('crew').inputValue();
  assert.match(flag,/^!\S+$/);
  await click(cap,'Review orders room');
  const preview=cap.getByRole('region',{name:'Review orders invitation'});
  assert((await preview.innerText()).includes(uid('bravo')));
  assert(!(await preview.innerText()).includes(uid('charlie')));
  await ordersBox.uncheck();
  assert.equal(await preview.count(),0);
  await ordersBox.check();
  await click(cap,'Review orders room');
  await click(cap, 'Create orders room');
  await preflight.getByText(`Waiting for ${uid('bravo')}`,{exact:true}).waitFor();
  await preflight.getByText(`Waiting for acceptance: ${uid('bravo')}.`,{exact:true}).waitFor();
  assert(await activate.isDisabled());
  const orders=await cap.getByPlaceholder('Orders room ID (optional)').inputValue();
  assert.match(orders,/^!\S+$/);
  assert.notEqual(flag,orders);
  await accept(pilot,orders);
  await preflight.getByText('Local checks passed',{exact:true}).waitFor();
  assert(await activate.isEnabled());
  assert.equal(await button(gunner,'Accept invite').count(),0);
  assert.equal(await picker('orders').inputValue(),orders);
  await click(cap,'Clear crew selection');
  assert(await activate.isDisabled());
  assert.equal(await picker('orders').inputValue(),orders);
  await picker('crew').selectOption(flag);
  await cap.getByLabel('Room for Escort').fill('');
  assert(await activate.isDisabled());
  await adopt();
  assert(await activate.isEnabled());
  console.log('Preflight: cancel, exact rooms, waiting for pilot, remote ID and invite acceptance');
  await cap.getByText('Fleet templates', { exact: true }).click();
  await cap.getByLabel('Template name', { exact: true }).fill('Patrol');
  await click(cap, 'Save template');
  await cap.getByText('Template saved.', { exact: true }).waitFor();
  await cap.getByLabel(`Move ${uid('charlie')}`).selectOption('');
  await click(cap, 'Preview');
  await click(cap, 'Cancel');
  assert.equal(await cap.getByLabel(`Move ${uid('charlie')}`).inputValue(), '');
  await click(cap, 'Preview');
  await click(cap, 'Apply to draft');
  assert.equal(await cap.getByLabel(`Move ${uid('charlie')}`).inputValue(), 'Escort');
  assert.equal(await cap.getByLabel(`Role for ${uid('charlie')}`).inputValue(), 'Gunner');
  assert.equal(await cap.getByLabel('Room for Escort').inputValue(), '');
  assert.equal(await cap.getByLabel('Choose crew room', { exact: true }).inputValue(), '');
  assert.equal(await cap.getByPlaceholder('Orders room ID (optional)').inputValue(), '');
  assert(!await ordersBox.isChecked());
  await ordersBox.check();
  await adopt();
  assert.equal(await cap.getByLabel('Room for Escort').inputValue(),crew);
  await cap.getByLabel('Choose crew room', { exact: true }).selectOption(flag);
  await cap.getByLabel('Choose orders room', { exact: true }).selectOption(orders);
  console.log('Templates: saved, canceled, restored roles and reselected both private routes');
  await click(cap, 'Activate roster');
  await status(cap, 'Roster activated.');
  await task.waitFor({state:'detached'});
  assert.equal(await activate.count(),0);
  assert.equal(await button(preflight,'Review activation again').count(),1);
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
    window.beginStationChecks=()=>{calls=0};
    devices.getUserMedia = async options => {
      if (options?.audio) calls++;
      const stream = await get(options);
      for (const track of stream.getAudioTracks()) inputs.add(track);
      if (window.silentPress || window.testGate) {
        // Only in this disposable browser: feed a zero-gain signal into
        // the entire mic graph, including the published clone, not the UI.
        window.silentPress = false;
        const ctx = new AudioContext();
        const silent = ctx.createMediaStreamDestination();
        const gain = ctx.createGain();
        gain.gain.value = 0;
        if (window.testGate) {
          window.testGate=false;
          window.testLevel = value=>{gain.gain.value=value;};
        }
        ctx.createMediaStreamSource(stream).connect(gain).connect(silent);
        const input = silent.stream.getAudioTracks()[0];
        inputs.add(input);
        const stop = input.stop.bind(input);
        input.stop = () => {
          stop();
          stream.getTracks().forEach(track=>track.stop());
          void ctx.close();
        };
        await ctx.resume();
        return silent.stream;
      }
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

async function join(p, seat, optIn = false) {
  const before = await p.evaluate(() => window.radioProbe());
  assert(!before.capture);
  await click(p, 'Check assignment');
  await status(p, 'Assignment verified');
  const card = p.getByRole('region', { name: 'Seat briefing', exact: true });
  const choice = p.getByRole('checkbox', { name: 'Listen to orders on join', exact: true });
  const text = await card.innerText();
  assert(text.includes(uid(seat)));
  if (seat === 'bravo') {
    assert(text.includes('Escort') && text.includes('Ship lead') && text.includes('Listen only'));
    assert(text.includes(uid('alpha')));
    assert(!await choice.isChecked());
    if (optIn) {
      await choice.check();
      const previous = await card.elementHandle();
      await click(p, 'Check assignment');
      await p.waitForFunction(node => !node.isConnected, previous);
      await previous.dispose();
      await status(p, 'Assignment verified');
      assert(!await choice.isChecked());
      await choice.check();
    }
  } else {
    assert.equal(await choice.count(), 0);
    if (seat === 'alpha') assert(text.includes('Broadcast to') && text.includes(uid('bravo')) && !text.includes(uid('charlie')));
    else assert(text.includes('Crew only') && text.includes('Gunner') && text.includes(uid('bravo')) && !text.includes(uid('alpha')));
  }
  if(seat==='alpha') {
      await click(p,'Fleet setup');
      assert.equal(await button(p,'Join muted').count(),0,'never join from an unverified draft view');
      await click(p,'Radio desk');
      await card.waitFor();
  }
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
    stage = 'lounge welcome';
    await cap.getByRole('heading',{name:'Welcome to the Lounge'}).waitFor({timeout:4000});
    await cap.getByRole('banner').getByText('Hailing Frequency',{exact:true}).waitFor({timeout:3000});
    await button(cap,'Operations calendar').waitFor();
    await click(cap,'My hangar');
    await cap.getByRole('dialog',{name:'My hangar'}).waitFor();
    await click(cap.getByRole('dialog',{name:'My hangar'}),'Close hangar');
    await click(cap,'Operations calendar');
    await click(cap.getByRole('dialog',{name:'Operations calendar'}),'Close calendar');
    await click(cap,'Personal settings');
    const theme=cap.getByRole('combobox',{name:'Theme',exact:true});
    assert.equal(await theme.inputValue(),'default');
    await theme.selectOption('rpk');
    await cap.locator('.hf-shell[data-skin="rpk"]').waitFor();
    await theme.selectOption('default');
    await click(cap,'Close settings');
    await click(cap,'Set up General');
    const starter=cap.getByRole('dialog',{name:'Set up General'});
    await click(starter,'Cancel');
    await click(cap,'Set up General');
    await click(starter,'Create both channels');
    stage = 'starter text';
    const composer=cap.getByLabel('Message input for general');
    await composer.waitFor({timeout:10000});
    await composer.fill('First transmission');
    await composer.press('Enter');
    await cap.getByRole('region',{name:'Messages'}).getByText('First transmission',{exact:true}).waitFor();
    assert.equal(await button(cap,'Disconnect from channel').count(),0);
    stage='starter voice';
    await click(cap,'General Voice');
    assert.equal(await button(cap,'General Voice').getAttribute('aria-expanded'),'false');
    assert.equal(await button(cap,'Disconnect from channel').count(),0);
    await click(cap,'General Voice');
    await click(cap,'Talk in General Voice');
    await button(cap,'Unmute microphone').waitFor();
    await button(cap,'Disconnect from channel').waitFor({timeout:10000});
    await click(cap,'Disconnect from channel');
    await button(cap,'Disconnect from channel').waitFor({state:'hidden'});
    stage='lounge walkthrough';
    await click(cap,'Channel guide');
    await click(cap,'Create a text channel');
    await cap.getByLabel('Channel name',{exact:true}).fill('logistics');
    await click(cap,'Create text channel');
    await cap.getByLabel('Message input for logistics').waitFor();
    await click(cap,'Channel guide');
    await click(cap,'Create a voice channel');
    await cap.getByLabel('Channel name',{exact:true}).fill('Briefing room');
    await click(cap,'Create voice channel');
    stage='second voice';
    await button(cap,'Briefing room').waitFor();
    assert.equal(await button(cap,'Disconnect from channel').count(),0);
    await click(cap,'Talk in Briefing room');
    await button(cap,'Disconnect from channel').waitFor();
    await cap.getByRole('button',{name:/^Briefing room/}).getByLabel('Connected').waitFor();
    assert.equal(await cap.getByRole('button',{name:/^General Voice/}).getByLabel('Connected').count(),0);
    await click(cap,'Disconnect from channel');
    await button(cap,'Disconnect from channel').waitFor({state:'hidden'});
    console.log('Lounge: starter text and voice, guide, custom text and independent voice passed');
    stage='General is shared, not made per user';
    await click(pilot,'Set up General');
    const claimed=pilot.getByRole('dialog',{name:'Set up General'});
    await click(claimed,'Create both channels');
    await claimed.getByText(/General is already set up/).waitFor({timeout:6000});
    await click(claimed,'Cancel');
    stage='invite to General';
    await click(cap,'Channel guide');
    await click(cap,'Invite to net');
    const invitation=cap.getByRole('dialog',{name:'Invite to General'});
    await invitation.getByLabel('Username',{exact:true}).fill('bravo');
    assert.equal(await invitation.getByRole('checkbox',{name:/logistics/}).isChecked(),false);
    assert.equal(await invitation.getByRole('checkbox',{name:/Briefing room/}).isChecked(),false);
    await click(invitation,`Invite ${uid('bravo')}`);
    await invitation.getByText(/Waiting for/).waitFor();
    stage='join shared Lounge';
    for (const name of ['General','general','General Voice']) {
      const row=pilot.getByText(name,{exact:true}).filter({visible:true}).locator('..').filter({has:button(pilot,'Accept invite')});
      await click(row,'Accept invite');
      await row.waitFor({state:'hidden'});
    }
    await click(invitation,'Finish voice setup');
    await invitation.getByText('Voice access updated.',{exact:true}).waitFor();
    await click(invitation,'Done');
    await click(pilot,'Open #general');
    const input=pilot.getByLabel('Message input for general');
    await input.fill('Ready on General');await input.press('Enter');
    await click(cap,'general');await cap.getByText('Ready on General',{exact:true}).waitFor();
    assert.equal(await button(pilot,'Briefing room').count(),0);
    assert.equal(await button(pilot,'Add channel to General').count(),0);
    await click(pilot,'Listen to General Voice');
    await button(pilot,'Disconnect from channel').waitFor();
    await click(cap,'Talk in General Voice');
    await button(cap,'Disconnect from channel').waitFor();
    await click(cap,'Listen to Briefing room');
    await button(cap,'Stop listening to Briefing room').waitFor();
    await click(cap,'logistics');
    await cap.getByLabel('Message input for logistics').waitFor();
    stage='compact dock';
    const dock=cap.locator('.hf-console');
    const meter=dock.getByRole('meter',{name:'Outgoing microphone level'});
    await dock.locator('[role=meter]').waitFor({timeout:3000});
    assert.equal(await dock.getAttribute('data-phase'),'muted');
    assert.equal(await meter.getAttribute('aria-valuenow'),'0');
    const normal = await cap.evaluate(()=>({width:innerWidth,height:innerHeight}));
    for(const width of [390,760,1024,1280,1536]) {
      await cap.setViewportSize({width,height:700});
      await meter.hover({timeout:3000});
      const details=dock.getByRole('tooltip');
      await details.waitFor({timeout:2000});
      assert((await details.textContent()).includes('General / General Voice'));
      assert(await details.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0 && r.left>=0 && r.right<=innerWidth}));
      for(const name of ['Unmute microphone','Push to talk','In voice','Disconnect from channel','Personal settings']) {
        assert(await button(cap,name).evaluate(el=>{
          const r=el.getBoundingClientRect();
          return r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }));
      }
    }
    await cap.setViewportSize(normal);
    await click(cap,'Personal settings');
    await theme.selectOption('rpk');
    await click(cap,'Close settings');
    await cap.locator('.hf-console .hf-route').getByText('General / General Voice',{exact:true}).waitFor();
    await button(cap,'Unmute microphone').waitFor();
    assert.equal(await cap.evaluate(()=>window.radioProbe().calls),0);
    await click(cap,'Personal settings');
    await theme.selectOption('default');
    await click(cap,'Close settings');
    await click(cap,'In voice');
    const calls=cap.getByRole('dialog',{name:'In voice'});
    await calls.getByText('Listen only · General / Briefing room',{exact:true}).waitFor();
    await click(calls,'Close');
    await click(cap,'Unmute microphone');
    const ptt=button(cap,'Push to talk');
    stage='private inbox interlock';
    const messages=button(cap.locator('.hf-servers'),'Messages');
    await messages.press('Enter');
    const inbox=cap.getByRole('dialog',{name:'Private messages'});
    await inbox.waitFor();
    assert(await cap.locator('.hf-console .hf-transmit').isDisabled());
    assert.equal(await cap.evaluate(()=>window.radioProbe().calls),0);
    await click(inbox,'Close messages');
    await cap.getByLabel('Message input for logistics').waitFor();
    await button(cap,'Stop listening to Briefing room').waitFor();
    assert(await ptt.isEnabled());
    stage='live Lounge audio';
    await ptt.hover();await cap.mouse.down();
    try{
      await pilot.waitForFunction(()=>window.radioProbe().sounds>0,undefined,{timeout:6000});
      console.log('PASS: invited member received real synthetic General Voice audio');
      stage='Lounge meter sending';
      await cap.waitForFunction(()=>{
        const dock=document.querySelector('.hf-console[data-phase="sending"]');
        return Number(dock?.querySelector('[role=meter]')?.getAttribute('aria-valuenow'))>0 &&
          dock?.querySelector('[role=tooltip]')?.textContent.includes('EncryptionActive') &&
          dock?.querySelector('[role=tooltip]')?.textContent.includes('Outgoing audioSending') &&
          !!document.querySelector('.hf-voice .hf-speaking-bars');
      },undefined,{timeout:6500});
      stage='Lounge remote speaking';
      await pilot.locator('.hf-voice .hf-speaking-bars').first().waitFor({state:'attached',timeout:5500});
      console.log('PASS: mic meter, encrypted outbound packets, local and remote speaking indicators');
    }finally{await cap.mouse.up();}
    await pilot.waitForFunction(()=>window.radioProbe().sounds===0);
    assert.equal(await cap.evaluate(()=>window.radioProbe().calls),1);
    await cap.locator('.hf-console[data-phase="ready"] [role=meter][aria-valuenow="0"]').waitFor({timeout:2500});
    stage='held dock control during workspace change';
    await ptt.hover();await cap.mouse.down();
    try {
      await pilot.waitForFunction(()=>window.radioProbe().sounds>0,undefined,{timeout:6000});
      // Simulate a second input invoking Operations without first moving focus.
      await cap.locator('button[title="Operations"]').evaluate(el=>el.click());
      await cap.locator('.ops-layout').waitFor();
      await pilot.waitForFunction(()=>window.radioProbe().sounds===0,undefined,{timeout:3000});
      await cap.waitForFunction(()=>!window.radioProbe().capture && !window.radioProbe().senders,undefined,{timeout:3000});
      assert.equal(await cap.evaluate(()=>window.radioProbe().calls),2);
      await click(cap,'Return to Lounge');
    } finally {await cap.mouse.up();}
    console.log('PASS: dock teardown during hold stops voice');
    stage='personal settings during held PTT';
    await ptt.hover();await cap.mouse.down();
    try {
      await pilot.waitForFunction(()=>window.radioProbe().sounds>0,undefined,{timeout:6000});
      await button(cap,'Personal settings').evaluate(el=>el.click());
      await cap.getByRole('dialog',{name:'Personal settings'}).waitFor();
      await pilot.waitForFunction(()=>window.radioProbe().sounds===0,undefined,{timeout:3000});
      await cap.waitForFunction(()=>!window.radioProbe().capture && !window.radioProbe().senders,undefined,{timeout:3000});
      await button(cap,'Close settings').press('Enter');
      await cap.locator('.hf-transmit:enabled').waitFor();
      assert(await cap.evaluate(()=>!window.radioProbe().capture && window.radioProbe().calls===3));
    } finally {await cap.mouse.up();}
    console.log('PASS: personal settings stops voice and closing does not restart capture');
    stage='Lounge meter silence';
    await cap.evaluate(()=>{window.silentPress=true;});
    await ptt.hover(); await cap.mouse.down();
    try {
      await cap.locator('.hf-console[data-phase="quiet"] [role=meter][aria-valuenow="0"]').waitFor({timeout:5500});
      assert.equal(await dock.getAttribute('data-tx'),'false');
      assert.equal(await cap.locator('.hf-voice .hf-speaking-bars').count(),0);
      assert(await cap.evaluate(()=>window.radioProbe().senders===1 && window.radioProbe().calls===4));
      assert.equal(await pilot.evaluate(()=>window.radioProbe().sounds),0);
      console.log('PASS: silent encrypted sender stays amber, no false speaking badge');
    } finally { await cap.mouse.up(); }
    await cap.waitForFunction(()=>!window.radioProbe().capture && !window.radioProbe().senders,undefined,{timeout:3000});
    stage='listen-only capture cutoff';
    await click(cap,'Leave talk room General Voice');
    await cap.locator('.hf-console').getByText('Listen only',{exact:true}).waitFor();
    await button(cap,'Stop listening to Briefing room').waitFor();
    assert.equal(await button(cap,'Push to talk').count(),0);
    assert.equal(await meter.count(),0);
    await cap.waitForFunction(()=>!window.radioProbe().capture && !window.radioProbe().senders,undefined,{timeout:2400});
    console.log('PASS: leaving Talk stops capture with Listen still connected');
    await click(cap,'Stop listening to Briefing room');
    await click(pilot,'Disconnect from channel');
    await button(cap,'Disconnect from channel').waitFor({state:'hidden'});
    await click(cap,'Talk in Briefing room');await button(cap,'Disconnect from channel').waitFor();
    await click(cap,'Unmute microphone');
    await click(pilot,'Listen to General Voice');await button(pilot,'Disconnect from channel').waitFor();
    await ptt.hover();await cap.mouse.down();
    try{
      await cap.waitForFunction(()=>window.radioProbe().senders>0,undefined,{timeout:6000});
      await pilot.waitForTimeout(1000);assert.equal(await pilot.evaluate(()=>window.radioProbe().sounds),0);
      console.log('PASS: extra voice channel does not transmit to the main net');
    }finally{await cap.mouse.up();}
    await click(cap,'Disconnect from channel');await click(pilot,'Disconnect from channel');
    await button(cap,'Disconnect from channel').waitFor({state:'hidden'});
    for (const p of pages) {
      await p.waitForFunction(()=>!window.radioProbe().capture && !window.radioProbe().senders);
      // Four General holds (release, teardown, settings, silence), one in Briefing.
      assert.equal(await p.evaluate(()=>window.radioProbe().calls),p===cap?5:0);
      await p.evaluate(()=>window.beginStationChecks());
    }
    await button(pilot,'Disconnect from channel').waitFor({state:'hidden'});
    console.log('Lounge: duplicate prevented, reviewed invitations, encrypted text and second member voice join passed');
    const loungeSends=bridges.map(b=>b.counts.encrypted);
    // Organizer: main key, first post, extra voice key and membership refresh.
    // Invitee: reply in #general. Compare station key sends separately below.
    assert.deepEqual(loungeSends,[4,1,0]);
    stage = 'Lounge voice settings';
    await click(cap,'Talk in General Voice');await click(pilot,'Listen to General Voice');
    await button(cap,'Unmute microphone').waitFor();
    await button(pilot,'Stop listening to General Voice').waitFor();
    const dockVoice = async () => {
      await click(cap.locator('.hf-console'),'Voice & Audio');
      await button(cap,'Save voice settings').waitFor();
    };
    const defaults = cap.getByRole('region',{name:'Lounge defaults'});
    const inputMode = name=>defaults.getByRole('radio',{name,exact:true}).check();
    const saveVoice = async () => {
      await click(cap,'Save voice settings');
      await cap.getByText('Voice settings saved.',{exact:true}).waitFor();
      await click(cap,'Close settings');
      await button(cap,'Unmute microphone').waitFor();
      await cap.waitForFunction(()=>!window.radioProbe().capture && !window.radioProbe().senders);
    };
    const keyed = async (filter=false)=>{
      await cap.waitForFunction(f=>window.radioProbe().senders===1 && (!f || window.radioProbe().filteredSenders===1),filter,{timeout:6000});
      await pilot.waitForFunction(()=>window.radioProbe().sounds>0,null,{timeout:7000});
    };
    const stopped = async () => {
      await cap.waitForFunction(()=>!window.radioProbe().senders && !window.radioProbe().capture && !window.radioProbe().filtered,null,{timeout:4000});
      await pilot.waitForFunction(()=>window.radioProbe().sounds===0,null,{timeout:4000});
    };
    await dockVoice();
    for (const [label,k] of [['PTT','Control+Shift+V'],['mute','F6'],['deafen','F7']]) {
      await click(cap,`Capture ${label} shortcut`);await cap.keyboard.press(k);
    }
    await cap.getByLabel('Noise suppression').selectOption('enhanced');
    await click(cap,'Test microphone');
    await cap.getByText(/Test complete.*discarded/).waitFor({timeout:12000});
    await stopped();await saveVoice();
    stage='Lounge enhanced hold';await click(cap,'Unmute microphone');
    await cap.keyboard.down('Control');await cap.keyboard.down('Shift');await cap.keyboard.down('v');
    await keyed(true);await cap.keyboard.up('v');await cap.keyboard.up('Shift');await cap.keyboard.up('Control');await stopped();
    await cap.keyboard.press('F7');await button(cap,'Undeafen').waitFor();await cap.keyboard.press('F7');
    await button(cap,'Unmute microphone').waitFor();await stopped();
    console.log('PASS: processed mic preview, local PTT chord, RNNoise receiver and deafen');
    stage='Lounge global PTT portal';
    portal = spawn('/usr/bin/python3', ['-IBu', '/portal_stub.py','--lounge'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const replies = createInterface({ input: portal.stdout })[Symbol.asyncIterator]();
    const key = line => portal.stdin.write(line + '\n');
    assert.equal((await replies.next()).value,'ready');
    await click(cap,'Enable global shortcuts');await button(cap,'Disable global shortcuts').waitFor();
    assert.equal((await replies.next()).value,'bound talk mute deafen');
    await click(cap,'Unmute microphone');await pilot.bringToFront();
    await cap.waitForFunction(async()=>!(await window.hailfreq.invoke('app:windowFocused')));
    key('talk down');await keyed(true);key('talk up');await stopped();
    key('mute down');key('mute up');await button(cap,'Unmute microphone').waitFor();
    await cap.bringToFront();await click(cap,'Disable global shortcuts');
    console.log('PASS: Lounge portal background hold, key up and mute');
    stage='Lounge toggle';await dockVoice();await inputMode('Toggle to talk');await saveVoice();
    await click(cap,'Unmute microphone');await cap.keyboard.press('Control+Shift+V');await keyed(true);
    await cap.keyboard.press('Control+Shift+V');await stopped();
    stage='Lounge open mic override';await dockVoice();
    await cap.getByRole('checkbox',{name:/Override defaults/}).check();
    await cap.getByRole('region',{name:'Talk room override'}).getByRole('radio',{name:'Open mic'}).check();
    await saveVoice();await click(cap,'Unmute microphone');await keyed(true);
    await cap.getByText('Open mic ON · Mute',{exact:true}).waitFor();
    await cap.evaluate(()=>window.failOutputProcessor());await stopped();await button(cap,'Unmute microphone').waitFor();
    console.log('PASS: toggle, room override open mic, processor failure stopped capture');
    stage='Lounge voice activation';await dockVoice();
    await cap.getByRole('checkbox',{name:/Override defaults/}).uncheck();
    await inputMode('Voice activation');await defaults.getByLabel('Automatic sensitivity').uncheck();
    await defaults.getByRole('slider').press('Home');await saveVoice();
    await cap.evaluate(()=>{window.testGate=true;});
    await click(cap,'Unmute microphone');await cap.waitForFunction(()=>window.radioProbe().filtered);
    await cap.waitForTimeout(550);assert.equal(await cap.evaluate(()=>window.radioProbe().senders),0);
    await cap.evaluate(()=>window.testLevel(1));await keyed(true);
    await cap.evaluate(()=>window.testLevel(0));
    await cap.waitForFunction(()=>!window.radioProbe().senders && window.radioProbe().capture,null,{timeout:5500});
    await cap.keyboard.press('F6');await stopped();
    await dockVoice();await inputMode('Hold to talk');await cap.getByLabel('Noise suppression').selectOption('standard');await saveVoice();
    await click(cap,'Disconnect from channel');await click(pilot,'Disconnect from channel');
    await button(cap,'Disconnect from channel').waitFor({state:'hidden'});
    await button(pilot,'Disconnect from channel').waitFor({state:'hidden'});
    await cap.evaluate(()=>window.beginStationChecks());
    console.log('PASS: filtered VAD silent start, speech, hangover and mute teardown');
    stage = 'organization';
    await Promise.all(pages.map(ops));
    await click(pilot,'Fleet organizations');
    assert.equal(await pilot.getByLabel('Your account ID').innerText(),uid('bravo'));
    await click(pilot,'Close organizations');
    await click(cap,'Fleet organizations');
    const manager=cap.getByRole('dialog',{name:'Fleet organizations'});
    await manager.getByLabel('Organization name').fill('Test Org');
    await click(manager,'Create private organization');
    const orgId=manager.getByLabel('Selected organization ID');
    await orgId.waitFor();
    const org=(await orgId.innerText()).trim();
    assert.match(org,/^!\S+$/);
    const address=manager.getByRole('searchbox',{name:'Find people'});
    await address.fill('@bravo:other.invalid');
    await manager.getByText(/No matching players to invite/).waitFor();
    assert.equal(await button(manager,'Invite @bravo:other.invalid').count(),0);
    async function chooseLocal(name){
      await address.fill(name);
      const found=button(manager,`Invite ${uid(name)}`);
      const direct=button(manager,`Review username ${name}`);
      await found.or(direct).first().waitFor();
      if(await found.isVisible()){
        console.log('Organizations: directory matched a new account');
        await found.click();
      }else{
        console.log('Organizations: server did not list a new account; used plain username');
        await direct.click();
      }
    }
    await chooseLocal('bravo');
    await click(manager,'Cancel invitation');
    assert.equal(await button(pilot,'Accept invite').count(),0);
    for(const [name,member] of [['bravo',pilot],['charlie',gunner]]) {
      stage=`organization invite ${name}`;
      await chooseLocal(name);
      const review=manager.getByRole('region',{name:'Confirm organization invitation'});
      const copy=await review.innerText();
      assert(copy.includes(uid(name))&&copy.includes(org));
      await click(review,'Send invitation');
      const line=manager.getByRole('listitem',{name:`Member ${uid(name)}`, exact:true});
      await line.getByText('Invited',{exact:true}).waitFor();
      await member.getByText(uid('alpha'),{exact:true}).first().waitFor();
      await accept(member,org);
      await line.getByText('Joined',{exact:true}).waitFor();
      await address.fill(name);
      assert.equal(await button(manager,`Invite ${uid(name)}`).count(),0);
      await address.fill('');
    }
    await click(manager,'Close organizations');
    await click(cap,'Fleet organizations');
    await manager.getByLabel('Managed organization').selectOption(org);
    assert.equal((await orgId.innerText()).trim(),org);
    await click(manager,'Close organizations');
    for(const p of pages) assert.equal(await p.evaluate(()=>window.radioProbe().calls),0);
    console.log('Organizations: desktop creation, cancellation, local invites, acceptance, reuse; no capture');
    stage = 'create operation';
    await cap.locator('button[title="New Operation"]').click();
    await cap.getByPlaceholder('Operation Alpha, Exercise Bravo…').fill('Flight');
    await cap.getByPlaceholder('Objectives, area of operations, notes…').fill('Private exercise');
    const firstStart = '2090-06-11T19:30';
    const revised = '2090-06-12T20:15';
    const moment = value => `${value}:00.000Z`; // private sandbox uses UTC
    stage = 'enable roll call';
    await cap.getByLabel('Enable crew RSVP and check-in', { exact:true }).check();
    await cap.getByLabel('Enable ship and squad leads',{exact:true}).check();
    await cap.locator('input[type=datetime-local]').fill(firstStart);
    await click(cap, 'Create operation');
    const {legacyOptions=0,legacyDrop=0}=bridges[0].counts;
    assert(legacyOptions + legacyDrop > 0);
    console.log(`PASS: native Matrix creation without registration (preflight 404=${legacyOptions}, dropped=${legacyDrop})`);
    await click(cap,'Fleet organizations');
    await click(manager,'Invite crew to Flight');
    const groupPicker=cap.getByRole('dialog',{name:'Invite crew'});
    await groupPicker.getByLabel('Find crew').fill('BrA');
    assert.equal(await groupPicker.getByLabel(`Select ${uid('charlie')}`).count(),0);
    await click(groupPicker,`Invite ${uid('bravo')} to Flight`);
    await click(groupPicker,'Back to selection');
    await click(groupPicker,'Cancel');
    await click(cap, 'Invite crew to Flight');
    const picker = cap.getByRole('dialog',{name:'Invite crew'});
    const source = picker.getByLabel('Choose members from');
    await source.selectOption('');
    stage = 'local matches during directory outage';
    const directoryPath='**/_matrix/client/v3/user_directory/search';
    const unavailable=route=>route.fulfill({status:503,body:''});
    await cap.route(directoryPath,unavailable);
    try {
      await picker.getByLabel('Find crew').fill('BrA');
      await picker.getByText('Server search failed. Showing known players only.',{exact:true}).waitFor();
    } finally {
      await cap.unroute(directoryPath,unavailable);
    }
    await picker.getByLabel(`Select ${uid('bravo')}`).check();
    await source.selectOption(org);
    assert(await button(picker,'Review invitations').isDisabled());
    for (const name of ['bravo', 'charlie']) {
      stage = `invite ${name}`;
      await picker.getByLabel(`Select ${uid(name)}`).check();
    }
    await click(picker,'Review invitations');
    await click(picker,'Back to selection');
    assert.equal(await button(pilot,'Accept invite').count(),0);
    await click(picker,'Review invitations');
    for(const name of ['bravo','charlie']) await picker.getByText(uid(name),{exact:true}).waitFor();
    await click(picker,'Send 2 invitations');
    await picker.getByText('2 invitations sent.',{exact:true}).waitFor();
    await click(picker,'Done');
    stage = 'accept operation';
    await Promise.all([pilot, gunner].map(async p => { await accept(p, 'Flight'); await select(p); }));
    assert.equal(await button(pilot,'Invite crew to Flight').count(),0);
    await click(cap,'Invite crew to Flight');
    await picker.getByLabel('Choose members from').selectOption(org);
    for(const name of ['bravo','charlie']) await picker.getByText(uid(name),{exact:true}).locator('../..').getByText('Joined',{exact:true}).waitFor();
    await click(picker,'Cancel');
    console.log('Organizations: crew picker, directory fallback, cancellation, invitation receipt and joined status');
    stage = 'integrated operations navigation';
    for(const p of pages){
      const navigation=p.getByRole('complementary',{name:'Operations navigation'});
      await navigation.locator('button[title="Flight"][aria-current=page]').waitFor();
      await click(p,'Briefing');
      const briefing=p.getByRole('dialog',{name:'Operation briefing'});
      await briefing.getByText('Private exercise',{exact:true}).waitFor();
      await click(briefing,'Close briefing');
      await click(p,'Standby only');
      await click(p,'All crew');
    }
    stage='event card to desk';
    await pilot.locator('button[title="Lounge"]').click();
    await pilot.getByLabel('Message input for general').waitFor();
    await pilot.locator('.hf-context').getByText('Flight',{exact:true}).waitFor();
    await click(pilot,'Open fleet signup');
    await button(pilot,'Going').waitFor();
    console.log('PASS: community navigation, remembered chat, calendar, hangar and event handoff');
    stage = 'crew RSVP';
    const rollSeat = (p, who) => p.getByRole('listitem', { name: `Attendance for ${uid(who)}`, exact:true });
    await click(pilot, 'Going');
    await rollSeat(cap, 'bravo').getByText('Going',{exact:true}).waitFor();
    await click(gunner, 'Maybe');
    await rollSeat(cap, 'charlie').getByText('Maybe',{exact:true}).waitFor();
    assert.equal(await button(pilot,'Check in').count(),0);
    stage = 'hangar and operation offer';
    const hangar = page => page.getByRole('dialog',{name:'My hangar',exact:true});
    const bay=hangar(pilot);
    await click(pilot,'My hangar');
    await click(bay,'Add ship');
    await bay.getByLabel('Ship model',{exact:true}).fill('gal');
    await click(bay,'RSI Galaxy');
    await bay.getByLabel('Call sign',{exact:true}).fill('Atlas');
    await bay.getByLabel('Configuration name').fill('Private patrol');
    await click(bay,'Use suggestions');
    await click(bay,'New configuration');
    await bay.getByLabel('Configuration name').fill('Rescue');
    await click(bay,'Add position');
    await bay.getByLabel('Position 1',{exact:true}).fill('Medic');
    await click(bay,'Required 1');
    await click(bay,'Save ship');
    await button(bay,'Edit Atlas').waitFor();
    assert.equal(await button(bay,'Review offer').count(),0);
    await click(bay,'Close hangar');
    await click(pilot,'Bring a ship');
    await bay.getByLabel('Configuration for Atlas').selectOption({label:'Rescue'});
    await click(bay,'Review offer');
    await click(bay,'Back');
    assert.equal(await rollSeat(cap,'bravo').getByText('Atlas').count(),0);
    await click(bay,'Review offer');
    await click(bay,'Offer to Flight');
    const offered=rollSeat(cap,'bravo').getByText('Atlas',{exact:true});
    await offered.waitFor();
    await click(cap,'Ship offers');
    assert.equal(await rollSeat(cap,'charlie').count(),0);
    const offerText=await rollSeat(cap,'bravo').innerText();
    assert(offerText.includes('RSI Galaxy') && offerText.includes('Medic (required)'));
    assert(!/Private patrol|Rescue|Gunner Front/.test(offerText));
    await click(cap,'My hangar');
    await hangar(cap).getByText('No ships saved',{exact:true}).waitFor();
    await click(hangar(cap),'Close hangar');
    await click(pilot,'Withdraw ship');
    await offered.waitFor({state:'detached'});
    await cap.getByText('No ships offered yet.',{exact:true}).waitFor();
    await click(cap,'All crew');
    console.log('Desk: local hangar, isolated inventory, explicit crew snapshot, withdrawal');
    stage = 'volunteer for a role';
    const roleChoice=pilot.getByRole('combobox',{name:'Preferred role',exact:true});
    await roleChoice.selectOption('Ship lead');
    assert.equal(await rollSeat(cap,'bravo').getByText('Wants Ship lead').count(),0);
    await click(pilot,'Share preference');
    await rollSeat(cap,'bravo').getByText('Wants Ship lead',{exact:true}).waitFor();
    stage = 'find crew on roll call';
    const findCrew=cap.getByRole('searchbox',{name:'Filter roll call'});
    await findCrew.fill(uid('bravo'));
    await rollSeat(cap,'bravo').getByText('Wants Ship lead',{exact:true}).waitFor();
    await findCrew.fill('ship lead');
    assert.equal(await rollSeat(cap,'charlie').count(),0);
    await rollSeat(cap,'bravo').getByText('Wants Ship lead',{exact:true}).waitFor();
    await findCrew.fill('BrA');
    assert.equal(await rollSeat(cap,'charlie').count(),0);
    await rollSeat(cap,'bravo').getByText('Going',{exact:true}).waitFor();
    await findCrew.fill('');
    await rollSeat(cap,'charlie').getByText('Maybe',{exact:true}).waitFor();
    for (const p of pages) await click(p,'Fleet setup');
    console.log('Operations: organization joined, operation created and invitations accepted');
    stage = 'delegate and activate';
    // Setup remains mounted across desk views.
    await assign(cap, org, pilot, gunner);
    console.log('Roster: two ships, three seats, private crew and orders rooms activated');
    stage = 'assigned roll call';
    for(const p of pages) await click(p,'Roll call');
    await click(pilot,'View my crew');
    await rollSeat(pilot,'charlie').waitFor();
    assert.equal(await rollSeat(pilot,'alpha').count(),0);
    await click(pilot,'All crew');
    await click(pilot,'Open radio desk');
    assert.equal(await button(pilot,'Join muted').count(),0);
    await click(pilot,'Roll call');
    console.log('Desk: event navigation, briefing, offer and crew filters, radio preview without joining');
    await click(pilot,'Check in');
    await rollSeat(cap,'bravo').getByText('Checked in',{exact:true}).waitFor();
    await rollSeat(cap,'bravo').getByText('Ship lead',{exact:true}).waitFor();
    await rollSeat(cap,'bravo').getByText('Wants Ship lead',{exact:true}).waitFor();
    await roleChoice.selectOption('Engineer');
    await click(pilot,'Share preference');
    await rollSeat(cap,'bravo').getByText('Wants Engineer',{exact:true}).waitFor();
    await rollSeat(cap,'bravo').getByText('Checked in',{exact:true}).waitFor();
    await rollSeat(cap,'bravo').getByText('Ship lead',{exact:true}).waitFor();
    await click(pilot,'Clear preference');
    await rollSeat(cap,'bravo').getByText('Wants Engineer',{exact:true}).waitFor({state:'detached'});
    await rollSeat(cap,'bravo').getByText('Checked in',{exact:true}).waitFor();
    console.log('Desk: role volunteering, hidden RSVP conflict, explicit draft adoption, checked-in edit and removal');
    await click(pilot,'Undo check-in');
    await rollSeat(cap,'bravo').getByText('Going',{exact:true}).waitFor();
    await click(pilot,'Check in');
    await rollSeat(cap,'bravo').getByText('Checked in',{exact:true}).waitFor();
    for(const p of pages) assert.equal(await p.evaluate(() => window.radioProbe().calls),0);
    console.log('Desk: independent crew RSVPs and check-in, reversal and cross-client sync without capture');
    for (const [i, p] of pages.entries()) {
      stage = `join ${stations[i].name}`;
      await join(p, ['alpha', 'bravo', 'charlie'][i]);
    }
    stage = 'calendar during connected radio';
    const calendar = async (p, value) => {
      await click(p, 'Operations calendar');
      const dialog = p.getByRole('dialog', {name:'Operations calendar'});
      await dialog.locator(`time[datetime="${moment(value)}"]`).waitFor();
      return dialog;
    };
    const viewer = await calendar(pilot, firstStart);
    assert.equal(await button(viewer, 'Edit start').count(), 0);
    const editor = await calendar(cap, firstStart);
    await click(editor, 'Edit start');
    await editor.locator('input[type=datetime-local]').fill(revised);
    await click(editor, 'Save start');
    for (const dialog of [editor, viewer]) {
      await dialog.locator(`time[datetime="${moment(revised)}"]`).waitFor();
      await click(dialog, 'Close calendar');
    }
    for (const p of pages) {
      await status(p, 'Connected · encrypted');
      assert.equal(await p.evaluate(() => window.radioProbe().calls), 0);
    }
    console.log('Calendar: scheduled creation, read-only pilot and reschedule while connected without capture');
    stage = 'connected desk';
    assert(await button(pilot.locator('.hf-servers'),'Messages').isDisabled());
    await pilot.getByText(/Leaving the operation desk disconnects/).waitFor();
    await click(pilot,'Briefing');
    await click(pilot,'Close briefing');
    await status(pilot,'Connected · encrypted');
    await click(pilot, 'Roll call');
    await rollSeat(pilot,'bravo').getByText('No reply',{exact:true}).waitFor();
    await click(pilot,'Going');
    await click(pilot,'Check in');
    await rollSeat(pilot,'bravo').getByText('Checked in',{exact:true}).waitFor();
    await rollSeat(pilot,'charlie').getByText('No reply',{exact:true}).waitFor();
    await click(pilot,'Radio desk');
    await status(pilot, 'Connected · encrypted');
    console.log('Desk: schedule reset, recheck and radio navigation while connected');
    stage = 'local roster';
    const peer = pilot.getByLabel(`crew status for ${uid('charlie')}`);
    await peer.getByText('Connected', { exact:true }).waitFor();
    await peer.getByText('Gunner', { exact:true }).waitFor();
    await pilot.getByLabel(`orders status for ${uid('alpha')}`).getByText('Not monitoring').waitFor();
    assert.equal(await gunner.getByLabel(`orders status for ${uid('alpha')}`).count(), 0);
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
    const bind = async (page, routes) => {
      await click(page, 'Set up global PTT');
      await click(page, 'Enable global PTT');
      await button(page, 'Disable global PTT').waitFor();
      assert.equal((await replies.next()).value, `bound ${routes}`);
    };
    await bind(cap, 'crew orders');
    assert.deepEqual(await cap.locator('fieldset kbd').allTextContents(), ['F8', 'F9']);
    key('crew down');
    await cap.getByText('Held · muted', { exact: true }).waitFor();
    assert.equal(await cap.evaluate(() => window.radioProbe().calls), 0);
    key('crew up');
    await cap.getByText('Held · muted', { exact: true }).waitFor({ state: 'hidden' });
    console.log('Global PTT: private portal, publish-only choices and muted key check without capture');
    stage = 'monitor orders';
    const sends = () => bridges.map((b,i) => b.counts.encrypted-loungeSends[i]);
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
    stage = 'desk mute while connected';
    await click(cap,'Roll call');
    await click(cap,'Mute');
    await cap.locator('footer').getByText(/Flag · MUTED/).waitFor();
    await click(cap,'Radio desk');
    await displayed(cap, 'MUTED');
    await click(cap,'Unmute');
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
    await peer.getByText(/Receiving|Speaking/).waitFor();
    console.log('Fleet: drag transfer, roles, listener selection, crew presence and incoming track confirmed');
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
    await click(back,'My hangar');
    await button(hangar(back),'Edit Atlas').waitFor();
    await hangar(back).getByLabel('Configuration for Atlas').selectOption({label:'Rescue'});
    await click(hangar(back),'Close hangar');
    console.log('Restart: personal hangar and crew configurations restored');
    await select(back);
    await status(back, 'Disconnected · microphone off');
    await rollSeat(back,'bravo').getByText('Checked in',{exact:true}).waitFor();
    assert.equal(await back.evaluate(() => window.radioProbe().calls), 0);
    stage = 'calendar on restart';
    const recovered = await calendar(back, revised);
    const changes = await calendar(cap, revised);
    await click(changes, 'Edit start');
    await click(changes, 'Remove time');
    await click(changes, 'Confirm removal');
    await click(recovered, 'Unscheduled');
    for (const dialog of [changes, recovered]) {
      await dialog.getByText('Time TBD', {exact:true}).waitFor();
      await click(dialog, 'Close calendar');
    }
    await status(cap, 'Connected · encrypted');
    console.log('Calendar: pilot recovered revised start on restart and received commander removal');
    await rollSeat(back,'bravo').getByText('No reply',{exact:true}).waitFor();
    stage = 'restart join';
    await join(back, 'bravo', true);
    await button(back, 'Stop listening to orders').waitFor();
    console.log('Briefing: checked audiences, one-time orders opt-in, recheck reset and muted join without capture');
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
    await button(back, 'Stop listening to orders').waitFor();
    await talk(cap, 'orders');
    await sound(back, 1);
    await bind(gunner, 'crew');
    key('crew down');
    await sound(back, 2);
    await measure(true, true);

    loungeSends[1]=0; // Pilot counters restarted; Lounge sends were in the previous process.
    assert.deepEqual(sends(), [2, 0, 0]); // Pilot request counters reset on restart.
    assert.equal(await back.evaluate(() => window.radioProbe().calls), 0);
    assert.equal(await gunner.evaluate(() => window.radioProbe().received), 0);
    console.log('Restart: same pilot device rejoined muted, both original talkers decoded again');
    assert.equal(bridges[1].counts.attempts, 0);
    stage = 'membership loss';
    await leaveOrganization(gunner, accounts[2].id, org);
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
    await click(cap,'Fleet setup');
    await click(back,'Fleet setup');
    const solo = await circuit(back, 'Relief crew');
    await cap.getByText('Assign crew', { exact: true }).click();
    await cap.getByText('Fleet templates', { exact: true }).click();
    assert.equal(await cap.getByLabel('Saved template').inputValue(), 'Patrol');
    await click(cap, 'Delete');
    await click(cap, 'Delete template');
    await cap.getByText('Template deleted.', { exact: true }).waitFor();
    await cap.getByLabel(`Move ${uid('charlie')}`).selectOption('');
    assert.equal(await cap.getByLabel('Room for Escort').inputValue(), '');
    await cap.getByLabel('Room for Escort').fill(solo);
    await click(cap, 'Activate roster');
    await status(cap, 'Roster activated.');
    stage = 'rotation';
    await click(cap,'Roll call');
    await click(back,'Roll call');
    await join(cap, 'alpha');
    await join(back, 'bravo');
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
      return empty && !Object.keys(localStorage).some(k => k.startsWith('hf.station.mix.') || k.startsWith('hf.hangar.v1:')) && !(await indexedDB.databases()).some(db => db.name?.startsWith('hf-v1-'));
    }, accounts[1].id));
    console.log('Logout: homeserver confirmed sign-out, credential and both Matrix databases removed');
  } catch (err) {
    if (stage.startsWith('Lounge meter')) {
      const phase = await pages[0].evaluate(()=>{
        const el=document.querySelector('.hf-console');
        return [el?.getAttribute('data-phase'),el?.querySelector('[role=meter]')?.getAttribute('aria-valuenow'),
          el?.querySelector('[role=tooltip]')?.textContent.includes('EncryptionActive'),document.querySelectorAll('.hf-speaking-bars').length];
      });
      console.log('FAIL: local meter phase, level, encrypted, speakers',JSON.stringify(phase));
    }
    const line = err.stack?.match(/radio\.mjs:(\d+):/)?.[1];
    console.log(`FAIL: radio stage=${stage} line=${line} kind=${err.name}`);
    for (const p of pages) {
      const diagnostic = await p.evaluate(() => {
        const text = document.body.innerText;
        return { ui: ['Radio stopped', 'No station.', 'Station interrupted', 'check assignment to rejoin', 'Connected · encrypted', 'Roster activated',
          'Ship radio', 'Matrix invitations', 'No operations yet', 'Setup failed', 'Could not join', 'rate limit', 'Circuit sync incomplete',
          'Invite to Flight', 'No matching', 'TRANSMITTING', 'Set up General', 'Channels created', 'Setup didn’t finish', 'General Voice', 'Channel guide', 'Your nets', 'Voice unavailable', 'Message input', 'Create both channels', 'First transmission', 'Add a channel', 'logistics', 'Briefing room','Not all invitations','Waiting for all','Finish voice setup','Voice access updated','Ready on General','Accept invite','Could not refresh','Invite to net','Open #general'].filter(x => text.includes(x)), audio: window.radioProbe?.() };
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
