# Pod Recorder

A clean, zero-upload browser podcast recorder for phones, tablets, and desktops — no cloud account, no time limits, and no watermarks.

Official URL (pending publication): `https://peterkuo.github.io/pod-recorder/`

Public catalog: [Web Apps directory](https://peterkuo.github.io/webApps/)

## Features

- **Instant Demo Take** — opens ready to explore with a built-in 3.6-second synthesized podcast intro (with gentle low-frequency rumble and room hiss) so you can play, compare filters, drop markers, and export WAV immediately without granting mic access.
- **Real-Time Peak / RMS Meter & Clip Guard** — tracks live peak level, RMS loudness, 1.8 s peak hold needle, and clip counter with instant warning when audio hits `-0.3 dBFS`.
- **Non-Destructive Clean-up Chain** — toggle a 2nd-order **High-pass Filter** (80 Hz / 120 Hz), **Light Denoise** adaptive envelope gate, subtle **Voice EQ**, **Clip Guard** soft limiter, and optional **−18 dB Normalization**. Switch **Processed / Original** for instant A/B comparison.
- **One-Click 16-bit PCM WAV Export** — pure JavaScript RIFF/WAVE encoder (mono or stereo). No FFmpeg.wasm, no COOP/COEP headers, no large AI models.
- **Markers & JSON Backup** — drop timestamped markers while recording or playing (shortcut `M`), rename or delete takes with undo, and export/import session notes & presets as JSON.
- **iOS Safari Friendly** — captures audio in local `Int16Array` chunks with a gentle 20-minute reminder to save WAV and avoid mobile tab reloads.

## Updates and Offline Use

Browser tabs check for updates when opened or reloaded. Installed Home Screen apps keep an isolated copy and only upgrade when you tap **? → Check for updates and install** (blocked automatically while recording). Use `Ctrl+S`, `⌘S`, or **? → Download offline HTML** to save a fixed single-file copy that works even offline.

## Privacy & Analytics

All audio stays strictly on your device. No microphone audio is ever uploaded. Only lightweight settings, marker notes, and take summaries are saved in `localStorage` (`schemaVersion: 1`).

On the official GitHub Pages origin, [GoatCounter](https://www.goatcounter.com/help/privacy) counts anonymous online page views under the fixed path `/pod-recorder/` without URL parameters, fragments, or user input. Local previews, offline launches, and downloaded HTML files skip counting.

## Keyboard Shortcuts

- `Space` — play / stop current take
- `R` — start / stop recording
- `M` — add marker at current time
- `?` — open Help & Preferences
- `Esc` — close Help
- `Ctrl+S` / `⌘S` — download offline HTML

## Development

Requires Node.js 22.15+ or 24+ and Git.

```sh
node tools/icons.mjs
node tools/prepare-preview.mjs
node --test tools/verify.mjs tools/dsp.test.mjs
node tools/preview.mjs
```

Currently released as **`v001 · Beta`** with full English and Traditional Chinese UI (`zh-TW`), plus localized 18-language directory names in `tools/directory-names.json`. Remaining 16 locale tool labels will be translated before removing the `Beta` tag.

## Author and License

I write under the pen name TaiOne, which sounds like Taiwan. If these little tools make your day a bit easier, I hope they’ll bring Taiwan a little closer to your heart.

[MIT License](LICENSE) · [Handoff](docs/HANDOFF.md)
