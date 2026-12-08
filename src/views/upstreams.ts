import {
  api,
  type DiscoveredModel,
  type Profile,
  type SessionStrategy,
} from '../api';
import { apply } from './overview';
import { esc, errorText, fmtTokens, toast } from '../ui';

let editing: Profile | null = null;
let models: DiscoveredModel[] = [];

export function mount(root: HTMLElement): void {
  root.innerHTML = `
    <h1>上游</h1>
    <p class="hint">每个上游包含独立的地址、密钥、请求头与模型选择。</p>

    <div class="card">
      <div class="card-title">配置列表</div>
      <div class="list" id="up-list"></div>
      <div style="margin-top:12px;"><button class="btn" id="up-new">新增上游</button></div>
    </div>

    <div class="card" id="up-editor-card" style="display:none;">
      <div class="card-title" id="up-editor-title">编辑上游</div>
      <div id="up-editor"></div>
    </div>

    <div class="card">
      <div class="card-title">模型</div>
      <div style="display:flex; gap:8px; align-items:center; margin-bottom:12px;">
        <button class="btn" id="md-refresh">从上游拉取</button>
        <span class="hint" id="md-hint" style="margin:0;"></span>
      </div>
      <div id="md-list"><div class="empty">尚未拉取模型列表</div></div>
      <div style="margin-top:12px; display:flex; gap:8px;">
        <button class="btn primary" id="md-apply">保存勾选并同步</button>
      </div>
    </div>
  `;

  root.querySelector<HTMLButtonElement>('#up-new')!.addEventListener('click', () => {
    editing = blankProfile();
    renderEditor(root);
  });

  root.querySelector<HTMLButtonElement>('#md-refresh')!.addEventListener('click', async () => {
    const hint = root.querySelector<HTMLElement>('#md-hint')!;
    hint.textContent = '拉取中…';
    try {
      models = await api.refreshModels();
      renderModels(root);
      hint.textContent = `共 ${models.filter((m) => m.chat_capable).length} 个可用模型`;
    } catch (err) {
      hint.textContent = '';
      toast(errorText(err), 'err', 8000);
    }
  });

  root.querySelector<HTMLButtonElement>('#md-apply')!.addEventListener('click', async () => {
    const ids = [...root.querySelectorAll<HTMLInputElement>('input[data-model]:checked')].map(
      (el) => el.dataset.model!,
    );
    try {
      await api.setSelectedModels(ids);
      const r = await api.syncClient();
      toast(
        r.unchanged ? '已保存，客户端无变化' : `已保存并同步 ${r.added + r.updated} 条`,
        'ok',
        5200,
      );
      const status = await api.status();
      apply(status);
    } catch (err) {
      toast(errorText(err), 'err', 8000);
    }
  });

  root.addEventListener('click', async (event) => {
    const target = event.target as HTMLElement;

    const activate = target.closest<HTMLElement>('[data-activate]');
    if (activate) {
      event.stopPropagation();
      try {
        const status = await api.setActiveProfile(activate.dataset.activate!);
        apply(status);
        await refreshProfiles(root);
        await loadSelectedIntoModels(root);
        toast(`已切换到 ${status.active_profile_name}`, 'ok');
      } catch (err) {
        toast(errorText(err), 'err', 8000);
      }
      return;
    }

    const del = target.closest<HTMLElement>('[data-delete]');
    if (del) {
      event.stopPropagation();
      try {
        await api.deleteProfile(del.dataset.delete!);
        await refreshProfiles(root);
        toast('已删除', 'ok');
        window.dispatchEvent(new CustomEvent('sluice:status'));
      } catch (err) {
        toast(errorText(err), 'err', 8000);
      }
      return;
    }

    const edit = target.closest<HTMLElement>('[data-edit]');
    if (edit) {
      event.stopPropagation();
      const profiles = await api.profiles();
      const found = profiles.find((p) => p.id === edit.dataset.edit);
      if (found) {
        editing = structuredClone(found);
        renderEditor(root);
      }
    }
  });

  void boot(root);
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

async function boot(root: HTMLElement): Promise<void> {
  await refreshProfiles(root);

  const cached = await api.cachedModels().catch(() => [] as DiscoveredModel[]);
  if (cached.length > 0) {
    models = cached;
    renderModels(root);
    const hint = root.querySelector<HTMLElement>('#md-hint');
    if (hint) hint.textContent = `缓存 ${models.filter((m) => m.chat_capable).length} 个可用模型`;
  }
  await loadSelectedIntoModels(root);
}

async function loadSelectedIntoModels(root: HTMLElement): Promise<void> {
  const [profiles, status] = await Promise.all([api.profiles(), api.status()]);
  const active = profiles.find((p) => p.id === status.active_profile);
  if (!active) return;

  root.querySelectorAll<HTMLInputElement>('input[data-model]').forEach((el) => {
    el.checked = active.selected_models.includes(el.dataset.model!);
  });
}

async function refreshProfiles(root: HTMLElement): Promise<void> {
  const host = root.querySelector<HTMLElement>('#up-list');
  if (!host) return;

  const [profiles, status] = await Promise.all([api.profiles(), api.status()]);

  if (profiles.length === 0) {
    host.innerHTML = '<div class="empty">还没有上游配置</div>';
    return;
  }

  host.innerHTML = profiles
    .map((p) => {
      const active = status.active_profile === p.id;
      return `
        <div class="list-item${active ? ' selected' : ''}" data-edit="${esc(p.id)}">
          <div class="list-main">
            <div class="list-title">${esc(p.name)}</div>
            <div class="list-sub mono">${esc(p.upstream_base)}</div>
          </div>
          ${active ? '<span class="pill active">使用中</span>' : ''}
          <button class="btn" data-activate="${esc(p.id)}" ${active ? 'disabled' : ''}>切换</button>
          <button class="btn" data-edit="${esc(p.id)}">编辑</button>
          <button class="btn danger" data-delete="${esc(p.id)}">删除</button>
        </div>`;
    })
    .join('');
}

function renderEditor(root: HTMLElement): void {
  const card = root.querySelector<HTMLElement>('#up-editor-card');
  const host = root.querySelector<HTMLElement>('#up-editor');
  const title = root.querySelector<HTMLElement>('#up-editor-title');
  if (!card || !host || !editing) return;

  card.style.display = '';
  if (title) title.textContent = editing.id ? '编辑上游' : '新增上游';

  const headersText = editing.headers.map((h) => `${h.name}: ${h.value}`).join('\n');
  const strategyValue = editing.session_strategy ?? '';

  host.innerHTML = `
    <div class="grid-2">
      <div class="field-group">
        <label class="field-label">名称</label>
        <input class="field" id="f-name" value="${esc(editing.name)}" placeholder="OpenCode Go" />
      </div>
      <div class="field-group">
        <label class="field-label">上游 Base URL</label>
        <input class="field mono" id="f-base" value="${esc(editing.upstream_base)}" />
      </div>
    </div>
    <div class="field-group">
      <label class="field-label">API Key（只保存在 Sluice 本地，权限 0600）</label>
      <input class="field mono" id="f-key" type="password" value="${esc(editing.api_key)}" placeholder="oc_sk_…" />
    </div>
    <div class="grid-2">
      <div class="field-group">
        <label class="field-label">会话策略</label>
        <select class="field" id="f-strategy">
          <option value="">继承全局</option>
          <option value="content">内容哈希</option>
          <option value="fixed">固定值</option>
          <option value="passthrough">透传客户端</option>
        </select>
      </div>
      <div class="field-group" id="f-fixed-wrap" style="display:none;">
        <label class="field-label">固定会话值</label>
        <input class="field mono" id="f-fixed" value="${esc(editing.fixed_session ?? '')}" />
      </div>
    </div>
    <div class="field-group">
      <label class="field-label">请求头规则（每行 <code>Name: value</code>，支持 <code>{{session}}</code> 与 <code>{{api_key}}</code>）</label>
      <textarea class="field mono" id="f-headers" rows="4">${esc(headersText)}</textarea>
    </div>
    <div style="display:flex; gap:8px;">
      <button class="btn primary" id="f-save">保存</button>
      <button class="btn" id="f-cancel">取消</button>
    </div>
  `;

  const strategy = host.querySelector<HTMLSelectElement>('#f-strategy')!;
  strategy.value = strategyValue;
  const fixedWrap = host.querySelector<HTMLElement>('#f-fixed-wrap')!;
  const syncFixed = () => {
    fixedWrap.style.display = strategy.value === 'fixed' ? '' : 'none';
  };
  syncFixed();
  strategy.addEventListener('change', syncFixed);

  host.querySelector<HTMLButtonElement>('#f-cancel')!.addEventListener('click', () => {
    card.style.display = 'none';
    editing = null;
  });

  host.querySelector<HTMLButtonElement>('#f-save')!.addEventListener('click', async () => {
    if (!editing) return;
    const payload = collectEditor(host, editing);

    try {
      const saved = await api.saveProfile(payload);
      editing = null;
      card.style.display = 'none';
      await refreshProfiles(root);
      toast(saved.id ? '已保存' : '已创建', 'ok');
      window.dispatchEvent(new CustomEvent('sluice:status'));
    } catch (err) {
      toast(errorText(err), 'err', 8000);
    }
  });
}

function collectEditor(host: HTMLElement, base: Profile): Profile {
  const headers = host
    .querySelector<HTMLTextAreaElement>('#f-headers')!
    .value.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.indexOf(':');
      if (idx < 0) return { name: line, value: '' };
      return { name: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() };
    })
    .filter((h) => h.name.length > 0);

  const chosen = host.querySelector<HTMLSelectElement>('#f-strategy')!.value;

  return {
    ...base,
    name: host.querySelector<HTMLInputElement>('#f-name')!.value.trim(),
    upstream_base: host.querySelector<HTMLInputElement>('#f-base')!.value.trim(),
    api_key: host.querySelector<HTMLInputElement>('#f-key')!.value.trim(),
    headers,
    session_strategy: chosen === '' ? null : (chosen as SessionStrategy),
    fixed_session:
      chosen === 'fixed' ? host.querySelector<HTMLInputElement>('#f-fixed')!.value.trim() : null,
  };
}

function renderModels(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#md-list');
  if (!host) return;

  const usable = models.filter((m) => m.chat_capable);

  if (usable.length === 0) {
    host.innerHTML = '<div class="empty">没有可用的对话模型</div>';
    return;
  }

  host.innerHTML = usable
    .map(
      (m) => `
      <div class="model-row">
        <input type="checkbox" data-model="${esc(m.id)}" id="m-${esc(m.id)}" />
        <div class="model-name">
          <div class="title">${esc(m.name)}${m.is_beta ? ' <span class="pill beta">beta</span>' : ''}</div>
          <div class="meta">${esc(m.id)} · 上下文 ${fmtTokens(m.context_limit)} · 输出 ${fmtTokens(
            m.output_limit,
          )}${m.supports_tool_call ? ' · 工具' : ''}${m.supports_reasoning ? ' · 推理' : ''}${
            m.supports_images ? ' · 图像' : ''
          }</div>
        </div>
      </div>`,
    )
    .join('');

  root.querySelectorAll<HTMLInputElement>('input[data-model]').forEach((el) => {
    el.addEventListener('change', async () => {
      const ids = [
        ...root.querySelectorAll<HTMLInputElement>('input[data-model]:checked'),
      ].map((i) => i.dataset.model!);
      try {
        await api.setSelectedModels(ids);
      } catch (err) {
        toast(errorText(err), 'err', 6000);
      }
    });
  });

  void loadSelectedIntoModels(root);
}
