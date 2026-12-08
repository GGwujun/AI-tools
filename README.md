# jiu9-toolbox

> **无水印助手（DJ）** — 短视频创作者的无水印素材库 & 随身效率工坊

支持粘贴 **抖音 / 小红书 / 快手 / B 站 / 微博**（及海外节点兼容 TikTok）分享链接，秒级提取无水印原片、高清图集、原声 BGM 与分镜拆解图；内置音视频/图片处理工坊、创作者工具、今日数据与生活实用工具，原生支持微信日间/夜间双色系。

- **正式产品与 UI 设计规范（v2.0）**：[docs/PRODUCT_UI_SPEC_v2.md](./docs/PRODUCT_UI_SPEC_v2.md)
- **8 大模块高保真交互 UI 稿**：[docs/ui-mockups/index.html](./docs/ui-mockups/index.html)
- **Agent 开发指南**：[AGENTS.md](./AGENTS.md)
- **服务器部署文档**：[deploy/README.md](./deploy/README.md)

---

## 架构总览

```text
┌────────────────────────────────────────────────────────┐
│  apps/dj-wx-mini  微信小程序原生前端（日间/夜间双色系）   │
│  apps/h5          静态宣传与引流落地页                   │
└──────────────┬─────────────────────────┬───────────────┘
               │ 动态配置 / 登录          │ 解析 / 媒体处理 / 今日数据 / 安全
               ▼                         ▼
┌──────────────────────┐   ┌─────────────────────────────┐
│  apps/config-backend │   │  apps/crawler-api           │
│  Django 3.2 · :8081  │   │  FastAPI · FFmpeg · :8091   │
│  /ymq/ · /admin/     │   │  国内直连 / 海外节点分流转发 │
└──────────────────────┘   └──────────────┬──────────────┘
                                          │ TikTok 等海外域名流式转发
                                          ▼
                           ┌─────────────────────────────┐
                           │  海外中转节点 (HTTPS+Token)  │
                           └─────────────────────────────┘
```

---

## 子项目说明

| 目录 | 技术栈 | 职责 |
|---|---|---|
| `apps/dj-wx-mini` | 微信小程序原生（WXML / JS / WXSS） | 主前端：无水印单条/批量解析、素材库管理、4 大分类工具箱、今日数据与个人中心 |
| `apps/crawler-api` | Python 3.11 · FastAPI · httpx · FFmpeg | 核心业务后端：多平台解析、音视频/图片处理、今日数据聚合、微信内容安全、匿名埋点、健康探针与海外分流 |
| `apps/config-backend` | Python 3.11 · Django 3.2 · DRF | 轻量配置后台：动态配置下发、微信登录、下载代理与管理后台 |
| `apps/h5` | HTML / CSS | 品牌宣传与小程序引流落地页 |

---

## 快速开始（开发环境）

前置条件：Python 3.11+、FFmpeg、Node.js（运行校验脚本）、微信开发者工具。

```powershell
# 一键启动双后端（config-backend :8000 + crawler-api :8091）
.\dev-all.ps1
```

小程序端用微信开发者工具打开 `apps/dj-wx-mini/`，API 环境在 `config/api.js` 中切换 `online` / `local`。

### 质量校验脚本

```powershell
node scripts/check_pages_load.js
node scripts/check_page_lifecycle.js
python scripts/audit_tools.py
```

---

## 许可

- `config-backend` / `dj-wx-mini` / `h5` — 私有项目
- `crawler-api` — 基于 [Evil0ctal/Douyin_TikTok_Download_API](https://github.com/Evil0ctal/Douyin_TikTok_Download_API)（Apache 2.0）
