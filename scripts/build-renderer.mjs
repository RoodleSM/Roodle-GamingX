// Empacota o app web (boot.ts → renderer.ts) em www/ para o Capacitor.
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

rmSync("www", { recursive: true, force: true });
mkdirSync("www", { recursive: true });
await build({
  entryPoints: ["src/renderer/boot.ts"],
  outfile: "www/renderer.js",
  bundle: true, format: "iife", platform: "browser", target: "chrome100", sourcemap: false, minify: process.env.NODE_ENV === "production",
  alias: { "node:events": require.resolve("events/"), events: require.resolve("events/") },
  inject: ["scripts/buffer-shim.mjs"],
  define: { global: "globalThis" },
  logLevel: "info",
});
for (const f of ["index.html", "styles.css", "controller.webp", "skypro.webp", "skypro-art.webp"]) cpSync(`src/renderer/${f}`, `www/${f}`);
