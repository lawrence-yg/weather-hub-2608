// ============================================================================
// 气象台 weather-hub · 现状架构模型（current state）
// 生成日期：2026-11-08 ｜ 场景技能：system-modeler ｜ 格式基础：c4model
// 证据索引：可视化/system-model.evidence.md（节点/边 ID 与本文件变量名一致）
// 阅读说明：可视化/system-model.summary.md
//
// 视图：L1_SystemContext / L2_Containers / L3_ProxyComponents / L3_SpaComponents
// 标识符扁平且全局唯一（与插件自带示例一致），可被标准 Structurizr 工具解析。
// 图内文字刻意精简：行级证据、TTL 全表、回退与解析细节一律见 evidence.md。
// 标 Unknown 的节点表示证据不足，不是已确认架构。
// ============================================================================

workspace "气象台 weather-hub" "本机零依赖天气面板 · 现状架构模型" {

    model {

        // ---------------- 行为者 ----------------

        // README.md:3,13,26,28 ｜ public/js/app.js:295-312,379-508
        user = person "本地使用者" "在本机浏览器使用面板：切 Tab、选地点、切主题、看源健康、清缓存。"

        // 运行时证据：Qoder 本地自动化（cron 0 8 * * 0,6 Asia/Shanghai，
        //   enabled，lastRun 2026-11-08 08:00 succeeded，nextRun 2026-11-14 08:00）
        // 契约：REPORT_SPEC.md:3,9,110-114,126（该文件被 .gitignore:12 排除）
        dailyReport = softwareSystem "Qoder 定时自动化 · 天气日报" "仓库外的本机 Agent 任务：周六/周日 08:00 读 REPORT_SPEC.md，取固定城市坐标预报，在自动化对话输出 10 行纯文字日报，不写文件。" {
            tags "External"
        }

        // ---------------- 本系统 ----------------

        wh = softwareSystem "气象台 weather-hub" "本机自托管天气面板。零 npm 依赖，全部免费公开数据源，无 API Key。" {

            // README.md:49-51 ｜ public/index.html:104-111
            spa = container "气象面板前端" "原生 HTML/CSS/JS 单页，hash 路由四个 Tab；vendor 本地化无 CDN；偏好只存浏览器本地。" "Browser SPA · public/" {

                // public/js/app.js:4,59-77,226-335,379-508,563-586
                shell = component "应用外壳 WH" "window.WH 共享总线：状态、模块注册、api 重试、主题、地点弹层、Tab 路由、源健康弹层。" "app.js"
                // public/js/forecast.js:5-11,202,213-216,250-390,427,592,643,712-723
                forecast = component "预报模块" "五模型对比图表与表格、中文简报；写共享预报态供晴天钟复用。" "forecast.js"
                // public/js/astro.js:25-28,40-75,227-252,314-338,356-539,555-565
                astro = component "晴天钟模块" "7Timer 矩阵、观星指数与观测窗口、模型云量对比、SunCalc 日月时刻；双源独立 TTL。" "astro.js"
                // public/js/satellite.js:5-78,106-111,170-172,197-231
                satellite = component "卫星云图模块" "JMA/NSMC 帧动画播放器，相邻帧预取，帧图走本地 /img。" "satellite.js"
                // public/js/typhoon.js:19-45,77-107,133-149,206-278
                typhoon = component "台风模块" "Leaflet 实况与多机构预报路径、台风列表、距当前地点距离与最近点。" "typhoon.js"
                // public/index.html:104 ｜ forecast.js:427
                echarts = component "ECharts" "图表库，仅预报模块使用。" "vendor/echarts.min.js" {
                    tags "Vendor"
                }
                // public/index.html:9,105 ｜ app.js:427-448 ｜ typhoon.js:77-87
                leaflet = component "Leaflet" "地图库，用于选点图与台风路径图。" "vendor/leaflet.js" {
                    tags "Vendor"
                }
                // public/index.html:106 ｜ astro.js:25-28,314-338,537-539
                suncalc = component "SunCalc" "日月位置与月相计算，仅晴天钟使用。" "vendor/suncalc.js" {
                    tags "Vendor"
                }
                // public/_seed.html:2-8 ｜ 仓库内无任何引用（.gitignore:13 排除）
                seed = component "演示状态种子页" "写入演示地点与收藏后跳转首页；仓库内无引用，由谁打开未确认。" "_seed.html" {
                    tags "Unknown"
                }
            }

            // server.js:1-22,581-679 ｜ README.md:15,39,45 ｜ start.bat:1-11
            proxy = container "本地代理与静态服务" "零依赖 Node HTTP 服务，127.0.0.1:8787：静态文件 + 数据源代理 + 图片代理 + 磁盘缓存 + 源健康统计。" "Node.js · server.js" {

                // server.js:581-657
                router = component "请求路由" "单入口分发 /api/* 与 /img，其余走静态；统一异常回 500。" "server.js:581-657"
                // server.js:24-35,568-577
                staticFiles = component "静态文件服务" "public/ 映射、目录穿越校验、MIME 表、流式输出。" "server.js:568-577"
                // server.js:39-95
                cacheStore = component "磁盘缓存子系统" "sha1 键、TTL 判活、命中计数、500MB 上限按 mtime 清到 60%。" "server.js:39-95"
                // server.js:99-162
                fetcher = component "远程抓取与源统计" "统一外呼出口：UA 伪装、超时中断、ok/miss/fail 计数供 /api/status。" "server.js:99-162"
                // server.js:167-188
                freshness = component "新鲜度注入" "把 fetchedAt 写进 JSON，缓存命中用 meta.ts，前端显示真实抓取时间。" "server.js:167-188"
                // server.js:193-270
                hForecast = component "多模型预报 handler" "/api/forecast：五模型并发，变量集三级回退，失败模型单独降级。" "server.js:193-270"
                // server.js:273-286
                h7timer = component "晴天钟 handler" "/api/7timer：astro 或 civil，上游非 200 回 502。" "server.js:273-286"
                // server.js:288-318
                hJma = component "向日葵帧清单 handler" "/api/jma：不抓清单，按 UTC 10 分钟槽位本地推算文件名，帧地址改写为 /img。" "server.js:288-318"
                // server.js:320-384
                hNsmc = component "风云4B 清单 handler" "/api/nsmc：解析 XML，优先缩略图，去重倒序取 96 帧。" "server.js:320-384"
                // server.js:386-408
                hImg = component "图片代理 handler" "/img：三域白名单 + Referer 防盗链，404 透传，长期缓存。" "server.js:386-408"
                // server.js:410-536
                hTyphoon = component "台风 handler" "/api/typhoon/list 与 detail：解 JS 包装，兼容数组/对象两种排布。" "server.js:410-536"
                // server.js:538-550
                hGeocode = component "地点搜索 handler" "/api/geocode：转发中文城市搜索，原样透传不注入 fetchedAt。" "server.js:538-550"
                // server.js:552-564
                hReverse = component "逆地理 handler" "/api/reverse：坐标反查地名；无缓存，失败也回 200 空名以免阻塞定位。" "server.js:552-564"
                // server.js:592-625
                hOps = component "运维端点" "/api/health 探活、/api/status 源与缓存统计、POST /api/cache/clear 全量清空。" "server.js:592-625"
            }

            // server.js:18,22,39-95,606-625 ｜ 实测 cache/ 现有 3 对 .body/.meta
            diskCache = container "磁盘缓存" "cache/ 下成对 <key>.body 与 <key>.meta；运行时数据可随时删，超 500MB 自动清理。" "文件系统 · cache/" {
                tags "Database"
            }

            // app.js:9-11,19-25,316-317,563 ｜ satellite.js:36-47 ｜ index.html:7
            browserState = container "浏览器本地状态" "localStorage 五键：主题、当前地点、收藏、自动定位开关、卫星偏好。无服务端持久化、无账号。" "localStorage" {
                tags "Database"
            }

            // smoke.js:1-5,24-39,53-95
            smoke = container "冒烟自检 CLI" "node smoke.js [--remote]：查本地文件与外链、服务健康，--remote 直连探测 9 个上游样本。非运行时。" "smoke.js" {
                tags "Tool"
            }

            // astro-recovery.test.js:1-19,151,210-589
            regression = container "回归测试套件" "node:test + vm 沙箱执行真实 astro.js 与 server.js，假 DOM/fetch/fs，不开 socket 不写盘。非运行时。" "astro-recovery.test.js" {
                tags "Tool"
            }
        }

        // ---------------- 外部数据源 ----------------

        // server.js:230-234 ｜ README.md:32
        omForecast = softwareSystem "Open-Meteo 预报 API" "五模型逐时/逐日预报，past_days=1、forecast_days=16。" {
            tags "External"
        }
        // server.js:542
        omGeocode = softwareSystem "Open-Meteo 城市搜索 API" "中文城市名搜索，count=10。" {
            tags "External"
        }
        // server.js:278 ｜ README.md:33
        timer7 = softwareSystem "7Timer! 晴天钟" "逐 3 小时天文/民用预报：云量、视宁度、透明度。" {
            tags "External"
        }
        // server.js:294,312 ｜ README.md:34
        jma = softwareSystem "JMA 向日葵9号图像" "全圆盘/亚洲/日本，五通道，10 分钟一帧覆盖最近 24 小时。" {
            tags "External"
        }
        // server.js:321-322,337 ｜ README.md:35
        nsmc = softwareSystem "NSMC 风云4B 图像" "中国区域真彩清单 XML 与缩略图，15 分钟级，明文 HTTP。" {
            tags "External"
        }
        // server.js:411,435,463 ｜ README.md:36
        nmc = softwareSystem "中央气象台台风服务" "台风列表与路径详情，需 Referer，明文 HTTP，响应可能是 JS 包装。" {
            tags "External"
        }
        // server.js:555 ｜ README.md:37
        bigdatacloud = softwareSystem "BigDataCloud 逆地理" "浏览器定位坐标反查中文地名。" {
            tags "External"
        }
        // app.js:428 ｜ typhoon.js:78,81 ｜ smoke.js:75-76
        autonavi = softwareSystem "高德地图瓦片" "矢量瓦片与卫星影像。唯一由浏览器直连、不经本地代理的外部源。" {
            tags "External"
        }

        // ---------------- 关系：L1 ----------------

        user -> wh "打开本机面板并使用" "HTTP 127.0.0.1:8787"
        user -> proxy "start.bat 或 node server.js 启动" "命令行"
        dailyReport -> wh "读 REPORT_SPEC.md 契约并取城市预报" "HTTP + 文件"
        wh -> omForecast "代理抓取五模型预报" "HTTPS"
        wh -> omGeocode "代理转发城市搜索" "HTTPS"
        wh -> timer7 "代理抓取天文预报" "HTTPS"
        wh -> jma "代理拉取卫星帧" "HTTPS"
        wh -> nsmc "代理拉取清单与缩略图" "HTTP"
        wh -> nmc "代理拉取台风数据" "HTTP"
        wh -> bigdatacloud "代理反查地名" "HTTPS"
        wh -> autonavi "前端直连瓦片，不经代理" "HTTPS"

        // ---------------- 关系：L2 ----------------

        user -> spa "操作面板" "浏览器"
        spa -> proxy "GET /api/* 与 /img；POST 清缓存" "HTTP JSON/图片"
        spa -> browserState "读写地点/主题/收藏/偏好" "localStorage"
        spa -> autonavi "Leaflet 直连瓦片（绕过代理）" "HTTPS"
        dailyReport -> proxy "/api/health 探活 + /api/forecast 取数" "HTTP localhost"
        proxy -> diskCache "按 TTL 读写、自动清理、手动清空" "Node fs"
        proxy -> omForecast "五模型并发 + 三级回退" "HTTPS"
        proxy -> omGeocode "城市搜索" "HTTPS"
        proxy -> timer7 "晴天钟" "HTTPS"
        proxy -> jma "取帧图像" "HTTPS"
        proxy -> nsmc "取清单与缩略图" "HTTP"
        proxy -> nmc "取台风列表与详情" "HTTP"
        proxy -> bigdatacloud "坐标反查" "HTTPS"
        smoke -> proxy "探活与首页检查" "HTTP"
        smoke -> omForecast "--remote 直连探测" "HTTPS"
        smoke -> omGeocode "--remote 直连探测" "HTTPS"
        smoke -> timer7 "--remote 直连探测" "HTTPS"
        smoke -> jma "--remote 直连探测" "HTTPS"
        smoke -> nsmc "--remote 直连探测" "HTTP"
        smoke -> nmc "--remote 直连探测" "HTTP"
        smoke -> bigdatacloud "--remote 直连探测" "HTTPS"
        smoke -> autonavi "--remote 直连探测" "HTTPS"
        regression -> spa "vm 沙箱执行真实 astro.js 并断言" "node:vm"
        regression -> proxy "vm 沙箱执行真实 server.js 并断言" "node:vm"

        // ---------------- 关系：L3 前端 ----------------

        shell -> forecast "Tab 生命周期 init/onLoc/onShow" "WH.modules"
        shell -> astro "Tab 生命周期 + 可见时 60s 刷新" "WH.modules"
        shell -> satellite "Tab 生命周期（未注册 onLoc）" "WH.modules"
        shell -> typhoon "Tab 生命周期；绘制读当前地点" "WH.modules"
        forecast -> shell "注册模块，用 WH.api/toast/palette" "window.WH"
        astro -> shell "注册模块，用 WH.api" "window.WH"
        satellite -> shell "注册模块，用 WH.api" "window.WH"
        typhoon -> shell "注册模块，用 WH.api" "window.WH"
        astro -> forecast "复用并回写共享预报态，避免重复请求" "内存态"
        forecast -> echarts "渲染逐日图与范围带" "本地库"
        shell -> leaflet "地点弹层选点地图" "本地库"
        typhoon -> leaflet "台风路径底图" "本地库"
        astro -> suncalc "日月出没/蒙影/月相本地计算" "本地库"
        shell -> autonavi "选点图瓦片直连" "HTTPS 直连"
        typhoon -> autonavi "路径图矢量/卫星瓦片直连" "HTTPS 直连"
        shell -> browserState "wh_theme/wh_loc/wh_saved/wh_autoloc" "localStorage"
        satellite -> browserState "wh_sat 区域/通道/帧数" "localStorage"
        seed -> browserState "写入演示地点与收藏后跳转；触发方式未确认" "localStorage"
        shell -> proxy "/api/status、geocode、reverse、cache/clear" "HTTP"
        forecast -> proxy "/api/forecast" "HTTP"
        astro -> proxy "/api/7timer 与 /api/forecast，单源重试 refresh=1" "HTTP"
        satellite -> proxy "/api/jma、/api/nsmc，帧图 /img" "HTTP"
        typhoon -> proxy "/api/typhoon/list 与 detail" "HTTP"

        // ---------------- 关系：L3 服务端 ----------------

        router -> staticFiles "非 API 请求" "进程内"
        router -> hOps "health / status / cache clear" "进程内"
        router -> hGeocode "/api/geocode" "进程内"
        router -> hReverse "/api/reverse" "进程内"
        router -> hForecast "/api/forecast" "进程内"
        router -> h7timer "/api/7timer" "进程内"
        router -> hJma "/api/jma" "进程内"
        router -> hNsmc "/api/nsmc" "进程内"
        router -> hTyphoon "/api/typhoon/*" "进程内"
        router -> hImg "/img" "进程内"
        staticFiles -> spa "读取 public/ 并流式返回" "Node fs"

        hForecast -> cacheStore "fc_<lat>_<lon> · TTL 600s" "进程内"
        h7timer -> cacheStore "st_<sha1> · TTL 2700s" "进程内"
        hJma -> cacheStore "jma_<area>_<band>_<n> · TTL 240s" "进程内"
        hNsmc -> cacheStore "nsmc_<src> · TTL 600s" "进程内"
        hImg -> cacheStore "img_<sha1> · TTL 30 天" "进程内"
        hTyphoon -> cacheStore "ty_list / ty_d_<id> · TTL 300s" "进程内"
        hGeocode -> cacheStore "geo_<sha1> · TTL 86400s" "进程内"
        hOps -> cacheStore "读统计；清空全部缓存文件" "进程内"
        cacheStore -> diskCache "读写 .body/.meta 与 mtime 清理" "Node fs"

        hForecast -> fetcher "逐模型抓取" "进程内"
        h7timer -> fetcher "抓取天文预报" "进程内"
        hNsmc -> fetcher "抓清单 · 超时 25s" "进程内"
        hImg -> fetcher "带 Referer · 超时 30s" "进程内"
        hTyphoon -> fetcher "nmcGet · 超时 25s" "进程内"
        hGeocode -> fetcher "抓搜索结果" "进程内"
        hReverse -> fetcher "抓反查结果" "进程内"
        hOps -> fetcher "读 srcStats 与 cacheInfo" "进程内"

        hForecast -> freshness "注入 fetchedAt 后再入缓存" "进程内"
        h7timer -> freshness "注入 fetchedAt" "进程内"
        hJma -> freshness "注入 fetchedAt" "进程内"
        hNsmc -> freshness "注入 fetchedAt" "进程内"
        hTyphoon -> freshness "注入 fetchedAt" "进程内"

        // handler → 真实上游（L3_ProxyComponents 视图不展开外部系统，
        // 完整对照见 evidence.md 第 3 节）
        hForecast -> omForecast "五模型 models= 逐个取" "HTTPS"
        h7timer -> timer7 "product=astro|civil" "HTTPS"
        hJma -> jma "清单本地推算，图像由 /img 取" "HTTPS"
        hNsmc -> nsmc "清单 XML 与缩略图" "HTTP"
        hImg -> jma "白名单域" "HTTPS"
        hImg -> nsmc "白名单域" "HTTP"
        hImg -> timer7 "白名单域；前端未见调用路径" "HTTPS"
        hTyphoon -> nmc "list_default 与 view_<id>" "HTTP"
        hGeocode -> omGeocode "name 查询" "HTTPS"
        hReverse -> bigdatacloud "reverse-geocode-client" "HTTPS"
    }

    views {

        systemContext wh "L1_SystemContext" "系统边界：本机使用者、仓库外的定时日报自动化、8 个外部数据源。高德瓦片由前端直连，其余全部经本地代理。" {
            include user dailyReport wh omForecast omGeocode timer7 jma nsmc nmc bigdatacloud autonavi
            autoLayout tb
        }

        container wh "L2_Containers" "本机运行单元与两处数据存储：磁盘缓存在服务端，地点/主题/收藏只在浏览器 localStorage。冒烟自检与回归测试是非运行时工具。" {
            include user dailyReport spa proxy diskCache browserState smoke regression
            include omForecast omGeocode timer7 jma nsmc nmc bigdatacloud autonavi
            autoLayout tb
        }

        component proxy "L3_ProxyComponents" "server.js 内部职责：路由 → 各源 handler → 共用抓取/缓存/新鲜度。hJma 不抓清单、hReverse 不写缓存且失败回 200，是两处刻意不对称。" {
            include router staticFiles cacheStore fetcher freshness
            include hForecast h7timer hJma hNsmc hImg hTyphoon hGeocode hReverse hOps
            include diskCache spa
            autoLayout tb
        }

        component spa "L3_SpaComponents" "public/ 前端：window.WH 是唯一共享总线；晴天钟与预报共享预报态；vendor 全本地；高德瓦片是唯一绕过代理的外呼；种子页触发方式未确认。" {
            include shell forecast astro satellite typhoon
            include echarts leaflet suncalc seed
            include proxy browserState autonavi
            autoLayout tb
        }

        styles {
            element "Person" {
                shape person
                background #08427b
                color #ffffff
            }
            element "Software System" {
                background #1168bd
                color #ffffff
            }
            element "Container" {
                background #438dd5
                color #ffffff
            }
            element "Component" {
                background #85bbf0
                color #000000
            }
            element "Database" {
                shape cylinder
                background #2f6f9f
                color #ffffff
            }
            element "External" {
                background #8a8a8a
                color #ffffff
            }
            element "Vendor" {
                background #cfe3f5
                color #000000
            }
            element "Tool" {
                background #6a9fd8
                color #ffffff
            }
            element "Unknown" {
                background #d9d2c5
                color #000000
                border dashed
            }
        }
    }
}
