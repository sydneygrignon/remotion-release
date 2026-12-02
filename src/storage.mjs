import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  statfsSync,
} from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { invariant } from "./media.mjs";

export const GiB = 1024 ** 3;
export function within(root, path) {
  const result = relative(root, path);
  return (
    result === "" ||
    (!isAbsolute(result) &&
      result !== ".." &&
      !result.startsWith(".." + (process.platform === "win32" ? "\\" : "/")))
  );
}

export function destinationFor(root, cfg) {
  invariant(
    existsSync(cfg.destination),
    "Destination does not exist. Mount the volume and create the directory first.",
  );
  const destination = realpathSync(cfg.destination);
  invariant(
    statSync(destination).isDirectory(),
    "Destination must be a directory",
  );
  invariant(
    !within(root, destination),
    "Use a destination outside the source project",
  );
  if (!cfg.verifyOnly) accessSync(destination, constants.W_OK);
  if (cfg.requireSeparateVolume && !cfg.verifyOnly)
    invariant(
      statSync(destination).dev !== statSync(root).dev,
      "Destination must be on a separate filesystem",
    );
  return destination;
}

export function requireSpace(destination, bytes) {
  const disk = statfsSync(destination);
  invariant(
    disk.bavail * disk.bsize >= bytes,
    `Insufficient space at destination. Required: ${(bytes / GiB).toFixed(2)} GiB`,
  );
}

export function workspace(destination, folder, preflight) {
  if (!preflight) mkdirSync(folder, { recursive: true });
  invariant(
    preflight ||
      (lstatSync(folder).isDirectory() && realpathSync(folder) === folder),
    "Release folder must be a real directory",
  );
  const lock = join(folder, ".release-lock");
  if (!preflight) {
    try {
      mkdirSync(lock);
    } catch (error) {
      if (error.code === "EEXIST")
        throw new Error(
          "Release is locked. Check for a running release before removing a stale .release-lock.",
        );
      throw error;
    }
  }
  let scratch;
  try {
    scratch = mkdtempSync(
      join(preflight ? destination : folder, ".remotion-release-"),
    );
  } catch (error) {
    if (!preflight) rmdirSync(lock);
    throw error;
  }
  return {
    scratch,
    close() {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } finally {
        if (!preflight) rmdirSync(lock);
      }
    },
  };
}
