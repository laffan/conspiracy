import { defineConfig } from "vite";

// Two targets from one source tree:
//
//   vite build             → dist/      the Tauri app (macOS, iPad)
//   vite build --mode web  → dist-web/  the browser build for GitHub Pages
//
// `__TARGET__` is replaced at build time so the web bundle drops the Tauri
// code paths (filesystem, native HTTP, the Apple Pencil bridge); the
// runtime check in src/platform still guards a dev server opened in a
// browser. The web build uses a relative base, so it works from
// https://<user>.github.io/<repo>/ without knowing the repo name.

// `tauri ios dev` sets TAURI_DEV_HOST to the Mac's LAN address so the iPad
// can reach the dev server.
const tauriHost = process.env.TAURI_DEV_HOST;

export default defineConfig(({ mode }) => {
  const web = mode === "web";
  return {
    base: web ? "./" : "/",
    clearScreen: false,
    define: {
      __TARGET__: JSON.stringify(web ? "web" : "app"),
    },
    envPrefix: ["VITE_", "TAURI_"],
    server: tauriHost
      ? { host: tauriHost, port: 5173, strictPort: true, hmr: { protocol: "ws", host: tauriHost, port: 5174 } }
      : { port: 5173, strictPort: true },
    build: {
      target: ["es2021", "chrome100", "safari15"],
      outDir: web ? "dist-web" : "dist",
      emptyOutDir: true,
      sourcemap: !!process.env.TAURI_DEBUG,
      minify: !process.env.TAURI_DEBUG,
      chunkSizeWarningLimit: 1500,
    },
  };
});
