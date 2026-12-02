import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  encodeUpload,
  muxMaster,
  run,
  verifyVideo,
  verifyWav,
} from "../src/media.mjs";

test("PCM24 master and web derivative pass integrity and sync checks", (t) => {
  const work = mkdtempSync(join(tmpdir(), "release-media-test-"));
  t.after(() => rmSync(work, { recursive: true }));
  const spec = {
    width: 160,
    height: 90,
    fps: 30,
    frames: 30,
    sampleRate: 44100,
  };
  const wav = join(work, "approved.wav");
  const picture = join(work, "picture.mov");
  const master = join(work, "master.mov");
  const upload = join(work, "upload.mp4");
  run("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "aevalsrc=0.4*sin(2*PI*(200*t+550*t*t)):s=44100:d=1",
    "-ac",
    "2",
    "-c:a",
    "pcm_s24le",
    wav,
  ]);
  run("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=160x90:rate=30:duration=1",
    "-c:v",
    "prores_ks",
    "-profile:v",
    "4",
    "-pix_fmt",
    "yuv444p10le",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-color_range",
    "tv",
    picture,
  ]);
  assert.equal(verifyWav(wav, spec), 44100);
  assert.throws(
    () => verifyWav(wav, { ...spec, frames: 31 }),
    /composition duration/,
  );
  muxMaster(picture, wav, master);
  assert.equal(
    verifyVideo(master, spec, "master", wav).sync,
    "sample-identical PCM",
  );
  encodeUpload(master, upload, true);
  assert.equal(verifyVideo(upload, spec, "upload", wav).sync.length, 3);
  assert.throws(
    () => verifyVideo(upload, { ...spec, frames: 29 }, "upload", wav),
    /frame count/,
  );
  assert.throws(() => verifyVideo(upload, spec, "master", wav), /codec/);
  const shifted = join(work, "shifted.mp4");
  run("ffmpeg", [
    "-v",
    "error",
    "-i",
    upload,
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-af",
    "adelay=60:all=1,atrim=end=1",
    shifted,
  ]);
  assert.throws(() => verifyVideo(shifted, spec, "upload", wav), /waveform/);
  assert.throws(() => muxMaster(picture, wav, master), /overwrite/);
});
