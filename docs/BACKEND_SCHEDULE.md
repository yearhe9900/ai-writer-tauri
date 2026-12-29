# Tauri 2 + Rust 后端实现排期

本文档基于已定型的前端 Mock 契约（`src/types/novel.ts`、`src/store/useAppStore.ts`）与 [ARCHITECTURE.md](ARCHITECTURE.md) 制定，遵循**单一本地源 + 便携备份/WebDAV + 本地应用锁**方案，不引入远端 CRUD 后端与用户账号体系。

---

## 1. 总体节奏与工作量估算

按 **单人连续开发（全职人日）** 估算，完成全部后端核心能力共约 **16–21 人日**，拆分为 6 个可独立验收的里程碑（M0 → M5）。建议采用 **渐进替换 Mock** 策略：在前端抽象一层 `ApiClient`（默认 Mock，按模块逐个切到 Tauri `invoke` / `Channel`），避免最后一次性联调爆炸。

```mermaid
flowchart LR
  M0["M0 地基与安全门 (1.5-2d)"] --> M1["M1 SQLite与CRUD (3-4d)"]
  M1 --> M2["M2 LLM与流式任务 (3-4d)"]
  M1 --> M3["M3 知识库与防剧透 (2.5-3d)"]
  M2 --> M4["M4 核心AI写作闭环 (4-5d)"]
  M3 --> M4
  M4 --> M5["M5 归档/WebDAV/打包 (2-3d)"]
```

---

## 2. 核心 Rust Crate 选型（宽松协议，避开 GPL/AGPL）

| 用途 | 推荐 Crate | 协议 | 说明 |
| --- | --- | --- | --- |
| 桌面框架 / IPC | `tauri` 2 | MIT / Apache-2.0 | `invoke` + `Channel` 流式推送 + `Emitter` 事件 |
| 异步运行时 / 取消 | `tokio`, `tokio-util` | MIT | `CancellationToken` 控制取消与批量停止 |
| 本地数据库 | `rusqlite`（`bundled`） | MIT | 启用 WAL + FTS5，单文件零外部依赖 |
| HTTP / SSE | `reqwest`（`rustls-tls`） | MIT / Apache-2.0 | 流式响应、HTTP/SOCKS5 代理、局域网直连 |
| 应用锁哈希 | `argon2`, `rand` | MIT / Apache-2.0 | 本地锁定密码加盐哈希（不落明文） |
| 密钥安全存储 | `keyring` | MIT / Apache-2.0 | 存 API Key 与 WebDAV 凭据（系统钥匙串） |
| 差异 / 哈希 / 归档 | `sha2`, `zip`, `uuid`, `chrono` | MIT / Apache-2.0 | CAS 哈希、`.ainovel` 归档与校验清单 |
| 序列化 / 错误 | `serde`, `serde_json`, `thiserror` | MIT / Apache-2.0 | 统一结构化错误码返回前端 |

> 在 M0 接入 `cargo-deny`（`deny.toml`），白名单放行 MIT / Apache-2.0 / BSD / ISC / Zlib，自动拦截 GPL / AGPL 依赖。

---

## 3. 分阶段排期明细

### M0 — 工程地基与安全门（1.5–2 人日）✅ 已完成
**目标**：跑通 Rust 分层骨架、统一错误协议、应用数据目录、应用锁与依赖许可检查。
- [x] 目录骨架：`commands/`、`workspace/`、`storage/`、`domain/`、`llm/`、`retrieval/`、`workflow/`、`backup/`、`skills/`、`security/`
- [x] 统一 `AppError`（可序列化稳定错误码 + 上下文参数；**不在后端硬编码本地化长文案**，由前端按 `zh-CN` / `en-US` / `ja-JP` 翻译）
- [x] 全局配置与 `AppData` 目录管理（原子写临时文件 + rename，防断电损坏）
- [x] **本地应用锁**：Argon2id 密码设置、校验、清除、提示文案（`lock_get_status` / `lock_verify` / `lock_update`）
- [x] `keyring` 封装（macOS Keychain / Windows Credential Manager，提供开发回退提示）
- [x] 添加 `cargo-deny` 检查配置（`src-tauri/deny.toml`）
- **验收**：前端解锁页、设置页「本地应用锁」接入真实 Rust 命令；重启应用状态保持。

### M1 — SQLite 存储、书房与作者事实 CRUD（3–4 人日）✅ 已完成
**目标**：替换全部作品数据的 `localStorage` 持久化，确保本地数据原子安全。
- [x] 作品目录规范（`<bookRoot>/project.sqlite` + `cover/` 原始资产目录）+ 会话租约锁（防多窗口并发写坏）
- [x] 幂等 Schema 迁移框架（`user_version` 管理）
- [x] 核心表与 Repository：
  - `project_meta`（设置、故事秘密 `story_secrets`、`must_appear_rules`、架构与待采纳建议）
  - `characters`、`character_aliases`（次要别名独立生命周期）、`character_timeline`、`character_relations`、`character_proposals`
  - `plot_threads`（含 `schedule_kind: now|later` 与 `author_intent`、证据数组）
  - `blueprints`（含 `locked`、`pov_character_id`、`base_blueprint_hash` 计算）、`blueprint_suggestions`
  - `chapters`（含 `beat_sheet`、`reviewed_content_snapshot`）、`chapter_versions`（不可变定稿快照）、`chapter_reviews`、`chapter_annotations`、`chapter_trash`
- [x] **封面资产原子存储**：支持纸墨简封 JSON 与本地 PNG/JPG/WebP（魔数校验 + SHA-256 文件名原子写入）
- [x] **未保存副本兜底**：`unsaved.json` 原子暂存/加载/清除，异常退出重启后交还作者
- **验收**：书房、设定、秘密、架构、角色时间线、伏笔、蓝图、正文编辑、版本历史与回收站全部走真实 SQLite。

### M2 — LLM 多协议适配器与任务编排（3–4 人日）✅ 已完成
**目标**：接入真实云端/本地模型流式输出、分工路由与可控取消。
- [x] 统一 `LlmAdapter` 协议层：
  - OpenAI Chat Completions（覆盖 DeepSeek / SiliconFlow / BigModel / OpenAI / xAI / OpenCode Go / Ollama / LM Studio）
  - OpenAI Responses
  - Anthropic Messages
  - Google Gemini 原生协议
- [x] 模型管理命令：API Key 从 Keyring 读取、`/models` 拉取列表、连通性测速、上下文超长报错识别
- [x] HTTP / SOCKS5 代理配置 + 本机/局域网地址自动直连识别
- [x] 分工路由（`planning` / `drafting` / `review` / `revision` / `postFinalize` / `embedding` / `rerank`）
- [x] `workflow::RunManager`：`tokio` 异步任务、`CancellationToken`、`tauri::ipc::Channel` 流式推字、时间戳记录、失败/取消留存 `recovery_candidate`
- **验收**：设置页真实测速通过；起草任务可在运行侧页实时流式输出、随时取消、模拟中断留存恢复候选。

### M3 — 知识库三书架、分道检索与视角隔离（2.5–3 人日）✅ 已完成
**目标**：落地长篇不丢设定、不剧透的检索与上下文组装引擎。
- [x] 知识库表（`kb_documents` + FTS5 虚表，明确 `material_role: author-material|finalized-chapter|reference`）
- [x] 段落切分器、同名冲突检查（内容 SHA-256 去重 / 冲突返回由作者决策）
- [x] 中文轻量二元切片（bigram）分道检索，**独立配额**（创作资料道 ≤16 段 / 定稿章节道 ≤5 段，硬排除 `reference` 与 `≥ 当前写作章` 定稿）
- [x] **参考书隔离档案表**：已于 M1 建表并支持读写
- [x] 纯 Rust 领域逻辑：
  - `StorySecret` 三维视角隔离（硬不变量：计划揭晓/读者已知 ≠ 角色知情）
  - 远期线索（`later`）标题与意图剥离
  - `【第N章必现】` 提取
  - `ContextAssembler`：按章组装双语（`zh`/`en`）上下文并生成诊断 Token 明细（创作资料单独成段置于定稿之前）
- [x] 预留 `EmbeddingProvider` 与 `RerankProvider` Trait，V1 默认走纯本地全文检索
- **验收**：知识库三书架、同名冲突、分道防剧透检索与运行诊断全部走真实 Rust 引擎。

### M4 — 核心 AI 写作与可控修订闭环（4–5 人日）✅ 已完成
**目标**：完成全部核心 AI 工作流的提示词契约、结构化解析与事务保护。
- [x] **提示词模板双语路由**：所有工作流提示词按作品写作语言（`zh` / `en`）独立选择，与界面语言彻底解耦
- [x] **AI 审稿提示词**：包含 `【第N章必现】` 证据核对、视角越界检测；写前细纲明确标为规划参考、不视为已发生事实
- [x] **段落级补丁修稿（`P1..Pn` Patch）**：
  - 严格解析 `{ edits, skipped }`；未命中段字节级保留全角缩进与换行
  - 作者意见与重开意见禁止进入 `skipped`（`PATCH_AUTHOR_NOTE_SKIPPED`），且有效编辑与跳过互斥（`PATCH_CONTRADICTORY_SKIP`）
  - 审后正文漂移（`B !== A`）筛选存活意见
- [x] **合并后自动复查（Recheck）**与**选区工具**提示词构造器
- [x] **零定稿可用蓝图 AI 检查**提示词构造器（含 `epistemic_leak`）
- [x] **多章蓝图区间联动微调**：单卡原子 CAS 事务已于 M1 落地
- [x] **五分位文风采样、本地专名泄漏检测与死因写入保护**（排除否定/假设/传闻语境）
- **验收**：从建书到定稿、重开替换、检查后续蓝图、局部修稿复查全链路真实模型跑通。

### M5 — 便携归档、WebDAV 备份、Skill 安全与打包（2–3 人日）✅ 已完成
**目标**：完成数据迁移备份与跨平台桌面交付。
- [x] 单书导出：合并 Markdown、纯文本 TXT（支持仅定稿导出）
- [x] **`.ainovel` 便携归档**：`zip` 打包 `manifest.json`（含 SHA-256 校验和）+ `book.json` 快照 + `cover/`；恢复时强制校验并另存为新副本（拒绝篡改归档）
- [x] **WebDAV 文件级备份**：`PROPFIND` 连通测试、`PUT` 上传归档包（复用 Keyring 凭据与代理/直连策略）
- [x] **纯文本 Skill 导入与审查**：静态拦截可执行代码块、hook 与工具调用声明
- [x] **i18n 错误码完整性校验脚本**（`scripts/check-i18n.mjs`）：校验全部 28 个 Rust 错误码覆盖 `zh-CN` / `en-US` / `ja-JP`
- [ ] （发布前）`tauri build` 跨平台安装包验证与前端全面切换至真实 IPC 调用
- **验收**：可构建可运行安装包，完成本地导出 → 清空/换目录 → 归档恢复与 WebDAV 备份闭环验证。

---

## 4. 前后端联调切换策略

1. 在前端新增 `src/services/client.ts` 统一封装异步接口（内部按 `isTauri()` 或模块开关分发至 `mockApi` / `invoke`）。
2. 每完成一个里程碑，就切掉对应模块的 Mock：
   - M0 完 → 切 `lock` 与 `settings`
   - M1 完 → 切 `books` / `chapters` / `blueprints` / `characters` / `threads`
   - M2 完 → 切 `models` / `runs` 流式事件
   - M3 完 → 切 `knowledge` / `diagnostics`
   - M4 完 → 切全部 AI 工作流命令
   - M5 完 → 切 `export` / `backup` / `webdav` / `skills`

---

## 5. 暂不纳入 V1 后端的范围

- 远端业务 CRUD 服务器与多端实时协同
- 用户账号体系、自助注册与云端鉴权
- 匿名遥测 / 软件改进计划
- 向量数据库（LanceDB 等重型原生依赖，先用轻量 Trait + SQLite FTS5，后续按需加）
- 助手聊天侧栏与 MCP Server（V2 视需求评估）
