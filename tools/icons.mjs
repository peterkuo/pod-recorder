// Original minimal studio microphone + record indicator icon for Pod Recorder.
import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

function number(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function chunk(type, data) {
  const input = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([number(data.length), input, number(crc32(input))]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function distToCapsule(px, py, cx, y1, y2) {
  return distToSegment(px, py, cx, y1, cx, y2);
}

function sampleIcon(u, v) {
  // Normalized coordinates in [0, 1] x [0, 1]
  // Background: deep warm studio charcoal (#1f2623)
  let r = 0x1f, g = 0x26, b = 0x23;

  // Subtle recessed inner ring
  const distCenter = Math.hypot(u - 0.5, v - 0.5);
  if (distCenter > 0.39 && distCenter < 0.415) {
    r = 0x2d; g = 0x37; b = 0x33;
  }

  // Soft cream microphone silhouette (#f4f2ec)
  const ink = [0xf4, 0xf2, 0xec];
  const micCapsule = distToCapsule(u, v, 0.5, 0.285, 0.485);
  let alpha = 0;

  if (micCapsule <= 0.115) {
    alpha = 1;
    // Fine horizontal grille slots on mic capsule
    const inGrille = Math.abs(u - 0.5) < 0.068 && v > 0.26 && v < 0.43;
    const stripe = Math.abs(((v - 0.26) % 0.056) - 0.028) < 0.011;
    if (inGrille && stripe) alpha = 0;
  }

  // U-shaped cradle arc around lower mic capsule
  const cradleDist = Math.hypot(u - 0.5, v - 0.485);
  if (v >= 0.47 && Math.abs(cradleDist - 0.185) <= 0.026) alpha = 1;
  // Cradle vertical ends
  if (Math.min(distToSegment(u, v, 0.315, 0.435, 0.315, 0.485), distToSegment(u, v, 0.685, 0.435, 0.685, 0.485)) <= 0.026) {
    alpha = 1;
  }
  // Stand stem and base
  if (distToSegment(u, v, 0.5, 0.67, 0.5, 0.775) <= 0.026) alpha = 1;
  if (distToSegment(u, v, 0.37, 0.775, 0.63, 0.775) <= 0.026) alpha = 1;

  if (alpha > 0) {
    r = ink[0]; g = ink[1]; b = ink[2];
  }

  // Subtle side waveform bars (sage grey)
  const barColor = [0x8f, 0xa8, 0x9b];
  const bars = [
    [0.195, 0.45, 0.55],
    [0.245, 0.39, 0.61],
    [0.755, 0.39, 0.61],
    [0.805, 0.45, 0.55]
  ];
  for (const [bx, y1, y2] of bars) {
    if (distToSegment(u, v, bx, y1, bx, y2) <= 0.015) {
      r = barColor[0]; g = barColor[1]; b = barColor[2];
    }
  }

  // Signature studio record dot in upper right (#c94538)
  const dotDist = Math.hypot(u - 0.755, v - 0.245);
  if (dotDist <= 0.056) {
    r = 0xc9; g = 0x45; b = 0x38;
  } else if (dotDist <= 0.072) {
    r = 0x1f; g = 0x26; b = 0x23;
  }

  return [r, g, b];
}

mkdirSync('icons', { recursive: true });
for (const n of [180, 192, 512]) {
  const data = Buffer.alloc((n * 3 + 1) * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      // 2x2 supersampling for crisp edges
      let sr = 0, sg = 0, sb = 0;
      for (const oy of [0.25, 0.75]) {
        for (const ox of [0.25, 0.75]) {
          const [r, g, b] = sampleIcon((x + ox) / n, (y + oy) / n);
          sr += r; sg += g; sb += b;
        }
      }
      const offset = y * (n * 3 + 1) + 1 + x * 3;
      data[offset] = sr >> 2;
      data[offset + 1] = sg >> 2;
      data[offset + 2] = sb >> 2;
    }
  }
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([number(n), number(n), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(data)),
    chunk('IEND', Buffer.alloc(0))
  ]);
  writeFileSync('icons/app-' + n + '.png', png);
}
console.log('Generated icons/app-180.png, app-192.png, app-512.png');
