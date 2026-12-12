# AGENTS.md — jiu9-toolbox 开发与协作指南

本文件为所有 AI Agent（Antigravity / Claude Code / Codex 等）提供项目级上下文、架构约定与开发红线。**任何功能迭代与 UI 改动，必须以 [docs/VERSIONS.md](./docs/VERSIONS.md)、[docs/PRODUCT_UI_SPEC_v2.md](./docs/PRODUCT_UI_SPEC_v2.md) 与 [docs/ui-mockups/](./docs/ui-mockups/index.html) 为唯一基准。**

---

## 1. 项目定位与目录结构

**jiu9-toolbox（无水印助手 / DJ）** 定位为「短视频创作者的无水印素材库 & 随身效率工坊」。

```text
jiu9-toolbox/
├── docs/
│   ├── VERSIONS.md              # 版本迭代台账（当前最新基线、变更记录与 UI 稿索引，SSOT）
│   ├── PRODUCT_UI_SPEC_v2.md    # 正式产品架构、功能规划与 UI 设计规范（SSOT）
│   └── ui-mockups/              # 全量高保真双色交互 UI 稿（HTML）
├── apps/
│   ├── dj-wx-mini/              # 微信小程序原生前端（WXML / JS / WXSS）
│   ├── crawler-api/             # FastAPI 核心后端（:8091）：多平台解析、FFmpeg/图片工具、今日数据、微信安全
│   ├── config-backend/          # Django 3.2 后台（:8081）：配置下发 /ymq/、微信登录、下载代理
│   └── h5/                      # 静态 H5 宣传与引流落地页
├── deploy/                      # Docker Compose、部署与健康探针脚本（详见 deploy/README.md）
└── scripts/                     # 小程序页面加载、生命周期与工具审计校验脚本
```

---

## 2. 核心技术约束与红线（必读）

0. **版本迭代机制与基线约束（强约束）**：
   - **严禁脱离上版另起炉灶**：每一个新版本的功能规划、交互流程与高保真 UI 稿，**必须严格基于上一个已提审/已上线版本（见 [docs/VERSIONS.md](./docs/VERSIONS.md) 最新基线）的现有功能与 UI 体系做增量演进**，不得无故推倒重来或破坏既有高频路径。
   - **设计先行、PRD→原型→确认→编码（硬闸门）**：每一个新版本必须严格按以下 4 步推进，**未经用户明确确认 PRD 与高保真原型，严禁提前编写任何前后端业务代码**：
     1. **产品 PRD**：核对 `docs/VERSIONS.md`、`docs/PRODUCT_UI_SPEC_v2.md` 与上版 `docs/ui-mockups/`，输出「继承项 / 优化项 / 新增项」、用户场景、交互流程、异常边界与埋点指标；
     2. **高保真交互原型 & UI 稿**：严格基于已定稿 PRD 输出双色系 HTML 交互原型；
     3. **用户确认**：等待用户评审通过 PRD 与原型；
     4. **编码实现与校验**：按确认稿落地并完成全套校验。
   - **深度优先、宁深勿浅**：工具总数已达 50+，后续迭代原则上不再堆砌浅层单步小工具，而是重点深挖核心场景的参数可控性、实时预览与多步闭环，把高频工具做成不可替代的专业级工作台。
   - **版本号三端对齐与向后兼容**：版本号统一以**微信小程序实际提审/发布版本号**为准（当前最新基线：`v1.4.0`），发版时必须同步更新 `apps/dj-wx-mini/pages/about/about.wxml`、`docs/VERSIONS.md` 与 Git Tag；后端接口变更必须向下兼容当前线上旧版小程序。
1. **微信小程序个人主体合规红线**：
   - 禁止上架「深度合成 / AI 生成」类目功能。后端 `AI_PROXY_ENABLED=0`、`ASR_ENABLED=0`，前端 AI 入口保持注释隐藏（源码保留，待企业主体后恢复）。
   - 新增创作者工具优先使用纯本地规则、Canvas 或后端 FFmpeg 处理（如违禁词检测、封面安全区、分镜拆解图）。
2. **双色系视觉规范（Design System v2）**：
   - 小程序原生开启 `"darkmode": true` + `theme.json` + `app.wxss` 的 `@media (prefers-color-scheme: dark)`，**完全自动跟随微信深色模式**，不要在页面内堆砌手动切换开关。
   - **严禁卡片套卡片**；严禁硬编码浅色/深色背景导致夜间反白，必须使用 `app.wxss` 定义的 `--mp-*` CSS 变量。
   - 严禁在 UI 文案与按钮中堆砌系统 Emoji（`⏰🌍💰💾` 等），统一使用线性图标与语义标签；数值/行情/倒数统一使用 `font-variant-numeric: tabular-nums`。
3. **平台支持口径与海外分流**：
   - 前端显式主推 **5 大高稳定平台**：抖音、小红书、快手、B 站、微博；TikTok / 未来 YouTube 走后台隐式兼容，不放首屏显眼 Logo；不承诺微信视频号与微视。
   - 海外平台解析与媒体下载通过 `crawler-api` 环境变量 `OVERSEAS_BASE_URL` + `OVERSEAS_TOKEN` 路由至海外中转节点（`204.152.221.172`）并流式透传（`StreamingResponse`），国内平台保持阿里云直连。
4. **严禁提交真实 Cookie / 密钥**：
   - `apps/crawler-api/crawlers/*/web/config.yaml` 等 Cookie 文件在生产环境通过 Docker 只读 volume 挂载，切勿将真实个人 Cookie 或 `ZHIPU_API_KEY` / `WX_APPSECRET` 提交进仓库。

---

## 3. 常用开发与验证命令

- **启动本地双后端（Windows PowerShell）**：`.\dev-all.ps1`
- **小程序静态与生命周期校验**：
  - `node scripts/check_pages_load.js`
  - `node scripts/check_page_lifecycle.js`
  - `python scripts/audit_tools.py`
- **后端语法检查**：`python -m compileall apps/crawler-api/app`

修改小程序页面或工具路由后，务必运行上述 `scripts/` 校验脚本确保零报错。
