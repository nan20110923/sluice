// Typed wrapper around Tauri's invoke, so views never touch the raw bridge.

export interface StatusSnapshot {
  running: boolean;
  port: number | null;
  active_profile: string | null;
  active_profile_name: string | null;
  token_prefix: string;
  models_json_path: string;
  managed_count: number;
  autostart: boolean;
  version: string;
}

export type UpdateStage =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'failed'
  | 'dev';

export interface UpdateStatus {
  stage: UpdateStage;
  current_version: string;
  version: string | null;
  notes: string | null;
  date: string | null;
  downloaded: number;
  total: number | null;
  error: string | null;
  auto_check: boolean;
  supported: boolean;
}

export interface HeaderRule {
  name: string;
  value: string;
}

export type SessionStrategy = 'content' | 'fixed' | 'passthrough';
export type NetworkMode = 'system' | 'direct' | 'custom';

export interface Profile {
  id: string;
  name: string;
  upstream_base: string;
  client_url: string;
  api_key: string;
  headers: HeaderRule[];
  session_strategy: SessionStrategy | null;
  fixed_session: string | null;
  user_agent: string | null;
  network_mode: NetworkMode | null;
  selected_models: string[];
}

export interface DiscoveredModel {
  id: string;
  name: string;
  description: string | null;
  kind: string;
  context_limit: number | null;
  output_limit: number | null;
  supports_tool_call: boolean;
  supports_images: boolean;
  supports_reasoning: boolean;
  reasoning_efforts: string[];
  is_beta: boolean;
  chat_capable: boolean;
}

export interface LogEntry {
  at: string;
  level: string;
  method: string;
  path: string;
  status: number;
  elapsed_ms: number;
  profile_id: string;
  model: string | null;
  session_prefix: string;
  request_bytes: number;
  response_bytes: number | null;
  error: string | null;
}

export interface AppConfig {
  global: {
    port: { mode: 'auto' | 'fixed'; value: number | null; last_success: number | null; range: [number, number] };
    session_default_strategy: SessionStrategy;
    session_prefix: string;
    user_agent: string;
    network_mode: NetworkMode;
    active_profile: string | null;
    profiles: Profile[];
  };
  token: string;
  client_models_path: string | null;
  auto_apply_on_switch: boolean;
  auto_heal: boolean;
  autostart: boolean;
}

export interface AutostartStatus {
  enabled: boolean;
  /** Plist path on macOS, registry key path on Windows. */
  entry_path: string;
  executable: string;
  executable_exists: boolean;
  /** True when the platform also respawns the app after a crash. */
  keeps_alive: boolean;
}

export interface SyncReport {
  added: number;
  updated: number;
  removed: number;
  preserved: number;
  unchanged: boolean;
  duplicateIds: { id: string; vendors: string[] }[];
}

export interface DriftReport {
  kinds: string[];
  path: string;
}

const invoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  const bridge = (window as unknown as {
    __TAURI__?: { core?: { invoke?: (c: string, a?: unknown) => Promise<unknown> } };
  }).__TAURI__;

  if (!bridge?.core?.invoke) {
    return Promise.reject(new Error('Tauri bridge unavailable (open the app, not the browser)'));
  }
  return bridge.core.invoke(cmd, args) as Promise<T>;
};

export const api = {
  status: () => invoke<StatusSnapshot>('get_status'),
  config: () => invoke<AppConfig>('get_config'),

  startProxy: () => invoke<StatusSnapshot>('start_proxy'),
  stopProxy: () => invoke<StatusSnapshot>('stop_proxy'),

  profiles: () => invoke<Profile[]>('list_profiles'),
  saveProfile: (profile: Profile) => invoke<Profile>('save_profile', { profile }),
  deleteProfile: (id: string) => invoke<void>('delete_profile', { id }),
  setActiveProfile: (id: string) => invoke<StatusSnapshot>('set_active_profile', { id }),

  portConfig: () => invoke<AppConfig['global']['port']>('get_port_config'),
  setPortConfig: (mode: 'auto' | 'fixed', value: number | null, range?: [number, number]) =>
    invoke<StatusSnapshot>('set_port_config', { mode, value, range: range ?? null }),

  setNetworkMode: (mode: NetworkMode) => invoke<void>('set_network_mode', { mode }),
  setSessionDefaults: (strategy: SessionStrategy, prefix?: string) =>
    invoke<void>('set_session_defaults', { strategy, prefix: prefix ?? null }),

  refreshModels: () => invoke<DiscoveredModel[]>('refresh_models'),
  cachedModels: () => invoke<DiscoveredModel[]>('load_cached_models'),
  setSelectedModels: (ids: string[]) => invoke<void>('set_selected_models', { ids }),

  logs: (limit = 300) => invoke<LogEntry[]>('get_logs', { limit }),
  clearLogs: () => invoke<void>('clear_logs'),
  exportLogs: (path: string) => invoke<number>('export_logs', { path }),

  syncClient: () => invoke<SyncReport>('sync_client_models'),
  drift: () => invoke<DriftReport>('check_client_drift'),
  clientPath: () => invoke<string>('get_client_path'),
  setClientPath: (path: string) => invoke<void>('set_client_path', { path }),
  setAutoHeal: (enabled: boolean) => invoke<void>('set_auto_heal', { enabled }),
  setAutoApply: (enabled: boolean) => invoke<void>('set_auto_apply', { enabled }),

  regenerateToken: () => invoke<string>('regenerate_token'),

  autostartStatus: () => invoke<AutostartStatus>('get_autostart_status'),
  setAutostart: (enabled: boolean) => invoke<AutostartStatus>('set_autostart', { enabled }),

  userAgent: () => invoke<string>('get_user_agent'),
  setUserAgent: (value: string) => invoke<void>('set_user_agent', { value }),

  appPaths: () => invoke<{ config: string; logs: string; backups: string }>('get_app_paths'),

  updateStatus: () => invoke<UpdateStatus>('get_update_status'),
  checkForUpdate: () => invoke<UpdateStatus>('check_for_update'),
  installUpdate: () => invoke<UpdateStatus>('install_update'),
  restartForUpdate: () => invoke<void>('restart_for_update'),
  setAutoUpdateCheck: (enabled: boolean) => invoke<void>('set_auto_update_check', { enabled }),
  openReleasePage: () => invoke<void>('open_release_page'),
};
