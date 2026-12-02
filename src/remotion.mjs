import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { invariant, masterProfiles, run } from "./media.mjs";

const noDownload = () => {
  throw new Error(
    "The managed Remotion browser is missing. Provision it in the target project before running a release.",
  );
};

export function getToolchain(root, cfg, source) {
  const require = createRequire(join(root, "package.json"));
  let api, bundler, version;
  try {
    api = require("@remotion/renderer");
    bundler = require("@remotion/bundler");
    version = require("remotion/package.json").version;
    for (const name of ["renderer", "bundler"])
      invariant(
        require(`@remotion/${name}/package.json`).version === version,
        "Remotion package versions must match",
      );
  } catch (error) {
    throw new Error(
      `Resolve matching remotion, @remotion/renderer and @remotion/bundler from the consuming project. ${error.message}`,
    );
  }
  invariant(
    version === "4.0.548",
    `Remotion ${version} is outside this release's tested API pin (4.0.548)`,
  );
  const encoders = run("ffmpeg", ["-hide_banner", "-encoders"]);
  for (const codec of [
    cfg.upload.codec === "h265" ? "libx265" : "libx264",
    "aac",
  ])
    invariant(
      new RegExp(`\\b${codec}\\b`).test(encoders),
      `FFmpeg encoder unavailable: ${codec}`,
    );
  const locks = source.inventory.filter(({ file }) =>
    /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock)$/.test(
      file,
    ),
  );
  invariant(
    locks.length > 0,
    "Add your package manager's lockfile to make this archive reproducible",
  );
  const npmLocks = locks.some(({ file }) =>
    /^(?:package-lock|npm-shrinkwrap)\.json$/.test(file),
  );
  const installed = npmLocks
    ? JSON.parse(
        run(
          process.platform === "win32" ? "npm.cmd" : "npm",
          ["ls", "--all", "--json"],
          {
            cwd: root,
            ...(process.platform === "win32" ? { shell: true } : {}),
          },
        ),
      )
    : null;
  function packageVersions(tree) {
    return Object.fromEntries(
      Object.entries(tree?.dependencies ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, item]) => [
          name,
          {
            version: item.version ?? null,
            dependencies: packageVersions(item),
          },
        ]),
    );
  }
  const toolchain = {
    releaseUtility: JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ).version,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    remotion: version,
    ffmpeg: run("ffmpeg", ["-version"]).split(/\r?\n/)[0],
    ffprobe: run("ffprobe", ["-version"]).split(/\r?\n/)[0],
    packageManager:
      JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
        .packageManager ?? null,
    locks,
    dependencies: installed ? packageVersions(installed) : null,
    npm: npmLocks
      ? run(process.platform === "win32" ? "npm.cmd" : "npm", ["--version"], {
          cwd: root,
          ...(process.platform === "win32" ? { shell: true } : {}),
        }).trim()
      : null,
  };
  return { api, bundler, toolchain };
}

export async function prepareRemotion(
  root,
  cfg,
  scratch,
  publicDir,
  { api, bundler },
) {
  api.RenderInternals.getPortConfig = () => ({
    host: "127.0.0.1",
    hostsToTry: ["127.0.0.1"],
  });
  const serveUrl = await bundler.bundle({
    rootDir: root,
    entryPoint: join(root, cfg.entryPoint),
    publicDir,
    outDir: join(scratch, "bundle"),
    rspack: cfg.rspack,
    enableCaching: false,
  });
  const composition = await api.selectComposition({
    id: cfg.composition,
    serveUrl,
    onBrowserDownload: noDownload,
  });
  const spec = {
    width: composition.width,
    height: composition.height,
    fps: composition.fps,
    frames: composition.durationInFrames,
  };
  invariant(
    [spec.width, spec.height].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n % 2 === 0,
    ) &&
      Number.isFinite(spec.fps) &&
      spec.fps > 0 &&
      Number.isSafeInteger(spec.frames) &&
      spec.frames > 0,
    "This export requires positive even dimensions and valid composition timing",
  );
  invariant(
    cfg.verification.frame < spec.frames,
    "Verification frame is outside the composition",
  );

  async function fonts() {
    if (!cfg.requiredFonts.length) return;
    const browser = await api.openBrowser("chrome");
    try {
      const page = await browser.newPage({
        context: {},
        logLevel: "error",
        indent: false,
        pageIndex: 0,
        onBrowserLog: null,
        onLog: () => {},
      });
      for (const font of cfg.requiredFonts) {
        try {
          const bytes = font.file
            ? readFileSync(join(publicDir, font.file)).toString("base64")
            : null;
          const used = await page.evaluate(
            async ({ local, bytes, sample, weight }) => {
              const source = bytes
                ? Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)).buffer
                : `local(${JSON.stringify(local)})`;
              const face = await new FontFace("ReleaseFont", source, {
                weight,
              }).load();
              document.fonts.add(face);
              const canvas = document.createElement("canvas");
              canvas.width = 760;
              canvas.height = 96;
              const context = canvas.getContext("2d");
              context.font = `${weight} 64px ReleaseFont`;
              context.fillText(sample, 4, 74);
              const ink = context
                .getImageData(0, 0, canvas.width, canvas.height)
                .data.some((v, i) => i % 4 === 3 && v);
              document.fonts.delete(face);
              return ink;
            },
            {
              local: font.local,
              bytes,
              sample: font.sample ?? "Abg 018",
              weight: String(font.weight ?? 400),
            },
          );
          invariant(used, "The test glyphs rendered no pixels");
        } catch (error) {
          throw new Error(
            `Required font could not be rendered: ${font.local ?? font.file}. ${error.message}`,
          );
        }
      }
    } finally {
      await browser.close({ silent: true });
    }
  }

  return {
    spec,
    async preflight() {
      await fonts();
      await api.renderStill({
        composition,
        serveUrl,
        frame: cfg.verification.frame,
        imageFormat: "png",
        output: join(scratch, "preflight.png"),
        onBrowserDownload: noDownload,
      });
    },
    render(outputLocation, range) {
      let progress = -1;
      return api.renderMedia({
        composition,
        serveUrl,
        outputLocation,
        frameRange: range,
        codec: cfg.master.codec,
        proResProfile: cfg.master.profile,
        pixelFormat: masterProfiles[cfg.master.profile].pixel,
        imageFormat: "png",
        colorSpace: "bt709",
        muted: cfg.audio.mode !== "composition",
        audioCodec: "pcm-16",
        overwrite: false,
        concurrency: range ? 1 : cfg.concurrency,
        isProduction: range ? false : cfg.production,
        onBrowserDownload: noDownload,
        onProgress: ({ progress: value }) => {
          const step = Math.floor(value * 10);
          if (step > progress) {
            progress = step;
            console.log(`Master render ${step * 10}%`);
          }
        },
      });
    },
  };
}
