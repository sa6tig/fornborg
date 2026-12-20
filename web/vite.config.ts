import { defineConfig } from "vite";

// The deployed site sends these from public/_headers. The dev and preview servers send them
// too, so a resource that cross-origin isolation would block fails locally first.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  server: { headers: isolation },
  preview: { headers: isolation },
});
