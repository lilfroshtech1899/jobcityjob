/* ============================================================
 * Jobcityjob — static build helper.
 * 1. Generates frontend/js/config/runtime-config.js from environment
 *    variables (reuses scripts/generate-runtime-config.js).
 * 2. Assembles the static SPA into public/ so Vercel/Netlify have an
 *    Output/Publish Directory to serve (see vercel.json, netlify.toml).
 *
 * Source layout -> deployed layout is intentionally flattened so the
 * browser-facing paths remain unchanged:
 *   frontend/html/index.html      -> public/index.html
 *   frontend/html/404.html        -> public/404.html
 *   frontend/html/desk/index.html -> public/desk/index.html
 *   frontend/public/*             -> public/*
 *   deployment/netlify/_redirects -> public/_redirects
 *   frontend/css                  -> public/css
 *   frontend/js                   -> public/js
 *   frontend/assets               -> public/assets
 *
 * Usage:  node scripts/build.js
 * ============================================================ */
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

await import("./generate-runtime-config.js");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const fileMap = [
  ["frontend/html/index.html", "index.html"],
  ["frontend/html/404.html", "404.html"],
  ["frontend/html/desk/index.html", "desk/index.html"],
  ["frontend/public/robots.txt", "robots.txt"],
  ["frontend/public/sitemap.xml", "sitemap.xml"],
  ["deployment/netlify/_redirects", "_redirects"],
];

for (const [from, to] of fileMap) {
  const source = join(root, from);
  const destination = join(out, to);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, { force: true });
}

const dirMap = [
  ["frontend/css", "css"],
  ["frontend/js", "js"],
  ["frontend/assets", "assets"],
];

for (const [from, to] of dirMap) {
  cpSync(join(root, from), join(out, to), { recursive: true, force: true });
}

console.log("[jobcityjob] static site assembled into public/ (frontend source -> deployed paths).");
