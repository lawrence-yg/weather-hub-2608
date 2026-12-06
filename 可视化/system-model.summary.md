# weather-hub 现状架构模型 · 阅读说明

图源：[`weather-hub.structurizr.dsl`](./weather-hub.structurizr.dsl) ｜ 证据索引：[`system-model.evidence.md`](./system-model.evidence.md) ｜ 派生预览：[`rendered/`](./rendered/)
生成：2026-11-08 ｜ 场景技能 `system-modeler`，格式基础 `c4model` ｜ 模型规模：40 个元素、101 条关系、4 个视图

## 这是什么系统

weather-hub 是一个**只跑在本机**的天气面板：一个零 npm 依赖的 Node HTTP 服务（`server.js`，绑 `127.0.0.1:8787`）同时承担静态文件服务与数据源代理，前端是 `public/` 下的原生 HTML/CSS/JS 单页。它把八个免费公开数据源聚合成四个 Tab——多模型预报对比、7Timer 观星、卫星云图动画、台风追踪——不需要任何 API Key。代理层解决跨域与防盗链，并把结果写进 `cache/` 磁盘缓存；前端把地点、收藏、主题、卫星偏好写进浏览器 localStorage。**服务端不存任何用户状态，也没有账号体系。**

## 边界上最值得知道的三件事

**一，有一个仓库外的消费者。** Qoder 本地定时任务「天气日报（周六/周日 08:00）」不在代码里，但它真实存在且在跑：cron `0 8 * * 0,6`（Asia/Shanghai），工作目录就是本仓库，最近一次 2026-11-08 08:00 成功。它先读 `REPORT_SPEC.md` 作为唯一输出契约，探活 `/api/health`，再取固定城市坐标的 `/api/forecast`，在自动化对话里输出十行纯文字，不写任何文件。运行时证据互相咬合：缓存键 `fc_<lat>_<lon>` 的写入时间 08:00:39 与 `/api/status` 里五个 Open-Meteo 源的最后请求时间完全一致。所以这个系统的"用户"不止浏览器里的人，还有一个按契约取数的 Agent。

**二，有一条绕过代理的外呼。** 所有天气数据都经本地代理，唯独地图瓦片例外：`app.js:428` 与 `typhoon.js:78,81` 里的 Leaflet 直接请求高德 `webrd0*/webst0*.is.autonavi.com`。结果是 `/api/status` 的源健康统计**覆盖不到瓦片**——它只统计走 `fetchRemote` 的源；要观测瓦片可用性只能跑 `node smoke.js --remote`。

**三，有两处刻意的不对称。** `/api/jma` 不请求上游清单，而是按 UTC 十分钟槽位在本地推算文件名（预留 20 分钟发布延迟），所以它永远返回 200，帧存不存在要到 `/img` 才暴露（404 透传、记为 miss 而非 fail）。`/api/reverse` 不写缓存，且任何失败都回 200 加空地名，注释写明是为了不阻塞浏览器定位。读图时别把这两处当成遗漏。

## 视图与阅读顺序

1. **L1_SystemContext** — 先看清边界：本机使用者、仓库外的定时日报、八个外部源；注意高德那条"前端直连"的边。
2. **L2_Containers** — 再看本机有哪些可运行单元和两处数据存储。`smoke` 与 `regression` 标了 `Tool`，是开发/运维工具，不参与请求服务。
3. **L3_ProxyComponents** — `server.js` 这个 679 行单文件内部其实是"路由 → 九个 handler → 共用的抓取/缓存/新鲜度三件套"。这张图回答"改一个源会碰到哪些共用件"。
4. **L3_SpaComponents** — 前端唯一的共享总线是 `window.WH`；四个业务模块按 Tab 生命周期被驱动；晴天钟会复用并回写预报模块的共享数据；三个 vendor 库全本地加载。

图内文字刻意精简。**端点→上游→缓存键→TTL→refresh 语义→失败行为的完整对照表在 evidence.md 第 3 节**，那是这套系统最核心的运营事实，图里放不下。

## 证据强度与留白

服务端与前端的全部组件、八个外部源、定时任务、两处数据存储都有直接代码或配置/运行时证据，confidence 为 high。模型里明确留了三处白，图中也如实标注：

- `public/_seed.html` 标 `Unknown`（虚线框）：文件存在且会被静态服务返回，但仓库内零引用，**由谁在什么场景打开未确认**。
- `/img` 白名单里的 `www.7timer.info`：白名单成员是确证的，但前端找不到调用路径，可达性只给 medium。
- 本轮运行时快照里只出现过 Open-Meteo 五模型与 7Timer 六个源；卫星、台风、定位、搜索这几条路径自进程启动以来**没被走到过**。这不代表它们有问题，只代表本轮没观测到——要确认就打开对应 Tab 后复查 `/api/status`。

另有两条边界事实记录在 evidence.md 第 6 节：工作区**不是 git 仓库**（`git rev-parse` 报 fatal，`.gitignore` 只是声明意图）；而 `REPORT_SPEC.md` 作为定时任务的唯一契约，恰好被 `.gitignore:12` 排除。这两条是结构事实，不是评审结论。

## 产物与再生成

- `weather-hub.structurizr.dsl` 是**唯一事实源**。在 Qoder 里打开它即用 Structurizr DSL 查看器预览，这是正式查看方式。
- `rendered/*.svg` 与 `L1_SystemContext.png` 是派生产物，由 `c4svg 0.1.6` 生成，仅用于离线核对。该渲染器忽略 `!identifiers hierarchical`，所以图源采用扁平全局唯一标识符（与插件自带示例写法一致）；它的自动布局偏宽，别拿它的排版当模型缺陷。
- 再生成：`npx c4svg weather-hub.structurizr.dsl --all -d rendered --font "Noto Sans SC"`。
- 校验已做：解析通过、4 视图齐全、40 元素/101 关系无悬空端点与重复对、四个视图 SVG 中应含节点标签全部命中、L1 已栅格化目检。未做：Qoder 查看器内的实际渲染确认。

## 维护说明

改代码后若动了端点、缓存键/TTL、外部源或模块注册协议，同步更新 DSL 与 evidence.md 第 3 节表格；两者 ID 一致，便于 diff。本模型只描述现状，不含目标架构、风险清单或改进建议——那些分别属于 `evolution-planner` 与 `risk-quality-reviewer` 的场景。
