/**
 * The platform this bundle was built for.
 *
 * Injected at build time by `vite.config.ts` from `TAURI_ENV_PLATFORM`, so the
 * frontend can pick shortcut labels and the title-bar inset without asking the
 * backend at runtime. Values match Rust's `std::env::consts::OS`: "macos",
 * "windows", "linux".
 */
declare const __PLATFORM__: string;

export const isMac: boolean = __PLATFORM__ === 'macos';
export const isWindows: boolean = __PLATFORM__ === 'windows';

/**
 * The modifier key as it is printed on this platform. The bindings themselves
 * accept either (the handler checks `metaKey || ctrlKey`); this only decides
 * what the user reads.
 */
export const modLabel: string = isMac ? '⌘' : 'Ctrl';

/** `⌘ K` on macOS, `Ctrl K` on Windows. */
export function chord(key: string): string {
  return `${modLabel} ${key}`;
}
