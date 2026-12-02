import { existsSync } from "node:fs";
import { join } from "node:path";
import { archive, snapshot, stagePublic } from "./archive.mjs";
import {
  destinationFor,
  GiB,
  requireSpace,
  within,
  workspace,
} from "./storage.mjs";
import { getToolchain, prepareRemotion } from "./remotion.mjs";
import {
  encodeUpload,
  invariant,
  muxMaster,
  probe,
  run,
  verifyVideo,
  verifyWav,
} from "./media.mjs";
import {
  outputNames,
  verifyFastStart,
  verifyRelease,
  writeManifest,
} from "./manifest.mjs";
import { recovery } from "./recovery.mjs";

export async function release(root, cfg) {
  const destination = destinationFor(root, cfg);
  const folder = join(destination, cfg.name);
  invariant(
    !within(root, folder),
    "Use a release directory outside the source project",
  );
  const names = outputNames(cfg.name);
  if (cfg.verifyOnly) {
    await verifyRelease(folder, names, cfg.composition);
    console.log(`Verified ${folder}`);
    return;
  }
  invariant(
    !existsSync(join(folder, "manifest.json")),
    "Release already exists. Use --verify-only or specify a new --name.",
  );
  requireSpace(destination, 0.1 * GiB);
  const source = await snapshot(root, cfg);
  if (cfg.audio.sha256)
    invariant(
      source.inventory.find(({ file }) => file === cfg.audio.source)?.sha256 ===
        cfg.audio.sha256,
      "Approved WAV checksum does not match audio.sha256",
    );
  const tools = getToolchain(root, cfg, source);
  const job = workspace(destination, folder, cfg.preflight);
  const { scratch } = job;
  try {
    for (const name of ["TMPDIR", "TMP", "TEMP"]) process.env[name] = scratch;
    process.env.XDG_CACHE_HOME = join(scratch, "cache");
    const publicDir = await stagePublic(root, scratch, cfg, source);
    const rendering = await prepareRemotion(
      root,
      cfg,
      scratch,
      publicDir,
      tools,
    );
    const { spec } = rendering;
    const wav = cfg.audio.source ? join(root, cfg.audio.source) : null;
    const wavRate = wav ? verifyWav(wav, spec) : null;
    const budget =
      6 * spec.width * spec.height * spec.frames +
      3 * source.inventory.reduce((sum, item) => sum + item.bytes, 0) +
      cfg.minimumFreeGiB * GiB;
    console.log(
      `${cfg.composition}: ${spec.width}×${spec.height}, ${spec.fps} fps, ${spec.frames} frames. Estimated full-release allowance ${(budget / GiB).toFixed(2)} GiB.`,
    );
    if (!cfg.preflight) requireSpace(destination, budget);
    await rendering.preflight();
    const {
      destination: _dest,
      verifyOnly: _verify,
      preflight: _pre,
      ...settings
    } = cfg;
    const recorded = {
      composition: cfg.composition,
      source,
      spec,
      settings,
      toolchain: tools.toolchain,
    };

    const masterAudio = (file, targetSpec, allowExternal) => {
      if (wav && allowExternal)
        return {
          spec: { ...targetSpec, sampleRate: wavRate, audioBits: 24 },
          ref: wav,
        };
      if (cfg.audio.mode === "composition") {
        const stream = probe(file).streams.find(
          ({ codec_type }) => codec_type === "audio",
        );
        if (stream)
          return {
            spec: {
              ...targetSpec,
              sampleRate: Number(stream.sample_rate),
              audioBits: 16,
            },
            ref: file,
          };
      }
      return { spec: targetSpec, ref: null };
    };
    const checkMaster = (file, targetSpec, allowExternal) => {
      const audio = masterAudio(file, targetSpec, allowExternal);
      return {
        audio,
        report: verifyVideo(file, audio.spec, "master", audio.ref, cfg),
      };
    };
    const buildMaster = async (file, range) => {
      const picture = join(scratch, "rendered-picture.mov");
      await rendering.render(picture, range);
      muxMaster(
        picture,
        range ? null : wav,
        file,
        cfg.audio.mode === "composition",
      );
    };
    const checkUpload = async (file, audio) => {
      await verifyFastStart(file);
      return verifyVideo(file, audio.spec, "upload", audio.ref, cfg);
    };

    if (cfg.preflight) {
      const start = cfg.verification.frame;
      const end = Math.min(start + 2, spec.frames - 1);
      const master = join(scratch, "pilot.mov");
      await buildMaster(master, [start, end]);
      const audio = checkMaster(
        master,
        { ...spec, frames: end - start + 1 },
        false,
      ).audio;
      const upload = join(scratch, "pilot.mp4");
      encodeUpload(master, upload, Boolean(audio.ref), cfg.upload);
      await checkUpload(upload, audio);
      await archive(
        root,
        scratch,
        source,
        recorded,
        join(scratch, "pilot-project.tar.gz"),
      );
      console.log(
        "Preflight passed. The pilot and archive inventory were verified.",
      );
      return;
    }

    const recheck = async () =>
      invariant(
        JSON.stringify(await snapshot(root, cfg)) === JSON.stringify(source),
        "Project files changed during release. Start with a new --name after settling edits.",
      );
    const stages = recovery(folder, scratch, recorded, recheck);
    const master = await stages.stage(
      names.master,
      (file) => buildMaster(file),
      (file) => checkMaster(file, spec, true),
    );
    const masterFile = join(folder, names.master);
    const audio = {
      ...master.audio,
      ref: master.audio.ref ? (wav ?? masterFile) : null,
    };
    const upload = await stages.stage(
      names.upload,
      (file) => encodeUpload(masterFile, file, Boolean(audio.ref), cfg.upload),
      (file) => checkUpload(file, audio),
    );
    await stages.stage(
      names.archive,
      (file) => archive(root, scratch, source, recorded, file),
      (file) => run("tar", ["-tzf", file]),
    );
    await recheck();
    writeManifest(folder, scratch, {
      ...recorded,
      spec: audio.spec,
      schema: 1,
      status: "verified",
      name: cfg.name,
      master: master.report,
      upload,
      sha256: stages.hashes,
      browserFrames: {
        imageFormat: "png",
        precision:
          "Browser PNG precision is independent of encoded video precision.",
      },
    });
    console.log(`Verified release saved to ${folder}`);
  } finally {
    job.close();
  }
}
