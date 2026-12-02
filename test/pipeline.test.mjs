import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.mjs";
import { archive, snapshot } from "../src/archive.mjs";
import { recovery } from "../src/recovery.mjs";
import { invariant, run } from "../src/media.mjs";

function temporary(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "release-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("config precedence and safe destination names", async (t) => {
  const root = temporary(t);
  writeFileSync(join(root, "video.mjs"), "export default 0;");
  writeFileSync(
    join(root, "release.mjs"),
    'export default { composition: "Original", destination: "/tmp", entryPoint: "video.mjs", concurrency: 4 }',
  );
  const cfg = await loadConfig(
    [
      "--config",
      "release.mjs",
      "--composition",
      "Override",
      "--concurrency",
      "1",
    ],
    root,
  );
  assert.equal(cfg.composition, "Override");
  assert.equal(cfg.concurrency, 1);
  assert.equal(cfg.entryPoint, "video.mjs");
  writeFileSync(
    join(root, "bad-hash.mjs"),
    'export default { composition: "Demo", destination: "/tmp", audio: {mode:"wav", source:"mix.wav", sha256:"invalid"} }',
  );
  await assert.rejects(
    loadConfig(["--config", "bad-hash.mjs"], root),
    /audio.sha256/,
  );
  await assert.rejects(
    loadConfig(["--config", "release.mjs", "--name", "../unsafe"], root),
    /safe release name/,
  );
  await assert.rejects(
    loadConfig(["--config", "release.mjs", "--audio", "../outside.wav"], root),
    /project-relative path/,
  );
  await assert.rejects(
    loadConfig(["--config", "release.mjs", "--name", "CON"], root),
    /safe release name/,
  );
  assert.throws(
    () =>
      run(process.execPath, [
        "src/cli.mjs",
        "--composition",
        "Demo",
        "--destination",
        join(root, "missing"),
      ]),
    /Destination does not exist/,
  );
});

test("source archive omits credentials and unlicensed font bytes", async (t) => {
  const root = temporary(t);
  const scratch = temporary(t);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "public/fonts"), { recursive: true });
  writeFileSync(join(root, "package.json"), "{}");
  writeFileSync(join(root, "package-lock.json"), "{}");
  writeFileSync(join(root, "src/index.ts"), "export {};");
  writeFileSync(join(root, "src/.env"), "PRIVATE=1");
  writeFileSync(join(root, "public/fonts/private-face.ttf"), "fixture");
  writeFileSync(join(root, "public/ok.svg"), "<svg/>");
  const args = ["--composition", "Demo", "--destination", scratch];
  const config = await loadConfig(args, root);
  config.requiredFonts = [{ file: "fonts/private-face.ttf" }];
  const source = await snapshot(root, config);
  assert.equal(
    source.inventory.find((f) => f.file.endsWith(".ttf")).localOnly,
    true,
  );
  const tar = join(scratch, "archive.tar.gz");
  await archive(root, scratch, source, { source }, tar);
  const listing = run("tar", ["-tzf", tar]);
  assert.match(listing, /public\/ok\.svg/);
  assert.doesNotMatch(listing, /\.env|\.ttf/);
  writeFileSync(
    join(root, "src/index.ts"),
    'const password = "example-secret-012345";',
  );
  await assert.rejects(snapshot(root, config), /Possible credential/);
});

test("validated stages resume and tampered or unknown files are protected", async (t) => {
  const folder = temporary(t);
  const scratch = temporary(t);
  const settings = { input: 1 };
  const check = (file) =>
    invariant(readFileSync(file, "utf8") === "checked", "Bad media");
  const build = (file) => writeFileSync(file, "checked");
  const recheck = async () => {};
  const start = recovery(folder, scratch, settings, recheck);
  await start.stage("master.mov", build, check);
  await assert.rejects(
    start.stage(
      "upload.mp4",
      () => {
        throw new Error("interrupted");
      },
      check,
    ),
    /interrupted/,
  );
  const resumed = recovery(folder, scratch, settings, recheck);
  await resumed.stage(
    "master.mov",
    () => {
      throw new Error("Rendered twice");
    },
    check,
  );
  await resumed.stage("upload.mp4", build, check);
  assert.throws(
    () => recovery(folder, scratch, { input: 2 }, recheck),
    /settings changed/,
  );
  writeFileSync(join(folder, "master.mov"), "tampered");
  await assert.rejects(
    resumed.stage("master.mov", build, check),
    /Refusing to overwrite/,
  );
  assert.equal(readFileSync(join(folder, "master.mov"), "utf8"), "tampered");
});
