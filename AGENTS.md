# AGENTS.md — 给 AI Agent 的使用规范

本文件面向**调用方是 AI Agent** 的场景：如何用这套只读接口取数，以及如何据此生成一份可信的天气简报。

人类用户请直接看 README；本机页面用户不需要读这份文档。

---

## 0. 一分钟上手

服务默认跑在 `http://127.0.0.1:8787`（仅本机回环，外部不可达）。

```bash
# 1) 城市名 → 坐标
curl "http://127.0.0.1:8787/api/v1/geocode?q=北京&limit=1"

# 2) 取预报（默认 72 小时 / 7 天，5 个模型共识）
curl "http://127.0.0.1:8787/api/v1/forecast?lat=39.9075&lon=116.3972&hours=24&days=3"

# 3) 先读目录，确认参数与单位
curl "http://127.0.0.1:8787/api/v1/catalog"
```

机器可读的接口文档在 `GET /llms.txt`；本文件是**行为规范**，两者互补。

---

## 1. 端点与参数

| 端点 | 参数 | 说明 |
|---|---|---|
| `GET /api/v1/catalog` | — | 端点、参数范围、模型、变量、单位、限制。**首次调用建议先读它** |
| `GET /api/v1/forecast` | `lat`、`lon`（必填）<br>`hours` 1–168，默认 72<br>`days` 1–16，默认 7<br>`models`，默认全部<br>`detail=0\|1`，默认 0 | 共识预报 |
| `GET /api/v1/geocode` | `q`（必填）<br>`limit` 1–10，默认 5 | 城市名 → 坐标 |
| `GET /llms.txt` | — | 接口文档（纯文本） |

`lat` / `lon` 严格校验：非数字、越界、缺失都返回 `400 invalid_latlon`。**不要用城市名直接请求 forecast。**

`models` 可选标签（精确匹配，逗号分隔）：`EC`、`GFS`、`ICON`、`CMA`、`GEM`。

代价参考：默认 72h/7d 约 33 KB；`detail=1` 约 89 KB（约为默认的 2.7 倍）。**只在确实需要逐模型原始值时才用 `detail=1`。**

---

## 2. 响应怎么读

### 2.1 `meta` — 先看这里再说话

| 字段 | 含义 | Agent 该怎么用 |
|---|---|---|
| `fetched_at` | 数据抓取时刻（ISO 8601 UTC） | 引用数据时带上它 |
| `age_seconds` | 距抓取的秒数 | **> 600 必须提示"数据可能不是最新"** |
| `stale` | `age_seconds > 600` 的布尔值 | 同上，优先用它 |
| `timezone` / `utc_offset_seconds` | 地点时区与偏移 | 描述时间时**只用这里**，不要自己按经纬度推算 |
| `units` | 各单位 | 输出必须带单位 |
| `models.available` / `models.missing` | 实际参与的模型 / 缺数据的模型 | `missing` 非空时必须在简报里说明 |
| `warnings` | 服务端已发现的问题（时区估算、模型缺失、数据偏旧） | **原样转述，不要吞掉** |

### 2.2 `now`

**当前/下一整点的预报值，不是实测。** 字段里带有 `note: "当前/下一整点预报值，非实测"`。

字段与 `hourly[]` 单行相同（见下）。

### 2.3 `hourly[]`

每个元素一行，字段：

```
time（带偏移的 ISO，如 2026-12-06T14:00:00+08:00）
temperature_c / feels_like_c                    °C
precipitation_mm                                 mm（模型间取中位数）
precipitation_probability_pct                    %（模型间取平均）
wind_speed_ms / wind_gust_ms                     m/s
wind_direction_deg / wind_direction              度 / 中文方位
cloud_cover_pct / humidity_pct                   %
pressure_hpa                                     hPa
visibility_km                                    km
weather_code / weather                           WMO 代码 / 中文天气
model_spread { temperature_c, precipitation_mm } 模型间离散度
models_n                                         参与该时刻的模型数
```

**共识值已经是聚合结果**（温度均值、降水中位数、概率均值）。**不要再自行平均或加权。**

### 2.4 `daily[]`

```
date / weekday            2026-12-06 / 周六
weather_code / weather
temperature_max_c / temperature_min_c      °C
precipitation_mm                           mm（中位数）
precipitation_probability_pct              %
wind_max_ms                                m/s
temperature_spread_c                       模型间最高温差（°C）
precipitation_spread_mm                    模型间降水量差（mm）
divergent                                  布尔：该日模型分歧是否显著
models_n
```

### 2.5 `brief` — 服务端已生成的简报素材

```
text            一段中文简体简报（可直接引用或改写）
rain_episodes   降水时段列表
temperature     气温概要
trend           趋势
divergences[]   { date, temperature_spread_c, precipitation_spread_mm, reason }
wind_alert      { max_wind_ms, time, beaufort } 或 null
```

**优先用 `brief`**：它由确定性规则生成，已经把"分歧""风力较大""降水时段"这些判断做完。你自己再从 `hourly` / `daily` 里挑数时，容易与它冲突。

---

## 3. 如何生成一份天气简报

### 3.1 流程

```
① 需要城市名 → /api/v1/geocode 拿 lat/lon（不要手填坐标猜城市）
② /api/v1/forecast?lat=..&lon=..&hours=24&days=3
③ 读 meta（时区/年龄/warnings/缺失模型）
④ 以 brief 为骨架；brief 没覆盖的点再从 hourly/daily 取
⑤ 按下面模板输出
```

### 3.2 六条必须遵守的规则

1. **时间只用 `meta.timezone`**，表达成"今天 14 点""明天夜间"，不要写 UTC，也不要自己换算时差。
2. **`now` 必须注明是预报值**，例如"当前整点预报约 0.6°C"，**不能**说"现在实测 0.6°C"。
3. **数据超过 10 分钟要说**：`meta.stale` 为真时加一句"数据抓取于 N 分钟前，仅供参考"。
4. **有分歧就要说**：`daily[].divergent` 为真或 `brief.divergences` 非空时，明确写出"各模型对某日分歧较大（温差 X°C），以临近预报为准"，**不要给单一确定数字**。
5. **单位不能省**：°C、mm、%、m/s、hPa、km。
6. **不许编造**：`models.missing` 非空、`warnings` 非空、`brief` 没提到的结论，都不要自己补。没有依据就省略。

### 3.3 输出模板

```
【地点】北京（39.9075, 116.3972）· 未来 24 小时 / 3 天
【数据】抓取于 2026-12-06 12:03（约 3 分钟前），5 个模型共识，数据完整

概况：今天夜间至明天凌晨有降水（约 8 mm），累计雨量不大。
气温：今明两天 -3~3°C；后天开始降温，日最高气温下降约 5°C。
降水：主要时段在 22 点至次日 4 点，中位降水量 8 mm，概率 60%~80%。
风：明天下午风力较大，可达 6 级（12.4 m/s）。
分歧：各模型对后天分歧较大（最高气温相差 6°C），请以临近预报为准。
```

**结构固定为：地点+时间范围 → 数据来源与新鲜度 → 概况 → 气温 → 降水 → 风（有才写）→ 分歧（有才写）。**
短请求就砍掉"降水/风"里没有内容的部分，不要为了凑格式编内容。

### 3.4 正例 / 反例

| ❌ 错误写法 | ✅ 正确写法 | 错在哪 |
|---|---|---|
| "现在北京 0.6°C，正在下雪" | "当前整点预报约 0.6°C（预报值）" | 把预报当实测 |
| "明天 5°C" | "明天最高 5°C，最低 -2°C" | 单值含糊，缺少口径 |
| "后天 12°C" | "后天最高 12°C，但各模型分歧 6°C，以临近预报为准" | 无视分歧 |
| "降雨概率 70%" | "降水概率 70%，中位降水量 3 mm" | 概率不等于雨量 |
| "风速 5" | "风速 5 m/s（3 级）" | 缺单位 |
| "UTC 06:00 有雨" | "14 点前后有雨" | 用了错误时区 |

---

## 4. 错误码与处置

错误响应统一为：

```json
{ "ok": false, "error": { "code": "invalid_latlon", "message": "…", "details": { } } }
```

| HTTP | code | 含义 | 该怎么办 |
|---|---|---|---|
| 400 | `invalid_latlon` | lat/lon 缺失、非数字或越界 | **修参数，不要重试** |
| 400 | `invalid_param` | hours/days/limit 越界 | 修到范围内 |
| 400 | `invalid_models` | 模型标签不认识 | 只用 `details.allowed` 里的 |
| 400 | `invalid_query` | geocode 缺 `q` | 补参数 |
| 404 | `not_found` | 未知 v1 路径 | 查 catalog |
| 502 | `upstream_error` | 上游天气源异常 | 可重试 1–2 次，仍失败就如实告知用户 |
| 502 | `no_model_data` | 所有模型都没数据 | 换坐标或稍后再试，不要编造 |
| 502 | `local_service_unavailable` | 本机服务不可达 | 检查服务是否启动，不要死循环重试 |
| 504 | `upstream_timeout` | 上游超时 | 退避后重试一次，仍失败则告知 |
| 503 | `agent_api_unavailable` | v1 被禁用（agent-api.js 加载失败） | **不要重试**，降级到正常对话 |
| 500 | `internal_error` | 未预期异常 | 重试一次；再失败就如实报告 |

**重试纪律**：同一请求最多 2 次，退避 ≥ 2 秒；`404` / `400` / `503` 永不重试。

---

## 5. 反模式清单

- ❌ 拿 `now` 当实况播报（它不是观测）
- ❌ 自己按经纬度算时区、把 UTC 当本地时间
- ❌ 对已聚合的共识值再做平均
- ❌ 忽略 `divergent` / `model_spread`，输出单一确定数字
- ❌ 忽略 `meta.warnings`
- ❌ 用 `detail=1` 拉全量只为看一眼温度
- ❌ 用户只问"明天冷不冷"却输出七天全文
- ❌ 接口报错时编一个天气糊弄过去

---

## 6. 边界与限制

- **只读**：没有写入、没有强制刷新。数据新鲜度由服务端缓存决定（预报约 10 分钟，晴天钟约 45 分钟）。
- **仅本机**：绑定 `127.0.0.1`，未做鉴权与限流，**不要把它暴露到公网**。
- **不提供**：实况观测、历史数据、空气质量、预警发布。需要这些请另找数据源，不要从本接口推断。
- **模型口径**：5 个数值模式（EC / GFS / ICON / CMA / GEM）的共识，不是官方预报，不能代表气象部门结论。
