import { api, type StatusSnapshot, type LogEntry } from '../api';
import { esc, fmtMs, fmtTime, icon, on, statusClass, toast, toastError } from '../ui';

let lastRecentAt: string | null = null;

export function mount(root: HTMLElement): void {
  root.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div>
          <h1>概览</h1>
        </div>
        <div class="page-actions">
          <button class="btn ghost" id="ov-sync" title="把已勾选模型写入客户端 models.json">
            ${icon('sync')}<span>同步到客户端</span>
          </button>
          <button class="btn primary" id="ov-toggle">${icon('play')}<span>启动</span></button>
        </div>
      </header>

      <div class="hero" id="ov-hero">
        <div class="hero-main">
          <div class="hero-kicker">
            <span class="label">监听地址</span>
            <span class="state-pill" id="ov-pill">已停止</span>
          </div>
          <div class="hero-readout">
            <span id="ov-host" class="dim">127.0.0.1</span><span id="ov-port" class="dim">:</span><span id="ov-portnum" class="dim">—</span>
          </div>
          <div class="hero-foot">
            <span id="ov-session-note">上游以会话头路由请求</span>
          </div>
        </div>
        <div class="hero-side">
          <div class="row">
            <span class="row-label">当前上游</span>
            <span class="row-value strong" id="ov-upstream">—</span>
          </div>
          <div class="row">
            <span class="row-label">已勾选模型</span>
            <span class="row-value" id="ov-models">—</span>
          </div>
          <div class="row">
            <span class="row-label">客户端令牌</span>
            <span class="row-value" id="ov-token">—</span>
          </div>
        </div>
      </div>

      <div class="banner-slot" id="ov-banner"></div>

      <div class="section">
        <span class="label">最近请求</span>
        <div class="card flush" id="ov-recent-card">
          <div class="empty" id="ov-recent-empty">
            ${icon('inbox')}
            <span>还没有请求经过这台代理</span>
          </div>
          <table class="log-table" id="ov-recent-table" hidden>
            <thead><tr><th>时间</th><th>请求</th><th>状态</th><th>耗时</th></tr></thead>
            <tbody id="ov-recent-body"></tbody>
          </table>
          <div class="card-head" style="border-top:1px solid var(--line); border-bottom:none; min-height:0; padding:10px 16px;">
            <span class="hint" id="ov-recent-note">仅显示最近 5 条元数据</span>
            <div style="flex:1"></div>
            <button class="btn ghost" id="ov-open-logs">查看全部 ${icon('chevron', 12)}</button>
          </div>
        </div>
      </div>

      <div class="section">
        <span class="label">客户端</span>
        <div class="card">
          <div class="row">
            <div class="row-stack">
              <div class="row-label">models.json</div>
              <div class="hint mono truncate" id="ov-client" title="">—</div>
            </div>
            <span class="chip" id="ov-client-state">—</span>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">写入方式</div>
              <div class="row-hint">只增删 Sluice 托管的条目，其他来源逐字节保留</div>
            </div>
            <span class="row-value strong">合并 · 原子</span>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">会话</div>
              <div class="row-hint" id="ov-session-detail">默认策略与令牌在设置中调整</div>
            </div>
            <span class="row-value" id="ov-session">—</span>
          </div>
        </div>
      </div>
    </div>
  `;

  root.querySelector<HTMLButtonElement>('#ov-toggle')!.addEventListener('click', async (event) => {
    const btn = event.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    const spinning = btn.innerHTML;
    btn.innerHTML = `${icon('restart')}<span>处理中…</span>`;
    try {
      const current = await api.status();
      const next = current.running ? await api.stopProxy() : await api.startProxy();
      apply(next);
      toast(next.running ? `已启动 · 127.0.0.1:${next.port}` : '已停止', { kind: 'ok', ttl: 3200 });
      window.dispatchEvent(new CustomEvent('sluice:status'));
    } catch (err) {
      toastError(err, '代理状态未改变');
    } finally {
      btn.disabled = false;
      btn.innerHTML = spinning;
      void paintToggle();
    }
  });

  root.querySelector<HTMLButtonElement>('#ov-sync')!.addEventListener('click', async (event) => {
    const btn = event.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    try {
      const report = await api.syncClient();
      if (report.unchanged) {
        toast('客户端已是最新', { kind: 'ok', ttl: 2800 });
      } else {
        toast(
          `已同步 · 新增 ${report.added} · 更新 ${report.updated} · 移除 ${report.removed}`,
          { kind: 'ok', ttl: 5200 },
        );
      }
      if (report.duplicateIds.length > 0) {
        const names = report.duplicateIds.map((d) => d.id).join('、');
        toast(`检测到重复模型 id：${names} · Sluice 不会删除其他来源的条目`, {
          kind: 'err',
          ttl: 9000,
        });
      }
      void refreshBanner();
    } catch (err) {
      toastError(err, '客户端未被修改');
    } finally {
      btn.disabled = false;
    }
  });

  on(root, '#ov-open-logs', () => {
    document.querySelector<HTMLElement>('.nav-item[data-view="logs"]')?.click();
  });

  void paintRecent();
  void paintSessionFacts();
  document.addEventListener('sluice:refresh', () => {
    void paintRecent();
    void refreshBanner();
    void paintSessionFacts();
  });
}

function paintToggle(): void {
  const btn = document.getElementById('ov-toggle') as HTMLButtonElement | null;
  if (!btn) return;
  const running = btn.dataset.running === 'true';
  btn.innerHTML = `${icon(running ? 'stop' : 'play')}<span>${running ? '停止' : '启动'}</span>`;
}

export function apply(status: StatusSnapshot): void {
  const set = (id: string, text: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  const setMono = (id: string, text: string, title = '') => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.setAttribute('title', title || text);
  };

  // Hero readout: dim when stopped, full contrast when live.
  const host = document.getElementById('ov-host');
  const colon = document.getElementById('ov-port');
  const portEl = document.getElementById('ov-portnum');
  if (host && colon && portEl) {
    const live = status.running && status.port;
    host.textContent = live ? '127.0.0.1' : '未监听';
    colon.textContent = live ? ':' : '';
    portEl.textContent = live ? String(status.port) : '';
    for (const el of [host, colon, portEl]) el.classList.toggle('dim', !live);
  }

  const pill = document.getElementById('ov-pill');
  if (pill) {
    pill.innerHTML = `<span class="dot${status.running ? ' on' : ''}"></span>${status.running ? '运行中' : '已停止'}`;
    pill.classList.toggle('live', status.running);
  }

  set('ov-upstream', status.active_profile_name ?? '未配置');
  set('ov-models', status.managed_count > 0 ? `${status.managed_count} 个` : '未勾选');
  setMono('ov-token', `${status.token_prefix}…`);
  setMono('ov-client', status.models_json_path);
  set('ov-client-state', status.models_json_path ? '已配置' : '未探测到');

  const toggle = document.getElementById('ov-toggle') as HTMLButtonElement | null;
  if (toggle) {
    toggle.dataset.running = String(status.running);
    toggle.classList.toggle('primary', !status.running);
    toggle.classList.toggle('quiet', status.running);
    paintToggle();
  }

  void refreshBanner(status);
}

/* ----------------------------------------------------------- session facts */

let sessionFacts: { strategy: string; prefix: string; ua: string } | null = null;

/** Reads the real defaults once; the Overview card must not guess. */
async function paintSessionFacts(): Promise<void> {
  try {
    const cfg = await api.config();
    sessionFacts = {
      strategy: cfg.global.session_default_strategy,
      prefix: cfg.global.session_prefix,
      ua: cfg.global.user_agent,
    };
  } catch {
    return;
  }

  const NAMES: Record<string, string> = {
    content: '内容哈希',
    fixed: '固定值',
    passthrough: '透传客户端',
  };

  const session = document.getElementById('ov-session');
  if (session) session.textContent = NAMES[sessionFacts.strategy] ?? sessionFacts.strategy;

  const detail = document.getElementById('ov-session-detail');
  if (detail) {
    detail.textContent = `前缀 ${sessionFacts.prefix || '无'} · 可在设置中调整`;
  }

  const note = document.getElementById('ov-session-note');
  if (note) {
    note.textContent = `${NAMES[sessionFacts.strategy] ?? sessionFacts.strategy} · 上游以会话头路由请求`;
  }
}

/* ------------------------------------------------------------------ banner */

let bannerKey = '';

async function refreshBanner(status?: StatusSnapshot): Promise<void> {
  const host = document.getElementById('ov-banner');
  if (!host) return;

  const current = status ?? (await api.status().catch(() => null));
  if (!current?.running) {
    if (host.firstElementChild) host.innerHTML = '';
    bannerKey = '';
    return;
  }

  try {
    const drift = await api.drift();
    const key = drift.kinds.join(',') + drift.path;
    if (key === bannerKey) return;
    bannerKey = key;

    if (drift.kinds.length === 0) {
      host.innerHTML = '';
      return;
    }

    if (drift.kinds.includes('unparseable')) {
      host.innerHTML = `
        <div class="banner err">
          ${icon('err')}
          <span class="banner-body"><strong>客户端配置无法解析</strong> · 未写入，以免覆盖你的文件<br><span class="mono hint" style="word-break:break-all">${esc(drift.path)}</span></span>
        </div>`;
      return;
    }

    if (drift.kinds.includes('duplicates')) {
      host.innerHTML = `
        <div class="banner">
          ${icon('warn')}
          <span class="banner-body"><strong>存在重复模型 id</strong> · Sluice 不会删除其他来源的条目，请在客户端清理</span>
        </div>`;
      return;
    }

    // Backend kinds are words from the sync engine, not for people to read.
    const DRIFT_LABELS: Record<string, string> = {
      missing: '条目缺失',
      stale_url: '地址过期',
      stale_fields: '字段过期',
    };
    const labels = drift.kinds.map((k) => DRIFT_LABELS[k]).filter(Boolean);

    host.innerHTML = `
      <div class="banner">
        ${icon('warn')}
        <span class="banner-body">客户端托管条目已变化${labels.length > 0 ? ` · ${labels.map(esc).join('、')}` : ''}</span>
        <button class="btn quiet" id="ov-fix">${icon('sync')}立即同步</button>
      </div>`;

    document.getElementById('ov-fix')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      try {
        await api.syncClient();
        bannerKey = '';
        host.innerHTML = '';
        toast('已同步到客户端', { kind: 'ok', ttl: 2800 });
      } catch (err) {
        btn.disabled = false;
        toastError(err, '客户端未被修改');
      }
    });
  } catch {
    host.innerHTML = '';
    bannerKey = '';
  }
}

/* ------------------------------------------------------------------ recent */

async function paintRecent(): Promise<void> {
  const body = document.getElementById('ov-recent-body');
  const table = document.getElementById('ov-recent-table');
  const empty = document.getElementById('ov-recent-empty');
  const note = document.getElementById('ov-recent-note');
  if (!body || !table || !empty) return;

  let entries: LogEntry[] = [];
  try {
    entries = await api.logs(5);
  } catch {
    return;
  }

  // Never trust the caller's limit: this surface shows at most five rows.
  const recent = entries.slice().reverse().slice(0, 5);
  table.hidden = recent.length === 0;
  empty.hidden = recent.length > 0;

  if (recent.length === 0) {
    note && (note.textContent = '代理收到第一个请求后会出现在这里');
    lastRecentAt = null;
    return;
  }

  note && (note.textContent = `最近 ${recent.length} 条 · 元数据不含请求体`);

  const isNew = recent[0]?.at !== lastRecentAt;
  lastRecentAt = recent[0]?.at ?? null;

  body.innerHTML = recent
    .map(
      (e, i) => `
      <tr class="${isNew && i === 0 ? 'is-new' : ''}">
        <td>${esc(fmtTime(e.at))}</td>
        <td class="path"><span class="method">${esc(e.method)}</span> ${esc(e.path)}</td>
        <td class="${statusClass(e.status)}">${e.status}</td>
        <td>${esc(fmtMs(e.elapsed_ms))}</td>
      </tr>`,
    )
    .join('');
}

export function unmount(): void {
  /* nothing owned */
}
