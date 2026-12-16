# jiu9-toolbox 版本迭代台账（Version Ledger）

> **强制约束**：本文件为项目版本演进的唯一真实来源（SSOT）。**每一个新版本的功能规划与 UI 设计，必须严格基于本台账中上一个已提审/已上线版本的功能与高保真 UI 稿进行增量演进**，严禁脱离上版基线另起炉灶。版本号统一以**微信小程序实际提审/发布版本号**为准。

---

## 版本演进规范

1. **基线继承**：设计 `vX.Y.Z` 之前，必须先读取上一版本的台账记录、`docs/PRODUCT_UI_SPEC_v2.md` 与对应 `docs/ui-mockups/` UI 稿，明确「继承项 / 优化项 / 新增项」并经确认后开工。
2. **向后兼容**：后端 API 变更必须向下兼容当前线上小程序版本（只增不破坏旧字段/旧路由），确保后端可先于小程序审核安全上线。
3. **三端对齐**：每次封板提审前，必须同步对齐三处版本号：
   - 微信开发者工具上传版本号
   - 小程序「关于」页展示版本号（`apps/dj-wx-mini/pages/about/about.wxml`）
   - 本台账 `docs/VERSIONS.md` 与 Git Tag（后续统一使用 `v1.x.x` 对齐小程序版本号）

---

## 版本历史记录

### v1.9.0（待部署与提审 · 2026-12-16）
- **状态**：开发完成待部署与提审
- **继承基线**：`v1.8.0`（2026-12-14 `ebf015d`）
- **核心变更（抖音 × 小红书 95% 核心流量深挖 + 首页漏斗升级）**：
  1. **小红书 Live 实况图动态提取 × 一键转微信表情包**：后端 `crawlers/xiaohongshu/web/utils.py` 解析 `stream.h264/h265` 动态流并返回 `live_video_list`（向后兼容）；前端结果页支持静图/实况播放切换、保存实况 MP4 及一键转 `<500KB` 微信表情 GIF。
  2. **抖音「作者置顶 + 课代表高赞神评」同屏提取**：后端新增 `GET /api/hybrid/video_comments`（复用 `DouyinWebCrawler.fetch_video_comments`）；抖音结果页扩展为四态 `原片 | 逐字稿 | 热评线索 | 分镜`，支持一键复制线索与存入素材库灵感笔记。
  3. **结构化文案 × 标签拆解抽屉 & 原声 BGM 原地截取直发**：结果页点击「复制文案」原地弹出拆解抽屉（标题 / 剥离 `#话题[话题]#` 的纯净正文 / 独立标签组 + 直通违禁词与提词器）；点击「提取 BGM」原地弹出音频抽屉（秒试听原生音乐或截取 15s/30s 淡入淡出铃声直发微信文件传输助手）。
  4. **博主批扒「常看对标收藏夹」& 首页 8 格数据化换血**：`pages/creator/radar/radar` 支持收藏最多 8 位常看对标博主并高亮新发布作品；首页 8 格直接露出 `博主批扒 / 音频截取 / 24MB压缩 / 拼图打码 / 报名照达标 / PDF急救站 / 证件水印 / 今日油价` 并埋点 `route: 'home_grid'`。

### v1.8.0（2026-12-14）
- **状态**：开发完成待部署与提审
- **继承基线**：`v1.7.0`（2026-12-14 已上线）
- **核心变更（跨端引流 + 公众号沉淀 + 一次性订阅唤醒）**：
  1. **姐妹小程序「轻身记」（`wxae7821e18fdbe0e4`）多点引流**：在 `BMI 计算` 结果页、工具箱与「我的」页增加自然承接入口，点击直拉跳转。
  2. **公众号「韭零后小站」（`jlh-yjs` / `wx8b4e5b6276f2cfa8`）沉淀**：在「我的」页与「每日早报」页植入官方 `<official-account>` 关注组件与一键复制关注指引。
  3. **一次性订阅唤醒闭环**：在 `今日油价`、`每日早报` 与 `倒数日` 接入 `wx.requestSubscribeMessage`（油价/早报/节日 3 套模板），后端 `wx_sec.py` 新增 `/api/wx/subscribe`、`/api/wx/subscribe/stats` 与 `/api/wx/subscribe/send` 批量唤醒下发接口。

### v1.7.0（当前已上线基线 · 2026-12-14）
- **状态**：已审核通过并发布上线（2026-12-14；Git Tag `v1.7.0`）
- **继承基线**：`v1.6.0` + 平台解析热修（`f8f39ca`）
- **核心变更（6 大真刚需 + P0 止血 + 干净埋点）**：
  1. **P0 止血与埋点清洗**：修复 `tools.py` 中 `bilivideo.com` Referer 与 `tool_grid` 奇数尺寸裁切；前端埋点自动排除 `o-Nr70ME9tFgZvHi-uvNz8CiiKwo` 并按 `envVersion`（`develop/trial/release`）隔离测试数据，全量工具补齐埋点。
  2. **一屏三态拆解 × 按台词勾选剪视频 × 收藏保活**：`pages/video/video` 支持 `原片 | 逐字稿 | 分镜` 同屏切换；勾选逐字稿片段调用 `/api/tools/process` (`clip_segments`) 无损切片导出；素材库直链过期自动重解析刷新。
  3. **博主主页批扒 × 去硬字幕变空镜 × 音频截取直发**：新增 `pages/creator/radar/radar`（`/api/hybrid/user_posts`）；`video-tool` 新增 `clean_subtitle`（高斯模糊遮盖/裁除黑边+静音空镜）与 `extract_audio` 30s 截取/淡入淡出/倍速试听。
  4. **报名照一键达标 × 目标体积压缩 × 微信表情包**：`image-tool` 新增 `image_exam_photo`（国考/教资/四六级/6寸8张排版）与 `image_compress` 目标 KB 二分法；`tool_gif` 新增 `<500KB` 微信表情包档位。
  5. **纯本地隐私工坊 × 免费 PDF 急救站**：新增 `pages/tools/privacy-canvas`（拼长图与当场涂抹打码一体化 + 0上传证件防盗水印）与 `pages/tools/pdf-tool`（拍图白底转 PDF + 微信聊天 PDF 合并/删页/转图）。

### v1.6.0（2026-12-12）
- **状态**：开发完成待部署与提审
- **继承基线**：`v1.5.0`（2026-12-11 `5d6a6e3`）
- **核心变更（把现有工具从“盲填/单步”做深为专业闭环）**：
  1. **视频字幕与台词提取工作台**：后端新增 `POST /api/tools/extract_subtitles`（B 站视频优先秒抓原生 CC 字幕时间轴，其余平台与本地视频走语音识别提取逐字稿与 `.srt`）；前端新增 `pages/tools/subtitle-extract`，支持时间轴/纯文本切换、关键词搜索、复制 SRT、一键送往违禁词检测与全屏提词器，并在解析结果页接入直通入口。
  2. **按目标体积精准压缩**：`tool_compress` 新增 `wx_25mb`（微信直发 ≤24MB）与 `wx_10mb`（极速省流 ≤9MB），按视频时长反算目标码率一次压到位。
  3. **可视化视频裁剪**：`video-tool` 的 `clip` 模式选择本地视频后直接内嵌 `<video>` 播放器，边看边点「设为起点 / 设为终点」精确选段，告别盲填秒数。
  4. **创作者文本闭环打通**：`banned-words` 支持 URL 传入文案与「进提词器」直通，形成「提取台词 → 违禁词净化 → 全屏提词开拍」闭环；工具总数升至 **54 款**。

---

### v1.5.0（2026-12-11）
- **状态**：开发完成待部署与提审
- **继承基线**：`v1.4.0`（2026-12-10 已上线）
- **核心变更（继承 + 优化 + 新增）**：
  1. **修复工具页深色模式白框图标 Bug**：为 `video-tool`、`image-tool`、`merge-tool` 的 `.tool-header-icon` 与 `.file-icon` 增加外层容器（`*-wrap`）承接底色，SVG 自身透明反白，消除夜间白框。
  2. **运营漏斗与全站错误详情埋点**：后端 `track.py` 扩展 `page_view` / `save_ok` / `save_fail` / `ad_watch` / `share_invite` / `daily_view` 及 `tool_stats` / `save_stats` / `recent_errors` 聚合；前端 `utils/track.js` 新增 `trackPageView` 与 `trackFail`（自动提取真实 `errMsg` 与状态码），全面覆盖上传、下载、保存相册、每日早报与广告链路。
  3. **一键分镜拉片图**：后端新增 `POST /api/tools/storyboard`，前端新增 `pages/tools/storyboard`，支持链接与本地视频导入、前 15 秒密集/全片均匀采样、6/9 格带时间码长图直出。
  4. **五维二创优化工作台**：后端新增 `POST /api/tools/dedup`，前端新增 `pages/tools/dedup`，单次 FFmpeg 重构元数据/微裁剪/色彩微扰/1.03x 微变速/镜像，输出处理前后 MD5 与参数对比体检单。
  5. **体验打磨**：每日早报支持 10 城切换（联动当地油价与晚霞）并固化 `lng=` 参数；解析结果页去重 `video_size` 请求并接入「分镜拉片图」「五维二创优化」直通入口；工具总数升至 **53 款**。
- **对应高保真 UI 稿**：`docs/ui-mockups/v15-01-storyboard-ui.html`、`v15-02-dedup-studio-ui.html`（继承 `v1.4.0` 全部既有稿件）。

---

### v1.4.0（已上线 · 2026-12-10）
- **状态**：已审核通过并发布上线（2026-12-09 提审，2026-12-10 上线；对应内部实现与文档阶段：`v2.1` 粘性升级包；Git Tag `v1.4.0` / `b53cf98`）
- **继承基线**：`v1.3.0`（Design System v2 双色系重构版，对应内部 `v2.0.0` / `6e2e02e`）
- **功能与体验变更**：
  1. **真机深色模式视觉修正**：提亮深色文字对比度（`--mp-text` / `--mp-text-2` / `--mp-text-3`）、图标底块透明度提至 `0.24`，全站单色 SVG 图标统一启用 `filter: brightness(0) invert(0.95)`，同步提亮 `theme.json` 深色 TabBar。
  2. **本地灵感文件夹 + 素材拆解笔记**（本地 `safe-storage` 优先，暂不做云端同步）：新增 `utils/inspiration-store.js`、`pages/kj/note/note`，素材库支持自定义文件夹筛选、快速拆解标签、笔记预览与导出。
  3. **一键二创配方（FFmpeg Pipeline）**：后端新增 `POST /api/tools/pipeline`（1–3 步串行组合 + `wx_sec` 文案校验）；前端新增 `pages/tools/pipeline`（3 套预设配方 + 自定义勾选 + `ad-quota.js` 联动）。
  4. **我的每日早报 + Canvas 2D 本地日签海报**：新增 `pages/daily/brief/brief`，聚合油价/金价/朝霞与春节倒数，支持订阅提醒开关与离屏 Canvas 导出 750×1000 日签 PNG 存相册。
  5. **邀请好友得免广告额度社交裂变**：新增 `pages/about/invite/invite`，`onShareAppMessage` 携带 `?inviter=<code>`，`pages/home/home.js` 自动发放好友助力 `+10` 次免广额度，分享者享每日首分享 `+5` 次及里程碑奖励。
  6. **工具箱与入口**：工具总数升级至 **51 款**（首页「全部 51+ ›」），「我的」页接入邀请入口与额度直达。
- **对应高保真 UI 稿**：
  - 继承基础 8 模块：`docs/ui-mockups/module-01..08*.html`
  - 本版新增：`docs/ui-mockups/v21-01-cloud-folders-ui.html`、`v21-02-workflow-preset-ui.html`、`v21-03-04-brief-growth-ui.html`
- **后端部署**：阿里云 `47.115.144.24`（`jiu9-crawler-api`）已部署 `/api/tools/pipeline` 并验证通过，向后兼容 `v1.3.0`。

---

### v1.3.0（已上线 · 2026-12-08）
- **状态**：已发布上线（对应内部重构代号：`v2.0.0` / Git Tag `v2.0.0` / `6e2e02e`）
- **核心能力**：
  - 全站 8 大模块 UI 重构与原生双色系（`"darkmode": true` + `theme.json` + `--mp-*` 变量）。
  - 5 大主推平台（抖音/小红书/快手/B站/微博）+ 海外平台经 `204.152.221.172` 中转流式透传。
  - 阶梯免费 + 激励视频额度机制（`utils/ad-quota.js`）、本地视频上传（`POST /api/tools/process_upload`）、新增创作者工具（违禁词检测、封面安全区）。
- **对应高保真 UI 稿**：`docs/ui-mockups/module-01-home-ui.html` 至 `module-08-profile-h5-ui.html`。
