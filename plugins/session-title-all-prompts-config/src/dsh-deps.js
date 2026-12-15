import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

let cachedHostRequire;

function getHostRequire(ctx) {
  const ctxAnchor = ctx?.get?.("profileContext")?.installAnchor;
  if (ctxAnchor !== undefined) {
    cachedHostRequire = createRequire(ctxAnchor);
    return cachedHostRequire;
  }
  if (cachedHostRequire !== undefined) return cachedHostRequire;
  const envRoot = process.env.DSH_RUNTIME_ROOT;
  if (typeof envRoot === "string" && envRoot.length > 0) {
    cachedHostRequire = createRequire(join(envRoot, "package.json"));
    return cachedHostRequire;
  }
  // npm can launch DSH through a bin symlink outside its dependency tree.
  let anchor = process.argv[1] || import.meta.url;
  if (!anchor.startsWith("file:")) {
    try {
      anchor = realpathSync(anchor);
    } catch {
      // Keep the original anchor for virtual entry points.
    }
  }
  cachedHostRequire = createRequire(anchor);
  return cachedHostRequire;
}

/**
 * Dynamically import a DSH runtime package across both bundle-installed and raw `--patch` modes.
 * @param {string} specifier
 * @param {import('@deepseek-ai/cordis').Context} [ctx]
 */
export async function importDshPackage(specifier, ctx) {
  try {
    return await import(specifier);
  } catch {
    const req = getHostRequire(ctx);
    try {
      const resolved = req.resolve(specifier);
      return await import(pathToFileURL(resolved).href);
    } catch {
      const dshPkgDir = req.resolve("@deepseek-ai/dsh-app-boot/package.json");
      const appBootReq = createRequire(dshPkgDir);
      return await import(pathToFileURL(appBootReq.resolve(specifier)).href);
    }
  }
}
