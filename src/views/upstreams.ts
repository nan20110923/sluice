import {
  api,
  type DiscoveredModel,
  type Profile,
  type SessionStrategy,
} from '../api';
import { apply } from './overview';
import { esc, fmtTokens, icon, nextFrame, on, toast, toastError } from '../ui';

interface State {
  profiles: Profile[];
  activeId: string | null;
  editing: Profile | null;
  dirty: boolean;
  /** Profile the user tried to open while the editor had unsaved edits. */
  pendingSwitch: Profile | null;
  models: DiscoveredModel[];
  modelsLoaded: boolean;
  query: string;
}

const state: State = {
  profiles: [],
  activeId: null,
  editing: null,
  dirty: false,
  pendingSwitch: null,
  models: [],
  modelsLoaded: false,
  query: '',
};

export function mount(host: HTMLElement): void {
  host.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div>
          <h1>上游</h1>
          <div class="page-sub">每个上游包含独立的地址、密钥、请求头与模型选择</div>
        </div>
        <div class="page-actions">
          <button class="btn quiet" id="up-new">${icon('plus')}<span>新增上游</span></button>
        </div>
      </header>

      <div class="split" id="up-split">
        <div class="split-list">
          <div class="list" id="up-list" role="listbox" aria-label="上游配置"></div>
          <div class="split-list-foot">
            <span class="hint" id="up-count">—</span>
          </div>
        </div>
        <div class="split-main" id="up-main">
          <div class="empty" style="flex:1;">
            ${icon('inbox')}
            <span>选择一个上游开始编辑</span>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="section-head">
          <span class="label">模型</span>
          <span class="spacer"></span>
          <button class="btn primary" id="md-sync" disabled>${icon('sync')}<span>保存勾选并同步</span></button>
        </div>
        <div class="card flush" style="margin-top:10px;">
          <div class="model-toolbar">
            <button class="btn quiet" id="md-refresh">${icon('download')}<span>从上游拉取</span></button>
            <div class="search">
              ${icon('search')}
              <input class="field" id="md-search" data-search placeholder="过滤模型名称或 id" autocomplete="off" spellcheck="false" />
            </div>
            <span class="hint" id="md-hint" style="margin-left:auto;">尚未拉取</span>
          </div>
          <div class="model-list" id="md-list">
            <div class="empty">
              ${icon('inbox')}
              <span>还没有模型列表<br><strong>从上游拉取</strong> 以获取可暴露给客户端的模型</span>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="card">
          <div class="row">
            <div class="row-stack">
              <div class="row-label">客户端地址</div>
              <div class="row-hint">客户端应把 base URL 指向这里</div>
            </div>
            <span class="row-value" id="up-client-url">—</span>
          </div>
          <div class="row">
            <div class="row-stack">
              <div class="row-label">请求头占位符</div>
              <div class="row-hint"><code>{{session}}</code> 每请求派生 · <code>{{api_key}}</code> 替换为上游密钥</div>
            </div>
            <span class="row-value">可用</span>
          </div>
        </div>
      </div>
    </div>
  `;

  wire(host);
  document.addEventListener('sluice:save', () => {
    if (host.classList.contains('active')) saveActive();
  });
  document.addEventListener('sluice:refresh', () => {
    if (host.classList.contains('active')) void loadProfiles();
  });
  void boot();
}

/* -------------------------------------------------------------------- boot */

async function boot(): Promise<void> {
  await loadProfiles();
  const cached = await api.cachedModels().catch(() => [] as DiscoveredModel[]);
  if (cached.length > 0) {
    state.models = cached;
    state.modelsLoaded = true;
    renderModels();
  }
  await syncSelectedFromActive();
}

async function loadProfiles(): Promise<void> {
  try {
    const [profiles, status] = await Promise.all([api.profiles(), api.status()]);
    state.profiles = profiles;
    state.activeId = status.active_profile;
    renderProfileList();
    if (!state.editing) {
      const selected = profiles.find((p) => p.id === state.activeId) ?? profiles[0];
      if (selected) selectProfile(selected, { animate: false });
    } else if (state.editing?.id) {
      const editingId = state.editing.id;
      const fresh = profiles.find((p) => p.id === editingId);
      if (fresh) state.editing = fresh;
    }
  } catch (err) {
    toastError(err);
  }
}

/* ------------------------------------------------------------ profile list */

function renderProfileList(): void {
  const list = document.getElementById('up-list');
  const count = document.getElementById('up-count');
  if (!list) return;

  if (state.profiles.length === 0) {
    list.innerHTML = `
      <div class="empty">
        ${icon('inbox')}
        <span>还没有上游配置<br><strong>新增上游</strong> 并填入地址与密钥</span>
      </div>`;
    if (count) count.textContent = '0 个上游';
    return;
  }

  if (count) count.textContent = `${state.profiles.length} 个上游 · 点击切换编辑`;

  list.innerHTML = state.profiles
    .map((p) => {
      const active = state.activeId === p.id;
      const selected = state.editing?.id === p.id;
      return `
        <div class="list-item" role="option"
             aria-selected="${selected}"
             data-select="${esc(p.id)}"
             tabindex="0">
          <div class="list-main">
            <div class="list-title">
              ${esc(p.name)}
              ${active ? '<span class="chip accent">使用中</span>' : ''}
            </div>
            <div class="list-sub">${esc(p.upstream_base)}</div>
          </div>
          <div class="list-actions">
            ${
              active
                ? ''
                : `<button class="icon-btn" data-activate="${esc(p.id)}" title="切换到这个上游">${icon('play', 14)}</button>`
            }
            <button class="icon-btn" data-delete="${esc(p.id)}" title="删除这个上游">${icon('trash', 14)}</button>
          </div>
        </div>`;
    })
    .join('');
}

/* ------------------------------------------------------------- editor */

function selectProfile(profile: Profile, opts: { animate?: boolean } = {}): void {
  state.editing = structuredClone(profile);
  state.dirty = false;
  renderProfileList();
  renderEditor({ animate: opts.animate !== false });
}

function blankProfile(): Profile {
  return {
    id: '',
    name: '',
    upstream_base: 'https://opencode.ai/inference/go',
    client_url: 'http://127.0.0.1:{port}/v1/chat/completions',
    api_key: '',
    headers: [{ name: 'x-opencode-session', value: '{{session}}' }],
    session_strategy: null,
    fixed_session: null,
    user_agent: null,
    network_mode: null,
    selected_models: [],
  };
}

function renderEditor(opts: { animate?: boolean } = {}): void {
  const main = document.getElementById('up-main');
  const profile = state.editing;
  if (!main || !profile) return;

  const isNew = !profile.id;
  const strategy = profile.session_strategy ?? '';

  main.innerHTML = `
    <div id="up-switch-prompt"></div>
    <div class="split-main-head">
      <span class="title">${isNew ? '新增上游' : '编辑上游'}</span>
      <span class="unsaved" id="up-unsaved"><span class="dot" style="background:currentColor;width:5px;height:5px;"></span>未保存</span>
      <span class="spacer" style="flex:1"></span>
      ${
        isNew
          ? ''
          : `<button class="btn ghost" id="f-activate" ${state.activeId === profile.id ? 'disabled' : ''}>
               ${icon('play', 13)}${state.activeId === profile.id ? '当前使用中' : '设为当前上游'}
             </button>`
      }
    </div>
    <div class="split-main-body">
      <div class="form-stack">
        <div class="grid-2">
          <div class="field-group">
            <label class="field-label" for="f-name">名称</label>
            <input class="field" id="f-name" value="${esc(profile.name)}" placeholder="OpenCode Go" autocomplete="off" />
          </div>
          <div class="field-group">
            <label class="field-label" for="f-base">上游 Base URL</label>
            <input class="field mono" id="f-base" value="${esc(profile.upstream_base)}" placeholder="https://…" autocomplete="off" spellcheck="false" />
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="f-key">API Key</label>
          <div class="input-wrap">
            <input class="field mono" id="f-key" type="password" value="${esc(profile.api_key)}" placeholder="oc_sk_…" autocomplete="off" spellcheck="false" />
            <button class="icon-btn" id="f-key-eye" type="button" aria-label="显示密钥">${icon('eye', 14)}</button>
          </div>
          <div class="field-note">只保存在本机配置中（权限 0600），不会写入客户端</div>
        </div>

        <div class="grid-2">
          <div class="field-group">
            <label class="field-label" for="f-strategy">会话策略</label>
            <div class="select-wrap">
              <select class="field" id="f-strategy">
                <option value="">继承全局</option>
                <option value="content">内容哈希</option>
                <option value="fixed">固定值</option>
                <option value="passthrough">透传客户端</option>
              </select>
            </div>
            <div class="field-note" id="f-strategy-note"></div>
          </div>
          <div class="field-group reveal ${strategy === 'fixed' ? 'open' : ''}" id="f-fixed-wrap">
            <div>
              <label class="field-label" for="f-fixed">固定会话值</label>
              <input class="field mono" id="f-fixed" value="${esc(profile.fixed_session ?? '')}" placeholder="任意非空字符串" autocomplete="off" />
              <div class="field-note">所有请求共用这个值，上游会把它们视为同一会话</div>
            </div>
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="f-headers">请求头规则</label>
          <textarea class="field" id="f-headers" rows="3" spellcheck="false" placeholder="x-opencode-session: {{session}}">${esc(
            profile.headers.map((h) => `${h.name}: ${h.value}`).join('\n'),
          )}</textarea>
          <div class="field-note">每行 <code>Name: value</code>；支持 <code>{{session}}</code> 与 <code>{{api_key}}</code></div>
        </div>
      </div>
    </div>
    <div class="split-main-foot">
      <button class="btn primary" id="f-save">${icon('check')}<span>保存</span></button>
      <button class="btn quiet" id="f-cancel">取消</button>
      <span class="spacer" style="flex:1"></span>
      ${isNew ? '' : `<button class="btn ghost" id="f-reset">恢复为已保存值</button>`}
    </div>
  `;

  const host = main;
  const strategyEl = host.querySelector<HTMLSelectElement>('#f-strategy')!;
  strategyEl.value = strategy;

  const fixedWrap = host.querySelector<HTMLElement>('#f-fixed-wrap')!;
  const note = host.querySelector<HTMLElement>('#f-strategy-note')!;

  const STRATEGY_NOTES: Record<string, string> = {
    '': '使用设置页的默认策略',
    content: '按请求内容派生，同一对话落在同一会话',
    fixed: '所有请求共用固定值',
    passthrough: '沿用客户端自带的会话头',
  };

  const syncStrategy = () => {
    const open = strategyEl.value === 'fixed';
    fixedWrap.classList.toggle('open', open);
    note.textContent = STRATEGY_NOTES[strategyEl.value] ?? '';
  };
  strategyEl.addEventListener('change', syncStrategy);

  // Any edit flips the "未保存" marker once, with a short rise.
  host
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>(
      'input:not(.check), textarea, select',
    )
    .forEach((el) => {
      const mark = () => markDirty();
      el.addEventListener('input', mark);
      el.addEventListener('change', mark);
    });

  host.querySelector<HTMLButtonElement>('#f-key-eye')!.addEventListener('click', (event) => {
    const btn = event.currentTarget as HTMLButtonElement;
    const input = host.querySelector<HTMLInputElement>('#f-key')!;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.innerHTML = icon(show ? 'eyeOff' : 'eye', 14);
    btn.setAttribute('aria-label', show ? '隐藏密钥' : '显示密钥');
  });

  host.querySelector<HTMLButtonElement>('#f-cancel')!.addEventListener('click', () => {
    discard();
  });

  host.querySelector<HTMLButtonElement>('#f-reset')?.addEventListener('click', () => {
    const fresh = state.profiles.find((p) => p.id === profile.id);
    if (!fresh) return;
    state.editing = structuredClone(fresh);
    state.dirty = false;
    renderEditor({ animate: false });
    toast('已恢复为已保存值', { ttl: 2400 });
  });

  host.querySelector<HTMLButtonElement>('#f-activate')?.addEventListener('click', async (event) => {
    if (!state.editing?.id) return;
    const btn = event.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    try {
      const status = await api.setActiveProfile(state.editing.id);
      state.activeId = status.active_profile;
      apply(status);
      renderProfileList();
      renderEditor({ animate: false });
      toast(`已切换到 ${status.active_profile_name}`, { kind: 'ok', ttl: 3000 });
      await syncSelectedFromActive();
      window.dispatchEvent(new CustomEvent('sluice:status'));
    } catch (err) {
      btn.disabled = false;
      toastError(err, '上游未切换');
    }
  });

  host.querySelector<HTMLButtonElement>('#f-save')!.addEventListener('click', () => void save(profile));

  // Esc closes the editor, ⌘S saves.
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && document.activeElement?.closest('#up-main')) {
      discard();
    }
  };
  host.addEventListener('keydown', onKey);

  if (opts.animate !== false) {
    // enter from origin: the panel already exists; animate its body in.
    const body = host.querySelector<HTMLElement>('.split-main-body');
    if (body) {
      body.style.opacity = '0';
      body.style.transform = 'translateY(4px)';
      nextFrame(() => {
        body.style.transition = 'opacity 220ms var(--ease-out), transform 220ms var(--ease-out)';
        body.style.opacity = '1';
        body.style.transform = 'none';
      });
    }
  }

  paintClientUrl();
}

/** Inline decision strip: the pending profile name, discard, or stay. */
function renderSwitchPrompt(profile: Profile): void {
  paintSwitchPrompt(profile);
}

function paintSwitchPrompt(profile?: Profile): void {
  const host = document.getElementById('up-switch-prompt');
  if (!host) return;

  const pending = profile ?? state.pendingSwitch;
  if (!pending) {
    host.innerHTML = '';
    return;
  }

  host.innerHTML = `
    <div class="banner" style="margin: 0 18px 12px;">
      ${icon('warn')}
      <span class="banner-body">当前编辑器有未保存的修改。打开「${esc(pending.name)}」会丢弃这些修改。</span>
      <button class="btn quiet" id="sw-stay">留下继续编辑</button>
      <button class="btn danger" id="sw-discard">丢弃并打开</button>
    </div>`;

  host.querySelector<HTMLButtonElement>('#sw-stay')!.addEventListener('click', () => {
    state.pendingSwitch = null;
    paintSwitchPrompt();
    renderProfileList();
  });

  host.querySelector<HTMLButtonElement>('#sw-discard')!.addEventListener('click', () => {
    const target = state.pendingSwitch;
    state.pendingSwitch = null;
    state.dirty = false;
    paintSwitchPrompt();
    if (target) selectProfile(target);
  });
}

function saveActive(): void {
  const btn = document.getElementById('f-save') as HTMLButtonElement | null;
  if (btn && state.editing) void save(state.editing);
}

function markDirty(): void {
  if (state.dirty) return;
  state.dirty = true;
  document.getElementById('up-unsaved')?.classList.add('on');
}

function discard(): void {
  state.dirty = false;
  const profile = state.profiles.find((p) => p.id === state.editing?.id) ?? state.profiles[0];
  if (profile) {
    state.editing = structuredClone(profile);
    renderProfileList();
    renderEditor({ animate: false });
  } else {
    const main = document.getElementById('up-main');
    if (main) {
      main.innerHTML = `<div class="empty" style="flex:1;">${icon('inbox')}<span>选择一个上游开始编辑</span></div>`;
    }
  }
}

function collect(): Profile | null {
  const profile = state.editing;
  const main = document.getElementById('up-main');
  if (!profile || !main) return null;

  const headers = (main.querySelector<HTMLTextAreaElement>('#f-headers')!.value ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.indexOf(':');
      if (idx < 0) return { name: line, value: '' };
      return { name: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() };
    })
    .filter((h) => h.name.length > 0);

  const chosen = main.querySelector<HTMLSelectElement>('#f-strategy')!.value;

  return {
    ...profile,
    name: main.querySelector<HTMLInputElement>('#f-name')!.value.trim(),
    upstream_base: main.querySelector<HTMLInputElement>('#f-base')!.value.trim(),
    api_key: main.querySelector<HTMLInputElement>('#f-key')!.value.trim(),
    headers,
    session_strategy: chosen === '' ? null : (chosen as SessionStrategy),
    fixed_session:
      chosen === 'fixed' ? main.querySelector<HTMLInputElement>('#f-fixed')!.value.trim() : null,
  };
}

async function save(base: Profile): Promise<void> {
  const payload = collect();
  if (!payload) return;

  if (!payload.name) {
    fieldError('f-name', '名称不能为空');
    return;
  }
  if (!payload.upstream_base) {
    fieldError('f-base', '上游地址不能为空');
    return;
  }
  if (payload.session_strategy === 'fixed' && !payload.fixed_session) {
    fieldError('f-fixed', '固定会话值不能为空');
    return;
  }

  const btn = document.getElementById('f-save') as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `${icon('restart')}<span>保存中…</span>`;
  }

  try {
    const saved = await api.saveProfile({ ...payload, id: base.id });
    state.dirty = false;
    await loadProfiles();
    state.editing = structuredClone(state.profiles.find((p) => p.id === saved.id) ?? saved);
    renderProfileList();
    renderEditor({ animate: false });
    toast(base.id ? '已保存' : '已创建上游', { kind: 'ok', ttl: 2600 });
    window.dispatchEvent(new CustomEvent('sluice:status'));
  } catch (err) {
    toastError(err, '未保存');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `${icon('check')}<span>保存</span>`;
    }
  }
}

function fieldError(id: string, message: string): void {
  const input = document.getElementById(id) as HTMLInputElement | null;
  if (!input) return;
  input.classList.remove('invalid');
  void input.offsetWidth; // restart the shake
  input.classList.add('invalid');
  input.focus();
  toast(message, { kind: 'err', ttl: 4000 });
  input.addEventListener('input', () => input.classList.remove('invalid'), { once: true });
}

function paintClientUrl(): void {
  const el = document.getElementById('up-client-url');
  if (!el || !state.editing) return;
  el.textContent = state.editing.client_url.replace('{port}', '…');
  el.setAttribute('title', state.editing.client_url);
}

/* --------------------------------------------------------------- models */

function renderModels(): void {
  const list = document.getElementById('md-list');
  const hint = document.getElementById('md-hint');
  if (!list) return;

  const usable = state.models.filter((m) => m.chat_capable);
  if (hint) {
    hint.textContent = usable.length > 0 ? `${usable.length} 个可用` : '没有可用的对话模型';
  }

  if (usable.length === 0) {
    list.innerHTML = `
      <div class="empty">
        ${icon('inbox')}
        <span>没有可用的对话模型<br>上游可能还未配置或返回为空</span>
      </div>`;
    return;
  }

  list.innerHTML = usable
    .map((m) => {
      const capabilities = [
        m.supports_tool_call ? '工具' : '',
        m.supports_reasoning ? '推理' : '',
        m.supports_images ? '图像' : '',
      ].filter(Boolean);

      return `
        <div class="model-row" data-row data-name="${esc(`${m.name} ${m.id}`.toLowerCase())}" data-model-id="${esc(m.id)}">
          <button class="check" role="checkbox" aria-checked="false" data-model="${esc(m.id)}" aria-label="选择 ${esc(m.name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5 9.5 17 19.5 6.5"/></svg>
          </button>
          <div class="model-name">
            <div class="title">${esc(m.name)}${m.is_beta ? ' <span class="chip warn">beta</span>' : ''}</div>
            <div class="meta">${esc(m.id)} · 上下文 ${fmtTokens(m.context_limit)} · 输出 ${fmtTokens(m.output_limit)}</div>
          </div>
          <div class="inline-actions">
            ${capabilities.map((c) => `<span class="chip">${c}</span>`).join('')}
          </div>
        </div>`;
    })
    .join('');

  applyFilter();
  void syncSelectedFromActive();
}

function applyFilter(): void {
  const q = state.query.trim().toLowerCase();
  document.querySelectorAll<HTMLElement>('[data-row]').forEach((row) => {
    row.hidden = q.length > 0 && !(row.dataset.name ?? '').includes(q);
  });
}

async function syncSelectedFromActive(): Promise<void> {
  try {
    const [profiles, status] = await Promise.all([api.profiles(), api.status()]);
    const active = profiles.find((p) => p.id === status.active_profile);
    if (!active) return;
    document.querySelectorAll<HTMLElement>('[data-model]').forEach((el) => {
      el.setAttribute('aria-checked', String(active.selected_models.includes(el.dataset.model!)));
    });
  } catch {
    /* ignore: selection is best-effort display */
  }
}

/* ------------------------------------------------------------------ wire */

function wire(host: HTMLElement): void {
  host.querySelector<HTMLButtonElement>('#up-new')!.addEventListener('click', () => {
    state.editing = blankProfile();
    state.dirty = false;
    renderProfileList();
    renderEditor();
    document.getElementById('f-name')?.focus();
  });

  on(host, '[data-select]', (el) => {
    const id = el.dataset.select!;
    const profile = state.profiles.find((p) => p.id === id);
    if (!profile) return;
    if (state.editing?.id === id) return;

    if (state.dirty) {
      // Switching would discard typing. Ask in place, once, with both options
      // spelled out — never a hidden "click twice" and never a modal.
      state.pendingSwitch = profile;
      renderSwitchPrompt(profile);
      return;
    }

    state.pendingSwitch = null;
    selectProfile(profile);
  });

  on(host, '[data-activate]', async (el, event) => {
    event.stopPropagation();
    const id = el.dataset.activate!;
    el.setAttribute('disabled', '');
    try {
      const status = await api.setActiveProfile(id);
      state.activeId = status.active_profile;
      apply(status);
      renderProfileList();
      renderEditor({ animate: false });
      toast(`已切换到 ${status.active_profile_name}`, { kind: 'ok', ttl: 2800 });
      await syncSelectedFromActive();
      window.dispatchEvent(new CustomEvent('sluice:status'));
    } catch (err) {
      el.removeAttribute('disabled');
      toastError(err, '上游未切换');
    }
  });

  // Delete: arm in place, explain the consequence, auto-disarm after 4s.
  const list = host.querySelector<HTMLElement>('#up-list')!;
  list.addEventListener('click', (event) => {
    const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-delete]');
    if (!btn) return;
    event.stopPropagation();

    const id = btn.dataset.delete!;
    const profile = state.profiles.find((p) => p.id === id);
    if (!profile) return;

    const actions = btn.closest<HTMLElement>('.list-actions');

    if (btn.dataset.armed === 'true') {
      btn.dataset.armed = 'false';
      btn.disabled = true;
      void (async () => {
        try {
          await api.deleteProfile(id);
          if (state.editing?.id === id) {
            state.editing = null;
            state.dirty = false;
          }
          await loadProfiles();
          await syncSelectedFromActive();
          toast(`已删除「${profile.name}」`, { kind: 'ok', ttl: 3000 });
          window.dispatchEvent(new CustomEvent('sluice:status'));
        } catch (err) {
          btn.disabled = false;
          btn.dataset.armed = 'false';
          btn.classList.remove('armed');
          btn.innerHTML = icon('trash', 14);
          actions?.classList.remove('armed');
          toastError(err, '上游未删除');
        }
      })();
      return;
    }

    // First press: arm.
    btn.dataset.armed = 'true';
    btn.classList.add('armed');
    btn.textContent = '确认删除';
    btn.setAttribute('aria-label', `确认删除 ${profile.name}`);
    actions?.classList.add('armed');

    const original = icon('trash', 14);
    const disarm = () => {
      window.clearTimeout(timer);
      btn.dataset.armed = 'false';
      btn.classList.remove('armed');
      if (btn.isConnected) btn.innerHTML = original;
      btn.setAttribute('aria-label', `删除 ${profile.name}`);
      actions?.classList.remove('armed');
      btn.removeEventListener('sluice:disarm', disarm);
    };
    btn.addEventListener('sluice:disarm', disarm);
    const timer = window.setTimeout(disarm, 4000);

    btn.addEventListener('blur', () => window.setTimeout(() => {
      if (document.activeElement !== btn) disarm();
    }, 0), { once: true });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') disarm();
    }, { once: true });
  });

  host.querySelector<HTMLButtonElement>('#md-refresh')!.addEventListener('click', async (event) => {
    const btn = event.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.innerHTML = `${icon('restart')}<span>拉取中…</span>`;
    try {
      state.models = await api.refreshModels();
      state.modelsLoaded = true;
      renderModels();
      toast(`已拉取 ${state.models.filter((m) => m.chat_capable).length} 个可用模型`, {
        kind: 'ok',
        ttl: 3000,
      });
    } catch (err) {
      toastError(err, '模型列表未更新');
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${icon('download')}<span>从上游拉取</span>`;
    }
  });

  host.querySelector<HTMLInputElement>('#md-search')!.addEventListener('input', (event) => {
    state.query = (event.currentTarget as HTMLInputElement).value;
    applyFilter();
  });

  host.querySelector<HTMLButtonElement>('#md-sync')!.addEventListener('click', async (event) => {
    const btn = event.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.innerHTML = `${icon('restart')}<span>同步中…</span>`;
    try {
      const report = await api.syncClient();
      toast(
        report.unchanged
          ? '已保存 · 客户端无变化'
          : `已保存并同步 · 新增 ${report.added} · 更新 ${report.updated}`,
        { kind: 'ok', ttl: 4000 },
      );
      const status = await api.status();
      apply(status);
      if (report.duplicateIds.length > 0) {
        toast('客户端存在重复模型 id，需手动清理其他来源的条目', { kind: 'err', ttl: 8000 });
      }
    } catch (err) {
      toastError(err, '客户端未被修改');
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${icon('sync')}<span>保存勾选并同步</span>`;
    }
  });

  // Toggle a model by clicking anywhere on the row (keyboard + mouse).
  const list2 = host.querySelector<HTMLElement>('#md-list')!;
  const toggle = async (el: HTMLElement) => {
    const next = el.getAttribute('aria-checked') !== 'true';
    el.setAttribute('aria-checked', String(next));
    const ids = [...host.querySelectorAll<HTMLElement>('[data-model][aria-checked="true"]')].map(
      (n) => n.dataset.model!,
    );
    const sync = host.querySelector<HTMLButtonElement>('#md-sync');
    if (sync) sync.disabled = false;
    try {
      await api.setSelectedModels(ids);
    } catch (err) {
      el.setAttribute('aria-checked', String(!next));
      toastError(err, '选择未保存');
    }
  };

  list2.addEventListener('click', (event) => {
    const check = (event.target as HTMLElement).closest<HTMLElement>('[data-model]');
    if (check) {
      void toggle(check);
      return;
    }
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-row]');
    const inner = row?.querySelector<HTMLElement>('[data-model]');
    if (inner) void toggle(inner);
  });

  list2.addEventListener('keydown', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-row]');
    const check = row?.querySelector<HTMLElement>('[data-model]');
    if (check && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      void toggle(check);
    }
  });

}
