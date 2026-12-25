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

### v1.14.0（开发完成待部署与提审 · 2026-12-25）
- **状态**：前后端开发与自检完成，待推送构建并部署阿里云
- **继承基线**：`v1.13.0`（2026-12-25 后端已上线阿里云）
- **核心变更（本地视频手指框选去水印 × 免费 PDF 转 Word/发票拼 A4 × 斗图表情包/朋友圈切片 × 博主爆款自动微信监控 × 油耗与攒金日活账本）**：
  1. **本地视频手指框选去水印（`delogo`）**：后端新增 `POST /api/tools/delogo`（FFmpeg `delogo` 支持最多 5 处水印/台标精准抹除）；前端新增 `pages/tools/delogo`，选本地视频直接手拖框选水印或一键预设四角水印，彻底解决无原链接视频去水印痛点。
  2. **免费 PDF 转可编辑 Word & 发票拼 A4 & 旋转**：后端 `tools.py` 新增 `pdf_to_docx`（`PyMuPDF + python-docx` 免费无会员限制转 `.docx`）、`pdf_invoice_a4`（2合1 / 4合1 电子发票自动排版 A4 报销单 PDF）与 `pdf_rotate`（90°/180°/270° 校正）；前端 `pdf-tool` 全面升级 8 大模式。
  3. **3 秒视频做 `<500KB` 带字斗图表情包 & 长视频切片发朋友圈**：后端新增 `POST /api/tools/meme_gif`（调色板自动压至微信表情 500KB 内 + 顶/底部大字吐槽过 `wx_sec` 检测）与 `POST /api/tools/split_video`（15s/30s/60s 无损分段）；前端新增 `pages/tools/meme-gif`。
  4. **对标博主爆款自动监控微信推送 & 表格清单导出**：后端 `wx_sec.py` 新增 `POST /api/wx/radar_watch` 并接入 6 小时定时巡检协程，发现新作品或 ≥2x 均赞爆款直接通过 `17406` 模板微信召回；前端 `creator/radar` 支持一键开启监控与一键复制 Excel/飞书表格清单。
  5. **身份证正反面 A4 复印件 & 两大日活账本**：`privacy-canvas` 新增 0 上传身份证正反面 A4 1:1 复印件自动排版（带防盗水印）；`daily/oil` 新增纯本地「爱车加油油耗账本」；`daily/gold` 新增纯本地「攒金/金豆实时盈亏账本」。

### v1.13.0（后端已上线阿里云 · 2026-12-25）
- **状态**：前后端开发与自检完成（后端向后兼容，待提审小程序）
- **继承基线**：`v1.12.0`（2026-12-22 线上正式版）
- **核心变更（P0 止血 × 创作者配乐/图文转视频 × 博主雷达/PDF/隐私 Pro × 年终奖与 2027 拼假）**：
  1. **P0 线上止血与底层稳健**：`app.json` + `video.js` 等下载点 `downloadFile` 超时提升至 `180s` 并补齐超时转「24MB 压缩保存」引导；`ad-quota.js` 统一封装激励广告 `no advertisement (1004)` 每日限 2 次降级放行与邀请好友入口（覆盖 `subtitle-extract` / `dedup` / `storyboard` 及新工坊）；`subtitle-extract` 增加前置 URL/平台校验；修复 `tryRenewSubscribe` 必须在同步 tap 手势内触发的隐蔽缺陷；`track.js` 修正 `time out` / `no_ad_fill` 归类，三端版本号对齐 `v1.13.0`。
  2. **创作者二创重磅新功能**：后端新增 `POST /api/tools/remix_bgm`（视频换 BGM / 混音配乐）、`POST /api/tools/images_to_video`（2~9 图毛玻璃补边 + 转场 + 配乐合成 MP4）、`POST /api/tools/trim_silence`（口播一键音画同步去气口 + `-16 LUFS` 响度标准化）与 `POST /api/tools/audio_concat`（1~5 段视频/音频抽音淡入淡出拼接 + 精准剪裁导出 MP3/M4A）；前端新增 `remix-bgm`、`images-to-video`、`trim-silence`、`audio-concat` 与纯本地 `cover-maker`（4 套抖音/小红书爆款封面大字模板），并在 `video.js` 结果页打通一键接力。
  3. **博主雷达 Pro（`creator_radar` v2）**：后端 `/api/hybrid/user_posts` 支持粘贴单条抖音视频自动反查作者 `sec_uid` 并拉取主页作品；前端新增「仅看爆款」筛选与「一键勾选全部 ≥2x 均赞爆款」。
  4. **办公与隐私急救 Pro**：`pdf-tool` 新增「PDF 瘦身压缩（轻度/均衡/极致）」「PDF 批量防盗水印 & 页码」「PDF AES-256 加密 / 密码解密」；`privacy-canvas` 新增「一键微信聊天头像+昵称打码」与「0上传图片 EXIF 隐私体检与清除」；新增纯本地 `esign`（0上传透明底手写电子签名 + 合同照片签字）、`annotate`（干货教程 2x 局部放大镜 + 序号①②③ + 重点红框）与 `text-card`（文字/清单转 4 套小红书风高清卡片长图）。
  5. **年底裂变新工具 & 留存召回深化**：新增 `pages/fun/bonus-tax`（年终奖单独/合并计税对比 + 6 大缩水盲区预警）、`pages/fun/salary-tax`（标准财务发票中文大写 + 税后月薪五险一金速算）、`pages/fun/aa-split`（聚会/旅行 AA 分账器，多笔账本本地持久化 + 贪心最少转账次数结账单）、`pages/daily/holiday`（2027 全年放假拼假攻略 + 一键接入 `17406` 微信提醒）；首页新增「年底效率精选 + 一键开启油价/早报提醒」留存条；`tools.js` 动态统计分类数量（工具总数升至 **67+ 款**）；`scripts/ops_report.py` 新增 `--ver` 过滤与报错 `msg` 摘要。

### v1.12.0（已上线 · 2026-12-22）
- **状态**：已过审发布上线（Git Tag `v1.12.0`，后端已上线阿里云）
- **继承基线**：`v1.7.0`（线上正式版，期间 `v1.8.0` ~ `v1.11.0` 增量演进已合并至本版统一提审）
- **核心变更（埋点 v2 全量洞察 × 日程提醒召回 × 抖音主链路深挖 × P0/P1 工具深度重构）**：
  1. **埋点 v2 数据底座 & 命令行日报**：`track.js` + `track.py` 扩展匿名 `did`、`sid`、启动 `scene`、版本号 `ver`、`is_new`；`app.js` 劫持 `Page` 实现 53 页自动 `page_view` + `page_stay` 零遗漏；补齐搜索词 `tool_search`、无结果愿望提交 `feature_wish`、不支持链接域名 `unsupported_url`；新增 `scripts/ops_report.py` 一键输出 DAU/次留/漏斗/需求挖掘日报。
  2. **日程提醒订阅与召回**：接入微信新模板 `J_9t6tkb5vR38s78qwABdTYm4YXMLhhIR7zX6GHEWKc`（编号 17406），支持倒数日到期提醒、房贷每月还款日提醒、分省精准油价推送，以及高频保存动作 24h 冷却静默续攒额度。
  3. **抖音主链路深挖**：`video.js` 强制所有第三方 CDN 视频下载走自家合法域名流式代理（根治 46% `domain_blocked`），超 100MB 大视频引导一键跳转「微信直发 ≤24MB 压缩」，`creator/radar` 新增当前页批量保存进度队列与单条失败重试。
  4. **核心高频工具深度重构**：房贷计算器 Pro（商贷/公积金/组合贷、等额本息/本金同屏对比、3 种现状提前还、LPR 降息）、违禁词 120+ 词库与原文标红、提词器（3 秒倒计时/镜像/回退）、PDF 增删调序、汇率双向换算、油价自动定位与油费计算、二维码 WiFi 直连码与扫码、BMI 斤/kg 切换与 BMR 热量、证件防盗水印多张批量与直转 PDF、音频提取支持 MP3/M4A。

### v1.10.0（合并至 v1.11.0 统一提审 · 2026-12-18）
- **状态**：开发完成待部署与提审
- **继承基线**：`v1.9.0`（2026-12-16 `9e4d38e`）
- **核心变更（创作者复盘闭环 × 逐帧封面精挑 × 自动订阅唤醒 × 漏斗埋点补齐）**：
  1. **订阅消息全自动定时唤醒引擎**：后端 `wx_sec.py` + `app/main.py` 启动轻量化协程定时调度（每日 08:00 早报、调价前夜 18:00 油价、重要节日 09:00 祝福），落盘 `download/wx_push_log.json` 幂等防重发，新增 `GET /api/wx/subscribe/logs`。
  2. **素材库「爆款横评对比 × 拍摄清单导出」**：`pages/kj/kj` 多选支持 2～4 条横评（点赞、收藏率、赞评比、前 42 字开头与爆款共现高频 `#话题`）及一键导出结构化团队拍摄脚本清单。
  3. **逐帧高清封面精挑台**：升级 `pages/creator/cover-safe` 支持选视频 `-1.0s / -0.2s / +0.2s / +1.0s` 逐帧抓 1080P 原帧，叠加抖音 9:16 / 小红书 3:4 / B站 16:9 遮挡蒙层后自动隐藏参考线导出纯净封面。
  4. **全链路转化漏斗埋点补齐**：补齐结果页复制直链/收藏/分享与高频工具（油价/BMI/倒数日/横评/封面精挑）访问与分享归因埋点。

### v1.9.0（2026-12-16）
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
