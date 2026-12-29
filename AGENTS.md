# AGENTS.md — 砚台 · Inkwell Studio (`ai-writer-tauri`)

本文件为本仓库的跨会话持久项目记忆与开发约束，适用于 Antigravity、Orca 及其他编码代理。

---

## 1. 项目定位与洁净室红线

- **产品定位**：基于 **Tauri 2 + Rust + React 19 + TypeScript** 独立设计实现的开源个人本地优先 AI 长篇写作桌面应用。
- **GPL-3.0 规避原则**：
  - 允许阅读 `opensource/EthanYoQ-Pagekin` 的公开文档、ADR 与源码以理解产品概念与边界处理；
  - **严禁**复制、粘贴、逐行翻译或直接移植其源码、Prompt 模板、SQL Schema、CSS Token、视觉资产与品牌元素。
  - 所有 Rust 后端、前端组件、数据结构、Prompt 与 UI 均在本仓库独立实现。
- **零 GPL 依赖**：仅引入 MIT / Apache-2.0 / BSD / ISC 等宽松协议依赖，由 `src-tauri/deny.toml` 守门，禁止 GPL / AGPL / 静态链接 LGPL 进入发布产物。

---

## 2. 应用命名与本地化规范

- **禁止使用 `ai-writer-tauri` 作为用户可见应用名**。
- **多语言应用名**：
  - 简体中文（`zh-Hans` / `zh-CN`）：**`砚台`**
  - 繁体中文（`zh-Hant`）：**`硯台`**
  - 英文及其他语言（`en` / `ja` 等）：**`Inkwell Studio`**
- **Bundle Identifier 不可随意修改**：保持 `app.inkwell.studio`（对应本地数据目录 `~/Library/Application Support/app.inkwell.studio/`），以免丢失已有 SQLite 作品库与本地加密凭据。
- 本地化配置位于 `src-tauri/tauri.conf.json`、`src-tauri/Info.plist` 与 `src-tauri/locales/*.lproj/InfoPlist.strings`。

---

## 3. 已拍板的架构取舍（请勿重复引入已否决方案）

- **单一本地数据源**：采用本机 `rusqlite`（bundled SQLite，WAL + FTS5）+ 作品目录，**不做远端 CRUD 双模数据源**，**不做用户账号与注册体系**。
- **备份与跨设备迁移**：
  - 单书导出：合并 Markdown / TXT（支持仅导出已定稿）。
  - 便携归档：`.ainovel` ZIP（含 `manifest.json` + SHA-256 校验和 + `book.json` + `cover/`），恢复时必须校验完整性并**始终另存为新副本**。
  - 可选云备份：**WebDAV 文件级备份**（仅 `PUT / GET / PROPFIND` 传输归档包，凭据存应用数据目录 `0600` 本地 ChaCha20-Poly1305 加密保险箱，不触发 macOS 钥匙串弹窗）。
- **隐私安全门**：仅保留可选的本地**应用锁（App Lock）**，Rust 侧使用 `argon2`（Argon2id 加盐哈希），明文密码绝不落盘。
- **界面语言与作品写作语言严格解耦**：
  - 界面语言（`zh-CN` / `en-US` / `ja-JP`）属本机偏好；Rust 后端**只返回 `{ code, params }` 稳定错误码**（`src-tauri/src/error.rs`），不在后端硬编码长段中文错误文案。
  - 作品写作语言（`zh` / `en`）随作品走，LLM 提示词模板按作品写作语言独立路由，不受界面语言切换影响。

---

## 4. 核心领域不变量

修改业务代码时必须保持以下不变量：

1. **作者主导，不静默覆盖**：AI 产出以差异对比、待确认建议或恢复候选呈现，由作者采纳；区分作者事实与派生投影，派生失败不得破坏作者事实。
2. **视角信息差与防剧透（`StorySecret`）**：
   - `revealChapter`（计划揭晓章）或 `readerRevealedChapter`（读者可见章）已到，**绝不自动赋予**未在 `knownBy` 名单内的角色知情权。
   - 远期暗线（`later`）无前置事件时隐藏，有前置事件时剥离 `title` 与 `authorIntent` 仅保留表面线索。
   - 知识库分道检索（创作资料道 ≤ 16 段、定稿章节道 ≤ 5 段）硬排除 `reference` 书架及 `≥ 当前写作章` 定稿。
3. **段落级补丁修稿（`P1..Pn`）**：
   - 未命中段落必须**字节级保留**（含全角空格缩进 `\u{3000}`）。
   - **禁止跳过**作者意见或重开意见（`PATCH_AUTHOR_NOTE_SKIPPED`），禁止同一意见同时出现在有效编辑与 `skipped`（`PATCH_CONTRADICTORY_SKIP`）。
   - 审后正文发生漂移（`B !== A`）时，仅保留仍可唯一定位或无引文的存活意见。
4. **写前细纲与必现核对**：写前细纲（Beat Sheet）在审稿时明确标注为非事实规划参考；独立行 `【第N章必现】` 标记需在审稿时核对正文证据。
5. **角色死亡保护与文风防泄漏**：死亡状态采用保守判定（排除「没死/并未死亡/传闻」等否定语境），不覆盖已死角色；参考书五分位采样与零模型专名防泄漏检测不得将参考书专名带入目标作品。
6. **纯文本 Skill 安全红线**：`src-tauri/src/skills/mod.rs` 静态扫描拦截可执行脚本、`hooks:`、`tools:`、`mcp_server`、`eval(`、`child_process` 等危险声明。

---

## 5. UI 与交互硬约束

- **禁止使用系统原生 `<select>` 与 `window.confirm/alert/prompt`**：全站下拉框统一使用 `src/components/CustomSelect.tsx`（及多选题材 `src/components/GenreSelect.tsx`），危险操作确认统一使用 `src/components/ConfirmDialog.tsx`（避免 Tauri macOS WKWebView 静默返回 `false`）。
- **视觉体系**：延续独立的宣纸浅色 / 松墨深色主题与靛青主色（`src/styles/theme.css`）；锁屏页与界面提示保持克制精简；消息通知采用 macOS 风格右上角毛玻璃堆叠通知（`src/components/ToastHost.tsx`）。
- **运行态提示**：桌面端（`isTauriRuntime()`）**不显示「Tauri 本地」角标**（`TopBar.tsx` / `LockView.tsx` 仅在纯浏览器预览模式保留 Mock 提示）。

---

## 6. 当前进度与关键路径

截至 `2026-12-29`，前端完整工作流、**M0–M5 全部 Rust 后端里程碑**、桌面端全量联调以及 macOS Release 打包安装均已完成：

- **设计文档**：`docs/ARCHITECTURE.md`、`docs/BACKEND_SCHEDULE.md`
- **前端核心**：
  - `src/store/useAppStore.ts`（桌面端接入真实 Rust 后端，纯浏览器预览自动回退 Mock）
  - `src/services/client.ts`、`src/services/desktopWorkflows.ts`（Tauri IPC / Channel 封装）
  - `src/i18n/index.ts`（`zh-CN` / `en-US` / `ja-JP` 字典）
- **Rust 后端**（`src-tauri/src/`）：
  - `error.rs`、`workspace/`、`security/`（M0）
  - `storage/`（M1：13 表迁移、会话租约锁、封面原子存储、蓝图 CAS）
  - `llm/`、`workflow/`（M2：多协议适配、局域网直连+代理、可取消流式 `RunManager`）
  - `domain/`、`retrieval/`（M3 & M4：视角隔离、双语上下文与提示词、分道检索、段落补丁、文风采样）
  - `backup/`、`skills/`（M5：MD/TXT、`.ainovel` ZIP、WebDAV、Skill 静态扫描）
- **本机安装位置**：`/Applications/Inkwell Studio.app`

### 常用验证命令

```bash
# 一键全量工程守卫（UI 守卫 + 许可检查 + i18n + 前端单测 + 构建 + Rust 单测）
npm run check

# 前端纯函数单元测试 / 类型检查与构建
npm test
npm run build

# i18n 键完整性校验
node scripts/check-i18n.mjs

# Rust 后端单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 重新生成专属应用图标（修改 scripts/generate-icon.swift 后）
swift scripts/generate-icon.swift /tmp/inkwell-icon.png && npx tauri icon /tmp/inkwell-icon.png

# 桌面开发联调 / 生产打包
npm run tauri dev
npm run tauri build
```
