import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { invariant, run, sha256 } from "./media.mjs";
import { projectPath } from "./config.mjs";

const forbidden =
  /(?:^|\/)(?:node_modules|dist|build|out|coverage|cache|tmp|temp|credentials?|secrets?|vendor|releases)(?:\/|$)|(?:^|\/)(?:\.env[^/]*|\.npmrc|\.yarnrc(?:\.yml)?|\.pypirc|\.netrc|\.git|\.ssh|\.aws|\.pnpm-store|\.yarn|\.cache|\.remotion|\.remotion-release[^/]*)(?:\/|$)|(?:^|[\/_.-])(?:credentials?|secrets?|id_rsa|id_ed25519|private[-_]?key)(?:[\/_.-]|$)|^(?:.*\/)?(?:verification\.md|manifest\.json|SHA256SUMS|release-environment\.json)$|\.(?:pem|key|p12|pfx|mobileprovision|sqlite3?|db|log|tmp)$/i;
const secret =
  /https?:\/\/[^\s/@:]+:[^\s/@]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk_proj_|sk-proj-|sk_live_|ghp_|github_pat_|AKIA|AIza)[A-Za-z0-9_-]{16,}\b|["']?(?:api[_-]?key|password|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["'][^"'\r\n]{12,}["']/i;
const font = /\.(?:ttf|otf|ttc|dfont|woff2?)$/i;
const text =
  /\.(?:[cm]?[jt]sx?|json|css|scss|sass|md|txt|xml|svg|ya?ml|toml|html|lock)$/i;
const media =
  /\.(?:png|jpe?g|webp|gif|avif|wav|mp3|m4a|flac|aac|ogg|mp4|mov|webm)$/i;
const roots =
  /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lock|\.nvmrc|\.node-version|\.gitignore|(?:readme|license|changelog|security|contributing)(?:\.[^.]+)?|(?:tsconfig|jsconfig)(?:\.[^.]+)?\.json|(?:remotion|vite|webpack|rspack|postcss|tailwind|eslint)\.config\.[cm]?[jt]s)$/i;

const under = (path, directory) =>
  directory === "." || path === directory || path.startsWith(directory + "/");
const git = (root, args) => run("git", ["-C", root, ...args]);

function walk(root, relative, files) {
  if (
    relative !== "." &&
    (forbidden.test(relative) ||
      relative.split("/").some((p) => p.startsWith(".")))
  )
    return;
  const path = join(root, relative);
  const stat = lstatSync(path);
  if (!stat.isDirectory()) {
    files.add(relative);
    return;
  }
  for (const child of readdirSync(path))
    walk(root, relative === "." ? child : relative + "/" + child, files);
}

export async function snapshot(root, cfg) {
  const tracked = existsSync(join(root, ".git"));
  const configs = [
    cfg.entryPoint,
    cfg.configFile,
    ...cfg.requiredAssets,
    ...cfg.publicationCredits,
    cfg.audio.source,
    ...cfg.requiredFonts
      .filter((f) => f.file)
      .map((f) => join(cfg.publicDir, f.file).split("\\").join("/")),
  ].filter(Boolean);
  const licensed = new Set(cfg.archive.licensedFonts);
  const required = new Set(["package.json", ...configs, ...licensed]);
  const wanted = (file) =>
    roots.test(file) ||
    required.has(file) ||
    (cfg.archive.include.some((path) => under(file, path)) &&
      text.test(file)) ||
    (under(file, cfg.publicDir) &&
      (media.test(file) || text.test(file) || font.test(file)));
  const candidates = new Set(
    tracked
      ? git(root, [
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
        ])
          .split("\0")
          .filter(Boolean)
      : [],
  );
  if (!tracked) {
    for (const name of readdirSync(root))
      if (roots.test(name)) candidates.add(name);
    for (const dir of new Set([...cfg.archive.include, cfg.publicDir])) {
      if (existsSync(join(root, dir))) walk(root, dir, candidates);
    }
  }
  for (const file of required) candidates.add(file);
  const inventory = [];
  for (const file of [...candidates].sort()) {
    projectPath(file);
    const exclude =
      forbidden.test(file) ||
      (file.split("/").some((part) => part.startsWith(".")) &&
        !roots.test(file)) ||
      cfg.archive.exclude.some((dir) => under(file, dir));
    if (exclude) {
      invariant(
        !required.has(file),
        `Required file is excluded from release inputs: ${file}`,
      );
      continue;
    }
    if (!wanted(file)) continue;
    const path = join(root, file);
    if (!existsSync(path)) {
      invariant(!required.has(file), `Missing required project file: ${file}`);
      continue;
    }
    const stat = lstatSync(path);
    invariant(
      stat.isFile() && realpathSync(path) === resolve(path),
      `Archive input must be a regular file within the project: ${file}`,
    );
    if (text.test(file) || roots.test(file))
      invariant(
        !secret.test(readFileSync(path, "utf8")),
        `Possible credential in release input: ${file}`,
      );
    if (required.has(file))
      invariant(stat.size > 0, `Required file is empty: ${file}`);
    inventory.push({
      file,
      bytes: stat.size,
      sha256: await sha256(path),
      ...(font.test(file) && !licensed.has(file) ? { localOnly: true } : {}),
    });
  }
  const names = new Set(inventory.map(({ file }) => file));
  const provenance = tracked
    ? {
        commit: git(root, ["rev-parse", "--verify", "HEAD"]).trim(),
        gitStatus: Object.fromEntries(
          git(root, [
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
            "--no-renames",
            "-z",
          ])
            .split("\0")
            .filter((row) => names.has(row.slice(3)))
            .map((row) => [row.slice(3), row.slice(0, 2)]),
        ),
      }
    : { commit: null, gitStatus: null };
  return { ...provenance, inventory };
}

async function copyChecked(root, dest, item) {
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(join(root, item.file), dest, constants.COPYFILE_EXCL);
  invariant(
    (await sha256(dest)) === item.sha256,
    `Input changed during release: ${item.file}`,
  );
}

export async function stagePublic(root, scratch, cfg, source) {
  const publicDir = join(scratch, "public");
  mkdirSync(publicDir);
  for (const item of source.inventory) {
    if (!item.file.startsWith(cfg.publicDir + "/")) continue;
    await copyChecked(
      root,
      join(publicDir, item.file.slice(cfg.publicDir.length + 1)),
      item,
    );
  }
  return publicDir;
}

export async function archive(root, scratch, source, settings, file) {
  const tree = join(scratch, "project");
  mkdirSync(tree);
  const distributable = source.inventory.filter((item) => !item.localOnly);
  for (const item of distributable)
    await copyChecked(root, join(tree, item.file), item);
  writeFileSync(
    join(tree, "release-environment.json"),
    JSON.stringify(settings, null, 2) + "\n",
  );
  run("tar", ["-czf", file, "-C", scratch, "project"], {
    env: {
      ...process.env,
      COPYFILE_DISABLE: "1",
      COPY_EXTENDED_ATTRIBUTES_DISABLE: "1",
    },
  });
  const actual = run("tar", ["-tzf", file])
    .split(/\r?\n/)
    .filter((item) => item && !item.endsWith("/"))
    .sort();
  const expected = [
    ...distributable.map(({ file: path }) => "project/" + path),
    "project/release-environment.json",
  ].sort();
  invariant(
    JSON.stringify(actual) === JSON.stringify(expected),
    "Archive contents do not match source inventory",
  );
}
