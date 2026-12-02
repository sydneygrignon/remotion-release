# remotion-release

A little utility for exporting and archiving Remotion projects. It generates
a high-quality master, an upload copy, and a reproducible project archive in
one command.

The master is rendered from your composition at its native dimensions,
frame rate, and duration. The upload copy is encoded from the verified master.
The archive records the project files, toolchain, and input checksums needed
to render the release again.

## Quick start

The package is prepared for npm publication. Until it is published, install a
local tarball in your Remotion project. Once published:

```sh
npm install --save-dev remotion-release
npx remotion-release --composition MyVideo --destination "/Volumes/Archive"
```

Run from the consuming project's root. The destination must already exist
and be outside the source project. Use `--preflight-only` for a disposable
three-frame pilot. Use `--verify-only` to recheck an existing release.

## Configuration

The CLI reads `remotion-release.config.mjs` by default. `--config` selects a
different project-relative file. CLI flags override the matching settings.

```js
export default {
  composition: "MyVideo",
  entryPoint: "src/index.ts",
  name: "my-video-v1",
  destination: "/Volumes/Archive",
  master: { codec: "prores", profile: "4444" },
  upload: { codec: "h264", crf: 17, audioBitrate: "320k" },
  audio: { mode: "wav", source: "public/audio/approved.wav" },
  requiredAssets: ["public/art/title.svg"],
  requiredFonts: [{ local: "Georgia" }],
  publicationCredits: ["docs/credits.md"],
  archive: { include: ["src", "docs"], exclude: ["docs/internal"], licensedFonts: [] },
  concurrency: 2,
  minimumFreeGiB: 1,
  requireSeparateVolume: true,
  verification: { frame: 0, maximumAudioOffsetMs: 10, minimumAudioCorrelation: 0.95 },
};
```

The CLI accepts `--composition`, `--destination`, `--name`, `--concurrency`,
`--config`, `--preflight-only`, `--verify-only`, `--help`, and `--version`.
Use `--audio public/audio/approved.wav` or `--silent` to override the audio
mode. Set `audio.sha256` to pin an approved WAV to a specific file digest.
The default renders the composition mix to PCM16 when present. WAV
mode preserves a duration-matched stereo PCM24 file sample for sample. A
required font can use `{ file: "fonts/your-face.woff2" }` relative to the
public directory. Set `publicDir` to change that directory. Use
`production: false` for development tests and `rspack: false` for the
Webpack bundler.

The master supports ProRes `4444`, `4444-xq`, `hq` (422 HQ) and
`standard` (422). The upload supports H.264 High or HEVC Main with
AAC-LC when audio is present. H.264 is the default for playback compatibility.

## Release files

```text
my-video-v1/
  my-video-v1-master.mov
  my-video-v1-upload.mp4
  my-video-v1-project.tar.gz
  manifest.json
  verification.md
  SHA256SUMS
```

The manifest records resolved composition geometry, media settings, decoded
frame counts, color tags, audio timing, dependency information, source hashes,
and Git provenance when available. Encoded ProRes bit depth is independent of
browser PNG precision. Verification checks complete decoding and SHA-256
integrity. Output files are promoted after verification, and rerunning the same
job reuses completed stages with matching hashes.

The archive includes eligible project sources, manifests, lockfiles, public
assets and listed credits. Fonts remain local unless specifically cleared in
`archive.licensedFonts` using project-relative paths. Restore these external
inputs from licensed copies before rendering an extracted project. Review the
inventory and supply additional source directories in `archive.include` when
your imports live outside the defaults.

## System requirements and compatibility

| Component | Status |
| --- | --- |
| macOS ARM64 | Tested with the packed CLI and tiny example |
| Linux and Windows | Intended, pending independent integration runs |
| Node.js | 22 minimum by package policy, 24 tested |
| Remotion | 4.0.548 tested and pinned at runtime |
| FFmpeg and FFprobe | FFmpeg 8 and FFprobe 8 tested with H.264, HEVC and AAC. |
| npm | Tested with a local tarball and npm lockfile |
| pnpm, Yarn, Bun | Lockfiles recognized. Installation and rendering pending validation |
| External storage | Existing destination and available space checked. Physical external drives pending validation |

Install matching `remotion`, `@remotion/renderer` and `@remotion/bundler`
in the project and provision Remotion's managed browser before release. Git
is needed for checkout provenance. The CLI also uses `tar` from PATH.
Working files go to the selected destination. The tool estimates storage
needs from dimensions, frame count and inputs, with a configurable reserve.

## Troubleshooting and limitations

- If the browser or a font fails to load, provision it locally and rerun
  the pilot. The CLI does not install browser binaries.
- If inputs change during a release, use a new name. Remove a stale
  `.release-lock` only after confirming its process has stopped.
- Stock Remotion bundling is used. Projects that depend on custom Studio
  bundler hooks, package-manager virtual loaders, or odd dimensions require
  additional integration work.
- Archives omit dependencies, detected secrets, caches and generated release
  files. Reinstall the recorded toolchain locally. The archive is a source
  snapshot and does not promise byte-identical browser output on another OS.
- Run only trusted project configuration and rendering code. This tool
  neither uploads files nor prevents a consuming project from making its
  own requests.

## Licensing and contributions

The original utility code is MIT-licensed. Remotion and FFmpeg are supplied
separately. This utility does not grant a Remotion license. Review the
[Remotion terms](https://www.remotion.dev/docs/license) and the licenses of
the tools and assets in your project. See [CONTRIBUTING.md](CONTRIBUTING.md).
