import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const dsp = createRequire(import.meta.url)('../audio-dsp.js');

test('synthesizes reproducible 3.6s podcast demo take with usable amplitude', () => {
  const demo = dsp.synthesizeDemoTake(48000);
  assert.equal(demo.sampleRate, 48000);
  assert.equal(demo.samples.length, Math.floor(48000 * 3.6));
  const m = dsp.computeMetrics(demo.samples);
  assert.ok(m.peak > 0.15 && m.peak < 0.95, `unexpected peak ${m.peak}`);
  assert.ok(m.rms > 0.02, `unexpected rms ${m.rms}`);
  assert.equal(m.clips, 0);
});

test('high-pass filter strongly attenuates 50 Hz rumble while preserving 1 kHz voice', () => {
  const sr = 48000;
  const len = sr;
  const low = new Float32Array(len);
  const voice = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    low[i] = 0.5 * Math.sin((2 * Math.PI * 50 * i) / sr);
    voice[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / sr);
  }
  const lowAfter = dsp.applyPodcastChain(low, sr, { highpass: true, highpassHz: 80, denoise: false, voiceEq: false, limiter: false, normalize: false, gainDb: 0 });
  const voiceAfter = dsp.applyPodcastChain(voice, sr, { highpass: true, highpassHz: 80, denoise: false, voiceEq: false, limiter: false, normalize: false, gainDb: 0 });
  const tailLowRms = dsp.computeMetrics(lowAfter.subarray(sr >> 1)).rms;
  const tailVoiceRms = dsp.computeMetrics(voiceAfter.subarray(sr >> 1)).rms;
  assert.ok(tailLowRms < 0.12, `expected 50Hz attenuated below 0.12 RMS, got ${tailLowRms}`);
  assert.ok(tailVoiceRms > 0.32, `expected 1kHz preserved above 0.32 RMS, got ${tailVoiceRms}`);
});

test('adaptive denoise lowers quiet room floor in pauses', () => {
  const sr = 48000;
  const demo = dsp.synthesizeDemoTake(sr);
  const quietRaw = demo.samples.subarray(0, Math.floor(sr * 0.25));
  const processed = dsp.applyPodcastChain(demo.samples, sr, {
    highpass: true,
    highpassHz: 80,
    denoise: true,
    voiceEq: false,
    limiter: true,
    normalize: false,
    gainDb: 0
  });
  const quietProc = processed.subarray(0, Math.floor(sr * 0.25));
  assert.ok(dsp.computeMetrics(quietProc).rms < dsp.computeMetrics(quietRaw).rms * 0.45);
});

test('soft limiter clamps hot input safely below clipping threshold', () => {
  const sr = 48000;
  const hot = new Float32Array(2048);
  for (let i = 0; i < hot.length; i++) hot[i] = 2.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
  const limited = dsp.applyPodcastChain(hot, sr, { highpass: false, denoise: false, voiceEq: false, limiter: true, normalize: false, gainDb: 0 });
  const m = dsp.computeMetrics(limited);
  assert.ok(m.peak < dsp.CLIP_THRESHOLD, `expected peak below clip threshold, got ${m.peak}`);
  assert.equal(m.clips, 0);
});

test('encodeWav writes valid RIFF/WAVE 16-bit PCM header for mono and stereo', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const mono = dsp.encodeWav(samples, 48000, 1);
  const mv = new DataView(mono);
  const ascii = (dv, off, n) => String.fromCharCode(...new Uint8Array(dv.buffer, off, n));
  assert.equal(ascii(mv, 0, 4), 'RIFF');
  assert.equal(ascii(mv, 8, 4), 'WAVE');
  assert.equal(ascii(mv, 12, 4), 'fmt ');
  assert.equal(mv.getUint16(20, true), 1);
  assert.equal(mv.getUint16(22, true), 1);
  assert.equal(mv.getUint32(24, true), 48000);
  assert.equal(mv.getUint16(34, true), 16);
  assert.equal(ascii(mv, 36, 4), 'data');
  assert.equal(mv.getUint32(40, true), samples.length * 2);
  assert.equal(mono.byteLength, 44 + samples.length * 2);

  const stereo = dsp.encodeWav(samples, 44100, 2);
  const sv = new DataView(stereo);
  assert.equal(sv.getUint16(22, true), 2);
  assert.equal(sv.getUint32(24, true), 44100);
  assert.equal(stereo.byteLength, 44 + samples.length * 4);
});

test('format helpers output stable human-readable values', () => {
  assert.equal(dsp.formatTimecode(0), '00:00.0');
  assert.equal(dsp.formatTimecode(63.4), '01:03.4');
  assert.equal(dsp.formatTimecode(3665), '1:01:05');
  assert.equal(dsp.formatDb(-Infinity), '-∞ dB');
  assert.equal(dsp.formatDb(-12.34), '-12.3 dB');
  assert.equal(dsp.formatBytes(512), '512 B');
  assert.equal(dsp.formatBytes(2048), '2.0 KB');
  assert.equal(dsp.formatBytes(2 * 1024 * 1024), '2.0 MB');
});
