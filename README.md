# remotion-release

a little utility for exporting and archiving remotion projects. it generates a high-quality master, an upload copy, and a reproducible project archive in one command.

## use

from the root of a remotion project:

```sh
npm install --save-dev remotion-release
npx remotion-release --composition MyVideo --destination "/Volumes/Archive"
```

the destination must exist and be outside the project. the tool uses the composition’s native size, frame rate, and duration. add `--preflight-only` for a three-frame pilot or `--verify-only` to check an existing release.

## configure

optional `remotion-release.config.mjs`:

```js
export default {
  composition: "MyVideo",
  audio: { mode: "wav", source: "public/audio/approved.wav" },
  requiredFonts: [{ local: "Helvetica" }],
  publicationCredits: ["docs/credits.md"],
  concurrency: 2,
};
```

pass `--help` for flags. the default master is prores 4444 mov, and the default upload is h.264 mp4 at crf 17. the default audio mode uses the composition mix when present. use `--silent` or supply a duration-matched stereo pcm24 wav to preserve its samples. set `audio.sha256` to pin the wav.

## output

```text
MyVideo/
  MyVideo-master.mov
  MyVideo-upload.mp4
  MyVideo-project.tar.gz
  manifest.json
  verification.md
  SHA256SUMS
```

the archive records source files, input hashes, installed tool versions, and git provenance. separately licensed fonts stay local unless cleared in the archive configuration. review the inventory before sharing. rerun the same command to resume verified stages, or use `--name` for a new release.

## requirements

- node 22 or newer. tested with node 24, npm, macos arm64, and ffmpeg 8.
- matching `remotion`, `@remotion/bundler`, and `@remotion/renderer` at `4.0.548`, with the managed browser already installed.
- `ffmpeg`, `ffprobe`, and `tar` on your path. linux, windows, and other package managers are untested.
- enough space at the destination for png frames, the master, the upload, and the archive. the preflight prints an estimate.

if preflight reports a missing browser or font, install it locally and retry. see the [tiny example](https://github.com/sydneygrignon/remotion-release/tree/main/example) for a minimal project.

## license

mit for the utility. remotion and ffmpeg are supplied separately under their own terms. see the [remotion license](https://www.remotion.dev/docs/license), [contributing guide](https://github.com/sydneygrignon/remotion-release/blob/main/CONTRIBUTING.md), and [security policy](https://github.com/sydneygrignon/remotion-release/blob/main/SECURITY.md).
