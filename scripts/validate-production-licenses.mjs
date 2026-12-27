import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url)));
const allowed = new Set(["MIT", "BSD-3-Clause", "Apache-2.0"]);
const observed = new Map();
// These two existing lockfile entries predate CodeCompass. Match the exact
// reviewed package, version, declared license and installed license text.
// Do not accept arbitrary SEE LICENSE declarations or future versions.
const pinned = new Map([
  ["bpmn-js@18.31.1", { declared:"SEE LICENSE IN LICENSE", label:"bpmn.io (watermark obligation)", sha:"5788cf8bd61481776cee1c943595525499a1355c045e9244f92e6c8092c06770" }],
  ["inherits-browser@0.1.0", { declared:"ISC", label:"ISC", sha:"5e46d1c918308e68ec3b9ca9d421f41248485eaed9fb8f10b80cb89c8574a7fb" }],
]);

for (const [path, metadata] of Object.entries(lock.packages || {})) {
  if (!path.startsWith("node_modules/") || metadata.dev === true) continue;
  const manifestPath = new URL(`../${path}/package.json`, import.meta.url);
  if (!existsSync(manifestPath)) throw new Error(`production dependency is not installed: ${path}`);
  const manifest = JSON.parse(readFileSync(manifestPath));
  const license = Array.isArray(manifest.license) ? manifest.license.join(" OR ") : manifest.license;
  const id = `${manifest.name}@${manifest.version}`;
  if (!allowed.has(license)) {
    const entry = pinned.get(id), file = new URL(`../${path}/LICENSE`, import.meta.url);
    if (!entry || entry.declared !== license || !existsSync(file) ||
      createHash("sha256").update(readFileSync(file)).digest("hex") !== entry.sha) {
      throw new Error(`unreviewed production license: ${id}:${license || "missing"}`);
    }
    observed.set(id, entry.label);
  } else observed.set(id, license);
}

if (observed.size < 4) throw new Error("production dependency license inventory is unexpectedly small");
process.stdout.write(`Validated ${observed.size} production dependency licenses: ${[...new Set(observed.values())].sort().join(", ")}.\n`);
