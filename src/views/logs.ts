import { api, type LogEntry } from '../api';
import {
  esc,
  fmtBytes,
  fmtMs,
  fmtTime,
  icon,
  segmented,
  setSegment,
  statusClass,
  toast,
  toastError,
} from '../ui';

let timer: number | null = null;
let live = true;
let query = '';
let firstLoad = true;
let segEl: HTMLElement | null = null;

export function mount(root: HTMLElement): void {
  root.innerHTML = `
    <div class="page wide">
      <header class="page-head" data-tauri-drag-region="deep">
        <h1 class="page-title">日志</h1>
        <div class="page-sub">仅元数据 · 不含请求体、请求头或密钥</div>
        <div class="page-actions" data-tauri-drag-region="false">
          <div id="lg-mode"></div>
          <button class="icon-btn" id="lg-export" title="导出 JSONL" aria-label="导出 JSONL">${icon('download')}</button>
        </div>
      </header>

      <section class="group first">
        <div class="card">
          <div class="model-toolbar">
            <div class="search" style="max-width:320px;">
              ${icon('search')}
              <input class="field" id="lg-filter" data-search placeholder="过滤路径、方法或状态" autocomplete="off" spellcheck="false" />
            </div>
            <span class="hint" id="lg-count" style="margin-left:auto;">—</span>
            <button class="btn plain subtle" id="lg-clear">${icon('trash')}<span>清空</span></button>
          </div>

          <div class="log-wrap" id="lg-wrap">
            <table class="log-table">
              <thead>
                <tr>
                  <th>时间</th><th>方法</th><th>路径</th><th>状态</th><th>耗时</th><th>会话</th><th>大小</th>
                </tr>
              </thead>
              <tbody id="lg-body"></tbody>
            </table>
            <div class="empty" id="lg-empty">
              ${icon('inbox')}
              <span id="lg-empty-text">暂无记录 · 客户端发出请求后会出现在这里</span>
            </div>
          </div>
        </div>
        <p class="hint" style="margin:9px 3px 0;">
          环形缓冲保留最近 500 条 · 文件日志 2 MB 轮转保留 5 份
        </p>
      </section>
    </div>
  `;

  const modeHost = root.querySelector<HTMLElement>('#lg-mode')!;
  const seg = segmented(
    [
      { value: 'live', label: '实时' },
      { value: 'paused', label: '暂停' },
    ],
    live ? 'live' : 'paused',
    (value) => {
      live = value === 'live';
      setSegment(seg, value);
      if (live) void reload();
    },
    '日志刷新模式',
  );
  segEl = seg;
  modeHost.replaceWith(seg);

  root.querySelector<HTMLInputElement>('#lg-filter')!.addEventListener('input', (event) => {
    query = (event.currentTarget as HTMLInputElement).value.trim().toLowerCase();
    void reload();
  });

  const clearBtn = root.querySelector<HTMLButtonElement>('#lg-clear')!;
  const disarmClear = () => {
    clearBtn.dataset.armed = 'false';
    clearBtn.classList.remove('armed');
    if (clearBtn.isConnected) clearBtn.innerHTML = `${icon('trash')}<span>清空</span>`;
  };
  clearBtn.addEventListener('sluice:disarm', disarmClear);
  clearBtn.addEventListener('click', async () => {
    if (clearBtn.dataset.armed !== 'true') {
      clearBtn.dataset.armed = 'true';
      clearBtn.classList.add('armed');
      clearBtn.innerHTML = `${icon('trash')}<span>确认清空</span>`;
      window.setTimeout(() => {
        if (clearBtn.dataset.armed === 'true') disarmClear();
      }, 4000);
      return;
    }
    clearBtn.dataset.armed = 'false';
    clearBtn.classList.remove('armed');
    clearBtn.innerHTML = `${icon('trash')}<span>清空</span>`;
    try {
      await api.clearLogs();
      firstLoad = true;
      await reload();
      toast('日志已清空', { kind: 'ok', ttl: 2600 });
    } catch (err) {
      toastError(err, '日志未清空');
    }
  });

  root.querySelector<HTMLButtonElement>('#lg-export')!.addEventListener('click', async () => {
    // Ask the backend where the log directory actually is: hardcoding a path
    // here produced a literal `~` folder in the working directory.
    let path = '';
    try {
      const paths = await api.appPaths();
      path = paths.logs ? `${paths.logs}/export.jsonl` : '';
    } catch {
      path = '';
    }
    if (!path) {
      toast('无法确定日志目录', { kind: 'err', ttl: 5000 });
      return;
    }
    try {
      const count = await api.exportLogs(path);
      toast(`已导出 ${count} 条到 ${path}`, { kind: 'ok', ttl: 6000 });
    } catch (err) {
      toastError(err, '导出失败');
    }
  });

  startTimer();
  void reload();
}

function startTimer(): void {
  stopTimer();
  timer = window.setInterval(() => {
    if (live) void reload();
  }, 2000);
}

function stopTimer(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

async function reload(): Promise<void> {
  const body = document.getElementById('lg-body');
  if (!body) return;

  try {
    const entries = await api.logs(300);
    render(entries);
  } catch (err) {
    body.innerHTML = '';
    const empty = document.getElementById('lg-empty');
    const text = document.getElementById('lg-empty-text');
    if (empty) empty.hidden = false;
    if (text) text.textContent = `无法读取日志：${String(err)}`;
  }
}

function render(entries: LogEntry[]): void {
  const body = document.getElementById('lg-body');
  const count = document.getElementById('lg-count');
  const empty = document.getElementById('lg-empty');
  const emptyText = document.getElementById('lg-empty-text');
  if (!body) return;

  const newestFirst = entries.slice().reverse();

  if (count) {
    const filtered = query.length > 0;
    count.textContent = filtered
      ? `${filterEntries(newestFirst).length} / ${newestFirst.length} 条 · 已过滤`
      : `${newestFirst.length} 条 · 最新在上`;
  }

  if (newestFirst.length === 0) {
    clearRows();
    if (empty) empty.hidden = false;
    if (emptyText) emptyText.textContent = '暂无记录 · 客户端发出请求后会出现在这里';
    firstLoad = false;
    return;
  }

  // Reconcile against what is already in the DOM instead of re-rendering all
  // rows: only additions and removals touch the document, so a 2s refresh of
  // 300 rows never flickers, never moves scroll, and stays cheap.
  const wanted = filterEntries(newestFirst);
  const wantedKeys = wanted.map(keyOf);
  const existing = new Map<string, HTMLTableRowElement>();
  for (const row of [...body.querySelectorAll<HTMLTableRowElement>('tr[data-key]')]) {
    existing.set(row.dataset.key!, row);
  }

  if (wanted.length === 0) {
    clearRows();
    if (empty) empty.hidden = false;
    if (emptyText) emptyText.textContent = `没有匹配「${query}」的记录`;
    firstLoad = false;
    return;
  }

  if (empty) empty.hidden = true;

  const wantedSet = new Set(wantedKeys);
  for (const [key, row] of existing) {
    if (!wantedSet.has(key)) row.remove();
  }

  // If the reader has scrolled into history, whatever they are reading must
  // not move. Anchor on the first visible row and restore its visual offset
  // after the DOM settles; inserts above it are exactly what we compensate
  // for, and inserts below change nothing.
  const wrap = document.getElementById('lg-wrap');
  const anchor = wrap ? firstVisibleRow(wrap) : null;
  const anchorOffset = anchor ? rowOffset(wrap!, anchor) : 0;

  // Build top-down; insertBefore places each row at the right index.
  let cursor: ChildNode | null = body.firstChild;
  for (const entry of wanted) {
    const key = keyOf(entry);
    let row = existing.get(key);
    if (row) {
      if (row === cursor) cursor = cursor.nextSibling;
      else body.insertBefore(row, cursor);
      continue;
    }
    row = document.createElement('tr');
    row.dataset.key = key;
    row.innerHTML = cellsFor(entry);
    if (!firstLoad) row.classList.add('is-new');
    body.insertBefore(row, cursor);
    if (!firstLoad) {
      // One-shot highlight; leave no class behind that could re-animate.
      window.setTimeout(() => row!.classList.remove('is-new'), 400);
    }
  }

  if (wrap && anchor?.isConnected) {
    const drift = rowOffset(wrap, anchor) - anchorOffset;
    if (drift !== 0) wrap.scrollTop += drift;
  }

  firstLoad = false;
}

/** The first body row whose bottom edge is inside the scroll viewport. */
function firstVisibleRow(wrap: HTMLElement): HTMLTableRowElement | null {
  const viewportTop = wrap.getBoundingClientRect().top;
  for (const row of wrap.querySelectorAll<HTMLTableRowElement>('#lg-body tr')) {
    if (row.getBoundingClientRect().bottom > viewportTop + 1) return row;
  }
  return null;
}

/** Row position relative to the scrolling content, independent of scrollTop. */
function rowOffset(wrap: HTMLElement, row: HTMLElement): number {
  return row.getBoundingClientRect().top - wrap.getBoundingClientRect().top + wrap.scrollTop;
}

function clearRows(): void {
  const body = document.getElementById('lg-body');
  body?.replaceChildren();
}

function keyOf(e: LogEntry): string {
  return `${e.at}|${e.method}|${e.path}|${e.status}|${e.elapsed_ms}|${e.request_bytes}`;
}

/** Inner cells only; the caller owns the <tr> so it can reconcile nodes. */
function cellsFor(e: LogEntry): string {
  const errorChip = e.error
    ? ` <span class="chip err" title="${esc(e.error)}">${esc(e.error.slice(0, 18))}</span>`
    : '';
  return `
    <td>${esc(fmtTime(e.at))}</td>
    <td><span class="method">${esc(e.method)}</span></td>
    <td class="path" title="${esc(e.path)}">${esc(e.path)}${errorChip}</td>
    <td class="${statusClass(e.status)}">${e.status}</td>
    <td>${esc(fmtMs(e.elapsed_ms))}</td>
    <td>${esc(e.session_prefix)}…</td>
    <td>${esc(fmtBytes(e.request_bytes))}</td>`;
}

function filterEntries(entries: LogEntry[]): LogEntry[] {
  if (!query) return entries;
  return entries.filter((e) => {
    const hay = `${e.method} ${e.path} ${e.status} ${e.session_prefix}`.toLowerCase();
    return hay.includes(query);
  });
}

export function unmount(): void {
  stopTimer();
}

export function pause(): void {
  live = false;
  if (segEl) setSegment(segEl, 'paused');
}

export function resume(): void {
  live = true;
  if (segEl) setSegment(segEl, 'live');
  void reload();
}
