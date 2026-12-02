import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invariant, sha256 } from "./media.mjs";

export function recovery(folder, scratch, settings, recheck) {
  const path = join(folder, ".release-state.json");
  const id = createHash("sha256")
    .update(JSON.stringify(settings))
    .digest("hex");
  const state = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : { id, hashes: {} };
  invariant(
    state.id === id,
    "Release inputs or settings changed. Use a new release name.",
  );
  return {
    hashes: state.hashes,
    async stage(name, build, verify) {
      const final = join(folder, name);
      if (existsSync(final)) {
        invariant(
          state.hashes[name] && (await sha256(final)) === state.hashes[name],
          `Refusing to overwrite or reuse existing output: ${name}`,
        );
        return verify(final);
      }
      const pending = join(scratch, name);
      await build(pending);
      const result = await verify(pending);
      await recheck();
      state.hashes[name] = await sha256(pending);
      writeFileSync(join(scratch, "state.json"), JSON.stringify(state));
      renameSync(join(scratch, "state.json"), path);
      invariant(!existsSync(final), `Output appeared during release: ${name}`);
      renameSync(pending, final);
      return result;
    },
  };
}
