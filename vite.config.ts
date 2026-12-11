import { defineConfig } from 'vite';

// Tauri sets TAURI_ENV_PLATFORM when it drives the build, using Rust's OS names
// ("macos", "windows", "linux"). A bare `vite build` has no such variable, and
// Node's `process.platform` uses different words ("darwin", "win32"), so map it
// into the same vocabulary rather than leaking a second spelling.
const NODE_TO_PLATFORM: Record<string, string> = {
  darwin: 'macos',
  win32: 'windows',
};

const platform =
  process.env.TAURI_ENV_PLATFORM ?? NODE_TO_PLATFORM[process.platform] ?? process.platform;

export default defineConfig({
  root: 'src',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    // WebView2 on Windows 10/11 is evergreen Chromium; Safari 16 is the macOS
    // floor. Chromium accepts everything Safari does, so one target serves both.
    target: 'safari16',
  },
  define: {
    __PLATFORM__: JSON.stringify(platform),
  },
  server: {
    port: 5199,
    strictPort: true,
  },
});
