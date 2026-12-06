# weather-hub 现状架构模型 · 证据索引

配套图源：[`weather-hub.structurizr.dsl`](./weather-hub.structurizr.dsl) ｜ 阅读说明：[`system-model.summary.md`](./system-model.summary.md)
采集时间：2026-11-08 09:53–10:10（北京时间）｜ 场景技能 `system-modeler` + 格式基础 `c4model`

节点/边 ID 与 DSL 里的变量名一一对应。confidence 口径：**high** = 代码/配置/运行时直接证据；**medium** = 多处间接信号一致但无单一直接来源；**low** = 由命名或约定推断；**unknown** = 明确留白待验证。

---

## 1 采集方式与证据类型

| 证据类型 | 实际来源 |
|---|---|
| code | `server.js`（679 行，全文核读）、`public/index.html`、`public/js/{app,forecast,astro,satellite,typhoon}.js`（全文核读）、`public/_seed.html`、`smoke.js`、`astro-recovery.test.js`、`start.bat` |
| document | `README.md`、`REPORT_SPEC.md`、`.gitignore` |
| runtime | `GET http://127.0.0.1:8787/api/status` 实测响应；`cache/*.meta` 实际内容；`node -v` = v24.19.0 |
| data | `cache/` 现有 3 对 `.body`/`.meta`（共 6 文件，364794 字节） |

未做：浏览器端实际点击验证、上游真实抓包、`smoke.js --remote` 实跑。因此凡涉及"前端某路径是否真的被走到"的断言，只按代码可达性给 confidence，不声称运行时已发生。

---

## 2 节点证据

### 2.1 行为者与外部系统

| ID | 名称 | type | state | confidence | sourceRefs |
|---|---|---|---|---|---|
| `user` | 本地使用者 | actor | current | high | README.md:3,13,26,28；public/js/app.js:295-312,379-508 |
| `dailyReport` | Qoder 定时自动化 · 天气日报 | external-system | current | high | cron 配置（schedule/instruction/executionScope）；REPORT_SPEC.md:3,9,126；runtime lastRunStatus=succeeded |
| `omForecast` | Open-Meteo 预报 API | external-system | current | high | server.js:193-199,230-234 |
| `omGeocode` | Open-Meteo 城市搜索 API | external-system | current | high | server.js:542 |
| `timer7` | 7Timer! 晴天钟 | external-system | current | high | server.js:278 |
| `jma` | JMA 向日葵9号图像 | external-system | current | high | server.js:294,312 |
| `nsmc` | NSMC 风云4B 图像 | external-system | current | high | server.js:321-322,337 |
| `nmc` | 中央气象台台风服务 | external-system | current | high | server.js:411,435,463 |
| `bigdatacloud` | BigDataCloud 逆地理 | external-system | current | high | server.js:555 |
| `autonavi` | 高德地图瓦片 | external-system | current | high | public/js/app.js:428；public/js/typhoon.js:78,81；smoke.js:75-76 |

`dailyReport` 的运行时间与缓存写入时间互相印证：cron lastRunAt = 2026-11-08 08:00:00，`cache/fc_<lat>_<lon>.meta` 的 `ts` = 1794096039677（08:00:39），`/api/status` 里五个 open-meteo 源的 `last.at` 同为 08:00:39。坐标 `<lat>/<lon>` 经 `toFixed(2)` 正好得到键名 `fc_<lat>_<lon>`（server.js:257-258）。

### 2.2 容器（L2）

| ID | 名称 | type | confidence | sourceRefs |
|---|---|---|---|---|
| `wh` | 气象台 weather-hub | service（系统边界） | high | README.md:1-3；server.js:1-5 |
| `spa` | 气象面板前端 | service | high | public/index.html:104-111；README.md:49-51 |
| `proxy` | 本地代理与静态服务 | service | high | server.js:14-22,581-679；start.bat:1-11 |
| `diskCache` | 磁盘缓存 | database | high | server.js:18,22,39-95,606-625；实测 cache/ 6 文件 |
| `browserState` | 浏览器本地状态 | database | high | app.js:9-11,19-25,316-317,563；satellite.js:36-47；index.html:7 |
| `smoke` | 冒烟自检 CLI | module（非运行时） | high | smoke.js:1-5,24-39,53-95 |
| `regression` | 回归测试套件 | module（非运行时） | high | astro-recovery.test.js:1-19,151,210-589 |

`proxy` 只绑 `127.0.0.1`（server.js:15），不是对外服务；`PORT` 可由环境变量覆盖，默认 8787（server.js:14）。`smoke` 与 `regression` 是独立可执行单元，不参与请求服务路径，图中标 `Tool`。

### 2.3 服务端组件（L3，父容器 `proxy`，全部 high）

| ID | 职责 | sourceRefs |
|---|---|---|
| `router` | 单入口分发 + 请求日志 + 统一 500 | server.js:581-657 |
| `staticFiles` | public/ 映射、穿越校验、MIME、流式输出 | server.js:24-35,568-577 |
| `cacheStore` | sha1 键、TTL、命中计数、500MB→60% 清理 | server.js:39-95 |
| `fetcher` | 统一外呼、UA、超时、ok/miss/fail 统计 | server.js:99-162 |
| `freshness` | fetchedAt 注入 + 响应头工具 | server.js:167-188 |
| `hForecast` | 五模型并发 + 三级变量回退 | server.js:193-270 |
| `h7timer` | astro/civil 转发 | server.js:273-286 |
| `hJma` | 本地推算帧文件名（不抓清单） | server.js:288-318 |
| `hNsmc` | XML 解析、缩略图优先、96 帧 | server.js:320-384 |
| `hImg` | 三域白名单图片代理 | server.js:386-408 |
| `hTyphoon` | 解 JS 包装 + 数组/对象双兼容 | server.js:410-536 |
| `hGeocode` | 城市搜索转发 | server.js:538-550 |
| `hReverse` | 逆地理，失败降级为空名 | server.js:552-564 |
| `hOps` | health / status / cache clear | server.js:592-625 |

### 2.4 前端组件（L3，父容器 `spa`）

| ID | 职责 | confidence | sourceRefs |
|---|---|---|---|
| `shell` | window.WH 总线、主题、地点、Tab 路由、源健康弹层 | high | app.js:4,59-77,226-335,379-508,563-586 |
| `forecast` | 五模型图表/表格/简报，写共享预报态 | high | forecast.js:5-11,202,213-216,250-390,427,592,643,712-723 |
| `astro` | 7Timer 矩阵、观星指数、云量对比、日月时刻 | high | astro.js:25-28,40-75,227-252,314-338,356-539,555-565 |
| `satellite` | 帧动画播放器、相邻帧预取 | high | satellite.js:5-78,106-111,170-172,197-231 |
| `typhoon` | 路径图、列表、距离与最近点 | high | typhoon.js:19-45,77-107,133-149,206-278 |
| `echarts` | 图表库（仅 forecast 用） | high | index.html:104；forecast.js:427 |
| `leaflet` | 地图库（shell 选点 + typhoon 路径） | high | index.html:9,105；app.js:427-448；typhoon.js:77-87 |
| `suncalc` | 日月/月相（仅 astro 用） | high | index.html:106；astro.js:25-28,314-338,537-539 |
| `seed` | 演示状态种子页 | 文件存在 high；**用途 unknown** | public/_seed.html:2-8；.gitignore:13 |

---

## 3 端点 → 上游 → 缓存 全表

这是本系统最核心的运营事实，图里只放得下简写，完整口径以此表为准。全部行级证据来自 `server.js`。

| 端点 | handler | 上游 | 协议 | 缓存键 | TTL | `refresh=1` | 注入 `fetchedAt` | 失败行为 |
|---|---|---|---|---|---|---|---|---|
| `/api/health` | `hOps` | — | — | 无 | — | — | 否 | 恒 200（:592-594） |
| `/api/status` | `hOps` | 本地统计 | — | 无（`cacheInfo` 内存 60s） | — | — | 否 | 恒 200（:595-605） |
| `/api/cache/clear` | `hOps` | 本地 fs | — | 全量删除 | — | — | 否 | 非 POST 405；异常 500（:606-625） |
| `/api/geocode` | `hGeocode` | geocoding-api.open-meteo.com | HTTPS | `geo_<sha1(name)>` | 86400s | **不支持** | 否（原样透传） | 502（:539-550） |
| `/api/reverse` | `hReverse` | api.bigdatacloud.net | HTTPS | **无缓存** | — | 不支持 | 否 | **恒 200 + 空名**（:552-564） |
| `/api/forecast` | `hForecast` | api.open-meteo.com（5 模型） | HTTPS | `fc_<lat2>_<lon2>` | 600s | **支持** | 是（写进缓存体） | 单模型 `{label,error}`，整体仍 200（:239-269） |
| `/api/7timer` | `h7timer` | www.7timer.info | HTTPS | `st_<sha1(url)>` | 2700s | **支持** | 是 | 502（:273-286） |
| `/api/jma` | `hJma` | **无上游请求**（本地推算） | — | `jma_<area>_<band>_<count>` | 240s | 不支持 | 是 | 恒 200（:297-318） |
| `/api/nsmc` | `hNsmc` | img.nsmc.org.cn（XML+图） | **HTTP** | `nsmc_<src>` | 600s | 不支持 | 是 | 502（:325-384） |
| `/api/typhoon/list` | `hTyphoon` | typhoon.nmc.cn | **HTTP** | `ty_list` | 300s | 不支持 | 是 | 502（:430-454） |
| `/api/typhoon/detail` | `hTyphoon` | typhoon.nmc.cn | **HTTP** | `ty_d_<id>` | 300s | 不支持 | 是 | 502（:456-536） |
| `/img` | `hImg` | 三域白名单 | HTTPS/HTTP | `img_<sha1(href)>` | **30 天** | 不支持 | 否（二进制） | 非白名单 403；上游 404 透传；其余 502（:394-408） |

交叉印证：`astro-recovery.test.js:19` 的 `ids = ['timer7', 'forecast']`，与上表中**只有这两个端点实现 `refresh=1`** 完全一致（server.js:260,280）；测试第 589 行逐个断言"refresh=1 绕过热缓存并替换它"。

### 3.1 两处刻意的不对称

- `hJma` **不请求上游清单**：按 `Date.now() - 20分钟` 向下取整到 10 分钟槽位，直接拼 `img/<dir>/<dir>_<band>_HHMM.jpg`（server.js:306-313）。所以 `/api/jma` 永远 200，帧是否真的存在要到 `/img` 才知道（404 透传，`srcRecord` 记为 `miss` 而非 `fail`，server.js:104,151）。
- `hReverse` **不写缓存且失败也回 200**（server.js:562），注释写明"逆地理失败不阻塞定位"。它是唯一无缓存的数据源 handler。

### 3.2 预报变量三级回退

`OM_TIERS`（server.js:223-227）：FULL → 去掉 `precipitation_probability`/`precipitation_probability_max` 的 MID → 只保留公共变量的 SAFE。逐档重试直到 `status===200 && !data.error`（server.js:233-238）。

跨文件契约细节：server.js **确实请求了**降水概率字段（FULL 档，:202,215），但 `REPORT_SPEC.md:113` 明令日报"没有 precipitation_probability…一律不许编"。即字段在传输层可能存在、在日报口径层被禁用——两者不矛盾，但改任一侧时要同时看另一侧。

### 3.3 图片代理白名单

`IMG_HOSTS` = {`www.data.jma.go.jp`, `img.nsmc.org.cn`, `www.7timer.info`}（server.js:387）。前两个有明确前端调用路径（satellite.js 帧图）；**第三个在仓库里找不到任何前端调用路径**——见 §5 待验证项。

---

## 4 关键跨边界关系证据

| 边 | 语义 | confidence | sourceRefs |
|---|---|---|---|
| `spa -> autonavi` / `shell -> autonavi` / `typhoon -> autonavi` | 浏览器**直连**高德瓦片，绕过本地代理 | high | app.js:428（`webrd0{s}` style=7）；typhoon.js:78,81（`webrd0{s}` + `webst0{s}` style=6） |
| `dailyReport -> proxy` | 仓库外定时任务只走本地服务取数，不直连第三方 | high | cron instruction 第 2-3 条；REPORT_SPEC.md:126 |
| `dailyReport -> wh`（读契约） | REPORT_SPEC.md 是唯一输出规范，运行时只读 | high | REPORT_SPEC.md:3；cron instruction 第 1、4 条 |
| `proxy -> diskCache` | 读写 + 自动清理 + 手动清空 | high | server.js:44-95,606-625 |
| `shell/satellite/seed -> browserState` | 客户端持久化，五个键 | high | app.js:9-11,19-25,316-317,563；satellite.js:36-47；_seed.html:2-7 |
| `astro -> forecast` | 复用并回写 `WH.state.forecast/forecastAt` | high | astro.js:227-232,249-252；forecast.js:215-216；换地点清空 app.js:322 + forecast.js:720 |
| `shell <-> 四模块` | `WH.modules` 注册 + `inited/init/onLoc/onShow` 生命周期 | high | app.js:306-310,332-335,581-586；forecast.js:712；astro.js:555；satellite.js:231；typhoon.js:275 |
| `regression -> spa/proxy` | vm 沙箱执行真实生产代码 | high | astro-recovery.test.js:9-13,151,557 |
| `smoke -> 8 个外部系统` | `--remote` 直连探测样本 URL | high | smoke.js:74-84 |
| `hImg -> timer7` | 白名单成员，但前端未见调用路径 | 白名单 high / 可达性 **medium** | server.js:387,391；前端全文核读无命中 |

前端网络出口只有一个：`WH.api`（app.js:59-77，fetch 在 :63，对 `TypeError` 重试 2 次、退避 500ms×n）。唯一例外是清缓存用原生 fetch 发 POST（app.js:260）。`/api/health` **前端零调用**，只有 cron 与 smoke 使用。

---

## 5 运行时观测快照（不是静态设计）

`GET /api/status`，2026-11-08 09:53:55 CST：

- 进程启动 2026-11-07 22:45:59 CST，uptime ≈ 11.1 小时，node v24.19.0。
- 缓存：6 文件 / 364794 字节 / hits 2 / misses 3。
- 已出现的源只有 6 个：`open-meteo/{EC,GFS,ICON,CMA,GEM}` 各 attempts 15（EC 有 1 次 fail，其余全 ok），`7timer 晴天钟` attempts 5 全 ok。
- **未出现**：向日葵9号 图片、风云4B 清单/图片、中央气象台台风、bigdatacloud 反查、open-meteo/搜索。

结论只到这个程度：自本次进程启动以来，卫星、台风、定位、搜索这几条路径**没有被走到过**。这不表示它们坏了或有缺陷——静态代码证据齐全（§2.3、§3）。要确认运行时行为，需打开对应 Tab 后复查 `/api/status`。

---

## 6 假设、推断与待验证项

| # | 事项 | 当前判定 | 建议验证动作 |
|---|---|---|---|
| 1 | `public/_seed.html` 由谁在什么场景打开 | **unknown**（文件存在 high，仓库内零引用） | 问使用者；或查浏览器历史/外部脚本。图中已标 `Unknown` + 虚线边框 |
| 2 | `hImg` 白名单里的 `www.7timer.info` 是否有真实调用路径 | **medium**（白名单确证，调用路径未找到） | 跑一遍前端各 Tab，看 `/api/status` 是否出现 `7Timer 图片` 源 |
| 3 | 卫星/台风/定位/搜索路径的运行时行为 | 本轮**未观测** | 打开对应 Tab 后复查 `/api/status` 源统计 |
| 4 | 工作区版本控制状态 | `git rev-parse` 返回 `fatal: not a git repository`；`.gitignore` 存在但无 `.git` | 确认是否有意不做 VCS。因此 `.gitignore` 的"排除"只是声明意图，不代表任何提交状态 |
| 5 | `REPORT_SPEC.md` 是定时任务唯一契约，却被 `.gitignore:12` 排除 | 结构事实 high | 与第 4 项一并确认：契约文件目前既不在版本控制、也不在忽略生效的仓库里 |
| 6 | 高德瓦片不在 `/api/status` 健康统计覆盖范围内 | high（统计只记 `fetchRemote` 的源，瓦片由浏览器直发） | 需要观测瓦片可用性时用 `node smoke.js --remote` |

以上第 1–3 项是模型留白，第 4–6 项是边界事实记录。**本文件不含质量评审、风险清单或改进建议**——那些属于 `risk-quality-reviewer` / `evolution-planner` 的场景。

---

## 7 范围外文件

`backups/**`（历次改动前快照 + 评审 PNG）、`rev_*.png`（评审产物）、`pelican-on-bicycle.svg` 与 `pelican-ride.html`（与天气面板无关的草稿，`.gitignore:9-11` 明确排除）、`public/vendor/*` 的库内部实现（只记录被谁使用，不建模其内部结构）。

---

## 8 图源校验记录

- 解析：`c4svg 0.1.6` 成功解析 workspace，列出 4 个视图（`--list`）。
- 标识符：40 个元素声明、101 条关系，**无悬空端点、无重复 source→destination 对**（脚本核对）。
- 渲染完整性：4 个视图的 SVG 中，各自应包含的节点标签**全部命中**（L1 11/11、L2 6/6 容器、L3 服务端 14/14、L3 前端 9/9）。
- 渲染器局限：`c4svg` 忽略 `!identifiers hierarchical`（实测最小样例报错），故本图源采用扁平全局唯一标识符，与插件自带示例 `examples/basic-architecture/system-context.structurizr.dsl` 的写法一致。其自动布局偏宽（L2 约 9210px），**在 Qoder 的 Structurizr DSL 查看器里打开才是正式预览方式**，`rendered/` 下的 SVG/PNG 只是派生产物。
- 未做：Qoder DSL 查看器内的实际渲染确认（需在编辑器里打开该文件）。
