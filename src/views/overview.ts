import { api, type Profile, type StatusSnapshot, type LogEntry } from '../api';
import { esc, fmtMs, fmtTime, icon, on, statusClass, toast, toastError } from '../ui';

let lastRecentAt: string | null = null;

export function mount(root: HTMLElement): void {
  root.innerHTML = `
    <div class="page">
      <header class="page-head" data-tauri-drag-region="deep">
        <h1 class="page-title">概览</h1>
        <div class="page-actions" data-tauri-drag-region="false">
          <button class="btn plain subtle" id="ov-sync" title="把已勾选模型写入客户端 models.json">
            ${icon('sync')}<span>同步</span>
          </button>
        </div>
      </header>

      <div class="hero" id="ov-hero">
        <div class="hero-main">
          <div class="hero-state" id="ov-state">
            <span class="dot" id="ov-dot"></span><span id="ov-state-text">已停止</span>
          </div>
          <div class="hero-addr">
            <span id="ov-host" class="dim">未监听</span><span id="ov-colon" class="dim"></span><span id="ov-portnum" class="dim"></span>
          </div>
          <div class="hero-sub" id="ov-sub">启动后，客户端把请求发到这里</div>
        </div>
        <div class="hero-actions">
          <button class="btn primary lg" id="ov-toggle">${icon('play')}<span>启动</span></button>
        </div>
      </div>

      <div class="banner-slot" id="ov-banner"></div>

      <section class="group">
        <div class="card">
          <button class="row row-button" id="ov-switch" aria-expanded="false" aria-controls="ov-upstream-list">
            <span class="row-main">
              <span class="row-title">当前上游</span>
              <span class="row-desc" id="ov-upstream-sub">点击切换</span>
            </span>
            <span class="row-control">
              <span class="row-value strong" id="ov-upstream">—</span>
              <span class="row-chevron">${icon('chevron', 11)}</span>
            </span>
          </button>
          <div class="reveal" id="ov-upstream-list">
            <div>
              <div class="picker" id="ov-picker"></div>
            </div>
          </div>
        </div>
      </section>

      <section class="group">
        <div class="group-label">
          <span>最近请求</span>
          <span class="spacer"></span>
          <button class="btn plain subtle" id="ov-open-logs">全部日志 ${icon('chevron', 11)}</button>
        </div>
        <div class="card" id="ov-recent-card">
          <div class="empty" id="ov-recent-empty">
            ${icon('inbox')}
            <span>还没有请求经过这台代理</span>
          </div>
          <table class="log-table" id="ov-recent-table" hidden>
            <thead><tr><th>时间</th><th>请求</th><th>状态</th><th>耗时</th></tr></thead>
            <tbody id="ov-recent-body"></tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  root.querySelector<HTMLButtonElement>('#ov-toggle')!.addEventListener('click', async (event) => {
    const btn = event.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    const label = btn.querySelector('span');
    const previous = label?.textContent ?? '启动';
    if (label) label.textContent = previous === '停止' ? '停止中…' : '启动中…';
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

  // One press shows the upstreams right here; picking one switches immediately.
  const switchBtn = root.querySelector<HTMLButtonElement>('#ov-switch')!;
  const switchList = root.querySelector<HTMLElement>('#ov-upstream-list')!;
  switchBtn.addEventListener('click', async () => {
    const open = switchBtn.getAttribute('aria-expanded') !== 'true';
    switchBtn.setAttribute('aria-expanded', String(open));
    switchList.classList.toggle('open', open);
    if (open) await paintPicker();
  });

  on(root, '#ov-open-logs', () => {
    document.querySelector<HTMLElement>('.nav-item[data-view="logs"]')?.click();
  });

  void paintRecent();
  void paintUpstreamName();
  document.addEventListener('sluice:refresh', () => {
    void paintRecent();
    void refreshBanner();
    void paintUpstreamName();
  });
}

function paintToggle(): void {
  const btn = document.getElementById('ov-toggle') as HTMLButtonElement | null;
  if (!btn) return;
  const running = btn.dataset.running === 'true';
  btn.innerHTML = `${icon(running ? 'stop' : 'play')}<span>${running ? '停止' : '启动'}</span>`;
  // One control, two meanings: teal while it would start the proxy, red while
  // it would take it down.
  btn.classList.toggle('primary', !running);
  btn.classList.toggle('stop', running);
}

export function apply(status: StatusSnapshot): void {
  const set = (id: string, text: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  // Hero readout: dim when stopped, full contrast when live.
  const host = document.getElementById('ov-host');
  const colon = document.getElementById('ov-colon');
  const portEl = document.getElementById('ov-portnum');
  if (host && colon && portEl) {
    const live = status.running && status.port;
    host.textContent = live ? '127.0.0.1' : '未监听';
    colon.textContent = live ? ':' : '';
    portEl.textContent = live ? String(status.port) : '';
    for (const el of [host, colon, portEl]) el.classList.toggle('dim', !live);
  }

  const state = document.getElementById('ov-state');
  const stateText = document.getElementById('ov-state-text');
  const dot = document.getElementById('ov-dot');
  if (state && stateText) {
    stateText.textContent = status.running ? '运行中' : '已停止';
    state.classList.toggle('live', status.running);
  }
  dot?.classList.toggle('on', status.running);

  const sub = document.getElementById('ov-sub');
  if (sub) {
    sub.textContent = status.running
      ? '客户端把 base URL 指向这个地址即可'
      : '启动后，客户端把请求发到这里';
  }

  set('ov-upstream', status.active_profile_name ?? '未配置');

  const toggle = document.getElementById('ov-toggle') as HTMLButtonElement | null;
  if (toggle) {
    toggle.dataset.running = String(status.running);
    paintToggle();
  }

  void refreshBanner(status);
}

/* ------------------------------------------------------------- upstreams */

let cachedProfiles: Profile[] = [];

async function paintUpstreamName(): Promise<void> {
  try {
    const [profiles, status] = await Promise.all([api.profiles(), api.status()]);
    cachedProfiles = profiles;
    const el = document.getElementById('ov-upstream');
    if (el) el.textContent = status.active_profile_name ?? '未配置';
    const sub = document.getElementById('ov-upstream-sub');
    if (sub) {
      sub.textContent =
        profiles.length === 0
          ? '还没有上游，去「上游」页新增一个'
          : profiles.length === 1
            ? '点此查看或新增'
            : `${profiles.length} 个可切换`;
    }
  } catch {
    /* bridge not ready */
  }
}

async function paintPicker(): Promise<void> {
  const host = document.getElementById('ov-picker');
  if (!host) return;

  let profiles = cachedProfiles;
  let activeId: string | null = null;
  try {
    const [list, status] = await Promise.all([api.profiles(), api.status()]);
    profiles = list;
    cachedProfiles = list;
    activeId = status.active_profile;
  } catch {
    /* fall back to the cached list */
  }

  const rows = profiles
    .map((p) => {
      const active = p.id === activeId;
      return `
        <button class="pick" data-pick="${esc(p.id)}" ${active ? 'data-active="true"' : ''}>
          <span class="pick-mark">${active ? icon('check', 12) : ''}</span>
          <span class="pick-main">
            <span class="pick-title">${esc(p.name)}</span>
            <span class="pick-sub mono">${esc(p.upstream_base)}</span>
          </span>
        </button>`;
    })
    .join('');

  host.innerHTML =
    rows +
    `<button class="pick pick-new" id="ov-manage">
       <span class="pick-mark">${icon('plus', 12)}</span>
       <span class="pick-main"><span class="pick-title">管理上游</span></span>
     </button>`;

  host.querySelectorAll<HTMLElement>('[data-pick]').forEach((el) => {
    el.addEventListener('click', async () => {
      if (el.dataset.active === 'true') return;
      const id = el.dataset.pick!;
      el.setAttribute('disabled', '');
      try {
        const status = await api.setActiveProfile(id);
        apply(status);
        await paintUpstreamName();
        const list = document.getElementById('ov-upstream-list');
        const btn = document.getElementById('ov-switch');
        btn?.setAttribute('aria-expanded', 'false');
        list?.classList.remove('open');
        toast(`已切换到 ${status.active_profile_name}`, { kind: 'ok', ttl: 2800 });
        window.dispatchEvent(new CustomEvent('sluice:status'));
      } catch (err) {
        el.removeAttribute('disabled');
        toastError(err, '上游未切换');
      }
    });
  });

  host.querySelector('#ov-manage')?.addEventListener('click', () => {
    document.querySelector<HTMLElement>('.nav-item[data-view="upstreams"]')?.click();
  });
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
          <span class="banner-body"><strong>客户端配置无法解析</strong> · 未写入，以免覆盖你的文件<br><span class="mono hint">${esc(drift.path)}</span></span>
        </div>`;
      return;
    }

    if (drift.kinds.includes('duplicates')) {
      host.innerHTML = `
        <div class="banner">
          ${icon('warn')}
          <span class="banner-body"><strong>存在重复模型 id</strong> · 请在客户端清理其他来源的同名条目</span>
        </div>`;
      return;
    }

    // Backend kinds are words from the sync engine, not for people to read.
    const DRIFT_LABELS: Record<string, string> = {
      missing: '条目缺失',
      extra: '条目多余',
      stale_url: '地址过期',
      stale_fields: '字段过期',
    };
    const labels = drift.kinds.map((k) => DRIFT_LABELS[k]).filter(Boolean);

    host.innerHTML = `
      <div class="banner">
        ${icon('warn')}
        <span class="banner-body">客户端托管条目已变化${labels.length > 0 ? ` · ${labels.map(esc).join('、')}` : ''}</span>
        <button class="btn plain" id="ov-fix">立即同步</button>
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
    lastRecentAt = null;
    return;
  }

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
