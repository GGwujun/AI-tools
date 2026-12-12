# jiu9-toolbox（无水印助手）v2.0 正式产品与 UI 设计规范

> **版本**：v2.0（首个正式基准版）  
> **生效日期**：2026-12-08  
> **定位**：**短视频创作者的无水印素材库 & 随身效率工坊**（微信小程序 + H5 落地页 + 双 Python 后端）  
> **说明**：本文档与同目录 [ui-mockups/index.html](./ui-mockups/index.html) 下的 8 套高保真双色交互稿共同作为本项目后续开发、改造与迭代的**唯一基准（Single Source of Truth）**。

---

## 一、产品战略与核心定位

1. **核心心智收束**
   - **主定位**：创作者的无水印素材提取、爆款拆解与音视频/图片随身工坊（占首屏与核心导航 80% 权重）。
   - **日常加分项**：将 6 个「今日数据」聚合为**我的每日早报**与订阅提醒钩子，把低频单点工具转化为高频日活入口。
2. **平台支持策略（真实技术能力对齐）**
   - **前端显式主推 5 大高稳定平台**：抖音、小红书、快手、B 站、微博（视频 + 图集）。
   - **海外平台隐式兼容（不放首屏主推位，规避个人主体审核风险）**：TikTok、未来通过 `yt-dlp` 扩展 YouTube。
   - **清理不一致项**：移除前端 `parse-link.js` 中后端未实现的 `weishi`；微信视频号不作前端主推承诺。
3. **合规红线（个人主体微信小程序）**
   - AI 深度合成类目功能（ASR/OCR/AI 文案/去水印等）保持入口隐藏与后端开关关闭（`AI_PROXY_ENABLED=0`、`ASR_ENABLED=0`），源码保留，待升级企业主体后一键恢复。
   - 新增创作者工具优先采用**纯本地规则 / FFmpeg / Canvas** 方案（违禁词检测、封面安全区预览、分镜拆解图），零审核风险。
4. **阶梯免费 + 激励视频变现策略**
   - 每日赠送 **3 次**免广告极速保存（按自然日重置，零阻力留存新用户）。
   - 超出后看 1 次激励视频解锁 **5 次**保存额度（或解锁整批批量解析 / 高清 FFmpeg 转码）。
   - 邀请 1 位好友成功解析，双方获赠免广告极速额度。

---

## 二、后端与海外节点分流架构（`204.152.221.172`）

由于国内服务器（阿里云）及国内微信端无法直连 TikTok / YouTube 及海外 CDN，采用**国内外智能域名分流 + 海外轻量中转服务（HTTPS + Token）**方案：

```text
国内平台（抖音 / 小红书 / 快手 / B站 / 微博）
  微信小程序 ──▶ 阿里云 (crawler-api :8091) ──▶ 直连国内平台解析与代理下载

海外平台（TikTok / 未来 YouTube）
  微信小程序 ──▶ 阿里云 (crawler-api :8091) ──▶ 海外节点 204.152.221.172（HTTPS + X-Internal-Token）
                                                   ├── 解析元数据（TikTok / yt-dlp）
                                                   └── 拉取海外 CDN 媒体流 ──▶ 流式透传（StreamingResponse）回阿里云 ──▶ 小程序
```

- **配置项**（阿里云 `crawler-api` 环境变量）：`OVERSEAS_BASE_URL`、`OVERSEAS_TOKEN`。
- **安全加固**：海外节点防火墙仅放行阿里云服务器公网 IP，且校验 `X-Internal-Token`，不暴露裸 HTTP/SOCKS 代理端口。
- **运维补齐**：`deploy/docker-compose.yml` 补全小红书、快手、B 站、微博的 `config.yaml` 只读挂载，支持 Cookie 过期热重启。

---

## 三、全局视觉规范（Design System v2 · 日间/夜间双色系）

微信小程序原生开启 `"darkmode": true` + `theme.json` + `app.wxss` `@media (prefers-color-scheme: dark)`，**完全自动跟随微信深色模式切换**（不在「我的」页面内堆砌手动开关）。

| 语义 Token | 日间 Light | 夜间 Dark | 用途与原则 |
|---|---|---|---|
| `--mp-bg` | `#F4F6FA` | `#0B0F19` | 画布背景（深蓝炭黑替代纯黑，减轻眩光） |
| `--mp-card` | `#FFFFFF` | `#151B2B` | 卡片表面（**严禁卡片套卡片**，统一 `20px` 圆角 + `1px` 细描边） |
| `--mp-well` | `#F8FAFC` | `#0E1422` | 内凹输入槽 / 次级区块，聚焦时切品牌蓝描边 |
| `--mp-text` | `#0F172A` | `#F1F5F9` | 主标题与正文（夜间用柔白防刺眼） |
| `--mp-text-2` | `#475569` | `#94A3B8` | 次要文案与辅助说明 |
| `--mp-text-3` | `#94A3B8` | `#64748B` | 弱提示与时间戳 |
| `--mp-brand` | `#165DFF` | `#4C8DFF` | 品牌钴蓝主色（夜间提亮保证对比度） |
| 图标底盘 | 50 色阶浅粉彩实底 | 16% 半透明彩底 + 400 亮图标 | 避免夜间高饱和色块刺眼 |

**排版与交互通用铁律**：
- 全面去除界面中的系统 Emoji（`⏰🌍💰💾` 等），统一使用线性矢量图标与语义色标签。
- 金融/倒数/行情/体积数字统一启用 `font-variant-numeric: tabular-nums` 等宽对齐。
- 高频主操作按钮（保存、开始处理、提交）统一采用**底部常驻吸底栏（`.mp-dock`）**。
- 所有列表/行情页加载态采用骨架屏，区分「无数据空态」与「搜索无匹配空态」。

---

## 四、8 大页面模块高保真设计基准

全部 8 套可交互双色 HTML 高保真稿归档于 [docs/ui-mockups/](./ui-mockups/index.html)：

| 模块 | 覆盖页面 | 高保真稿 | 核心重构要点 |
|---|---|---|---|
| **模块 1** | 首页 `pages/home/home` | [module-01-home-ui.html](./ui-mockups/module-01-home-ui.html) | 消除卡片套卡片；右上角显式「批量」入口；输入槽补齐「一键粘贴」与实时平台/多链识别；剪贴板改顶部非侵入浮条；5 大平台折为底栏徽标 + 半屏详情；常用工具补齐 4×2 满格；新老用户动态切换「3 步引导 / 最近解析」；删除底部重复入口 |
| **模块 2** | 解析结果 `video` / 失败 `parse-fail` / 批量 `batch` | [module-02-parse-ui.html](./ui-mockups/module-02-parse-ui.html) | 底部吸底常驻保存栏 + 实时下载进度；新增**原声 BGM 提取**与**一键分镜拆解图**；图集增加缩略图选片条 + 多选保存；合并统一失败态（原地改链重试）；批量页增加去重计数、总进度条、单条快存与一键全部保存 |
| **模块 3** | 素材库 `pages/kj/kj` | [module-03-library-ui.html](./ui-mockups/module-03-library-ui.html) | 修复 3 源合并重复 Bug；星标收藏 + `···` 底部操作菜单（重解/复制/分享/删除）真正可点；右上角「管理」多选批量删除；直链过期提示；区分双空状态 |
| **模块 4** | 工具箱 `pages/tools/tools` | [module-04-tools-ui.html](./ui-mockups/module-04-tools-ui.html) | 消除单卡孤岛，重组为 **4 大均衡分类**（音视频 / 图片 / 今日数据 / 生活趣味）+ 吸顶胶囊；新增**实时搜索 + 最近使用**；左图右文高密度双列卡；今日数据微角标 |
| **模块 5** | 媒体工坊 `video-tool` / `image-tool` / `merge-tool` | [module-05-media-tools-ui.html](./ui-mockups/module-05-media-tools-ui.html) | 视频工具支持**选本地相册视频（≤50MB）+ 从素材库选 + 一键粘贴**、吸底主按钮与前后体积对比；图片工具加左右对比与实体色块圆点；双视频合成用可视化 A/B 布局线框图 + 互换主副 |
| **模块 6** | 今日数据 6 页（油价/金价/朝霞/壁纸/汇率/历史） | [module-06-daily-ui.html](./ui-mockups/module-06-daily-ui.html) | 去 Emoji + 等宽数字 + 骨架屏；油价增 50L 加满估算；金价增快捷克重与红涨绿跌；朝霞火烧云渐变主卡；壁纸无边框沉浸画廊 + 锁屏预览 |
| **模块 7** | 趣味与效率 16 页 | [module-07-fun-ui.html](./ui-mockups/module-07-fun-ui.html) | 统一为 3 大交互范式（实时计算生成类 / 全屏沉浸类 / 卡片记录互动类）；房贷实时测算 + 本息占比条；提词器纯黑沉浸顶栏 + 阅读聚焦线 + 镜像翻转；合并「倒数日 + 纪念日」 |
| **模块 8** | 我的 `about` / 反馈 `complaint` / H5 `apps/h5` | [module-08-profile-h5-ui.html](./ui-mockups/module-08-profile-h5-ui.html) | 「我的」去重登录按钮、3 格数据概览、精简使用偏好（剪贴板开关/清缓存，色系纯自动跟随微信）；反馈升级结构化在线表单；H5 落地页与小程序 5 平台及双色系口径对齐 |

---

## 五、分版本迭代路线（强粘性引擎规划）

- **v2.0（本次落地）**
  - Phase 1：双色系基座（`app.json` / `theme.json` / `app.wxss`）+ 阶梯免费/激励视频配额工具（`utils/ad-quota.js`）+ 清理 `weishi` + 海外节点 `204.152.221.172` 分流与流式透传 + Docker 多平台 Cookie 挂载。
  - Phase 2：核心闭环重构（首页 + 解析结果含 **原声 BGM 提取** & **一键分镜拆解图** + 批量解析 + 素材库去重与管理）。
  - Phase 3：工具箱重组 + 媒体处理 3 模板（支持**本地相册视频上传**）+ 纯本地创作者工具（**违禁词检测** & **封面安全区预览**）。
  - Phase 4：今日数据 6 页（含**我的每日早报**聚合卡片）+ 趣味效率 16 页 + 我的/反馈 + H5 落地页。
  - Phase 5：全量页面加载/生命周期/工具审计脚本回归验证。
- **v2.1（下一阶段）**
  - 云端灵感文件夹与拆解笔记（`config-backend` MySQL 同步，按 `openid` 存储，建立数据资产与迁移成本）。
  - 一键二创配方（FFmpeg 串行组合处理 Preset）。
  - 微信一次性订阅消息提醒（油价调价、火烧云 ≥75 分、金价目标价）与微信群裂变投票/海报。

---

## 7. v2.1 粘性升级与深色真机修正（2026-12）

1. **真机深色模式视觉修正**：
   - `app.wxss` 深色模式提升文字亮度层级（`--mp-text: #F8FAFC`、`--mp-text-2: #CBD5E1`、`--mp-text-3: #94A3B8`），图标底色透明度提至 `0.24`，并对全站单色 SVG 图标统一启用 `filter: brightness(0) invert(0.95)` 避免深底黑字不可见。
   - `theme.json` 提亮深色 TabBar 文案与底栏对比度。
2. **本地灵感文件夹 + 素材拆解笔记**（本地 `safe-storage` 优先，暂不做云端同步）：
   - 新增 `utils/inspiration-store.js` 与 `pages/kj/note/note`，支持预设/新建文件夹、快速拆解标签、归类与一键复制导出。
3. **一键二创配方（FFmpeg Pipeline）**：
   - 后端新增 `POST /api/tools/pipeline`（最多串行 3 步：`vertical / watermark / compress / transform / mute / speed / convert / reverse`，水印文案经 `wx_sec.ensure_text_ok` 校验，中间临时文件 `finally` 自动清理）。
   - 前端新增 `pages/tools/pipeline`，内置 3 套高频配方 + 自定义 1–3 步勾选，接入 `ad-quota.js`。
4. **我的每日早报 + Canvas 2D 本地日签海报**：
   - 新增 `pages/daily/brief/brief`，并发拉取油价/金价/朝霞数据并计算春节倒数，支持订阅提醒开关与离屏 `<canvas type="2d">` 导出 750×1000 日签 PNG 存相册。
5. **邀请好友得免广额度社交裂变**：
   - 新增 `pages/about/invite/invite`，通过 `onShareAppMessage` 携带 `?inviter=<code>`；`pages/home/home.js` 接收后自动发放 `+10` 次免广额度（单设备防重），分享者每日首分享立奖 `+5` 次并解锁里程碑。

---

## 8. v1.5.0 深度工作台与运营观测体系（2026-12-11）

1. **运营漏斗与错误详情观测**：
   - `track.py` 与 `utils/track.js` 统一承载 `page_view`、`tool_use/tool_fail`、`save_ok/save_fail`、`ad_watch`、`share_invite`、`daily_view`，`trackFail` 自动归因并截取真实 `errMsg`（`domain_blocked / timeout / auth_denied / too_large / server_5xx / network`），`/api/track/summary` 直接返回 `tool_stats`、`save_stats`、`page_views`、`recent_errors`。
2. **工具详情页深色图标容器规范**：
   - 凡需叠加 `filter: brightness(0) invert(0.95)` 的 `<image>` 图标，禁止将 `background` 直接写在同一 `<image>` 上，必须外包 `<view class="*-wrap">` 承接背景色。
3. **一键分镜拉片图（`POST /api/tools/storyboard` + `pages/tools/storyboard`）**：
   - 支持链接与本地相册视频（≤50MB），6/9 格与前 15s 密集/全片均匀模式，输出带时间码与笔记区的长图。
4. **五维二创优化工作台（`POST /api/tools/dedup` + `pages/tools/dedup`）**：
   - 单 Pass FFmpeg 完成元数据抹除、3% 微裁剪、色彩微扰、1.03x 微变速与可选镜像，并返回处理前后 MD5 与参数体检对比单。

---

## 9. v1.6.0 内容提取与可视化闭环升级（2026-12-12）

1. **视频台词与字幕提取工作台（`POST /api/tools/extract_subtitles` + `pages/tools/subtitle-extract`）**：
   - B 站优先直抓原生 CC 字幕时间轴，其余视频与本地视频提取音轨转写，支持时间轴/纯文本切换、关键词过滤、SRT 复制，以及一键跳转 `banned-words` 和 `teleprompter`。
2. **微信场景精准控体积压缩**：
   - `tool_compress` 新增 `wx_25mb` / `wx_10mb` 档位，按视频时长反算目标码率，直接适配微信文件大小限制。
3. **可视化视频裁剪与文本闭环**：
   - `video-tool` 的 `clip` 模式内嵌 `<video>` 播放器支持边播边打起点/终点；`banned-words` 与 `teleprompter` 支持 `?text=` 直传，形成完整口播备料流水线。

