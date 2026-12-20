import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

// public/_headers is the one copy of the deployed site's response headers. The local servers
// send them too, so a resource the policy would block fails locally first.
function siteHeaders(): Record<string, string> {
  const text = readFileSync(new URL("public/_headers", import.meta.url), "utf8");
  const headers: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^\s+([\w-]+):\s*(.+?)\s*$/.exec(line);
    if (m) headers[m[1]] = m[2];
  }
  return headers;
}

const site = siteHeaders();
const ISOLATION = ["Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy"];
for (const name of ISOLATION) {
  if (!site[name]) throw new Error(`public/_headers has no ${name}`);
}

// The dev server injects CSS as inline <style> elements, which the Content Security Policy
// blocks, so it sends only the isolation headers.
const dev = Object.fromEntries(ISOLATION.map((name) => [name, site[name]]));
// Strict-Transport-Security on localhost would make the browser insist on HTTPS there.
const { "Strict-Transport-Security": _hsts, ...preview } = site;

export default defineConfig({
  server: { headers: dev },
  preview: { headers: preview },
  // The Content Security Policy blocks data: URLs, which Vite would make of small imported assets.
  build: { assetsInlineLimit: 0 },
});
