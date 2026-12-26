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

async function assign(cap, org, pilot, gunner, crew) {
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
  await cap.getByLabel('Room for Escort').fill(crew);
  await cap.getByLabel(`Drag ${uid('charlie')}`).dragTo(cap.getByRole('region', {name:'Ship Escort'}));
  assert.equal(await cap.getByLabel(`Move ${uid('charlie')}`).inputValue(), 'Escort');
  assert.equal(await cap.getByLabel('Room for Escort').inputValue(), '');
  await cap.getByLabel('Room for Escort').fill(crew);
  await cap.getByLabel(`Role for ${uid('charlie')}`).fill('Gunner');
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
  await cap.getByLabel('Room for Escort').fill(crew);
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
  await cap.getByLabel('Room for Escort').fill(crew);
  await cap.getByLabel('Choose crew room', { exact: true }).selectOption(flag);
  await cap.getByLabel('Choose orders room', { exact: true }).selectOption(orders);
  console.log('Templates: saved, canceled, restored roles and reselected both private routes');
  await click(cap, 'Activate roster');
  await status(cap, 'Roster activated.');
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
    await cap.locator('input[type=datetime-local]').fill(firstStart);
    await click(cap, 'Create operation');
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
    stage = 'crew RSVP';
    const rollSeat = (p, who) => p.getByRole('listitem', { name: `Attendance for ${uid(who)}`, exact:true });
    await click(pilot, 'Going');
    await rollSeat(cap, 'bravo').getByText('Going',{exact:true}).waitFor();
    await click(gunner, 'Maybe');
    await rollSeat(cap, 'charlie').getByText('Maybe',{exact:true}).waitFor();
    assert.equal(await button(pilot,'Check in').count(),0);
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
    stage = 'private circuits';
    const crew = await circuit(pilot, 'Escort crew', 'charlie');
    await accept(gunner, crew);


    stage = 'activate';
    // Setup remains mounted across desk views.
    await assign(cap, org, pilot, gunner, crew);
    console.log('Roster: two ships, three seats, private crew and orders rooms activated');
    stage = 'assigned roll call';
    for(const p of pages) await click(p,'Roll call');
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
    await pilot.getByText(/Leaving the operation desk disconnects/).waitFor();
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