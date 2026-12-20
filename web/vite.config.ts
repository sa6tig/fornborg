import { defineConfig } from "vite";

// The deployed site sends these from public/_headers. The dev and preview servers send them
// too, so a resource that cross-origin isolation would block fails locally first.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

// The rest of public/_headers, for the preview server only: the dev server injects CSS as inline
// <style> elements, which this policy blocks. Strict-Transport-Security is left out, since a
// browser would then insist on HTTPS for localhost.
const hardening = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=()",
};

export default defineConfig({
  server: { headers: isolation },
  preview: { headers: { ...isolation, ...hardening } },
});
