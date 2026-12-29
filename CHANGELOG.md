# Changelog

本项目的所有重要变更均记录在此文件中。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本规范。

## [Unreleased]

### Changed
- 开源协议正式采用 **GNU General Public License v3.0 (GPL-3.0)**，补充完整 [LICENSE](LICENSE)、[README.md](README.md) 与 [CHANGELOG.md](CHANGELOG.md)。
- 优化 GitHub Actions Windows 打包工作流（`.github/workflows/build-windows-msi.yml`），支持手动触发时通过 `release_tag` 参数一键发布 GitHub Release。

## [0.1.0] - 2026-12-29

首个公开桌面发布版本（macOS `.app` & Windows 简体中文 `.msi` / `.exe`）。

### Added
- **本地优先 Rust 后端（M0–M5 全里程碑）**
  - 单一本地数据源：`rusqlite`（bundled SQLite WAL + FTS5）13 表持久化、多窗口会话租约锁、封面原子存储与蓝图 CAS 并发保护。
  - 本地隐私安全门：可选应用锁（Argon2id 加盐哈希）与应用数据目录 `0600` 本地 ChaCha20-Poly1305 加密凭据保险箱。
  - 多协议流式 LLM 引擎：支持 OpenAI Compatible / Responses、Anthropic、Gemini、Ollama；内置 DeepSeek、小米 MiMo、SiliconFlow、智谱 BigModel、OpenAI、xAI、Google Gemini、OpenCode Go、Ollama、LM Studio 预设；支持本地/局域网直连自动绕过代理、可取消流式任务管理与中断恢复候选。
  - 备份与文档导入：合并导出 Markdown / TXT（支持仅导出已定稿）、SHA-256 校验 `.ainovel` ZIP 便携归档（恢复始终另存新副本）、纯 Rust `.epub` / `.txt` / `.md` 解析器、可选 WebDAV 文件级备份。
  - 纯文本写作规则（Skills）安全扫描：静态拦截脚本、`hooks:`、`tools:`、`mcp_server`、`eval(`、`child_process` 等风险声明。
- **核心长篇创作工作流与不变量保护**
  - `StorySecret` 视角信息差守卫：计划揭晓章 / 读者可见章已到绝不自动授予未在 `knownBy` 名单内角色知情权；远期暗线起草时自动剥离 `title` 与 `authorIntent`。
  - 段落级补丁修稿（`[P1]..[Pn]`）：未命中段落字节级保留、禁止跳过作者意见或重开意见、审后正文漂移筛选、宽松引文唯一定位、上一章错引自动折叠与全跳过原因说明卡片。
  - 写前细纲非事实标注与 `【第N章必现】` 审稿证据核对；保守角色死亡保护、全书人设归一化与改名保留别名。
  - 参考书五分位抽样、文风脱敏提取与零模型专名防泄漏检测。
- **全模块提示词模板管理与作品强绑定**
  - 覆盖 8 大 AI 模块的「不可变系统边界 + 强制作品上下文注入 + 可编辑补充指导」三段式契约；支持作品级 > 全局级 > 内置默认三层优先级与中英写作语言隔离。
  - Rust 起草上下文组装器完整注入作品档案、故事架构、角色生死与时间线、视角秘密边界、活跃伏笔、前章衔接、写前细纲、已有草稿末尾、分道知识库与完整写作规则正文。
- **独立上下文右侧 AI 助手与交互体验**
  - 右上角常驻折叠式 AI 助手对话栏（`⌘⇧L`），支持流式 `<think>` 折叠、Markdown 渲染、工作台安全动作执行（含 `add_knowledge`）与一键撤销。
  - 单栏「AI 微调 / 补全」、章节蓝图「AI 检查」、知识库「AI 问答 / AI 整理」均复用右侧对话栏并具备物理隔离的独立上下文，不污染主 AI 助手记录。
  - 知识库重构为左右双栏工作台，支持原地编辑、`⌘S` 自动重建分块、Rust 真实分道检索与三书架隔离。
  - 书房作品卡片支持单击快速进入写作、悬停预览统计；题材支持多选标签与自定义入口；消息通知采用 macOS 风格右上角毛玻璃堆叠样式；全站采用自研下拉框与确认弹窗（零原生 `<select>` / `window.confirm`）。
  - 上下文窗口统一优先级解析、静默探测与超窗报错自学习。
  - 编辑器支持 `⌘F` 非重叠查找替换、`⌘S` 保存、`Esc → Tab` 焦点逃逸、智能中文缩进整理、段中续写止点锚与 3 秒防抖未保存镜像（`unsaved.json`）。
- **工程化质量门禁与定制图标**
  - 零外部测试框架依赖的前端单元测试（`npm test`）与全量一键检查（`npm run check`：UI 守卫、许可检查、i18n 错误码覆盖、前端单测、构建、Rust 29 项单元测试）。
  - 定制「砚台 · Inkwell Studio」多平台应用图标资产，以及 Windows 简体中文 WiX `.msi` / NSIS `.exe` GitHub Actions 自动构建工作流。
