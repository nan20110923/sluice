// Shared UI helpers: escaping, toasts, formatting.

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function toast(message: string, kind: 'info' | 'ok' | 'err' = 'info', ttl = 3600): void {
  const host = document.getElementById('toasts');
  if (!host) return;

  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  host.appendChild(el);

  window.setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .2s ease';
    window.setTimeout(() => el.remove(), 220);
  }, ttl);
}

export function fmtTokens(n: number | null): string {
  if (!n) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

export function fmtTime(iso: string): string {
  // "2026-12-08T12:34:56.789Z" -> "12:34:56"
  const t = iso.split('T')[1];
  return t ? t.slice(0, 8) : iso;
}

export function fmtBytes(n: number | null): string {
  if (n === null || n === undefined) return '—';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}M`;
  if (n >= 1024) return `${Math.round(n / 1024)}K`;
  return `${n}B`;
}

export function statusClass(status: number): string {
  if (status >= 500) return 'status-5xx';
  if (status >= 400) return 'status-4xx';
  return 'status-2xx';
}

export function errorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Wire a delegated click handler; avoids re-binding on every render. */
export function on(root: HTMLElement, selector: string, handler: (el: HTMLElement) => void): void {
  root.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    const match = target?.closest<HTMLElement>(selector);
    if (match && root.contains(match)) handler(match);
  });
}
