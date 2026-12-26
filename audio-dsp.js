'use strict';

// Pure-JS, zero-dependency audio DSP & WAV encoder for Pod Recorder.
// Works identically in browsers, file:// offline bundles, and Node.js tests.
(function (root) {
  const CLIP_THRESHOLD = 0.966; // ~ -0.3 dBFS
  const MIN_DB = -60;
  const MAX_DB = 0;

  function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
  }

  function linearToDb(linear) {
    if (!Number.isFinite(linear) || linear <= 1e-5) return -Infinity;
    return 20 * Math.log10(linear);
  }

  function dbToLinear(db) {
    if (!Number.isFinite(db)) return 0;
    return Math.pow(10, db / 20);
  }

  function formatDb(db) {
    if (!Number.isFinite(db) || db <= MIN_DB) return '-∞ dB';
    return (db >= -0.05 ? '0.0' : db.toFixed(1)) + ' dB';
  }

  function formatTimecode(seconds) {
    const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const mins = Math.floor(safe / 60);
    const secs = Math.floor(safe % 60);
    const tenths = Math.floor((safe * 10) % 10);
    if (mins >= 60) {
      const hrs = Math.floor(mins / 60);
      const remMins = mins % 60;
      return String(hrs) + ':' + String(remMins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
    }
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0') + '.' + tenths;
  }

  function formatBytes(bytes) {
    const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
    if (safe < 1024) return safe + ' B';
    if (safe < 1024 * 1024) return (safe / 1024).toFixed(1) + ' KB';
    return (safe / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function estimateWavBytes(sampleCount, channels = 1) {
    const ch = channels === 2 ? 2 : 1;
    return 44 + Math.max(0, Math.floor(sampleCount)) * ch * 2;
  }

  function computeMetrics(samples) {
    let peak = 0;
    let sumSq = 0;
    let clips = 0;
    const len = samples ? samples.length : 0;
    for (let i = 0; i < len; i++) {
      const v = samples[i];
      if (!Number.isFinite(v)) continue;
      const a = Math.abs(v);
      if (a > peak) peak = a;
      if (a >= CLIP_THRESHOLD) clips++;
      sumSq += v * v;
    }
    const rms = len > 0 ? Math.sqrt(sumSq / len) : 0;
    return {
      peak,
      rms,
      peakDb: linearToDb(peak),
      rmsDb: linearToDb(rms),
      clips
    };
  }

  // Biquad coefficient builders (Audio EQ Cookbook, RBJ)
  function highpassCoeffs(sampleRate, cutoffHz, q = 0.70710678) {
    const w0 = (2 * Math.PI * clamp(cutoffHz, 20, sampleRate * 0.4)) / sampleRate;
    const cosw0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    return {
      b0: ((1 + cosw0) / 2) / a0,
      b1: (-(1 + cosw0)) / a0,
      b2: ((1 + cosw0) / 2) / a0,
      a1: (-2 * cosw0) / a0,
      a2: (1 - alpha) / a0
    };
  }

  function peakingCoeffs(sampleRate, freqHz, gainDb, q = 1.0) {
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * clamp(freqHz, 40, sampleRate * 0.45)) / sampleRate;
    const cosw0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha / A;
    return {
      b0: (1 + alpha * A) / a0,
      b1: (-2 * cosw0) / a0,
      b2: (1 - alpha * A) / a0,
      a1: (-2 * cosw0) / a0,
      a2: (1 - alpha / A) / a0
    };
  }

  function runBiquad(input, c, output) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const len = input.length;
    for (let i = 0; i < len; i++) {
      const x = Number.isFinite(input[i]) ? input[i] : 0;
      const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      x2 = x1; x1 = x;
      y2 = y1; y1 = y;
      output[i] = y;
    }
    return output;
  }

  function softLimitSample(x) {
    // Smooth knee limiter keeping output cleanly below -0.5 dBFS (~0.944)
    const ceiling = 0.944;
    const knee = 0.65;
    const ax = Math.abs(x);
    if (ax <= knee) return x;
    const sign = x < 0 ? -1 : 1;
    const excess = (ax - knee) / (ceiling - knee);
    return sign * (knee + (ceiling - knee) * Math.tanh(excess));
  }

  // Noise reduction: smooth RMS-envelope expander/gate (zero heavy ML models).
  function applyAdaptiveDenoise(buffer, sampleRate, strength = 0.65) {
    const len = buffer.length;
    if (len < 64) return buffer;
    // Estimate noise floor from quietest 20% of 20ms frames
    const frameLen = Math.max(128, Math.floor(sampleRate * 0.02));
    const frameRms = [];
    for (let start = 0; start < len; start += frameLen) {
      const end = Math.min(len, start + frameLen);
      let sum = 0;
      for (let i = start; i < end; i++) sum += buffer[i] * buffer[i];
      frameRms.push(Math.sqrt(sum / (end - start)));
    }
    const sorted = frameRms.slice().sort((a, b) => a - b);
    const floorIdx = Math.max(0, Math.min(sorted.length - 1, Math.floor(sorted.length * 0.18)));
    const estimatedFloor = clamp(sorted[floorIdx] * 1.45, 0.0025, 0.04);
    const threshold = estimatedFloor * (1.2 + strength * 0.9);
    const maxAtten = clamp(1 - strength * 0.88, 0.12, 0.85);

    const attackCoeff = Math.exp(-1 / (sampleRate * 0.008));  // 8ms fast open
    const releaseCoeff = Math.exp(-1 / (sampleRate * 0.14));  // 140ms gentle tail
    let env = 0;
    let gain = 1;
    for (let i = 0; i < len; i++) {
      const absX = Math.abs(buffer[i]);
      env = absX > env
        ? attackCoeff * env + (1 - attackCoeff) * absX
        : releaseCoeff * env + (1 - releaseCoeff) * absX;
      let targetGain = 1;
      if (env < threshold) {
        const ratio = env / threshold;
        targetGain = maxAtten + (1 - maxAtten) * (ratio * ratio);
      }
      const coeff = targetGain > gain ? attackCoeff : releaseCoeff;
      gain = coeff * gain + (1 - coeff) * targetGain;
      buffer[i] *= gain;
    }
    return buffer;
  }

  function applyPodcastChain(input, sampleRate, settings = {}) {
    const out = new Float32Array(input.length);
    const gainLin = dbToLinear(Number.isFinite(settings.gainDb) ? settings.gainDb : 0);
    for (let i = 0; i < input.length; i++) {
      const s = Number.isFinite(input[i]) ? input[i] : 0;
      out[i] = s * gainLin;
    }
    if (settings.bypass) return out;

    if (settings.highpass) {
      const hz = settings.highpassHz === 120 ? 120 : 80;
      const hp1 = highpassCoeffs(sampleRate, hz, 0.7071);
      const hp2 = highpassCoeffs(sampleRate, hz, 0.7071);
      runBiquad(out, hp1, out);
      runBiquad(out, hp2, out);
    }

    if (settings.denoise) {
      applyAdaptiveDenoise(out, sampleRate, 0.72);
    }

    if (settings.voiceEq) {
      // Subtle podcast warmth: cut boxiness at 280Hz, add clarity at 3.2kHz
      runBiquad(out, peakingCoeffs(sampleRate, 280, -1.6, 1.1), out);
      runBiquad(out, peakingCoeffs(sampleRate, 3200, 1.8, 0.9), out);
    }

    if (settings.normalize) {
      let peak = 0;
      let sumSq = 0;
      for (let i = 0; i < out.length; i++) {
        const a = Math.abs(out[i]);
        if (a > peak) peak = a;
        sumSq += out[i] * out[i];
      }
      const rms = out.length ? Math.sqrt(sumSq / out.length) : 0;
      if (rms > 0.002 && peak > 0.005) {
        const targetRms = dbToLinear(-18);
        const maxPeakGain = dbToLinear(-1.5) / peak;
        const normGain = clamp(targetRms / rms, 0.25, Math.min(maxPeakGain, 6.0));
        for (let i = 0; i < out.length; i++) out[i] *= normGain;
      }
    }

    if (settings.limiter) {
      for (let i = 0; i < out.length; i++) out[i] = softLimitSample(out[i]);
    } else {
      for (let i = 0; i < out.length; i++) out[i] = clamp(out[i], -1, 1);
    }

    return out;
  }

  function chunksToFloat32(chunks, totalSamples) {
    const out = new Float32Array(totalSamples);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      for (let j = 0; j < c.length && offset < totalSamples; j++) {
        out[offset++] = c[j] / 32768;
      }
    }
    return out;
  }

  function float32ToInt16(floatArr) {
    const out = new Int16Array(floatArr.length);
    for (let i = 0; i < floatArr.length; i++) {
      const s = clamp(Number.isFinite(floatArr[i]) ? floatArr[i] : 0, -1, 1);
      out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    }
    return out;
  }

  // Standard RIFF/WAVE 16-bit PCM encoder.
  function encodeWav(floatSamples, sampleRate, channels = 1) {
    const ch = channels === 2 ? 2 : 1;
    const sr = Math.max(8000, Math.round(sampleRate || 48000));
    const numFrames = floatSamples.length;
    const dataSize = numFrames * ch * 2;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    function writeAscii(offset, text) {
      for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    }

    writeAscii(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true);           // PCM chunk size
    view.setUint16(20, 1, true);            // PCM format
    view.setUint16(22, ch, true);           // channels
    view.setUint32(24, sr, true);           // sample rate
    view.setUint32(28, sr * ch * 2, true);  // byte rate
    view.setUint16(32, ch * 2, true);       // block align
    view.setUint16(34, 16, true);           // bits per sample
    writeAscii(36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < numFrames; i++) {
      const s = clamp(Number.isFinite(floatSamples[i]) ? floatSamples[i] : 0, -1, 1);
      const pcm = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
      for (let c = 0; c < ch; c++) {
        view.setInt16(offset, pcm, true);
        offset += 2;
      }
    }
    return buffer;
  }

  function downsampleWaveform(samples, bins = 180) {
    const out = new Float32Array(bins);
    if (!samples || samples.length === 0) return out;
    const step = samples.length / bins;
    for (let i = 0; i < bins; i++) {
      const start = Math.floor(i * step);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * step)));
      let peak = 0;
      for (let j = start; j < end; j++) {
        const a = Math.abs(samples[j]);
        if (a > peak) peak = a;
      }
      out[i] = clamp(peak, 0, 1);
    }
    return out;
  }

  // Deterministic pseudo-random helper so demo waveform looks clean and reproducible.
  function mulberry32(seed) {
    return function () {
      let t = (seed += 0x6D2B79F5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Synthesize a 3.6-second studio podcast demo take:
  // contains mild 55 Hz AC hum + faint room hiss + warm formant speech-like cadences
  // so toggling High-Pass and Denoise produces an immediately audible A/B difference.
  function synthesizeDemoTake(sampleRate = 48000) {
    const duration = 3.6;
    const total = Math.floor(sampleRate * duration);
    const out = new Float32Array(total);
    const rand = mulberry32(20261226);

    const phrases = [
      { start: 0.35, end: 1.05, f0: 142, fEnd: 158 },
      { start: 1.28, end: 2.12, f0: 156, fEnd: 132 },
      { start: 2.40, end: 3.18, f0: 148, fEnd: 122 }
    ];

    let phase = 0;
    let lpNoise = 0;
    for (let i = 0; i < total; i++) {
      const t = i / sampleRate;
      // Low-frequency AC rumble / mic handling hum (audibly removed by 80Hz high-pass)
      const hum = 0.048 * Math.sin(2 * Math.PI * 52 * t) + 0.022 * Math.sin(2 * Math.PI * 38 * t);
      // Light pink-ish room hiss (reduced by adaptive denoise in pauses)
      const white = (rand() * 2 - 1);
      lpNoise = 0.92 * lpNoise + 0.08 * white;
      const hiss = 0.032 * lpNoise + 0.009 * white;

      let voice = 0;
      for (let p = 0; p < phrases.length; p++) {
        const ph = phrases[p];
        if (t >= ph.start && t <= ph.end) {
          const u = (t - ph.start) / (ph.end - ph.start);
          const f0 = ph.f0 + (ph.fEnd - ph.f0) * u + 3.2 * Math.sin(2 * Math.PI * 5.2 * u);
          phase += (2 * Math.PI * f0) / sampleRate;
          // Syllable modulation envelope
          const envAttack = Math.min(1, u / 0.08);
          const envRelease = Math.min(1, (1 - u) / 0.14);
          const syllable = 0.62 + 0.38 * Math.sin(2 * Math.PI * 3.1 * u) * Math.sin(Math.PI * u);
          const env = envAttack * envRelease * syllable;
          // Warm glottal harmonics approximating human voice formants
          const raw =
            0.52 * Math.sin(phase) +
            0.28 * Math.sin(2 * phase + 0.3) +
            0.16 * Math.sin(3 * phase - 0.2) +
            0.10 * Math.sin(4 * phase) +
            0.055 * Math.sin(6 * phase) +
            0.025 * Math.sin(9 * phase);
          voice = env * 0.42 * raw;
          break;
        }
      }
      out[i] = clamp(hum + hiss + voice, -0.95, 0.95);
    }
    return { samples: out, sampleRate, duration };
  }

  const api = {
    CLIP_THRESHOLD,
    MIN_DB,
    MAX_DB,
    clamp,
    linearToDb,
    dbToLinear,
    formatDb,
    formatTimecode,
    formatBytes,
    estimateWavBytes,
    computeMetrics,
    applyPodcastChain,
    chunksToFloat32,
    float32ToInt16,
    encodeWav,
    downsampleWaveform,
    synthesizeDemoTake
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.PodDsp = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
