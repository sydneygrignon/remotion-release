import { open } from "node:fs/promises";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invariant, run, sha256, verifyVideo } from "./media.mjs";

export const outputNames = (name) => ({
  master: `${name}-master.mov`,
  upload: `${name}-upload.mp4`,
  archive: `${name}-project.tar.gz`,
});

const sums = (hashes) =>
  Object.entries(hashes)
    .sort()
    .map(([name, hash]) => `${hash}  ${name}\n`)
    .join("");

export async function verifyFastStart(file) {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    for (let i = 0; i + 8 <= size; ) {
      const bytes = Buffer.alloc(16);
      await handle.read(bytes, 0, 16, i);
      const type = bytes.toString("ascii", 4, 8);
      if (type === "moov") return;
      invariant(type !== "mdat", "Upload MP4 lacks fast-start metadata");
      const n = bytes.readUInt32BE(0);
      const step = n === 1 ? Number(bytes.readBigUInt64BE(8)) : n;
      invariant(step >= 8 && step <= size - i, "Malformed MP4 header");
      i += step;
    }
    throw new Error("Upload MP4 has no movie metadata");
  } finally {
    await handle.close();
  }
}

export async function verifyRelease(folder, names, composition) {
  const manifest = JSON.parse(
    readFileSync(join(folder, "manifest.json"), "utf8"),
  );
  invariant(
    manifest.schema === 1 &&
      manifest.status === "verified" &&
      manifest.composition === composition,
    "Unsupported manifest or composition mismatch",
  );
  const expected = {};
  for (const name of Object.values(names)) {
    const hash = manifest.sha256[name];
    invariant(
      typeof hash === "string" &&
        /^[a-f0-9]{64}$/.test(hash) &&
        (await sha256(join(folder, name))) === hash,
      `Checksum failed: ${name}`,
    );
    expected[name] = hash;
  }
  invariant(
    readFileSync(join(folder, "SHA256SUMS"), "utf8") === sums(expected),
    "Checksum report differs from manifest",
  );
  const master = join(folder, names.master);
  const reference = manifest.spec.sampleRate ? master : null;
  verifyVideo(master, manifest.spec, "master", reference, manifest.settings);
  const upload = join(folder, names.upload);
  verifyVideo(upload, manifest.spec, "upload", reference, manifest.settings);
  await verifyFastStart(upload);
  run("tar", ["-tzf", join(folder, names.archive)]);
}

export function writeManifest(folder, scratch, manifest) {
  const { master, upload, spec } = manifest;
  const report =
    [
      `# ${manifest.name} verification`,
      "",
      `Composition ${manifest.composition} · ${spec.width} × ${spec.height} · ${spec.fps} fps · ${spec.frames} frames`,
      "",
      `Master uses ProRes ${master.video.profile}, ${master.chromaSampling}, ${master.encodedBitDepth}-bit encoded video.`,
      `Upload uses ${upload.video.codec_name} ${upload.video.profile}, ${upload.chromaSampling}, ${upload.encodedBitDepth}-bit encoded video, with fast start.`,
      spec.sampleRate
        ? `Master audio uses stereo PCM${spec.audioBits} at ${spec.sampleRate} Hz. AAC timing verified against PCM.`
        : "This release is silent.",
      "Both videos decoded successfully. Encoded precision is separate from browser PNG pixel precision.",
      "",
      ...manifest.source.inventory
        .filter(({ localOnly }) => localOnly)
        .map(
          ({ file }) =>
            `Restore the separately licensed asset \`${file}\` before rendering.`,
        ),
    ].join("\n") + "\n";
  for (const [name, body] of [
    ["verification.md", report],
    ["SHA256SUMS", sums(manifest.sha256)],
    ["manifest.json", JSON.stringify(manifest, null, 2) + "\n"],
  ]) {
    const final = join(folder, name);
    if (existsSync(final)) {
      invariant(
        name !== "manifest.json" && readFileSync(final, "utf8") === body,
        `Refusing to overwrite existing ${name}`,
      );
      continue;
    }
    const pending = join(scratch, name);
    writeFileSync(pending, body, { flag: "wx" });
    renameSync(pending, final);
  }
}
