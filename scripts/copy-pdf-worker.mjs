// Copies the pdf.js worker and its data files into public/pdfjs/ so the browser loads
// them from this server (no CDN). Runs on `npm install`; the folder is git-ignored.

import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = join(root, "node_modules", "pdfjs-dist");
const out = join(root, "public", "pdfjs");

if (!existsSync(pkg)) {
  console.warn("[prober] pdfjs-dist is not installed yet; skipping the pdf.js asset copy.");
} else {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // The legacy build runs in older browsers too, which matters on a borrowed demo laptop.
  cpSync(join(pkg, "legacy", "build", "pdf.worker.min.mjs"), join(out, "pdf.worker.min.mjs"));
  for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    cpSync(join(pkg, dir), join(out, dir), { recursive: true });
  }
  console.log("[prober] copied pdf.js worker and data files to public/pdfjs/");
}
