import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} failed (${result.signal ?? result.status})\n${result.stderr ?? ""}`,
    );
  }
  return result.stdout;
}

export function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

export async function sha256(file) {
  const hash = createHash("sha256");
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest("hex");
}

const ff = (args) => run("ffmpeg", ["-nostdin", "-v", "error", ...args]);
export const probe = (file, count = false) =>
  JSON.parse(
    run("ffprobe", [
      "-v",
      "error",
      ...(count ? ["-count_frames"] : []),
      "-show_format",
      "-show_streams",
      "-of",
      "json",
      file,
    ]),
  );

export function verifyWav(file, spec, bitDepth = 24) {
  const { streams, format } = probe(file);
  const audio = streams[0];
  invariant(
    format.format_name === "wav" &&
      streams.length === 1 &&
      audio.codec_name === `pcm_s${bitDepth}le` &&
      audio.bits_per_sample === bitDepth &&
      audio.channels === 2 &&
      Number(audio.sample_rate) > 0 &&
      Math.abs(Number(audio.duration) - spec.frames / spec.fps) < 0.00005,
    `Expected stereo PCM${bitDepth} WAV at the composition duration`,
  );
  if (spec.sampleRate)
    invariant(
      Number(audio.sample_rate) === spec.sampleRate,
      "WAV sample rate differs from release specification",
    );
  return Number(audio.sample_rate);
}

function audioHash(file) {
  return ff([
    "-i",
    file,
    "-map",
    "0:a:0",
    "-c:a",
    "pcm_s24le",
    "-f",
    "hash",
    "-hash",
    "sha256",
    "-",
  ]).trim();
}

function excerpt(file, seconds, duration) {
  return execFileSync("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-ss",
    String(seconds),
    "-i",
    file,
    "-t",
    String(duration),
    "-vn",
    "-ac",
    "1",
    "-ar",
    "8000",
    "-c:a",
    "pcm_s16le",
    "-f",
    "s16le",
    "-",
  ]);
}

export function verifyAudioOffset(
  reference,
  actual,
  duration,
  thresholds = {},
) {
  // Compare decoded audio at three points, allowing only 10 ms drift.
  const overlaps = [0.1, 0.45, 0.8].map((fraction) => {
    const window = Math.min(0.6, duration / 8);
    const start = Math.max(0, duration * fraction - window / 2);
    const a = excerpt(reference, start, window);
    const b = excerpt(actual, start, window);
    const margin = Math.min(160, Math.floor(a.length / 12));
    const end = Math.min(a.length, b.length) / 2 - margin;
    if (end <= margin) return { correlation: -1, offsetMs: NaN, energy: -1 };
    let best = { correlation: -1, offsetMs: NaN, energy: 0 };
    for (let lag = -margin; lag <= margin; lag++) {
      let xy = 0,
        xx = 0,
        yy = 0;
      for (let i = margin; i < end; i++) {
        const x = a.readInt16LE(i * 2);
        const y = b.readInt16LE((i + lag) * 2);
        xy += x * y;
        xx += x * x;
        yy += y * y;
      }
      const correlation = xy / Math.sqrt(xx * yy);
      if (correlation > best.correlation)
        best = { correlation, offsetMs: lag / 8, energy: xx };
    }
    if (best.correlation < 0) {
      const quiet = (samples) => {
        for (let i = 0; i < samples.length; i += 2)
          if (Math.abs(samples.readInt16LE(i)) > 8) return false;
        return true;
      };
      return quiet(a) && quiet(b) ? best : { ...best, energy: -1 };
    }
    return best;
  });
  const audible = overlaps.filter((match) => match.energy > 100000);
  invariant(
    !overlaps.some((sample) => sample.energy < 0) &&
      audible.every(
        ({ offsetMs, correlation }) =>
          Math.abs(offsetMs) <= (thresholds.maximumAudioOffsetMs ?? 10) &&
          correlation >= (thresholds.minimumAudioCorrelation ?? 0.95),
      ),
    "AAC waveform does not align with the approved WAV",
  );
  return audible.map(({ energy: _energy, ...match }) => match);
}

export const masterProfiles = {
  4444: { profile: "4444", chroma: "444", pixel: "yuv444p10le" },
  "4444-xq": { profile: "XQ", chroma: "444", pixel: "yuv444p10le" },
  hq: { profile: "HQ", chroma: "422", pixel: "yuv422p10le" },
  standard: { profile: "Standard", chroma: "422", pixel: "yuv422p10le" },
};

export function verifyVideo(file, spec, kind, audioFile, settings = {}) {
  const { streams, format } = probe(file, true);
  const video = streams.find(({ codec_type }) => codec_type === "video");
  const audio = streams.find(({ codec_type }) => codec_type === "audio");
  const master = kind === "master";
  const duration = spec.frames / spec.fps;
  const formatConfig = masterProfiles[settings.master?.profile ?? "4444"];
  const hevc = settings.upload?.codec === "h265";
  const bits = spec.audioBits ?? 24;
  const within = (a, b, tolerance) => Math.abs(Number(a) - b) <= tolerance;
  const [n, d] = (video?.avg_frame_rate ?? "").split("/").map(Number);
  invariant(
    video && streams.length === (audioFile ? 2 : 1),
    `Unexpected ${kind} stream layout`,
  );
  invariant(
    video.width === spec.width &&
      video.height === spec.height &&
      Math.abs(n / d - spec.fps) < 1e-6 &&
      Number(video.nb_read_frames) === spec.frames &&
      within(format.duration, duration, 1 / spec.fps) &&
      within(video.duration, duration, 0.001) &&
      within(video.start_time, 0, 0.001),
    `Incorrect ${kind} video geometry, frame count or duration`,
  );
  invariant(
    master
      ? video.codec_name === "prores" &&
          video.profile === formatConfig.profile &&
          [
            `yuv${formatConfig.chroma}p10le`,
            `yuv${formatConfig.chroma}p12le`,
          ].includes(video.pix_fmt) &&
          format.tags?.major_brand?.trim() === "qt"
      : video.codec_name === (hevc ? "hevc" : "h264") &&
          video.profile === (hevc ? "Main" : "High") &&
          video.pix_fmt === "yuv420p" &&
          format.tags?.major_brand?.trim() !== "qt",
    `Incorrect ${kind} codec, profile, pixel format or container`,
  );
  invariant(
    ["color_space", "color_transfer", "color_primaries"].every(
      (key) => video[key] === "bt709",
    ) &&
      (video.color_range === "tv" ||
        (master && ["unknown", undefined].includes(video.color_range))),
    `Incorrect ${kind} Rec. 709 tags`,
  );
  let sync = null;
  if (audioFile) {
    invariant(
      audio &&
        audio.channels === 2 &&
        Number(audio.sample_rate) === spec.sampleRate &&
        audio.codec_name === (master ? `pcm_s${bits}le` : "aac") &&
        (master ? audio.bits_per_sample === bits : audio.profile === "LC") &&
        within(audio.start_time, 0, 0.001) &&
        within(
          audio.duration,
          duration,
          master ? 0.00005 : 1024 / spec.sampleRate + 0.001,
        ),
      `Incorrect ${kind} audio format, duration or start time`,
    );
    if (master && file !== audioFile) {
      invariant(
        audioHash(file) === audioHash(audioFile),
        "Master PCM differs from the approved WAV",
      );
      sync = "sample-identical PCM";
    } else if (master) {
      sync = "PCM stream verified";
    } else {
      sync = verifyAudioOffset(
        audioFile,
        file,
        duration,
        settings.verification,
      );
    }
  }
  ff([
    "-xerror",
    "-i",
    file,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-f",
    "null",
    "-",
  ]);
  const encodedBitDepth =
    Number(video.bits_per_raw_sample) ||
    Number(video.pix_fmt.match(/p(10|12)le$/)?.[1] ?? 8);
  invariant(
    encodedBitDepth >= (master ? 10 : 8),
    `Insufficient encoded bit depth for ${kind}`,
  );
  return {
    video,
    audio: audio ?? null,
    duration: Number(format.duration),
    sync,
    chromaSampling: master
      ? formatConfig.chroma === "444"
        ? "4:4:4"
        : "4:2:2"
      : "4:2:0",
    encodedBitDepth,
  };
}

export function muxMaster(video, wav, destination, compositionAudio = false) {
  invariant(!existsSync(destination), "Refusing to overwrite existing media");
  ff([
    "-n",
    "-i",
    video,
    ...(wav ? ["-i", wav] : []),
    "-map",
    "0:v:0",
    ...(wav
      ? ["-map", "1:a:0", "-c:a", "copy"]
      : compositionAudio
        ? ["-map", "0:a:0?", "-c:a", "copy"]
        : []),
    "-c:v",
    "copy",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-movflags",
    "+write_colr",
    destination,
  ]);
}

export function encodeUpload(
  master,
  destination,
  hasAudio,
  upload = { codec: "h264", crf: 17, audioBitrate: "320k" },
) {
  invariant(!existsSync(destination), "Refusing to overwrite existing media");
  const hevc = upload.codec === "h265";
  ff([
    "-n",
    "-i",
    master,
    "-map",
    "0:v:0",
    ...(hasAudio
      ? ["-map", "0:a:0", "-c:a", "aac", "-b:a", upload.audioBitrate]
      : []),
    "-c:v",
    hevc ? "libx265" : "libx264",
    "-preset",
    "slow",
    "-crf",
    String(upload.crf),
    "-profile:v",
    hevc ? "main" : "high",
    ...(hevc
      ? ["-tag:v", "hvc1", "-x265-params", "pools=2:frame-threads=2"]
      : []),
    "-vf",
    "scale=in_range=tv:out_range=tv:in_color_matrix=bt709:out_color_matrix=bt709",
    "-pix_fmt",
    "yuv420p",
    "-color_range",
    "tv",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-movflags",
    "+faststart",
    destination,
  ]);
}
