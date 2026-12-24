// Virtual audio only. This file is mounted in the disposable Electron sandbox.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const sink = 'hf_pilot';
const rate = 48000;
const tones = { alpha: 520, charlie: 940 };
const pulse = (...args) => execFileSync('pactl', args, {
  encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
}).trim();

function tone(name, hz) {
  const wave = Buffer.alloc(44 + rate * 2);
  wave.write('RIFF');
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(rate, 24);
  wave.writeUInt32LE(rate * 2, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(rate * 2, 40);
  for (let i = 0; i < rate; i++) {
    const phase = 2 * Math.PI * i / rate;
    wave.writeInt16LE(Math.round((6000 + 3000 * Math.cos(phase * 4)) * Math.sin(phase * hz)), 44 + 2 * i);
  }
  writeFileSync(`/tmp/bench/${name}.wav`, wave, { flag: 'wx', mode: 0o600 });
}

export async function setup(children) {
  assert.equal(process.env.XDG_RUNTIME_DIR, '/run/private');
  assert.equal(process.env.HOME, '/tmp/bench');
  assert(!existsSync('/dev/snd') && !existsSync('/run/private/pulse/native'));
  process.env.PULSE_SERVER = 'unix:/run/private/pulse/native';
  for (const name of ['pipewire', 'wireplumber', 'pipewire-pulse']) {
    children.push(spawn(name, [], { stdio: 'ignore' }));
  }
  for (let i = 0; i < 60; i++) {
    await delay(100);
    try { if (pulse('list', 'short', 'sinks')) break; } catch { /* not ready */ }
  }
  pulse('load-module', 'module-null-sink', `sink_name=${sink}`, 'rate=48000', 'channels=2');
  pulse('set-default-sink', sink);
  assert.equal(pulse('get-default-sink'), sink);
  for (const [name, hz] of Object.entries(tones)) tone(name, hz);
}

// Correlate independent short windows so Opus phase shifts and jitter do not
// cancel the signal. Discard all samples; retain only per-channel levels.
function level(data, hz, channel) {
  const windows = [];
  const width = rate / 20;
  for (let offset = 0; offset + width * 4 <= data.length; offset += width * 4) {
    let sine = 0, cosine = 0;
    for (let i = 0; i < width; i++) {
      const phase = 2 * Math.PI * hz * i / rate;
      const x = data.readInt16LE(offset + i * 4 + channel * 2);
      sine += x * Math.sin(phase);
      cosine += x * Math.cos(phase);
    }
    windows.push(2 * Math.hypot(sine, cosine) / width);
  }
  windows.sort((a, b) => a - b);
  return Math.round(windows[Math.floor(windows.length / 2)]);
}

export async function measure(orders, crew) {
  assert.equal(process.env.PULSE_SERVER, 'unix:/run/private/pulse/native');
  assert.equal(pulse('get-default-sink'), sink);
  const monitor = spawn('parec', [`--device=${sink}.monitor`, '--raw', '--format=s16le',
    '--rate=48000', '--channels=2', '--latency-msec=30'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const timeout = setTimeout(() => monitor.kill(), 4000);
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of monitor.stdout) {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= rate * 4) break;
    }
  } finally {
    clearTimeout(timeout);
    monitor.kill();
  }
  assert(size >= rate * 4);
  const data = Buffer.concat(chunks).subarray(-rate * 2);
  const stereo = Object.values(tones).map(hz => [level(data, hz, 0), level(data, hz, 1)]);
  const levels = stereo.map(pair => Math.max(...pair));
  console.log(`Output: pilot orders=${levels[0]} crew=${levels[1]} (PCM amplitude)`);
  for (const [i, expected] of [orders, crew].entries()) {
    assert(expected ? levels[i] > 100 : levels[i] < 30);
  }
  return { orders: levels[0], crew: levels[1], stereo };
}
