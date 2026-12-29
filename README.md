# ai-writer-tauri

使用 **Tauri 2 + React + TypeScript** 独立设计实现的本地优先 AI 长篇写作桌面应用。

> **定位说明**：本项目受 [书童 Pagekin](https://github.com/EthanYoQ/Pagekin) 等工具的产品思路启发，**非代码复刻或移植**，而是基于 Tauri 2 / Rust 生态从零进行架构设计与独立实现，严格规避 GPL-3.0 传染性协议。详细规范与排期见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 和 [docs/BACKEND_SCHEDULE.md](docs/BACKEND_SCHEDULE.md)。

## 状态

- 当前进度：**脚手架初始化完成，架构规范已建立**（2026-12-28）
- GitHub 私有仓库：`https://github.com/yearhe9900/ai-writer-tauri`

## 技术栈

- **桌面壳 / 后端**：Tauri 2（Rust）
- **前端**：React 19 + TypeScript + Vite
- **包管理**：npm

## 启动方式

```bash
# 安装前端依赖
npm install

# 启动桌面开发环境
npm run tauri dev

# 构建生产包
npm run tauri build
```

## 洁净室与协议原则

- **可学习思路，不直接复用源码**：可阅读 `opensource/EthanYoQ-Pagekin`（GPL-3.0）源码与设计文档以理解实现思路与边界处理，但严禁复制、粘贴、翻译或直接移植其源码、提示词模板、数据库 Schema、视觉资产、CSS Token 与品牌元素。
- **独立实现**：所有 Rust 后端、前端组件、数据结构、提示词工程与 UI 设计均在本仓库内独立完成。
- **依赖许可审查**：仅引入 MIT / Apache-2.0 / BSD / ISC / MPL-2.0（谨慎使用）等宽松协议的 crate 与 npm 包，避免 GPL / AGPL 依赖进入发布产物。
