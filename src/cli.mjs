#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { loadConfig, usage } from "./config.mjs";
import { release } from "./release.mjs";

try {
  const root = realpathSync(process.cwd());
  const config = await loadConfig(process.argv.slice(2), root);
  if (config.help) console.log(usage);
  else if (config.version)
    console.log(
      JSON.parse(readFileSync(new URL("../package.json", import.meta.url)))
        .version,
    );
  else await release(root, config);
} catch (error) {
  console.error(`remotion-release: ${error.message}`);
  process.exitCode = 1;
}
