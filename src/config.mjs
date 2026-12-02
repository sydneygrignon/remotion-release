import { existsSync } from "node:fs";
import { isAbsolute, normalize, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { invariant } from "./media.mjs";

export const usage = `remotion-release --composition ID --destination DIRECTORY
  [--name NAME] [--concurrency N] [--config FILE]
  [--audio PROJECT_RELATIVE_WAV | --silent]
  [--preflight-only | --verify-only]
  [--help | --version]`;

export function projectPath(path) {
  invariant(
    typeof path === "string" &&
      path.length > 0 &&
      !isAbsolute(path) &&
      !path.includes("\\") &&
      !path.split("/").includes("..") &&
      !/^[A-Za-z]:/.test(path) &&
      !/[\u0000-\u001f]/.test(path),
    "Expected a safe project-relative path",
  );
  return normalize(path).split(sep).join("/");
}

function keys(value, allow, label) {
  invariant(
    value && typeof value === "object" && !Array.isArray(value),
    `${label} must be an object`,
  );
  for (const key of Object.keys(value))
    invariant(allow.includes(key), `Unknown ${label} field: ${key}`);
}

function stringArray(value = []) {
  invariant(Array.isArray(value), "Expected an array of project paths");
  return value.map(projectPath);
}

export async function loadConfig(argv, root) {
  const { values: arg } = parseArgs({
    args: argv,
    options: {
      composition: { type: "string" },
      destination: { type: "string" },
      name: { type: "string" },
      concurrency: { type: "string" },
      config: { type: "string" },
      audio: { type: "string" },
      silent: { type: "boolean" },
      "preflight-only": { type: "boolean" },
      "verify-only": { type: "boolean" },
      help: { type: "boolean" },
      version: { type: "boolean" },
    },
  });
  if (arg.help || arg.version) return arg;
  invariant(
    !(arg["preflight-only"] && arg["verify-only"]),
    "Choose one verification mode",
  );
  invariant(!(arg.audio && arg.silent), "Choose --audio or --silent");
  const configName = projectPath(arg.config ?? "remotion-release.config.mjs");
  const configPath = resolve(root, configName);
  const present = arg.config || existsSync(configPath);
  const file = present ? (await import(pathToFileURL(configPath))).default : {};
  keys(
    file,
    [
      "composition",
      "destination",
      "name",
      "entryPoint",
      "publicDir",
      "concurrency",
      "master",
      "upload",
      "audio",
      "requiredAssets",
      "requiredFonts",
      "publicationCredits",
      "archive",
      "minimumFreeGiB",
      "requireSeparateVolume",
      "verification",
      "rspack",
      "production",
    ],
    "configuration",
  );
  keys(file.master ?? {}, ["codec", "profile"], "master");
  keys(file.upload ?? {}, ["codec", "crf", "audioBitrate"], "upload");
  keys(file.audio ?? {}, ["mode", "source", "sha256"], "audio");
  keys(file.archive ?? {}, ["include", "exclude", "licensedFonts"], "archive");
  keys(
    file.verification ?? {},
    ["frame", "minimumAudioCorrelation", "maximumAudioOffsetMs"],
    "verification",
  );
  const composition = arg.composition ?? file.composition;
  const name = arg.name ?? file.name ?? composition;
  const validName = (value) =>
    typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(value) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value) &&
    !value.endsWith(".");
  invariant(
    validName(composition) && validName(name),
    "Specify --composition and a safe release name",
  );
  const destination = arg.destination ?? file.destination;
  invariant(
    typeof destination === "string" && destination.length > 0,
    "Specify an existing --destination",
  );
  const concurrency = Number(arg.concurrency ?? file.concurrency ?? 2);
  invariant(
    Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 32,
    "Concurrency must be an integer from 1 to 32",
  );
  const master = { codec: "prores", profile: "4444", ...file.master };
  const upload = {
    codec: "h264",
    crf: 17,
    audioBitrate: "320k",
    ...file.upload,
  };
  invariant(
    master.codec === "prores" &&
      ["4444", "4444-xq", "hq", "standard"].includes(master.profile),
    "Supported masters are ProRes 4444, 4444 XQ, 422 HQ and 422 Standard",
  );
  invariant(
    ["h264", "h265"].includes(upload.codec) &&
      Number.isInteger(upload.crf) &&
      upload.crf >= 0 &&
      upload.crf <= 51 &&
      /^[1-9]\d{1,2}k$/.test(upload.audioBitrate),
    "Invalid upload format, CRF or AAC bitrate",
  );
  const audio = arg.silent
    ? { mode: "silent" }
    : arg.audio
      ? { mode: "wav", source: arg.audio }
      : { mode: "composition", ...file.audio };
  invariant(
    ["composition", "silent", "wav"].includes(audio.mode) &&
      (audio.mode === "wav") === Boolean(audio.source),
    "Set audio mode to composition, silent, or wav with a source",
  );
  if (audio.source) audio.source = projectPath(audio.source);
  invariant(
    audio.sha256 === undefined ||
      (audio.mode === "wav" &&
        typeof audio.sha256 === "string" &&
        /^[0-9a-f]{64}$/.test(audio.sha256)),
    "audio.sha256 requires a 64-character lowercase SHA-256 and WAV mode",
  );
  const verification = {
    frame: 0,
    minimumAudioCorrelation: 0.95,
    maximumAudioOffsetMs: 10,
    ...file.verification,
  };
  invariant(
    Number.isInteger(verification.frame) &&
      verification.frame >= 0 &&
      verification.minimumAudioCorrelation >= 0.9 &&
      verification.minimumAudioCorrelation <= 1 &&
      verification.maximumAudioOffsetMs >= 0 &&
      verification.maximumAudioOffsetMs <= 20,
    "Invalid verification frame or audio threshold",
  );
  const minimumFreeGiB = file.minimumFreeGiB ?? 0.5;
  invariant(
    typeof minimumFreeGiB === "number" &&
      Number.isFinite(minimumFreeGiB) &&
      minimumFreeGiB >= 0,
    "Invalid minimumFreeGiB",
  );
  for (const key of ["requireSeparateVolume", "rspack", "production"])
    invariant(
      file[key] === undefined || typeof file[key] === "boolean",
      `${key} must be a boolean`,
    );
  const entryPoint = projectPath(
    file.entryPoint ??
      [
        "src/index.ts",
        "src/index.tsx",
        "src/index.js",
        "src/index.jsx",
        "index.ts",
        "index.tsx",
        "index.js",
        "index.jsx",
      ].find((path) => existsSync(resolve(root, path))) ??
      "src/index.ts",
  );
  const requiredFonts = file.requiredFonts ?? [];
  invariant(Array.isArray(requiredFonts), "requiredFonts must be an array");
  for (const font of requiredFonts) {
    keys(font, ["local", "file", "weight", "sample"], "font");
    invariant(
      Boolean(font.local) !== Boolean(font.file) &&
        (font.local === undefined || typeof font.local === "string") &&
        (font.sample === undefined ||
          (typeof font.sample === "string" && font.sample.length > 0)) &&
        /^[1-9]00$/.test(String(font.weight ?? 400)),
      "A font needs exactly one local face name or public file, and a valid weight",
    );
    if (font.file) projectPath(font.file);
  }
  return {
    composition,
    name,
    destination: resolve(root, destination),
    concurrency,
    entryPoint,
    publicDir: projectPath(file.publicDir ?? "public"),
    configFile: present ? configName : null,
    master,
    upload,
    audio,
    verification,
    minimumFreeGiB,
    requiredFonts,
    requiredAssets: stringArray(file.requiredAssets),
    publicationCredits: stringArray(file.publicationCredits),
    archive: {
      include: stringArray(
        file.archive?.include ?? [
          "src",
          "app",
          "lib",
          "components",
          "docs",
          "scripts",
        ],
      ),
      exclude: stringArray(file.archive?.exclude),
      licensedFonts: stringArray(file.archive?.licensedFonts),
    },
    requireSeparateVolume: file.requireSeparateVolume ?? false,
    rspack: file.rspack ?? true,
    production: file.production ?? true,
    preflight: Boolean(arg["preflight-only"]),
    verifyOnly: Boolean(arg["verify-only"]),
  };
}
