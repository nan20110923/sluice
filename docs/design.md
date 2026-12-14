# Sluice 产品设计文档

> 原名 OpenCodeGoProxy。v0.2 为评审定稿，Q1–Q29 决策已全部确认。

| 项目 | 内容 |
|---|---|
| 版本 | v0.2（设计定稿） |
| 日期 | 2026-12-08 |
| 状态 | 待开工 |
| 技术栈 | Tauri 2 + Rust + TypeScript |
| 目标平台 | macOS（v0.1）；Windows 推迟到 v0.2 |

---

## 0. 相对 v0.1 的变更摘要

| 项 | v0.1 设计稿 | v0.2 定稿 |
|---|---|---|
| 产品名 | OpenCodeGoProxy | **Sluice**（bundle id `com.longpp.sluice`） |
| 上游数量 | v0.1 单上游，v0.2 多 profile | **v0.1 即支持多上游配置与切换** |
| 旧方案接管 | 未定义 | **不接管、不清理**；不识别客户端中非 Sluice 条目；默认端口改为 `auto` |
| 密钥 | 真 key 写入 `models.json` | **真 key 只存在 Sluice**；客户端拿本地令牌 |
| 平台范围 | macOS + Windows | **v0.1 仅 macOS**；Windows/签名/公证/更新器移出 |
| `models.json` | 合并写入 | 合并写入 + **漂移自动修复（带写回上限）** |
| 交付顺序 | 先 GUI 后代理 | **先 headless 代理内核 + 差分测试，再套 GUI** |
| 自启 | `tauri-plugin-autostart` | **自管 LaunchAgent**，支持崩溃拉起、隐藏启动 |

---

## 1. 背景

### 1.1 问题

OpenCode Go 是 OpenCode 推出的模型订阅服务，其网关要求请求携带会话头：

```
POST https://opencode.ai/inference/go/v1/chat/completions
→ HTTP 400
{"type":"error","error":{"type":"MissingSessionID",
 "message":"Request is missing x-opencode-session and cannot be routed efficiently."}}
```

该头用于路由优化与 prompt 缓存分区。

### 1.2 为什么客户端配不出来

以 WorkBuddy 为例，其请求头构造只产生 `Content-Type`、`Accept`、`Authorization` 三个头；模型配置的字段白名单中**不存在任何自定义 header 字段**。只要客户端不肯发这个头，纯靠配置文件无法解决。

### 1.3 WorkBuddy 配置行为核查（2026-12-08，源码级）

从 `app.asar` 提取并核实的相关事实，直接决定 `models.json` 集成策略：

| 项 | 事实 |
|---|---|
| 存储实现 | `main/credential-protection.js` 的 `ModelsJsonStorage`；`read()` 解码、`update(fn)` 在**写入前重新读盘**再交给 mutator |
| 保存语义 | **写回磁盘上的原数组**，不是从内存配置重建。`saveLocalCustomModel` 只对单条做 upsert，不会删除未加载条目 |
| 文件监听 | 两处 `fs.watch`（`env-product-provider.js`、`workbuddy-auth-product-coordinator.js`），均只调用 `productManager.sync()` 重新加载，**不回写文件** |
| 字段处理 | `isValidLocalCustomModel` 仅做类型校验，**不裁剪未知字段**；`normalizeCustomModel` 只补 `disabled:false` 与 `tags` 含 `custom` |
| `vendor` | 自由字符串，无白名单 |
| `url` 语义 | **base URL**。`normalizeChatCompletionsUrl` 反复剥离结尾的 `/chat/completions` 再重新追加（保留 query/fragment），除非 `useCustomProtocol: true` |
| 缺省字段要求 | `id`、`url` 必填；`apiKey` 对**回环地址豁免** |
| `apiKey` 加密 | `createModelsJsonCredentialCodec` 在策略为 `files`/`fields` 时会把 `apiKey` 加密为包装对象 |
| 备份机制 | **不存在** `.bak.YYYYMMDD-HHMMSS` 形式的备份；应用只在 JSON 损坏时生成 `.bak-<sha256前12位>` |

由此得到两条修正原先假设的结论：

1. **WorkBuddy 不会在保存时丢弃外部条目**。之前观察到的「31 条 → 2 条」由审计日志中一条外部 Python 命令造成，不是应用行为。
2. 真正需要防御的漂移是：用户手工编辑、其他工具改写、项目级配置文件，以及 **`apiKey` 被应用加密**，而不是「应用重建数组」。

用户级路径：`~/.workbuddy/models.json`（受 `WORKBUDDY_CONFIG_DIR` / `CODEBUDDY_CONFIG_DIR` 覆盖）。
项目级路径：`<workspace>/.codebuddy/models.json`（常量 `.codebuddy`，**不是** `.workbuddy`），v0.1 不管理。

### 1.4 已排除的方案

| 方案 | 能否注入 header | 能否覆盖 WorkBuddy | 结论 |
|---|---|---|---|
| 直接改 models.json | 否（无字段） | — | 不可行 |
| Cockpit Tools | 否（无此功能） | 否 | 不可行 |
| CC Switch | 是 | 否（WorkBuddy 不走其路由） | 不可行 |
| LiteLLM | 是（静态 header） | 是 | 可行但重，无桌面集成 |
| **Sluice** | **是** | **是** | 目标方案 |

### 1.5 上游接口实测（2026-12-08）

| 项目 | 实测结果 |
|---|---|
| 端点 | `https://opencode.ai/inference/go`（旧 `/zen/go/v1` 同样要求会话头） |
| 必需头 | `x-opencode-session` |
| 接受的别名 | `x-session-id`、`session-id`、`x-conversation-id` |
| 不接受的别名 | `x-request-id`、`x-client-session`、`x-opencode-session-id` |
| `GET /v1/models` | **不需要**会话头；200，约 49 KB，36 条 |
| 模型类型分布 | `chat` 30、`decision` 3、`embedding` 3 |
| 模型元数据 | `limit.context`、`limit.output`、`capabilities.tools.supported`、`capabilities.reasoning.{supported,effort}`、`modalities.input`、`type` |
| `api` 字段 | **不可作为可用性依据**：30 个 chat 模型中仅 17 个声明 `api.chat-completions`，13 个只声明 `responses` / `messages` / `generate-content` |
| 关键实测 | 仅声明 `messages`（`claude-haiku-5-5`）与仅声明 `responses`（`grok-4.7`）的模型，经 `/inference/go/v1/chat/completions` 请求均返回 **200** |
| 非 chat 模型 | `decision` 类型（`jev-1.14`）经 chat/completions → 400 `ModelProtocolUnsupported`；应排除在勾选列表外 |
| 未知模型 | 400 `{"error":{"type":"server_error","message":"Model … isn't included in OpenCode Go"}}` |
| 压缩行为 | 不发 `Accept-Encoding` → 上游返回明文（带 `content-length`，无 `content-encoding`）；发 `gzip` → 上游返回 `content-encoding: gzip` |
| SSE 响应头 | `content-type: text/event-stream`，无 `content-length`、无 `content-encoding`，走 chunked |
| session 值约束 | 空值 → 400 `MissingSessionID`；39 字符、512 字符、含空格、含中文、UUID 形态均返回 200，**无格式校验** |
| 鉴权错误 | 无 key → 401 `authentication_error: "OpenCode Go requires an API key"`；错误 key → 401 `authentication_error: "Invalid credential"`；`/v1/models` 与 chat 同样适用 |

结论：模型可用性按 `type == "chat"` 判定，**不要**按 `api.chat-completions` 是否存在过滤，否则会漏掉 43% 的可用模型。`api.*.base_url` 仅供展示，不参与转发决策。

`/v1/models` 的元数据足以自动生成 `models.json` 条目，F5 不需要手填 token 上限。

---

## 2. 产品定位

> **本地请求改写网关**：在客户端与上游 API 之间插入一层，按规则补充或改写 HTTP 请求头，并把响应（含 SSE 流）原样回传。

### 2.1 设计原则

1. **上游可插拔**。OpenCode Go 只是内置预设，核心不写死厂商逻辑。
2. **规则可配置**。头注入用「键值对列表 + `{{session}}` 占位符」表达，不硬编码头名。
3. **客户端集成非侵入**。写 `models.json` 必须合并、原子写入、可回滚，并识别自身条目。
4. **失败可解释**。错误按 `config / network / auth / protocol / upstream` 分层，日志可定位。
5. **凭证集中**。真实 API Key 只存在于 Sluice 配置；客户端只持有可撤销的本地令牌。

### 2.2 非目标（v0.1 明确不做）

- 多账号池调度、故障转移
- 协议格式转换（Anthropic ↔ OpenAI）
- 用量计费统计
- 云同步、自动更新
- 请求/响应体日志（v0.2 再评估，默认关闭）
- 旧临时方案的自动接管或卸载
- **不识别、不迁移、不清理**客户端中由旧方案或其他工具写入的模型条目
- 不从客户端现有配置导入 API Key

### 2.3 命名与标识

| 项 | 值 |
|---|---|
| 产品名 | Sluice |
| Bundle ID | `com.longpp.sluice` |
| LaunchAgent Label | `com.longpp.sluice` |
| 应用数据目录 | `~/Library/Application Support/Sluice/` |
| `models.json` 的 `vendor` | `Sluice`（保留值，不允许用户条目使用） |
| session 前缀 | `sluice-`（可配置） |
| 默认 User-Agent | `sluice/<version>`（可配置） |
| 配置文件 | `~/Library/Application Support/Sluice/config.json`（0600，目录 0700） |

---

## 3. 需求清单

### 3.1 MVP（v0.1）

| 编号 | 功能 | 验收标准 |
|---|---|---|
| F1 | 代理启停 | 启动后端口可访问；停止后端口释放；GUI 与托盘均可操作 |
| F2 | 端口配置 | 默认 `auto`：复用上次成功端口，不可用则在 8800–8999 取空闲端口并持久化；可改 `fixed`，被占用时明确报错并提供「改用自动端口」 |
| F3 | 多上游管理 | 增删改 profile（名称、Base URL、API Key、自定义头、网络模式）；切换立即生效，进行中的流不中断 |
| F4 | 会话策略 | 每 profile 三选一：内容哈希 / 固定值 / 透传；策略可覆盖客户端自带头；切换立即生效 |
| F5 | 模型管理 | 拉取 `/v1/models`，按元数据映射能力字段，勾选暴露的模型；默认全不选 |
| F6 | 客户端集成 | 一键写入 `models.json`，保留所有非 Sluice 条目；原子写；托管条目丢失时自动修复（有上限）；尊重客户端对 `apiKey` 的加密 |
| F7 | 开机自启 | 开关持久化；以隐藏方式登录启动；崩溃后由 launchd 拉起；应用内「退出」不再被拉起 |
| F8 | 运行日志 | 元数据日志；内存环形 1000 条 + 文件 2 MB × 5；可清空、导出 JSONL |
| F9 | 本地令牌 | `models.json` 只写 `sk-sluice-…`；代理校验后替换为真 key；非法令牌 401；可重新生成 |
| F10 | 生命周期 | 关窗即隐藏；菜单栏常驻；托盘可启停、切换上游、退出 |

### 3.2 后续版本

| 版本 | 内容 |
|---|---|
| v0.2（已完成） | **应用内更新（GitHub Releases + minisign）**、多上游、模型同步、日志、自启 |
| v0.3 | **Windows 桌面版**（见 [ADR 0002](adr/0002-windows-port.md)）；系统钥匙串存储密钥推迟 |
| v0.4 | 系统钥匙串存储密钥、请求详情面板（默认脱敏）、通用预设编辑器（任意服务 + 任意头规则）、用量统计、签名与公证、公开分发 |

---

## 4. 技术选型

| 层 | 选型 | 版本（2026-12-08 核实） | 理由 |
|---|---|---|---|
| 应用框架 | Tauri 2 | `tauri` 2.13.0 | 安装包小、内存低；官方托盘/单实例/权限模型成熟 |
| Tauri CLI | `tauri-cli` / `@tauri-apps/cli` | 2.13.0 | 与 core 同版本 |
| HTTP 服务 | `axum` 0.8 | 0.8.9（MSRV 1.80） | 与 hyper/tower 同源，`Body::from_stream` 适合透传 |
| HTTP 客户端 | `reqwest` 0.12 | 0.12.28 | `bytes_stream()`、连接池、系统代理支持 |
| 异步运行时 | `tokio` | 1.x | axum/reqwest 公共底座 |
| 序列化 | `serde` / `serde_json` | 1.x | 配置与 `models.json` |
| 哈希 | `sha2` | 0.10 | 会话 ID 派生 |
| 文件监听 | `notify` | 8.x | `models.json` 漂移检测 |
| 单实例 | `tauri-plugin-single-instance` | 2.5.5 | macOS 走 Unix socket，无 JS API |
| 前端 | Vite + TypeScript（无框架） | Vite 8 | 界面规模小，原生 DOM 足够 |
| HTTP 测试上游 | 测试内 axum fake upstream | 同 axum | 与实现同栈，便于断言收到的头/体 |

**必须显式开启的 feature**

```toml
tauri = { version = "2", features = ["tray-icon"] }
reqwest = { version = "0.12", features = ["stream", "json", "macos-system-configuration"] }
```

`reqwest::Response::bytes_stream()` 在 **非默认的 `stream` feature** 之后；漏开时的报错是「方法不存在」，很容易误判为版本问题。替代方案是 `Response::chunk()`（无需 feature，逐块读取），但对 `Body::from_stream` 组合而言 `bytes_stream` 更顺。

**平台最低版本**

- Tauri 文档口径最低 macOS 10.15，但配置 schema 默认 `minimumSystemVersion` 是 `10.13`。**显式设置 `bundle.macOS.minimumSystemVersion = "13.3"`**：Vite 8 默认 `build.target` 为 `baseline-widely-available`（含 Safari 16.4），Safari 16.4 随 macOS 13.3 起预装，低于此版本需要用户自行升级 Safari。
- 这是 web 平台能力的选择，不是 Tauri 的硬性约束。若将来要支持更老系统，需下调 `build.target` 并同步下调该配置。

> 依赖补丁版本在 M0 用 `cargo add` 解析并锁定到 `Cargo.lock`；上表版本仅作核对基准。

---

## 5. 架构

### 5.1 数据流

```
┌─────────────┐   POST /v1/chat/completions   ┌──────────────────────────┐
│  WorkBuddy  │ ────────────────────────────► │  Sluice（axum, 127.0.0.1）│
│ models.json │ ◄──────────────────────────── │  默认 auto（8800–8999）   │
└─────────────┘        SSE 流式回传            └────────────┬─────────────┘
      ▲                                                     │ 校验本地令牌
      │ 合并写入 / 漂移修复                                   │ 注入 session 头
      │                                                     │ 替换真 key
┌─────┴──────────────┐                                      ▼
│ Tauri GUI / 托盘    │                          ┌─────────────────────┐
│ 概览/上游/日志/设置  │                          │  活动上游 profile    │
└────────────────────┘                          │  OpenCode Go 等      │
                                                └─────────────────────┘
```

### 5.2 进程与生命周期

v0.1 采用**单进程**模型：Tauri 应用进程内运行 axum 服务。代理与 GUI 共享配置和日志缓冲。

| 场景 | 行为 |
|---|---|
| 双击启动 | 显示窗口；若已有实例则聚焦已有窗口 |
| 登录自启 | LaunchAgent 以 `--hidden` 启动，不显示窗口 |
| 关闭窗口 | 隐藏窗口，代理继续运行 |
| 托盘「停止代理」 | 停止监听、释放端口；应用与托盘仍在 |
| 托盘「退出」/ Cmd+Q | 停止代理并退出进程；launchd 不拉起 |
| 崩溃 | launchd 检测到非零退出后拉起（`KeepAlive.SuccessfulExit = false`） |

macOS 使用 **`set_dock_visibility(false)`**（Tauri 2.5.0+ 新增，比运行时切换 `ActivationPolicy` 更窄）+ `src-tauri/Info.plist` 中写入 `LSUIElement=true` 双保险：

- Tauri bundler **不会**自动写 `LSUIElement`；它只写 `CFBundlePackageType`、`LSRequiresCarbon`、`CSResourcesFileMapped`、`NSHighResolutionCapable` 和条件性的 `LSMinimumSystemVersion`。需要自己在 `src-tauri/Info.plist` 里声明，bundler 会把它合并进最终 Info.plist。
- 已知问题：隐藏窗口 + `Accessory` 组合曾有 Dock 图标仍出现的报告（tauri#15005），因此两个手段都上。
- 首次启动（无配置文件）例外，显示窗口。

托盘图标注意：

- 启用 `tray-icon` feature。
- **`icon_as_template` 在 2.13.0 已废弃**，改用 `icon_templated` / `set_icon_templated`；配置键为 `iconIsTemplate`。网上早于 2026-11 的教程会给错名字。
- 设 `autosave_name("com.longpp.sluice.tray")` 固定菜单栏位置，避免图标重启后换位。

### 5.3 启动参数

| 参数 | 用途 |
|---|---|
| `--hidden` | 隐藏窗口启动（LaunchAgent 使用） |
| `--headless` | 不启动 Tauri，仅运行代理；用于差分测试与排障 |
| `--config <path>` | 覆盖配置文件路径（headless 测试用） |
| `--port <n>` | 覆盖端口（headless 测试用，等价 `--port 0` 取临时端口） |

`--headless` 启动成功后向 stdout 打印一行 `listening 127.0.0.1:<port>`，之后按 JSONL 输出日志，便于测试脚本解析。

### 5.4 核心模块

| 模块 | 职责 |
|---|---|
| `proxy::server` | 监听、路由、转发、流式回传、超时与断连处理 |
| `proxy::auth` | 本地令牌校验、Host 校验、真 key 替换 |
| `proxy::session` | 按策略派生 session ID |
| `proxy::headers` | 逐跳头清理、`{{session}}` / `{{api_key}}` 展开、响应头剥离 |
| `proxy::error` | 分层错误类型与响应构造 |
| `upstream` | profile 模型（base_url、key、headers、模型缓存） |
| `profile_manager` | profile CRUD、切换、活动上游状态 |
| `config` | 全局配置持久化（0600、原子写） |
| `client_sync` | `models.json` 读写、合并、所有权识别、漂移修复 |
| `models_api` | 拉取并映射上游 `/v1/models` |
| `autostart` | LaunchAgent plist 生成/装载/卸载 |
| `logging` | 环形缓冲、文件轮转、导出 |
| `commands` | Tauri 命令层 |
| `tray` | 托盘菜单与窗口显隐 |

### 5.5 目录结构

```
sluice/
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/
│   ├── icons/
│   └── src/
│       ├── main.rs             入口、参数解析、命令注册
│       ├── commands.rs         Tauri 命令层
│       ├── config.rs           全局配置与 profile schema
│       ├── profile_manager.rs  多上游状态
│       ├── upstream.rs         上游请求构造
│       ├── client_sync.rs      models.json 集成与漂移修复
│       ├── models_api.rs       /v1/models 拉取与字段映射
│       ├── autostart.rs        LaunchAgent
│       ├── tray.rs             托盘
│       ├── logging.rs          环形日志与轮转
│       └── proxy/
│           ├── mod.rs
│           ├── server.rs
│           ├── auth.rs
│           ├── session.rs
│           ├── headers.rs
│           └── error.rs
├── src/                        前端
│   ├── index.html
│   ├── main.ts
│   ├── api.ts
│   ├── i18n.ts                 中文文案字典（预留 i18n）
│   └── style.css
├── tests/
│   ├── proxy_integration.rs    fake upstream 集成测试
│   └── differential/           Node 差分测试脚本
├── package.json
└── vite.config.ts
```

---

## 6. 核心实现

### 6.1 流式透传

必须做到「上游吐一个 chunk，客户端立刻收到一个 chunk」，禁止 collect 整个响应体。

```rust
let upstream = client.post(url).headers(h).body(body).send().await?;
let status = upstream.status();
let body = Body::from_stream(upstream.bytes_stream());
Response::builder().status(status).body(body)
```

规则：

- 请求侧剥离 `accept-encoding`，确保上游返回明文流，避免二次解压（已实测：不发该头即返回明文 + `content-length`；发 `gzip` 则返回 `content-encoding: gzip`）。
  - **实现修正（M0 验证）**：Node 参考实现实际上**没能**剥离该头——undici 在 fetch 层会重新加回 `gzip, deflate`。Rust 版剥离成功，差分测试已记录此差异。因此「参考实现行为」不能当作此处的正确基准，以上游实测为准。
- 响应侧剥离 `content-encoding`、`content-length`、`transfer-encoding` 及逐跳头；同时剥离 `Connection` 头中列出的字段。`content-length` 必须剥离，否则流式改写长度会截断客户端读取。
- SSE 响应上游本来就不带 `content-encoding` 与 `content-length`，剥离规则对它无害；非流式响应会被剥离 `content-length` 后改走 chunked，客户端需接受无长度响应（WorkBuddy 走 fetch/undici，可正常处理）。
- `3xx` 不自动跟随（`redirect(Policy::none())`），原样回传状态与 `Location`。
- 客户端断开时 drop 上游响应，取消请求，释放连接。
- 连接超时 10s；流式响应不设总超时，设 120s 空闲超时（无 chunk 即中断，返回已发送部分后关闭）。
- 非流式请求同样不设总超时，依赖空闲超时；避免长推理被误杀。

**axum 0.8 的三个坑（实现前必读）**

1. **2 MB 默认 body 限制**仍作用于所有缓冲型提取器（`Bytes`、`Json`）。代理端点**不能**用 `Json<T>` / `Bytes` 提取器，否则大请求直接 413。应使用 `Request<Body>` 或 `body::Body` 自行读取，并对需要缓冲的 `chat/completions` 单独施加 32 MB 上限；或对该路由 `DefaultBodyLimit::disable()`。
2. 路径参数语法改为 `/{param}` / `/{*wildcard}`，0.7 的 `/:param` 会在构造 Router 时 **panic**。wildcard 值不再带前导 `/`——透明转发拼路径时要自己补。
3. handler 与 service 必须 `Sync`；`IntoResponse::into_response` 必须产出 `axum::body::Body`，`BoxBody` / `RawBody` / `extract::BodyStream` 均已移除。另：0.8 不再在中间件前预设 `content-length`，对本项目无影响（我们主动剥离）。

### 6.2 会话 ID 派生

| 策略 | 规则 | 适用场景 |
|---|---|---|
| `content`（默认） | `sha256(profile_id + model + 首条 system + 首条 user)` 取前 32 位，加 `sluice-` 前缀 | 多对话隔离，缓存命中最优 |
| `fixed` | 用户指定固定值 | 上游只要求「有且稳定」 |
| `passthrough` | 优先用客户端自带别名头；缺失时回退 `content` | 客户端本身支持该头 |

派生顺序（`content` / `fixed`）：

1. 策略为 `fixed` → 直接使用固定值，**忽略**客户端头，且无需缓冲请求体。
2. 策略为 `content` → 解析请求体（仅 `chat/completions`，上限 32 MB）计算哈希。
3. 请求体非 JSON、无 `messages` 或超限 → 回退进程级 UUID（加前缀），并记一条 `warn` 日志。

`passthrough`：先查 `x-opencode-session`、`x-session-id`、`session-id`、`x-conversation-id`；命中即用；未命中等价于 `content`。

设计意图：内容模式与固定模式为**策略权威**，覆盖客户端头，保证三种模式语义互斥、可测试；只有透传模式尊重客户端。

上游对取值格式**不做校验**（实测 39 字符、512 字符、含空格、含中文、UUID 形态均 200），但**空值等同于缺失**（400 `MissingSessionID`）。因此：

- `fixed_session` 为空字符串时，配置校验直接拒绝保存，不允许进入运行态。
- `passthrough` 模式下若客户端头存在但为空白，视为未命中，继续走内容哈希。
- 派生值永不为空：哈希回退、UUID 回退都带前缀。

session 头名由 profile 的请求头规则表达，例如 `x-opencode-session: {{session}}`，不硬编码在代码里。

### 6.3 本地令牌与鉴权

```
WorkBuddy ──Bearer sk-sluice-xxxx──► Sluice ──Bearer <真实 key>──► 上游
```

- `models.json` 中所有托管条目的 `apiKey` 写本地令牌 `sk-sluice-<32 位随机>`。
- 代理校验 `Authorization: Bearer <token>`：不匹配返回 `401 {"error":{"type":"sluice_auth_invalid_token",...}}`，不发起上游请求。
- 校验通过后，将 `Authorization` 替换为活动 profile 的 `api_key`。
- 仅监听 `127.0.0.1`；校验 `Host` 为 `127.0.0.1:<port>` 或 `localhost:<port>`，否则 `403`。
- 不添加 CORS 头，不允许浏览器跨源读取。
- 全局单令牌；「重新生成」后自动改写全部托管条目的 `apiKey`。
- 若 profile 的请求头规则里显式配置了 `Authorization`，则不再自动覆盖，由规则决定（值可用 `{{api_key}}`）。

安全边界要写明：本地令牌防止远端与本机误用，**不能**防御能读取 `models.json` 的恶意本机进程。

### 6.4 多上游与切换

profile 字段：

| 字段 | 说明 |
|---|---|
| `id` / `name` | 稳定标识 / 展示名 |
| `upstream_base` | 上游前缀，如 `https://opencode.ai/inference/go` |
| `client_url` | 写入 `models.json` 的 URL 模板，含 `{port}`，默认 `http://127.0.0.1:{port}/v1/chat/completions` |
| `api_key` | 真实 key |
| `headers` | 自定义请求头列表，支持 `{{session}}`、`{{api_key}}` |
| `session_strategy` | `content` / `fixed` / `passthrough`；`null` 表示继承全局 |
| `fixed_session` | `fixed` 模式的值 |
| `user_agent` | `null` 表示继承全局 |
| `network_mode` | `null` 表示继承全局；`direct` / `system` / `custom` |
| `selected_models` | 勾选的模型 id 列表 |
| `models_cache` | 上次拉取的元数据与时间 |

**转发规则**：`upstream_url = upstream_base + 客户端请求路径与查询串`。所有路径透明转发，不限于 `chat/completions`，见 §6.1 与 §6.5。

切换语义：

- 新请求立即使用新 profile；进行中的 SSE 流继续用旧 profile 直到结束。概览页显示「有 N 个进行中的请求」，但不阻止切换。
- 切换后默认自动改写 `models.json` 托管条目（300 ms 防抖 + toast，可在设置关闭）。
- 若新 profile 未勾选任何模型，删除全部托管条目，并在概览页提示「当前上游未暴露任何模型」。
- 自动改写失败（文件不可解析）只提示，不覆盖。

### 6.5 模型元数据映射

`GET /v1/models` 使用活动 profile 的真实 key 直接请求上游（不经代理），结果缓存到 `models_cache`。

**候选筛选**：只列出 `type == "chat"` 的模型（实测 30 个）。不要按 `api.chat-completions` 过滤——13 个 chat 模型只声明 `responses` 或 `messages`，但它们经 `/v1/chat/completions` 仍返回 200。`decision` 与 `embedding` 类型不出现在勾选列表。

| 上游字段 | `models.json` 字段 |
|---|---|
| `id` | `id` |
| `name` | `name` |
| `limit.context` | `maxInputTokens` |
| `limit.output` | `maxOutputTokens` |
| `capabilities.tools.supported` | `supportsToolCall` |
| `capabilities.reasoning.supported` | `supportsReasoning` |
| `capabilities.reasoning.effort` | `reasoning.supportedEfforts`（取前 3 项；`defaultEffort` 取首项） |
| `modalities.input` 含 `image/*` | `supportsImages` |

UI 展示 `description`、`family`、`open_weights`、`status`（`beta` 标记）、`limit` 供选择参考；这些字段不写入 `models.json`。

固定写入：

| 字段 | 值 |
|---|---|
| `vendor` | `Sluice` |
| `url` | profile 的 `client_url`（端口代入），默认**写完整路径** `http://127.0.0.1:{port}/v1/chat/completions` |
| `apiKey` | 本地令牌 `sk-sluice-…` |
| `useCustomProtocol` | `false` |
| `temperature` | `1` |
| `disabled` | `false` |
| `tags` | `["custom"]`（兼容 WorkBuddy 既有形态，不作为所有权依据） |

**为什么写完整路径而不是 base URL**：WorkBuddy 在 `useCustomProtocol: false` 时会把 `url` 规范化成 base + `/chat/completions`，两种写法等价；但若用户之后勾选 `useCustomProtocol: true`，WorkBuddy 会**原样使用**该字符串。此时只有完整路径仍然正确，base URL 会变成请求 base 本身而失败。

默认**全不勾选**；用户显式勾选后才写入。

### 6.6 `models.json` 合并与漂移治理

#### 前置事实（源码级核查，见 §1.3）

WorkBuddy 的保存路径是「重新读盘 → 对单条 upsert → 原子写回**原数组**」，因此**不会**丢弃 Sluice 写入的条目。原先设想的「客户端重写导致条目消失」风险不成立。真正需要处理的漂移：

| 漂移来源 | 检测方式 | 处理 |
|---|---|---|
| 用户手工编辑或删除托管条目 | 变更后比对托管条目集合 | 按开关自动补回 |
| 其他工具整体重写文件 | 同上 | 同上 |
| 端口变化 | 比对托管条目 `url` 中的端口 | 改写 URL |
| 上游模型元数据变化 | 比对能力字段 | 更新字段 |
| **`apiKey` 被客户端加密** | 值不再是 `sk-sluice-` 前缀，而是包装对象 | **不覆盖**，记 `warn` |

#### 关于 `apiKey` 加密

`ModelsJsonStorage` 在凭据策略为 `files`/`fields` 时会把 `apiKey` 编码成包装对象。当前机器策略为 `fields` 但文件内仍是明文，说明最近一次改写来自外部脚本而非应用。

规则：

- 读到托管条目的 `apiKey` 不是预期字符串形态 → 视为客户端已接管该字段，**不重写、不视为失败**，日志记 `warn: api_key_encoded_by_client`。
- 写入时若检测到已加密 → 跳过 `apiKey` 字段，只更新其他字段。
- 理由：与客户端加密层互相覆盖会导致配置反复抖动，且无法安全还原其加密格式。

#### 所有权识别

一条托管条目当且仅当同时满足：

1. `vendor == "Sluice"`；且
2. `url` 的主机为 `127.0.0.1` 或 `localhost`。

`vendor` 是保留值。端口变化不影响识别，因此端口改写可以正常工作。不使用 `tags` 判断（现有条目全部带 `custom`，会误判）。

#### 写入算法

1. 读取目标文件；不存在视为空数组。
2. 解析失败 → **中止写入**，只提示，不覆盖（防止写坏客户端配置）。
3. 保留所有非托管条目，顺序不变；用户字段原样保留。
4. 移除不在本次勾选集合内的旧托管条目。
5. 生成/更新托管条目，按 `id` 排序后追加。
6. 内容与现有文件语义等价（规范化 JSON 比较）→ 跳过写入。
7. 首次写入前，把原文件备份到 `~/Library/Application Support/Sluice/backups/models-<timestamp>.json`（最多保留 20 份）。
8. 同目录临时文件写入 → `fsync` → `rename` → 目录 `fsync`；权限 `0600`。

**只写不清理**：Sluice 只增删**自己**的托管条目（`vendor == "Sluice"` 且 URL 指向回环）。任何其他条目——包括指向同一端口的旧代理遗留条目、带真实 key 的条目、其他工具写入的条目——一律原样保留，不检测、不提示、不迁移、不删除。用户如果发现客户端里有多余条目，由用户自行在客户端内处理。

#### 漂移自动修复

监控设置中的 `models.json` 路径：

- 文件变更后 300 ms 防抖再处理。
- **绑定与空闲时也检查一次**（绑定即查 + 每 5 秒兜底）。`models.json` 不存在时不产生任何文件事件，纯事件驱动会让一台从未同步过的机器永远停在「客户端没配置」——新装机器正是这个状态。目录还不存在时先落盘（写入自会创建），再回来正式监听；不写任何东西就不会留下空目录树。
- 解析失败（可能正在被写）→ 500 ms 后最多重试 3 次，仍失败则记日志并放弃本轮。
- 比对托管条目：缺失、能力字段变化、URL 端口不符、多出未勾选条目 → 触发合并写回。
- **防写循环**：写回后记录内容哈希，下一次事件若哈希一致则忽略；同一文件 10 分钟内最多自动写回 3 次，超限暂停自动修复并在概览页显示横幅，用户可手动「立即修复」或关闭自动修复。
- 每次写回记一条日志（含原因：`missing` / `extra` / `stale_url` / `stale_fields`）。
- 设置项「自动修复客户端配置」默认开启。

**报告的漂移必须是同步能消除的**。这条不变量决定了两处容易做错的地方：

- **文件不存在不是漂移。** 没勾选任何模型、客户端也从没写过自定义模型的机器上，`models.json` 本来就不存在；此时报告「条目缺失」会挂出一条按「立即同步」也消不掉的横幅。文件不存在按空数组处理，空期望集合配上空数组 → 无漂移，且同步不创建文件。
- **多出的托管条目叫 `extra`，不叫 `missing`。** 取消勾选后托管条目比期望多，方向与缺失相反，横幅要如实说「条目多余」。

**`drift` 的字段比对面只覆盖 Sluice 自己拥有的字段**（`maxInputTokens`、`maxOutputTokens`、`supports*`、`reasoning`，另外单独比 `url`）。`disabled`、`name`、`tags`、`apiKey` 与客户端自行附加的未知字段都不参与比对：客户端会把 `disabled`/`tags` 规范化，也可能加密 `apiKey`，而同步按设计不覆盖它们——把它们算作漂移会让每次客户端保存都触发一次「改了等于没改」的写回，并留下消不掉的横幅。

**期望集合为空时不同步。** 期望条目是「勾选 id ∩ 本地模型缓存」的结果；缓存丢失时集合会变空，若照常同步就会把用户仍然勾选的托管条目当成多余删掉。因此勾选了模型却解析不出任何条目时，`sync_client` 直接报错并提示先拉取模型，不写文件。

**解析失败必须能被看见。** `drift` 把「文件存在但 JSON 损坏」返回为 `unparseable` 而不是 `Err`：前者走到概览横幅（「客户端配置无法解析，未写入」），后者会让前端 `catch` 清空横幅——而横幅正是「我们拒绝覆盖你的文件」这唯一一条安全提示。真正的读取错误（权限、路径指向目录）仍按错误上报。

> 该机制会在用户未操作 Sluice 时主动重写客户端配置文件，属已确认的产品行为；界面首次开启时需明确告知。

**与客户端加密层的共存**：若检测到 `apiKey` 已被客户端编码，自动修复只更新非 `apiKey` 字段，避免双方反复覆盖。

**不扫描项目级配置**：WorkBuddy 还会读 `<workspace>/.codebuddy/models.json`（注意是 `.codebuddy`）。v0.1 只管理用户级 `models.json`，概览页在检测到项目级文件时提示「存在项目级模型配置，不归 Sluice 管理」，不做写入。

### 6.7 配置模型

全局字段：

| 字段 | 默认 |
|---|---|
| `port.mode` | `auto` |
| `port.value` | `null`（`fixed` 模式才使用） |
| `port.last_success` | `null` |
| `port.range` | `8800-8999` |
| `autostart` | `false` |
| `session.default_strategy` | `content` |
| `session.prefix` | `sluice-` |
| `user_agent` | `sluice/<version>` |
| `network.mode` | `system` |
| `logging` | `info`，2 MB × 5，环形 1000 |
| `client.models_json_path` | 自动探测 `~/.workbuddy/models.json` |
| `client.auto_apply_on_switch` | `true` |
| `client.auto_heal` | `true` |
| `token` | 首次启动生成 |
| `active_profile` | `opencode-go` |
| `profiles` | 内置 OpenCode Go 预设 |

profile 不重复端口、日志、自启设置。配置文件与目录权限分别为 `0600` / `0700`，写入同样走临时文件 + `rename`。

### 6.8 日志

字段：时间、级别、方法、路径（不含查询串）、状态码、耗时、`profile_id`、`model`、`session` 前 8 位、请求/响应字节数、错误类型、上游主机。

- 内存环形缓冲 1000 条，GUI 实时读取。
- 文件 `~/Library/Application Support/Sluice/logs/proxy.log`，2 MB 轮转、保留 5 份。
- 导出 JSONL。
- **不记录** header、请求体、响应体、查询串、密钥。
- 请求体调试留到 v0.2，默认关闭，开启时界面提示隐私风险。

### 6.9 网络与代理

| 模式 | 行为 |
|---|---|
| `system`（默认） | 跟随系统：macOS SystemConfiguration + 环境变量；reqwest 启用 `macos-system-configuration` |
| `direct` | 忽略系统代理与环境变量 |
| `custom` | 用户填写 HTTP/HTTPS 代理 URL 与 `no_proxy` |

profile 可覆盖全局模式。`no_proxy` 默认包含 `127.0.0.1,localhost`，本地回环不绕代理。当前开发机系统代理为 `127.0.0.1:7890`，默认 `system` 可正常访问上游。

### 6.10 错误分层

响应体统一为：

```json
{"error":{"type":"sluice_<layer>_<reason>","message":"...","detail":{}}}
```

| layer | 示例 | HTTP |
|---|---|---|
| `config` | `sluice_config_invalid` | 500 |
| `network` | `sluice_network_connect` / `_dns` / `_tls` / `_timeout` | 502 |
| `auth` | `sluice_auth_invalid_token` / `_host_rejected` | 401 / 403 |
| `protocol` | `sluice_protocol_bad_request` | 400 |
| `upstream` | 上游 4xx/5xx | **原样透传**，不改写响应体 |
| `internal` | `sluice_internal_panic_guard` | 500 |

上游返回的 `MissingSessionID` 等业务错误必须原样透传，便于用户判断是配置问题还是上游变化。

### 6.11 单实例

- 使用 `tauri-plugin-single-instance` 2.5.5，**必须是第一个注册的插件**（官方要求）。
- macOS 机制是 Unix domain socket：`/tmp/com_longpp_sluice_si.sock`（标识符中 `.`/`-` 转 `_`）。第一实例绑定并监听；第二实例连上后写入 `cwd + "\0\0" + args`，然后 `exit(0)`。
- 回调里 `show()` + `set_focus()` 主窗口；若当前是托盘隐藏状态则先 `unminimize()`。
- 该插件没有 JS API，**不需要 capability 配置**。
- `--headless` 不参与 GUI 单实例锁：按 `--config` 路径派生独立锁文件，允许与 GUI 并存（测试用）。

---

## 7. 平台差异

### 7.1 macOS（v0.1）

| 项 | 实现 |
|---|---|
| 配置/日志 | `~/Library/Application Support/Sluice/` |
| 客户端配置 | `~/.workbuddy/models.json`（可改、自动探测） |
| 自启 | LaunchAgent `~/Library/LaunchAgents/com.longpp.sluice.plist` |
| 托盘 | 菜单栏图标，模板图标（随明暗主题） |
| Dock | `ActivationPolicy::Accessory`，不显示 |
| 打包 | `.app` + `.dmg`，`cargo tauri build` |

LaunchAgent 关键配置：

```xml
<key>ProgramArguments</key>
<array>
  <string>/Applications/Sluice.app/Contents/MacOS/sluice</string>
  <string>--hidden</string>
</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key>
<dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>10</integer>
<key>ProcessType</key><string>Background</string>
```

- 应用每次启动幂等检查 plist 内容，路径变化（app 被移动）时重写并重新装载。
- 从 DMG 直接运行会被 Gatekeeper 随机化路径（Translocation），此时提示先拖入 `/Applications`。
- 「退出」通过正常退出码结束进程，`SuccessfulExit=false` 保证不被拉起。

**不用 `tauri-plugin-autostart` 的原因（已核实）**

| 事实 | 影响 |
|---|---|
| 插件只写/删 plist，**从不调用 `launchctl`**，开启后要等下次登录才生效 | 用户点开关看不到即时验证 |
| 插件只暴露 `LaunchAgent` 与 `AppleScript` 两种模式，**不映射 `SMAppService`**（尽管底层 `auto-launch` 0.6.1 支持） | macOS 13+ 的现代登录项注册用不上 |
| `Label` 用 app 名称而非 bundle id（上游 issue #2661 仍开着） | 登录项列表里显示名不可控 |
| 无 KeepAlive、无隐藏启动参数 | 崩溃不拉起；隐藏需自己传 `--hidden` |
| `tauri dev` 下写的是 `target/debug/<binary>` 路径 | **开发期测试自启是假测试**，必须在安装后的 `.app` 验证 |

LaunchAgent 机制本身不要求代码签名（Apple 只要求属主正确、权限 600）；未签名/adhoc 构建可以用，但 macOS 13+ 会弹「已添加后台项」并要求在「系统设置 → 通用 → 登录项」批准。

**隐藏启动的实现方式**（无官方 `--hidden` 机制，需自己实现）

- `tauri.conf.json` 主窗口设 `"visible": false`（该字段默认 `true`）。
- 在 `setup` 中检查 `std::env::args()` 是否含 `--hidden`；不含则 `show()` + `set_focus()`。
- 等价替代：主窗口 `"create": false`，按需用 `WebviewWindowBuilder` 创建。

### 7.2 Windows（v0.3）

与 macOS 同 tag、同版本号、同一份 `latest.json`；Windows 产物为 NSIS
`-setup.exe`（`installMode: currentUser`，安装与后续更新均不需要管理员）。
详见 [ADR 0002](adr/0002-windows-port.md)。

| 项 | Windows 实现 |
|---|---|
| 数据目录 | `%LOCALAPPDATA%\Sluice`（不漫游：`config.json` 含明文 key） |
| 客户端路径 | `%USERPROFILE%\.workbuddy\models.json`（WorkBuddy 自身解析链与平台无关） |
| 自启 | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，`--hidden` 启动；**不做崩溃拉起** |
| 窗口 | 系统标题栏，无自绘拖动区 |
| 托盘 | 彩色图标（`icon.png` 派生），关窗隐藏 + 首次一次性提示 |
| 更新 | 下载后直接拉起安装器并退出，由 NSIS `/R` 复发；不经过 macOS 的 `Ready` 阶段 |
| 前置 | WebView2（Win10 1809+ / Win11，x64） |

**必须在 Windows 上构建**：Tauri 的 Windows 打包不能交叉编译，CI 用
`windows-latest`。Windows 无 launchd 等价保活，也不打算用任务计划程序模拟。

---

## 8. 打包与分发

| 平台 | 命令 | 产物 |
|---|---|---|
| macOS（CI） | tag `v*` 触发 `.github/workflows/release.yml` | `.app` + `.dmg` + `.app.tar.gz` + `.sig` + `latest.json` |
| macOS（本机） | `cargo tauri build` | `.app` + `.dmg` + `.app.tar.gz` + `.sig` |
| Windows（v0.3，CI） | 同一 tag，`windows-latest` job | `-setup.exe` + `.sig`，并入同一份 `latest.json` |

Windows 的 `latest.json` 平台键为 `windows-x86_64` / `windows-x86_64-nsis`；
`tauri-action` 会读回已有 `platforms` 映射再合并，因此不需要自写合并脚本。
**两个 job 都成功才发布**：缺 `windows-*` 键时更新器报「已是最新」而非报错，
静默断更比阻断发布更糟（见 [ADR 0002](adr/0002-windows-port.md)）。

v0.2 定位自用 + 小范围内部分发：

- 未做 Apple 签名与公证；ad-hoc 签名，首次手动安装仍需右键「打开」。
- **应用内更新已集成**：GitHub Releases 作更新源，更新包用 minisign 校验后原地替换 `.app`。
- 密钥、公证、EV 证书推迟到公开发布阶段；届时更新链路不变，只换信任层（见 `docs/adr/0001-in-app-updates.md`）。

**更新链路（v0.2）**

- 单一版本来源：只有 workspace `Cargo.toml` 的 `version` 有效，`tauri.conf.json` 不写 `version`（Tauri 与 tauri-action 都会回退到 crate 版本）。
- 发版流程：改 `Cargo.toml` 版本 → 在 `CHANGELOG.md` 补同名小节 → push `v*` tag。CI 校验 tag 与 crate 版本一致，并把该小节原样写进 Release 正文；`latest.json` 的 `notes` 取自同一处。
- 签名私钥存 GitHub Secrets（`TAURI_SIGNING_PRIVATE_KEY` / `_PASSWORD`），本机另有 `~/.tauri/sluice.key` 与密码副本。**私钥或密码丢失 = 已安装用户必须再手动装一次。**
- 运行时行为：启动 5 秒后静默检查一次（失败只写日志）；设置页可手动检查、下载、安装、重启。`debug` 构建不联网。
- 安装位置决定更新能否原地完成：正式使用应放在 `/Applications/Sluice.app`，LaunchAgent 也指向同一路径。

**构建细节（已核实）**

- `bundle.targets` 默认 `"all"`；macOS 上产出 `.app` + `.dmg`。可用 `--bundles app` 只出 `.app` 加快迭代。
- 配置 schema 中**只有 `identifier` 是必填**，且 `com.tauri.dev` 会被 `tauri build` 拒绝。
- `bundle.macOS.hardenedRuntime` 默认 `true`；未签名构建时可保持默认。
- Apple Silicon 本机默认产出 arm64；需要同时支持 Intel 时用 `--target universal-apple-darwin`，先执行 `rustup target add aarch64-apple-darwin x86_64-apple-darwin`。
- 开发期自启验证：`tauri dev` 写入的 LaunchAgent 指向 `target/debug`，**不能**用来验收 F7；必须在 `tauri build` 产物上测。

---

## 9. 里程碑

| 阶段 | 交付物 | 验证方式 |
|---|---|---|
| M0 | 工程骨架 + `--headless` 代理内核 + fake upstream + 差分测试脚本 | 五个核心场景全绿（见 §10.2） |
| M1 | Tauri 壳：窗口、托盘、单实例、启动参数、端口管理 | 关窗隐藏、托盘启停、端口冲突提示正确 |
| M2 | 配置与多上游：schema、profile CRUD、切换、会话策略 | 切换后新请求走新上游；三种策略值符合预期 |
| M3 | 本地令牌 + 模型管理 | 非法令牌 401；拉取模型并按元数据生成条目 |
| M4 | `models.json` 集成 | 原有条目完整保留；模拟客户端重写后自动修复且不循环 |
| M5 | GUI 四页面 | 概览/上游/日志/设置均可用，最小窗口 900×620 |
| M6 | 自启、托盘完善、打包 | 重启系统隐藏启动；崩溃后拉起；dmg 可安装 |

---

## 10. 测试与验收

### 10.1 单元测试

- 会话派生：三种策略、别名优先级、非 JSON、超限回退。
- 头处理：逐跳头剥离、`{{session}}` 展开、响应头剥离。
- 所有权识别与合并：保留用户条目、移除旧托管条目、端口改写。
- 端口选择：固定占用、自动范围、上次端口复用。

### 10.2 差分测试（M0 门槛）

保留 `~/.workbuddy/bin/opencode-go-proxy.js` 作为 **golden reference**（只读，不再维护）。

测试脚本启动 Node 版与 Rust `--headless` 版，指向同一个 fake upstream，比较：

- 上游收到的 method、path、头集合（session 值归一化）、请求体。
- 客户端收到的状态码、关键响应头、SSE 分块顺序与内容。

五个必过场景：

1. 非流式 JSON 请求/响应。
2. SSE 流式响应，chunk 逐块到达（fake upstream 控制节奏）。
3. 上游 400 `MissingSessionID` 原样透传。
4. 客户端中途断开 → 上游连接被取消。
5. 大于 32 MB 的请求体 → 不缓冲、回退固定 session、正常转发。

### 10.3 集成测试

- 非法令牌 → 401，且上游零请求。
- 非本机 Host → 403。
- 上游 5xx / 超时 / 半途断流 → 客户端收到可解释错误或原样状态。
- 切换 profile 时进行中的 SSE 不中断。

### 10.4 发布前手动冒烟

每个 release 用真实上游跑一次：非流式、SSE、`/v1/models`、WorkBuddy 实际对话一轮、切换 profile 一轮。

---

## 11. 风险与未决

| 编号 | 风险 | 影响 | 应对 |
|---|---|---|---|
| R1 | 上游变更头名或增加校验 | 代理失效 | 头规则配置化；预设可热更新；错误原样透传 |
| R2 | 上游对非官方客户端限流/封禁 | 服务不可用 | 诚实 UA；不伪装；文档明示合规边界 |
| R3 | 用户违反上游条款 | 账号风险 | 关于页与 README 明示责任边界 |
| R4 | macOS 未签名无法打开 | 体验受损 | 首次打开图文说明；建议拖入 /Applications |
| R4b | Windows 未做 Authenticode，SmartScreen 拦截首次运行 | 体验受损 | 与 R4 同构：更新链靠 minisign，不受影响；文档写明「更多信息 → 仍要运行」 |
| R5 | 托管条目被外部改写或删除 | 客户端模型列表异常 | 漂移自动修复 + 写回上限；超限暂停并提示。**已核实 WorkBuddy 本身不会丢弃外部条目**（§1.3），此风险实际来自手工编辑与其他工具 |
| R5b | 客户端加密 `apiKey` 字段 | 与 Sluice 互相覆盖导致抖动 | 检测到加密形态即跳过 `apiKey`，只更新其他字段 |
| R6 | 本机恶意进程读取 `models.json` 的本地令牌 | 额度被借用 | 令牌可撤销、仅回环、Host 校验；明确不防御本机恶意进程 |
| R7 | 自动端口变更后客户端地址未更新 | 请求失败 | 持久化端口并改写托管条目；解析失败只提示 |
| R8 | 端口被其他进程占用 | 启动失败 | 默认 `auto` 规避；`fixed` 模式下明确提示占用进程与端口的可选处置 |
| R9 | 项目级 `.codebuddy/models.json` 与用户级配置不一致 | 用户困惑 | 检测到即提示，不写入 |

**未决（不阻塞开工）**

1. 应用图标与视觉风格。
2. 公开发布时间表、签名证书与许可证。

v0.1 设计稿中的四个待确认问题已全部关闭：多上游（v0.1 做）、钥匙串（v0.2）、请求体日志（不做）、命名（Sluice）。

---

## 附录 A：旧临时方案与手动清理

v0.1 前本机有一个 Node 脚本承担同等能力。**Sluice 不自动接管、不自动卸载**。确认不再需要后可手动清理：

| 项 | 路径 |
|---|---|
| 脚本 | `~/.workbuddy/bin/opencode-go-proxy.js`、`.sh`、`start-opencode-go-proxy.command` |
| 常驻 App | `~/Applications/OpenCodeGoProxy.app`（内部是 `while true` 守护循环） |
| LaunchAgent | `~/Library/LaunchAgents/com.longpp.opencode-go-proxy.plist`（当前未加载） |
| 日志 | `~/.workbuddy/logs/opencode-go-proxy*.log` |

清理步骤（仅在确认切换后执行）：

```sh
# 1. 停掉守护循环与其子进程
pkill -f "OpenCodeGoProxy.app/Contents/MacOS/OpenCodeGoProxy" || true
pkill -f "opencode-go-proxy.js" || true

# 2. 移除未加载的 LaunchAgent（若曾加载，先 bootout）
launchctl bootout gui/$UID/com.longpp.opencode-go-proxy 2>/dev/null || true
rm -f ~/Library/LaunchAgents/com.longpp.opencode-go-proxy.plist

# 3. App 与脚本移到废纸篓（可恢复）
mv ~/Applications/OpenCodeGoProxy.app ~/.Trash/
mkdir -p ~/.Trash/opencode-go-proxy-bin
mv ~/.workbuddy/bin/opencode-go-proxy.* ~/.workbuddy/bin/start-opencode-go-proxy.command ~/.Trash/opencode-go-proxy-bin/
```

清理前先确认 Sluice 已能独立工作。旧脚本保留一份作为差分测试基准，建议复制到仓库 `tests/golden/` 后再删原位。

---

## 附录 B：决策记录（Q1–Q29）

| # | 决策 |
|---|---|
| Q1 | 自用优先 + 小范围内部分发；v0.1 仅 macOS；Windows/签名/公证/更新器移出 |
| Q2 | 产品名 Sluice，bundle id `com.longpp.sluice`，vendor 写 `Sluice` |
| Q3 | 不接管旧方案；端口可改或自动；清理步骤写入附录 |
| Q4 | 策略权威：`content`/`fixed` 覆盖客户端头；`passthrough` 优先客户端头；统一前缀 |
| Q5 | 真实 URL 与 key 只在 Sluice 配置；客户端用本地令牌 |
| Q6 | v0.1 明文 0600 + 目录 0700；v0.2 钥匙串 |
| Q7 | 仅元数据日志，环形 + 轮转 + JSONL 导出，不记 body/header |
| Q8 | v0.1 支持多上游 profile 与切换 |
| Q9 | 诚实 UA `sluice/<version>`，可配置，不伪装 |
| Q10 | 透明转发 base 下所有路径 |
| Q11 | 按 `/v1/models` 元数据自动映射；默认全不选；按 `type == "chat"` 筛选，不按 `api` 字段过滤 |
| Q12 | 切换自动改写 `models.json`（防抖 + toast，可关）；进行中流不中断 |
| Q13 | profile 管连接/密钥/头/模型/策略覆盖；全局管端口/自启/日志/令牌/默认值 |
| Q14 | 自动端口复用上次成功端口，否则 8800–8999 取空闲；持久化并改写客户端 URL |
| Q15 | 菜单栏常驻、无 Dock；关窗隐藏；仅「退出」停代理；登录隐藏启动 |
| Q16 | 应用数据在 `~/Library/Application Support/Sluice/`；客户端配置路径可配；日志不写 WorkBuddy 目录 |
| Q17 | 托管条目漂移自动修复；300 ms 防抖、10 分钟最多 3 次；所有权 = vendor + 回环 URL。已核实客户端不会丢弃外部条目；新增「尊重客户端 apiKey 加密」规则 |
| Q18 | 本地令牌鉴权、真 key 替换、401/403、仅回环、应用级单令牌可重生成 |
| Q19 | 10s 连接超时、120s 空闲超时、POST 不重试、5xx 透传、断连取消、分层错误、32 MB 缓冲上限 |
| Q20 | Node 脚本作 golden reference + fake upstream 差分测试，五场景为 M0 门槛 |
| Q21 | 左侧栏四页：概览/上游/日志/设置；模型并入上游详情；最小 900×620 |
| Q22 | 自管 LaunchAgent，`KeepAlive.SuccessfulExit=false`，幂等重写 |
| Q23 | session 种子 = profile + model + 首条 system + 首条 user |
| Q24 | 网络默认跟随系统，可直连/自定义，按 profile 覆盖 |
| Q25 | 中文 UI、英文标识符与日志字段、文案集中字典 |
| Q26 | 先 headless 内核 + 差分测试，再 Tauri 壳与 GUI |
| Q27 | **不识别、不迁移、不清理**客户端中非 Sluice 拥有的条目；旧代理遗留条目由用户自行处理 |
| Q28 | **不做**「从客户端现有配置导入 key」；所有上游凭证在 Sluice 内手工填写 |
| Q29 | 默认端口 `auto`（复用 last_success，否则 8800–8999 取空闲）；`fixed` 作为可选模式；不再以 8919 为默认 |

---

## 附录 C：托管条目示例

```json
{
  "id": "deepseek-v4.1-flash",
  "name": "DeepSeek V4.1 Flash 1017",
  "vendor": "Sluice",
  "url": "http://127.0.0.1:8801/v1/chat/completions",
  "apiKey": "sk-sluice-7f3c9a1e5b2d4c6f8a0e1d3b5c7f9a2e",
  "supportsToolCall": true,
  "supportsImages": true,
  "supportsReasoning": true,
  "reasoning": {
    "defaultEffort": "high",
    "supportedEfforts": ["low", "high", "max"]
  },
  "maxInputTokens": 1000000,
  "maxOutputTokens": 384000,
  "temperature": 1,
  "disabled": false,
  "tags": ["custom"],
  "useCustomProtocol": false
}
```

---

## 附录 D：依赖事实核查记录（2026-12-08）

本节记录会影响实现的第三方事实，来源为官方文档 / crates.io / 仓库源码。用于避免踩到已废弃 API 与版本陷阱。

| 项 | 事实 | 影响 |
|---|---|---|
| `tauri` / `tauri-cli` | 2.13.0 | 统一版本 |
| `axum` | 0.8.9，MSRV 1.80 | 路径语法与 body 限制见 §6.1 |
| `reqwest` | 0.12.28 | `bytes_stream` 需 `stream` feature；0.13 已把 default-tls 换成 rustls，本项目仍用 0.12 |
| `tauri-plugin-single-instance` | 2.5.5，Rust-only，无 npm 包 | 必须第一个注册 |
| `tauri-plugin-autostart` | 2.7.0，底层 `auto-launch` 0.6.1 | **不采用**，见 §7.1 |
| 托盘模板图标 | `icon_as_template` 在 2.13.0 废弃 | 用 `icon_templated` / `iconIsTemplate` |
| Dock 隐藏 | `set_dock_visibility` 自 2.5.0 起可用 | 优先于切换 `ActivationPolicy`；另需 `LSUIElement` |
| Vite | 8.x，默认 target `baseline-widely-available`（含 Safari 16.4） | 决定 macOS 13.3 最低版本 |
| Tauri 最低 macOS | 文档称 10.15，schema 默认 10.13（不一致） | 显式设 `minimumSystemVersion = "13.3"` |

**未验证项**：未签名构建下 LaunchAgent 是否 100% 无弹窗行为（机制上不要求签名，但 macOS 13+ 会显示「已添加后台项」通知）；`ActivationPolicy::Accessory` 在已打包应用上的可靠 Dock 隐藏（有历史 issue，故双保险）。

---

## 附录 E：M0 实现记录（2026-12-08）

M0 交付：`sluice-core`（代理内核）+ `sluice-cli`（headless 入口）+ 集成测试 + 差分测试。

### 通过情况

| 项目 | 结果 |
|---|---|
| 单元测试 | 32 项通过 |
| 集成测试 | 12 项通过（含全部 M0 验收场景） |
| 差分测试 | 7/7 检查通过 |
| clippy | 0 warning |
| 稳定性 | 连续 3 轮全绿 |

### 实现过程中被实践修正的三件事

1. **`accept-encoding` 无法用参考实现作为基准**。Node 的 undici 会在 fetch 层重新加回该头，所以 golden reference 实际上一直泄漏这个头。Rust 版按设计剥离。差分测试改为断言「Rust 剥离成功」并记录该差异，而不是断言两者相等。

2. **回环上游必须无条件绕过系统代理**。开发机 shell 里有 `HTTP_PROXY=127.0.0.1:7890`，reqwest 默认会读环境变量，把发往 `127.0.0.1:<fake upstream>` 的请求塞进代理，导致所有集成测试 502。修正为：上游主机是回环地址时强制 `no_proxy()`，与 `NetworkMode` 无关。

3. **「断流」不能用 axum 表达**。结束一个 `Body` 流是干净的 EOF，属于「短但完整」的响应。真正的断流是 chunked 编码没有终止块。测试改用裸 TCP 写半截 chunked 响应再关连接，才能验证客户端收到流错误而非静默成功。

### 另一处实现 bug（测试发现）

正文缓冲超限分支最初把「触发溢出的那个 chunk」丢掉了，导致转发体比原始体短。已修正为把该 chunk 并入前缀后流式转发剩余部分。

### 尚未实现（M1 起）

Tauri 壳、托盘、单实例、LaunchAgent、`models.json` 集成、多上游持久化、日志落盘。
