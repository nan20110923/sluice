# 测试指南

这份文档是给你手动验收用的。自动化已经跑过一遍（见文末「已验证」），下面是可以亲手确认的部分。

## 1. 启动

```sh
cd /Users/longpp/Study/AI/sluice
open target/release/bundle/Sluice.app
```

首次启动会：

- 在 `~/Library/Application Support/Sluice/` 建立配置与日志目录（权限 0700 / 0600）
- 写入内置的「OpenCode Go」上游预设
- 如果该上游已填 API Key，自动启动代理

菜单栏会出现 Sluice 图标，**Dock 里没有**（这是设计如此）。

## 2. 填 API Key

1. 左侧「上游」→ 点「OpenCode Go」那一行
2. 在右侧编辑器填入 API Key → 保存（`⌘S` 也可以）

编辑器标题旁出现「未保存」就说明有改动；「取消」或 `Esc` 放弃改动，不会静默丢掉。
Key 只存在 `~/Library/Application Support/Sluice/config.json`，不会写回客户端。

## 3. 启动代理

概览页点「启动」。成功时：

- 「监听地址」显示 `127.0.0.1:8800`（端口自动分配，下次会复用）
- 侧栏底部变绿：`运行中 · 8800`

命令行验证：

```sh
TOKEN=$(python3 -c "import json;print(json.load(open('/Users/longpp/Library/Application Support/Sluice/config.json'))['token'])")
curl -s -N --noproxy '*' http://127.0.0.1:8800/v1/chat/completions \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"hi"}],"max_tokens":16}'
```

## 4. 拉取并勾选模型

1. 「上游」页 → 点「从上游拉取」
2. 会列出 **30 个 chat 模型**（不是 36，`decision`/`embedding` 类型被排除）
3. 勾选要暴露给客户端的模型

勾选会立刻保存到配置，但**不会**写客户端文件——需要下一步。

## 5. 同步到客户端

点「保存勾选并同步」，或概览页的「同步到客户端」。

会发生什么：

- 只增删 `vendor == "Sluice"` 且 URL 指向回环的条目
- 你原有的条目（`gpt-6.1-sol`、旧的 `OpenCode Go` 那条）**逐字节保留**
- `apiKey` 写本地令牌 `sk-sluice-…`，不写真 key
- 写入是原子的（临时文件 + rename），失败则完全不写

**我已把你的 `models.json` 恢复到了测试前的状态**，所以现在里面只有你原来的 2 条。勾选并同步后才会多出 Sluice 的条目。

## 6. 需要你注意的一个现象

如果你同步了 `deepseek-v4.1-flash`，客户端里会有**两条同 id 的模型**：

| vendor | URL |
|---|---|
| `OpenCode Go` | `http://127.0.0.1:8919/...`（旧 Node 代理，现在可能已失效） |
| `Sluice` | `http://127.0.0.1:8800/...`（新代理） |

按 Q27 的约定，Sluice **不会**碰其他来源的条目。应用会在概览页显示黄色横幅提示「存在重复模型 id」，但清理需要你手动在客户端里删掉旧的那条。

## 7. 开机自启

「设置」→「开机自启」开关。

启用后：

- 写入 `~/Library/LaunchAgents/com.longpp.sluice.plist`
- 指向 `.app` 内的可执行文件，带 `--hidden`
- `KeepAlive.SuccessfulExit=false`：崩溃会被拉起，菜单栏「退出」不会被拉起

**注意**：这个 `.app` 在 `target/release/bundle/` 下。如果你移动它，下次启动会自动修复 plist 路径；但如果你删掉它，LaunchAgent 会指向不存在的路径。**正式使用请复制到 `/Applications/Sluice.app`**——更新器替换的正是当前运行的这个路径，放在构建目录里会被下一次构建覆盖。

## 8. 关窗与退出

- 点红色关闭按钮 → 窗口隐藏，**代理继续跑**
- 菜单栏图标 → 「打开 Sluice」/「启动代理」/「同步到客户端」/「退出」
- 「退出」才会停代理并释放端口

## 9. 日志

「日志」页每 2 秒刷新。只记元数据：时间、方法、路径、状态码、耗时、会话前缀、字节数、错误类型。

文件在 `~/Library/Application Support/Sluice/logs/proxy.log`，2 MB 轮转保留 5 份。「导出 JSONL」按钮当前导出到固定路径（日志目录下的 `export.jsonl`）——没有弹文件选择框，这是已知简化。

## 10. 应用内更新

设置页底部「关于与更新」卡片。

| 操作 | 预期 |
|---|---|
| 打开设置页 | 显示当前版本；状态为「检查更新」 |
| 点「检查」 | 短暂「正在检查」，随后是「已是最新」或「发现 vX.Y.Z」 |
| 发现新版本 | 展开发布说明；两个按钮：下载并安装 / 重启并完成 |
| 点「下载并安装」 | 2px 进度线按百分比推进（未知总长时来回扫动）；完成后变为「已安装，等待重启」 |
| 点「立即重启」 | 代理先停止，应用重启，版本号更新 |
| 关掉「启动时检查更新」 | 重启后不再静默联网；手动检查仍可用 |
| 断网时手动检查 | 显示「检查失败」+ 原因 + 「打开发布页」 |

`debug` 构建（`cargo build` 出来的）显示「开发构建」，且**不联网**。要验收更新链路，装上打包产物。

### 端到端演练（不动线上 Release）

2026-12-09 已用下面这套流程做过一次完整验证：启动检查发现 0.2.1 → 下载 → 验签 → 原子替换 → `.app` 原地变成 0.2.1。几个必须注意的坑：

```sh
# 1) 打包。用 Python 的 tarfile 或 tauri-bundler，不要用 macOS 自带 tar：
#    系统 tar 会写入 AppleDouble `._*` 顶层条目，而更新器会剥掉路径第一段，
#    这些条目会让解包失败。归档必须只有一个根目录 `Sluice.app`。
python3 - <<'PY'
import tarfile
with tarfile.open("Sluice.app.tar.gz", "w:gz", format=tarfile.GNU_FORMAT) as tar:
    tar.add("Sluice.app", arcname="Sluice.app")
PY

# 2) 签名。让 signer 自己写 .sig 文件，不要用 shell 截取它的 stdout
#    （stdout 里的 "Public signature" 不能直接当 .sig 用，长度会差 1 字节）。
TAURI_SIGNING_PRIVATE_KEY_PATH=~/.tauri/sluice.key \
TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat ~/.tauri/sluice.key.password)" \
npx tauri signer sign --app-version 0.2.1 Sluice.app.tar.gz

# 3) latest.json 的 signature 字段 = .sig 文件的原文（它本身已是 base64）。
#    不要再 base64 编码一次。

# 4) 用 TAURI_CONFIG 把端点指向本地 feed，不要改仓库配置：
TAURI_CONFIG='{"identifier":"com.longpp.sluice.rehearsal","plugins":{"updater":{"endpoints":["http://127.0.0.1:8799/latest.json"],"dangerousInsecureTransportProtocol":true}}}' \
  cargo build --release -p sluice-app
```

另外两个约束：

- **演练副本不能放在 `/tmp`**：`/tmp` 是指向 `/private/tmp` 的符号链接，更新器拒绝 `current_exe()` 含符号链接的路径。放在 `$HOME/Applications/...` 这类真实路径下。
- **用独立 identifier + 独立 `HOME` 启动**：单实例锁按 bundle identifier 命名 socket，换 identifier 才能与正在运行的真实实例共存；换 `HOME` 才不会读到真实配置。

安装步骤最稳妥的验证方式不是点按钮，而是用一个无窗口的小 Tauri 程序调用真实插件：`updater_builder().executable_path(<可执行文件>)` 后 `check()` + `download_and_install()`。注意 `executable_path` 要传 `Sluice.app/Contents/MacOS/Sluice`，**不是** `.app` 目录——插件会自己往上推两级，传错会把 `.app` 的父目录换掉。

---

## Windows 验收

Windows 打包无法交叉编译，CI 只保证它**编得过**（见 `.github/workflows/ci.yml`）。
下面这些行为只能在 Windows 实机上确认，按顺序做。

### 前置

- Windows 10 1809+ 或 Windows 11，x64。
- 从 CI 产物取 `Sluice_x.y.z_x64-setup.exe` 与 `latest.json`。

### 安装与首次运行

| 步骤 | 期望 |
|---|---|
| 双击 `-setup.exe` | 装进用户目录，**不弹 UAC**；开始菜单出现 Sluice |
| 首次启动 | SmartScreen 可能拦截一次 → 「更多信息」→「仍要运行」（无 Authenticode，见 ADR 0002） |
| 主窗口 | **有系统标题栏**，rail 顶部无 42px 空白带 |
| 拖动窗口 | 系统标题栏可拖动；贴边/双击最大化/Snap Layouts 正常 |
| 快捷键 | 设置页与快捷键表显示 `Ctrl`，不是 `⌘`；`Ctrl+1–4`、`Ctrl+K`、`Ctrl+/` 生效 |
| 字体 | 中文与数字不糊；等宽部分（地址、端口、路径）是 Cascadia/Consolas |

### 数据与自启

| 步骤 | 期望 |
|---|---|
| `%LOCALAPPDATA%\Sluice\` | 有 `config.json`、`logs\`、`backups\`；**`%APPDATA%` 下没有** |
| 打开自启开关 | `reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 出现 `Sluice`，值带 `--hidden` |
| 自启文案 | 写「登录时静默启动（崩溃后不会自动拉起）」，不承诺保活 |
| 注销后登录 | Sluice 隐藏启动，**只有托盘图标，无窗口、无控制台黑窗** |
| 关掉自启开关 | 注册表值消失 |

### 托盘与关窗

| 步骤 | 期望 |
|---|---|
| 托盘图标（深色任务栏） | 青绿标记清晰可辨，不是黑块 |
| 右键托盘 | 菜单有「打开 / 启动代理 / 同步 / 上游列表 / 退出」 |
| 点窗口 × | 窗口隐藏；**首次**有 toast「Sluice 仍在运行，代理未中断」 |
| 再点 × | 直接隐藏，无 toast |
| 托盘「打开」 | 窗口回来，代理状态不变 |
| 托盘「退出」 | 进程结束，代理停止 |

### 代理与客户端同步

| 步骤 | 期望 |
|---|---|
| 启动代理 | 日志显示 `listening 127.0.0.1:<port>` |
| 客户端对话一轮 | WorkBuddy 正常返回；日志有 2xx 行 |
| `%USERPROFILE%\.workbuddy\models.json` | 出现 `vendor: Sluice` 条目，URL 指向回环 |
| 手动删掉一条托管条目 | 5 秒内自动补回 |
| 设置里改客户端路径 | 立即生效，无需重启（watcher 会重绑） |
| 日志页导出 | 写到 `%LOCALAPPDATA%\Sluice\logs\export.jsonl`，**不产生名为 `~` 的目录** |

### 网络

| 步骤 | 期望 |
|---|---|
| 「跟随系统」+ 系统代理开启 | 上游请求走系统代理（不是只看 `HTTP(S)_PROXY`） |
| 「直连」 | 绕过代理，上游直连 |
| 网络模式三段控件 | 只有「跟随系统 / 直连」，没有「自定义」 |

### 更新（最后做）

应用内更新在三平台里 Windows 最特殊：进程会在安装阶段被 `exit(0)`，随后由 NSIS `/R` 拉起。

| 步骤 | 期望 |
|---|---|
| 装旧版（如 0.2.0），指向内部 feed 或 prerelease | 启动数秒后设置页出现「发现 vX.Y.Z」 |
| 允许状态下的按钮 | **只有「下载并安装」**，没有「重启并完成」 |
| 按「下载并安装」 | 下载完成后应用退出，安装程序运行，新版本自动打开 |
| 更新后 | 版本号已变；`%LOCALAPPDATA%\Sluice` 配置与日志保留；自启注册表值重新指向新路径 |
| 断网重试 | 卡片显示「检查失败」+ 错误，应用不退出 |

### 失败路径

| 步骤 | 期望 |
|---|---|
| 把 `config.json` 改成非法 JSON 后启动 | 弹原生对话框「Sluice 无法启动」，含错误与日志路径；不是静默无反应 |
| 把 `config.json` 的 `network_mode` 改成 `"custom"` | **正常启动**，UI 显示「跟随系统」（死枚举保留，见 ADR 0002） |

---

## 已验证（自动化）

| 项目 | 结果 |
|---|---|
| Rust 单元测试 | 62 通过 |
| 代理集成测试 | 12 通过（非流式 / SSE / 4xx / 5xx / 断流 / 断连 / 超大 body / 任意路径 / 鉴权 / Host 校验 / 会话稳定性 / 策略覆盖） |
| 前端 UI 测试 | 58 通过（四页渲染、模型筛选、编辑回填、失焦校验、两步删除、Esc 收回、自动保存、更新卡片状态机、快捷键） |
| 差分测试 vs Node 参考实现 | 7/7 |
| 真实上游（`.app` 内代理） | 非流式 200、SSE 13 chunks、`/v1/models` 200、坏 token 401 |
| 客户端合并 | 原有条目逐字节保留；旧代理条目未被触碰；重复 id 被检测并提示 |
| 漂移自愈 | 删除托管条目后 5 秒内自动补回 |
| 单实例 | 第二次 `open` 聚焦已有窗口，不新增进程 |
| 菜单栏 | `LSUIElement=true`，无 Dock 图标，菜单栏有 Sluice |
| 更新检查（真实应用 + 本地 feed） | 启动 5 秒后静默检查，日志 `stage=Available version=Some("0.2.1")`；`debug` 构建返回 `Dev` 且不联网 |
| 更新签名 | 用与插件相同的解码路径校验归档，`signature VALID against configured pubkey` |
| 更新安装（真实插件） | `download_and_install` 后 `.app` 原地从 0.2.0 变为 0.2.1，路径与 bundle 结构不变 |
| CI 发版前校验 | tag 与 `Cargo.toml` 版本不一致时失败；`CHANGELOG.md` 缺同名小节时失败 |

## 已知未完成

1. **本机 `tauri build` 已恢复可用**（2026-12-09 核实）。曾经失败过：`tauri_macros` 以 `compression,custom-protocol` 特征编译出的 proc-macro dylib 是损坏的 Mach-O（`dlopen` 报 `mis-aligned LINKEDIT string pool` / `trie`），导致 `can't find crate for tauri_macros`。
   - **性质**：非确定性一次性产物。同一个指纹目录里后来重新编译出的同特征库是好的；连续 5 次全新构建均正常；磁盘 SMART 健康、空间充足。
   - **处理**：删掉损坏的 `target/release/deps/libtauri_macros-<hash>.dylib` 与其 `.fingerprint` 目录即可，不必清整个 `target/`。
   - **若再次出现**：这是构建缓存被污染，不是配置或代码问题。`cargo clean -p tauri-macros` 后重试；仍失败再查磁盘与内存压力。
   - 现在 `npx tauri build` 能完整产出 `.app`、`.dmg`、`.app.tar.gz` 与 `.sig`。
2. **导出日志不能选路径** — 固定写到日志目录。
3. **Windows 未做 Authenticode 签名** — SmartScreen 首次会拦一次；更新链仍靠 minisign，不受影响（ADR 0002）。
4. **托盘菜单在外部状态变化时不刷新** — 从 GUI 或托盘自身触发的启停会重建菜单；但如果代理因其他原因状态变化（例如端口被抢占后失败），托盘标签可能滞后。
5. **更新只发 arm64** — `latest.json` 按平台键区分，日后加 Intel 只需多一个 CI job。
6. **0.1.0 无法自我更新** — 该版本没有更新器；必须手动装一次 0.2.0。
