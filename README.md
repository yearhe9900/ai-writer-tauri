# 砚台 · Inkwell Studio

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-2024-DEA584?logo=rust)](https://www.rust-lang.org/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react)](https://react.dev/)

**砚台（Inkwell Studio）** 是一款基于 **Tauri 2 + Rust + React 19 + TypeScript** 独立设计实现的**本地优先 AI 长篇小说写作桌面应用**。

应用遵循「**作者主导，不静默覆盖**」原则：所有作品与资料均保存在本机 SQLite 数据库中，无需注册账号即可离线创作；AI 辅助严格受作品设定、视角信息差、防剧透边界与段落级差异确认约束。

---

## 核心特性

### 1. 全链路长篇创作工作台
- **书房与装帧**：卡片单击快速进入写作、悬停预览统计；支持自定义装帧封面，支持导入 `.txt` / `.md` / `.epub` 作品与参考书拆解。
- **作品设定与视角隔离**：支持多选题材标签与自定义题材、界面语言与作品写作语言解耦（`zh` / `en`）；内置 **StorySecret 视角信息差守卫**（计划揭晓章 / 读者可见章已到，绝不自动赋予未在 `knownBy` 名单内角色知情权）。
- **故事架构、角色时间线与伏笔线索**：区分作者事实与派生建议；支持角色保守死亡保护、全书人设归一化与改名保留别名；远期暗线起草时自动剥离 `title` 与 `authorIntent`，仅保留已发生表面线索。
- **章节蓝图与只读剧情树**：支持零定稿 AI 一致性与视角越界（`epistemic_leak`）检查、多章区间联动微调、锁定章保护与只读剧情总览。
- **正文写作与审修闭环**：
  - 编辑器内置 `⌘F` 非重叠查找替换、`⌘S` 显式保存、`Esc → Tab` 焦点逃逸、智能中文缩进整理（自动跳过分隔线与标题）、段中续写止点锚、3 秒防抖本地未保存镜像（`unsaved.json` 三态恢复与损坏隔离）；
  - 写前细纲（Beat Sheet）在审稿时明确标注为非事实规划参考，自动核对独立行 `【第N章必现】` 正文证据；
  - 段落级补丁修稿（`[P1]..[Pn]`）字节级保留未命中段落，禁止跳过作者意见与重开意见，支持审后正文漂移筛选与错引上一章自动折叠。

### 2. 双栏知识库与全链路 AI 检索
- **三书架严格隔离**：
  - **创作资料道**（≤ 16 段）：自动接入起草、审稿、修稿、选区、蓝图检查与 AI 助手，写章时单独成段置于前文之前；
  - **定稿章节道**（≤ 5 段）：仅召回 `< 当前写作章` 的定稿片段，硬排除未来章节；
  - **拆书参考档案**：常驻硬隔离，绝不混入正文检索；支持五分位抽样、文风脱敏提取与零模型专名防泄漏检测。
- **高效双栏工作台**：左栏管理三书架目录、即时过滤与分道检索；右栏支持原地大编辑器编辑、`⌘S` 自动重建分块、独立上下文 AI 问答与单篇资料 AI 整理。

### 3. 全模块提示词模板管理与作品强绑定
- 覆盖全部 **8 个 AI 功能模块**（正文起草、AI 审稿、段落补丁修稿、审后自动复查、蓝图检查、选区写作、文风提取、AI 写作助手）。
- **三段式契约**：每个模块均锁定「强制绑定的当前作品信息」与「不可变硬性边界」，避免脱稿自由发挥或破坏 JSON / 防剧透规则；支持 **当前作品覆盖 > 全局覆盖 > 内置默认** 三层优先级及中英写作语言隔离。
- **写作规则（Skills）安全扫描**：仅允许纯文本提示词规则，Rust 侧静态扫描自动拦截可执行脚本、`hooks:`、`tools:`、`mcp_server`、`eval(`、`child_process` 等危险声明。

### 4. 独立上下文右侧 AI 助手
- 右上角常驻折叠式 AI 助手对话栏（`⌘⇧L`），支持流式 `<think>` 思考折叠、Markdown 渲染、工作台安全动作执行（创建作品、更新设定/架构/角色/线索/蓝图/知识库、触发起草与审稿）与一键撤销。
- **上下文物理隔离**：单栏「AI 微调 / 补全」、章节蓝图「AI 检查」、知识库「AI 问答 / AI 整理」均复用右侧流式对话栏，但各自拥有独立会话线程，**绝不污染主 AI 助手上下文**。

### 5. 多协议模型、本地安全与便携备份
- **多协议适配**：内置 DeepSeek、小米 MiMo、SiliconFlow、智谱 BigModel、OpenAI、xAI、Google Gemini、OpenCode Go、Ollama、LM Studio 及自定义服务；支持局域网/本地直连自动绕过代理、静默探测上下文窗口与超窗报错自学习。
- **本地安全**：可选本地应用锁（Argon2id 加盐哈希，明文绝不落盘）；API Key 与 WebDAV 密码存放在应用数据目录 `0600` 本地 ChaCha20-Poly1305 加密保险箱中，无钥匙串反复弹窗。
- **备份与迁移**：单书导出合并 Markdown / TXT（支持仅导出已定稿）；`.ainovel` ZIP 便携归档（含 `manifest.json` + SHA-256 校验和，恢复始终另存新副本）；可选 WebDAV 文件级备份。

---

## 下载安装

前往 [GitHub Releases](https://github.com/yearhe9900/ai-writer-tauri/releases) 下载对应平台安装包：

- **Windows (x64)**：`Inkwell.Studio_*_x64_zh-CN.msi`（推荐，简体中文 WiX 安装向导）或 `Inkwell.Studio_*_x64-setup.exe`（NSIS）
- **macOS (Apple Silicon / Intel)**：可在本地运行 `npm run tauri build` 生成 `Inkwell Studio.app` / `.dmg`

---

## 本地开发与构建

### 环境要求
- Node.js `>= 22.15`（推荐 Node 24 LTS）
- Rust `stable` 工具链（含 `cargo`）
- Tauri 2 对应系统依赖（macOS Xcode Command Line Tools / Windows WebView2 & MSVC Build Tools）

### 常用命令

```bash
# 安装前端依赖
npm ci

# 启动桌面开发环境
npm run tauri dev

# 一键运行全量工程守卫（UI 约束 + 依赖许可检查 + i18n + 前端单测 + 构建 + Rust 单测）
npm run check

# 仅运行前端单元测试 / Rust 单元测试
npm test
cargo test --manifest-path src-tauri/Cargo.toml

# 打包当前平台桌面发布包
npm run tauri build

# Windows 下单独打包 .msi
npm run tauri build -- --bundles msi
```

---

## 目录结构

```text
├── src/                      # React 19 + TypeScript 前端
│   ├── components/           # 通用组件、AI 助手对话栏、提示词模板管理、通知与弹窗
│   ├── views/                # 书房、设定、架构、角色、伏笔、蓝图、剧情树、写作、知识库
│   ├── store/                # Zustand 状态管理与桌面 IPC / 浏览器 Mock 桥接
│   ├── services/             # Tauri IPC 客户端、工作流解析、助手动作引擎
│   ├── utils/                # 提示词模板目录、视角秘密隔离、补丁与编辑辅助、文风采样
│   └── i18n/                 # zh-CN / en-US / ja-JP 多语言与错误码映射
├── src-tauri/                # Tauri 2 + Rust 本地后端
│   ├── src/storage/          # SQLite WAL+FTS5 13 表存储、租约锁、封面与未保存镜像
│   ├── src/llm/              # 多协议 LLM 流式适配、代理路由、窗口探测
│   ├── src/domain/           # 上下文组装、双语提示词、视角守卫、段落补丁、文风采样
│   ├── src/retrieval/        # 段落分块、CJK bigram 与三书架分道检索
│   ├── src/backup/           # MD/TXT 导出、.ainovel ZIP 校验归档、EPUB 解析、WebDAV
│   ├── src/security/         # Argon2id 应用锁、ChaCha20-Poly1305 本地加密保险箱
│   └── src/skills/           # 纯文本 Skill 静态安全扫描
├── scripts/                  # 全量守卫、前端单测加载器、i18n 校验、图标生成脚本
└── docs/                     # 架构设计、后端里程碑与迭代排期文档
```

更多设计文档见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、[docs/BACKEND_SCHEDULE.md](docs/BACKEND_SCHEDULE.md) 与更新日志 [CHANGELOG.md](CHANGELOG.md)。

---

## 致谢

本项目在产品交互与长篇写作防剧透工作流思路上受到 [Pagekin](https://github.com/EthanYoQ/Pagekin) 等开源长篇写作工具的启发，基于 Tauri 2 + Rust 技术栈独立设计与实现。

## 开源协议

本项目基于 **GNU General Public License v3.0 (GPL-3.0)** 协议开源，完整条款请查看 [LICENSE](LICENSE)。
