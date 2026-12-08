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

**注意**：这个 `.app` 在 `target/release/bundle/` 下。如果你移动它，下次启动会自动修复 plist 路径；但如果你删掉它，LaunchAgent 会指向不存在的路径。正式使用建议先复制到 `/Applications`。

## 8. 关窗与退出

- 点红色关闭按钮 → 窗口隐藏，**代理继续跑**
- 菜单栏图标 → 「打开 Sluice」/「启动代理」/「同步到客户端」/「退出」
- 「退出」才会停代理并释放端口

## 9. 日志

「日志」页每 2 秒刷新。只记元数据：时间、方法、路径、状态码、耗时、会话前缀、字节数、错误类型。

文件在 `~/Library/Application Support/Sluice/logs/proxy.log`，2 MB 轮转保留 5 份。「导出 JSONL」按钮当前导出到固定路径（日志目录下的 `export.jsonl`）——没有弹文件选择框，这是已知简化。

---

## 已验证（自动化）

| 项目 | 结果 |
|---|---|
| Rust 单元测试 | 62 通过 |
| 代理集成测试 | 12 通过（非流式 / SSE / 4xx / 5xx / 断流 / 断连 / 超大 body / 任意路径 / 鉴权 / Host 校验 / 会话稳定性 / 策略覆盖） |
| 前端 UI 测试 | 44 通过（四页渲染、模型筛选、编辑回填、失焦校验、两步删除、Esc 收回、自动保存、快捷键） |
| 差分测试 vs Node 参考实现 | 7/7 |
| clippy | 0 warning |
| 真实上游（`.app` 内代理） | 非流式 200、SSE 13 chunks、`/v1/models` 200、坏 token 401 |
| 客户端合并 | 原有条目逐字节保留；旧代理条目未被触碰；重复 id 被检测并提示 |
| 漂移自愈 | 删除托管条目后 5 秒内自动补回 |
| 单实例 | 第二次 `open` 聚焦已有窗口，不新增进程 |
| 菜单栏 | `LSUIElement=true`，无 Dock 图标，菜单栏有 Sluice |

## 已知未完成

1. **`tauri build` 打包失败** — 本机 `tauri build` 在并行编译时出现 `phf_macros` / `MF` 损坏错误，但 `cargo build --release` 正常。当前 `.app` 是手工组装的（binary + Info.plist + icon + ad-hoc 签名）。需要排查是工具链还是磁盘问题。
2. **没有 DMG** — 目前只有 `.app`。
3. **导出日志不能选路径** — 固定写到日志目录。
4. **设置页的「自定义网络代理」只有选项，没有输入框** — `custom` 模式尚未实现具体代理地址配置。
5. **托盘菜单在外部状态变化时不刷新** — 从 GUI 或托盘自身触发的启停会重建菜单；但如果代理因其他原因状态变化（例如端口被抢占后失败），托盘标签可能滞后。
