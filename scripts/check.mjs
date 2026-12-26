import { readFile, readdir, access, glob } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { syncVersion } from "./version.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
await syncVersion(root, undefined, true);
const extension = join(root, "extension");
const manifest = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
const files = await readdir(extension, { recursive: true });
const scripts = new Map();
for await (const name of glob("{agent,extension,server,platform,scripts,tests}/**/*.{js,mjs}", { cwd: root })) {
  const path = join(root, name);
  execFileSync(process.execPath, ["--check", path], { stdio: "pipe" });
  scripts.set(path, await readFile(path, "utf8"));
}
function checkExtensionSource(name, source) {
  if (/Write a concise, natural public seller reply|api\/v1\/chat\/completions|id="prompt-text"|127\.0\.0\.1:8787|connection-token|open-settings/.test(source)) throw new Error(`Backend-only or obsolete connection content in ${name}`);
}
const ids = new Set();
const references = [];
// Include static elements created by view templates in nested modules.
for (const [path, source] of scripts) {
  if (!path.startsWith(extension + (process.platform === "win32" ? "\\" : "/"))) continue;
  for (const [, id] of source.matchAll(/<[^<>]*?\bid="([\w-]+)"/g)) ids.add(id);
}
for (const name of files.filter(name => name.endsWith(".html"))) {
  const html = await readFile(join(extension, name), "utf8");
  checkExtensionSource(name, html);
  const pageIds = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  if (new Set(pageIds).size !== pageIds.length) throw new Error(`Duplicate HTML ID in ${name}.`);
  pageIds.forEach(id => ids.add(id));
  for (const [, values] of html.matchAll(/\b(?:for|aria-controls|aria-labelledby|aria-describedby|data-close)="([^"]+)"/g)) {
    for (const id of values.split(/\s+/)) if (!pageIds.includes(id)) throw new Error(`Missing ${id} in ${name}.`);
  }
  for (const [, tag, attribute, reference] of html.matchAll(/<([a-z][\w-]*)\b[^>]*?\b(src|href)="([^"#]+)"/gi)) {
    if (tag === "a" && attribute === "href" && reference.startsWith("https://")) continue;
    references.push(join(dirname(name), reference));
  }
}
for (const name of files.filter(name => name.endsWith(".js"))) {
  const source = scripts.get(join(extension, name));
  checkExtensionSource(name, source);
  for (const [, id] of source.matchAll(/\$\("([^"]+)"\)/g)) if (!ids.has(id)) throw new Error(`Missing element ${id} used by ${name}.`);
}
// A panel action must also be accepted by the service worker before it reaches the coordinator.
const background = scripts.get(join(extension, "app/background/worker.js"));
const commands = new Set(JSON.parse(background.match(/const commands = (\[[^;]+\]);/)?.[1] || "[]"));
if (!commands.size) throw new Error("Missing worker command list.");
commands.add("READ_REVIEWS");
for (const name of files.filter(file => /\.(?:js|html)$/.test(file))) {
  const panel = await readFile(join(extension, name), "utf8");
  for (const [, action] of panel.matchAll(/(?:(?<!\.)\b(?:command|act)\(|data-command=)"([A-Z_]+)"/g)) {
    if (!commands.has(action)) throw new Error(`Panel command ${action} in ${name} is missing from the background dispatcher.`);
  }
}
for (const name of new Set([manifest.background.service_worker, manifest.side_panel.default_path,
  ...Object.values(manifest.icons), "floating.js", "busy.html", ...references])) {
  await access(join(extension, name));
}
// Validate relative imports against their actual module, including server imports
// of shared extension validators.
for (const [path, source] of scripts) {
  if (path.startsWith(join(root, "server")) && /node:sqlite|DatabaseSync|editProduct\(|service\.catalog\(/.test(source)) {
    throw new Error(`Product storage must stay in the browser environment: ${path}`);
  }
  for (const [, reference] of source.matchAll(/(?:from\s+|import\s*(?:\(\s*)?)["'](\.[^"'?]+)(?:\?[^"']*)?["']/g)) {
    await access(resolve(dirname(path), reference));
  }
}
if (manifest.manifest_version !== 3) throw new Error("Expected Manifest V3.");
if (manifest.host_permissions?.join(",") !== "http://*/*,https://*/*") throw new Error("Expected ordinary-page access for the moving status badge.");
if (manifest.permissions.join(",") !== "sidePanel,storage,alarms,tabs,scripting,nativeMessaging") throw new Error("Unexpected permissions.");
if (!manifest.key) throw new Error("A stable extension identity is required.");
if (!manifest.content_security_policy.extension_pages.includes("connect-src 'self'")) throw new Error("Extension fetch is restricted to its own update proof and status resources.");
if (Number(manifest.minimum_chrome_version) < 142) throw new Error("Side panel close events require Chromium 142+.");
console.log(`Source check passed: ${scripts.size} JavaScript files, valid imports, UI references, manifest and local assets.`);
