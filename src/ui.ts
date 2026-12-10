// Shared UI primitives: escaping, icons, toasts, theme, motion-aware helpers.

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ------------------------------------------------------------------ icons */

const PATHS: Record<string, string> = {
  play: '<path d="M8 5.4v13.2a.9.9 0 0 0 1.37.76l10.3-6.6a.9.9 0 0 0 0-1.52L9.37 4.64A.9.9 0 0 0 8 5.4Z"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>',
  sync: '<path d="M20.5 11a8.5 8.5 0 0 0-15-5.4L3.5 8"/><path d="M3.5 4v4h4"/><path d="M3.5 13a8.5 8.5 0 0 0 15 5.4l2-2.4"/><path d="M20.5 20v-4h-4"/>',
  check: '<path d="M4.6 12.6 9.3 17l10-10.4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M9.5 7V4.8A1.3 1.3 0 0 1 10.8 3.5h2.4A1.3 1.3 0 0 1 14.5 4.8V7"/><path d="M6.5 7v12.2A1.8 1.8 0 0 0 8.3 21h7.4a1.8 1.8 0 0 0 1.8-1.8V7"/><path d="M10 11v6M14 11v6"/>',
  pencil: '<path d="M12.5 5.2 18.8 11.5"/><path d="M4.2 19.8l1.1-4.6a2 2 0 0 1 .53-.92L16.7 3.4a1.9 1.9 0 0 1 2.7 0l1.2 1.2a1.9 1.9 0 0 1 0 2.7L9.7 18.2a2 2 0 0 1-.92.52l-4.58 1.08Z"/>',
  search: '<circle cx="11" cy="11" r="6.4"/><path d="m15.7 15.7 4.3 4.3"/>',
  download: '<path d="M12 4v10.5"/><path d="m7.6 10.4 4.4 4.4 4.4-4.4"/><path d="M4.5 18v1.2A1.8 1.8 0 0 0 6.3 21h11.4a1.8 1.8 0 0 0 1.8-1.8V18"/>',
  eye: '<path d="M2.7 12S6.4 5.5 12 5.5 21.3 12 21.3 12 17.6 18.5 12 18.5 2.7 12 2.7 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M4 4l16 16"/><path d="M9.9 5.9A9.5 9.5 0 0 1 12 5.5c5.6 0 9.3 6.5 9.3 6.5a17 17 0 0 1-2.6 3.4"/><path d="M6.4 7.8A16.7 16.7 0 0 0 2.7 12S6.4 18.5 12 18.5a9 9 0 0 0 3.5-.7"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  chevron: '<path d="m9 5.5 7 6.5-7 6.5"/>',
  info: '<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.4"/><circle cx="12" cy="8" r=".9" fill="currentColor" stroke="none"/>',
  warn: '<path d="M10.3 4.3 2.9 17.2A1.6 1.6 0 0 0 4.3 19.6h15.4a1.6 1.6 0 0 0 1.4-2.4L13.7 4.3a2 2 0 0 0-3.4 0Z"/><path d="M12 9.4v4"/><circle cx="12" cy="16.2" r=".9" fill="currentColor" stroke="none"/>',
  err: '<circle cx="12" cy="12" r="8.6"/><path d="m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6"/>',
  pause: '<rect x="8" y="6" width="3" height="12" rx="1"/><rect x="13" y="6" width="3" height="12" rx="1"/>',
  restart: '<path d="M3.6 12a8.4 8.4 0 1 0 2.6-6.1"/><path d="M3.4 4.2v5h5"/>',
  inbox: '<path d="M3.5 13.5 6.2 5.6A2 2 0 0 1 8.1 4.2h7.8a2 2 0 0 1 1.9 1.4l2.7 7.9"/><path d="M3.5 13.5h4.2l1.1 2.2h6.4l1.1-2.2h4.2v3.9a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2Z"/>',
  keyboard: '<rect x="2.6" y="6" width="18.8" height="12" rx="2.4"/><path d="M7 10h.01M10.3 10h.01M13.6 10h.01M17 10h.01M7 13.6h.01M17 13.6h.01M10 14h4"/>',
  folder: '<path d="M3.5 7.4a2 2 0 0 1 2-2h3.1l1.8 2.2h8.1a2 2 0 0 1 2 2v8.6a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>',
};

export function icon(name: string, size = 16): string {
  const body = PATHS[name] ?? '';
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/* ------------------------------------------------------------------ motion */

const mq = (query: string): MediaQueryList | null => {
  try {
    return typeof window.matchMedia === 'function' ? window.matchMedia(query) : null;
  } catch {
    return null;
  }
};

export const prefersReducedMotion = (): boolean =>
  mq('(prefers-reduced-motion: reduce)')?.matches ?? false;

/** True when the app-level override or the OS preference asks for less motion. */
export const reduceMotion = (): boolean =>
  prefersReducedMotion() || document.documentElement.classList.contains('force-reduce');

const raf = (fn: FrameRequestCallback): void => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn);
  else window.setTimeout(() => fn(performance.now()), 16);
};

/** Runs a state change on the next frame so CSS transitions actually animate. */
export function nextFrame(fn: () => void): void {
  raf(() => raf(fn));
}

/* ------------------------------------------------------------------ toasts */

export type ToastKind = 'info' | 'ok' | 'err';

interface ToastOptions {
  kind?: ToastKind;
  ttl?: number;
  /** Optional inline action, e.g. 撤销. Fires once and dismisses. */
  action?: { label: string; run: () => void };
}

const TOAST_ICON: Record<ToastKind, string> = { info: 'info', ok: 'check', err: 'err' };

/** Shows a toast. Returns a dismiss function. */
export function toast(message: string, kindOrOptions: ToastKind | ToastOptions = 'info', ttl = 4200): () => void {
  const opts: ToastOptions = typeof kindOrOptions === 'string' ? { kind: kindOrOptions, ttl } : kindOrOptions;
  const kind = opts.kind ?? 'info';
  const life = opts.ttl ?? 4200;

  const host = document.getElementById('toasts');
  if (!host) return () => {};
  if (reduceMotion()) host.style.setProperty('--dur-3', '1ms');

  // Keep at most three; drop the oldest without a leaving animation (no pile-up).
  while (host.children.length >= 3) host.firstElementChild?.remove();

  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  el.innerHTML = `
    <span class="toast-icon">${icon(TOAST_ICON[kind], 15)}</span>
    <span class="toast-text"></span>
    ${opts.action ? `<button class="toast-action">${esc(opts.action.label)}</button>` : ''}
    <span class="toast-progress" style="animation-duration:${life}ms"></span>
  `;
  el.querySelector('.toast-text')!.textContent = message;
  host.appendChild(el);

  let done = false;
  const dismiss = () => {
    if (done) return;
    done = true;
    el.classList.add('leaving');
    window.setTimeout(() => el.remove(), reduceMotion() ? 130 : 200);
  };

  const timer = window.setTimeout(dismiss, life);
  el.addEventListener('mouseenter', () => window.clearTimeout(timer));
  el.addEventListener('mouseleave', () => window.setTimeout(dismiss, Math.min(1600, life)));

  el.querySelector('.toast-action')?.addEventListener('click', () => {
    try {
      opts.action?.run();
    } finally {
      dismiss();
    }
  });

  return dismiss;
}

/** Error toast that explains rather than just reporting. */
export function toastError(err: unknown, hint?: string): void {
  toast(hint ? `${errorText(err)} — ${hint}` : errorText(err), { kind: 'err', ttl: 7000 });
}

/* --------------------------------------------------------------- formatting */

export function fmtTokens(n: number | null): string {
  if (!n) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

export function fmtTime(iso: string): string {
  const t = iso.split('T')[1];
  return t ? t.slice(0, 8) : iso;
}

export function fmtBytes(n: number | null): string {
  if (n === null || n === undefined) return '—';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

export function fmtMs(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${n} ms`;
}

export function statusClass(status: number): string {
  if (status >= 500) return 'st-5xx';
  if (status >= 400) return 'st-4xx';
  if (status >= 300) return 'st-3xx';
  return 'st-2xx';
}

export function errorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/* ------------------------------------------------------------------- misc */

/** Wire a delegated click handler; avoids re-binding on every render. */
export function on(root: HTMLElement, selector: string, handler: (el: HTMLElement, ev: Event) => void): void {
  root.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    const match = target?.closest<HTMLElement>(selector);
    if (match && root.contains(match)) handler(match, event);
  });
}

/* ------------------------------------------------------------------ flags */

export function readFlag(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeFlag(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore: preference is best-effort */
  }
}

/* ------------------------------------------------------------------ theme */

export type ThemeChoice = 'system' | 'light' | 'dark';

const THEME_KEY = 'sluice.theme';

export function getThemeChoice(): ThemeChoice {
  const saved = readFlag(THEME_KEY);
  return saved === 'light' || saved === 'dark' ? saved : 'system';
}

export function applyTheme(choice: ThemeChoice): void {
  writeFlag(THEME_KEY, choice);
  const dark =
    choice === 'dark' ||
    (choice === 'system' && (mq('(prefers-color-scheme: dark)')?.matches ?? true));
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function watchSystemTheme(): void {
  mq('(prefers-color-scheme: dark)')?.addEventListener('change', () => {
    if (getThemeChoice() === 'system') applyTheme('system');
  });
}

/* -------------------------------------------------------------- segmented */

/**
 * Segmented control. Returns the root; re-render with setSegment() to move the
 * thumb (animates from its current position, interruptible).
 */
export function segmented(
  items: { value: string; label: string }[],
  current: string,
  onPick: (value: string) => void,
  ariaLabel: string,
  id?: string,
): HTMLElement {
  const root = document.createElement('div');
  root.className = 'seg';
  if (id) root.id = id;
  root.setAttribute('role', 'radiogroup');
  root.setAttribute('aria-label', ariaLabel);
  root.style.setProperty('--n', String(items.length));

  const thumb = document.createElement('span');
  thumb.className = 'seg-thumb';
  root.appendChild(thumb);

  items.forEach((item, i) => {
    const btn = document.createElement('button');
    btn.className = 'seg-item';
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.dataset.value = item.value;
    btn.textContent = item.label;
    btn.addEventListener('click', () => onPick(item.value));
    root.appendChild(btn);
    if (item.value === current) root.style.setProperty('--i', String(i));
  });

  root.querySelectorAll<HTMLElement>('.seg-item').forEach((btn) => {
    btn.setAttribute('aria-checked', String(btn.dataset.value === current));
  });

  return root;
}

export function setSegment(root: HTMLElement, value: string): void {
  const items = [...root.querySelectorAll<HTMLElement>('.seg-item')];
  const index = items.findIndex((b) => b.dataset.value === value);
  if (index < 0) return;
  root.style.setProperty('--i', String(index));
  items.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === value)));
}

/** Switch control with optimistic flip + rollback. */
export function switchControl(checked: boolean, onChange: (next: boolean) => Promise<boolean> | boolean): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'switch';
  btn.setAttribute('role', 'switch');
  btn.setAttribute('aria-checked', String(checked));
  btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    const next = btn.getAttribute('aria-checked') !== 'true';
    btn.setAttribute('aria-checked', String(next)); // optimistic: press has an answer
    btn.disabled = true;
    try {
      const settled = await onChange(next);
      if (settled !== next) btn.setAttribute('aria-checked', String(settled));
    } catch (err) {
      btn.setAttribute('aria-checked', String(!next)); // visible rollback
      toastError(err);
    } finally {
      btn.disabled = false;
    }
  });
  return btn;
}
