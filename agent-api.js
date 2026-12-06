/**
 * weather-hub · Agent API v1（只读）
 *
 * 设计约束：
 * - 不修改旧 /api/* 的行为；v1 通过本机回环调用旧接口，复用其缓存与数据源统计。
 * - 不新增依赖。
 * - 输出统一：ISO 8601 带偏移、统一单位、统一错误结构、带 fetched_at/age_seconds。
 */
'use strict';

const MODELS = [
  { id: 'ecmwf_ifs025', label: 'EC', name: 'ECMWF 欧洲中期' },
  { id: 'gfs_seamless', label: 'GFS', name: 'GFS 美国' },
  { id: 'icon_global', label: 'ICON', name: 'ICON 德国' },
  { id: 'cma_grapes_global', label: 'CMA', name: 'CMA 中国' },
  { id: 'gem_seamless', label: 'GEM', name: 'GEM 加拿大' },
];

const MODEL_LABELS = MODELS.map((m) => m.label);

const UNITS = {
  temperature: '°C',
  feels_like: '°C',
  precipitation: 'mm',
  precipitation_probability: '%',
  wind_speed: 'm/s',
  wind_gust: 'm/s',
  wind_direction: 'deg',
  cloud_cover: '%',
  humidity: '%',
  pressure: 'hPa',
  visibility: 'km',
};

const VARIABLES = [
  { key: 'temperature_c', unit: '°C', source: 'temperature_2m' },
  { key: 'feels_like_c', unit: '°C', source: 'apparent_temperature' },
  { key: 'precipitation_mm', unit: 'mm', source: 'precipitation' },
  { key: 'precipitation_probability_pct', unit: '%', source: 'precipitation_probability' },
  { key: 'wind_speed_ms', unit: 'm/s', source: 'wind_speed_10m' },
  { key: 'wind_gust_ms', unit: 'm/s', source: 'wind_gusts_10m' },
  { key: 'wind_direction_deg', unit: 'deg', source: 'wind_direction_10m' },
  { key: 'cloud_cover_pct', unit: '%', source: 'cloud_cover' },
  { key: 'humidity_pct', unit: '%', source: 'relative_humidity_2m' },
  { key: 'pressure_hpa', unit: 'hPa', source: 'surface_pressure' },
  { key: 'visibility_km', unit: 'km', source: 'visibility' },
];

const LIMITS = {
  hours: { min: 1, max: 168, default: 72 },
  days: { min: 1, max: 16, default: 7 },
  geocodeLimit: { min: 1, max: 10, default: 5 },
};

const WMO_TEXT = {
  0: '晴', 1: '晴间多云', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '小毛毛雨', 53: '毛毛雨', 55: '浓毛毛雨',
  56: '冻毛毛雨', 57: '强冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '小阵雨', 81: '阵雨', 82: '强阵雨',
  85: '小阵雪', 86: '阵雪',
  95: '雷暴', 96: '雷暴伴冰雹', 99: '强雷暴冰雹',
};

const RAIN_LEVELS = [[250, '特大暴雨'], [100, '大暴雨'], [50, '暴雨'], [25, '大雨'], [10, '中雨'], [0.1, '小雨']];
const DIRS8 = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const DAY_MS = 864e5;

class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/* ============================== 参数 ============================== */

function numParam(q, name) {
  if (!q || !q.has(name)) return null;
  const raw = String(q.get(name)).trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}

function parseLatLon(q) {
  const lat = numParam(q, 'lat');
  const lon = numParam(q, 'lon');
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new ApiError(400, 'invalid_latlon', '必须提供数值型 lat 和 lon', { lat: 'number', lon: 'number' });
  }
  if (lat < -90 || lat > 90) throw new ApiError(400, 'invalid_latlon', 'lat 必须在 -90 到 90 之间', { lat: [-90, 90] });
  if (lon < -180 || lon > 180) throw new ApiError(400, 'invalid_latlon', 'lon 必须在 -180 到 180 之间', { lon: [-180, 180] });
  return { lat, lon };
}

function intParam(q, name, def, min, max) {
  const raw = q ? q.get(name) : null;
  if (raw == null || String(raw).trim() === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ApiError(400, 'invalid_param', `${name} 必须是 ${min}–${max} 的整数`, { param: name, min, max });
  }
  return n;
}

function parseModels(q) {
  const raw = (q && q.get('models')) || 'all';
  if (!raw || raw.trim().toLowerCase() === 'all') return { all: true, labels: null };
  const labels = raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const unknown = labels.filter((l) => !MODEL_LABELS.includes(l));
  if (unknown.length) {
    throw new ApiError(400, 'invalid_models', '未知模型：' + unknown.join(', '), { allowed: MODEL_LABELS });
  }
  if (!labels.length) return { all: true, labels: null };
  return { all: false, labels: [...new Set(labels)] };
}

/* ============================== 时间 ============================== */

const fmtCache = new Map();

function formatterFor(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    }));
  }
  return fmtCache.get(tz);
}

function partsAt(epochMs, tz) {
  const parts = formatterFor(tz).formatToParts(new Date(epochMs));
  const get = (t) => {
    const p = parts.find((x) => x.type === t);
    return p ? p.value : '';
  };
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    second: Number(get('second')),
    offsetName: get('timeZoneName'),
  };
}

function utcParts(epochMs) {
  const d = new Date(epochMs);
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
  };
}

function offsetFromName(name) {
  if (!name || /^(GMT|UTC)$/i.test(name)) return 0;
  const m = /^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(name);
  if (!m) return 0;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * ((Number(m[2]) * 3600) + (Number(m[3] || 0) * 60));
}

function offsetSecondsAt(epochMs, tz) {
  try {
    return offsetFromName(partsAt(epochMs, tz).offsetName);
  } catch {
    return null;
  }
}

function makeTimeCtx(tz, lon) {
  if (tz) {
    try {
      offsetSecondsAt(Date.now(), tz);
      return { tz, estimated: false, fixedOffset: null };
    } catch {}
  }
  return { tz: null, estimated: true, fixedOffset: Math.round(Number(lon || 0) / 15) * 3600 };
}

function offsetAt(epochMs, ctx) {
  if (ctx.tz) {
    const off = offsetSecondsAt(epochMs, ctx.tz);
    return off == null ? (ctx.fixedOffset || 0) : off;
  }
  return ctx.fixedOffset || 0;
}

const p2 = (n) => String(n).padStart(2, '0');

function fmtOffset(seconds) {
  const sign = seconds < 0 ? '-' : '+';
  const a = Math.abs(seconds);
  return `${sign}${p2(Math.floor(a / 3600))}:${p2(Math.floor((a % 3600) / 60))}`;
}

function localParts(epochMs, ctx) {
  if (ctx.tz) return partsAt(epochMs, ctx.tz);
  return utcParts(epochMs + (ctx.fixedOffset || 0) * 1000);
}

function localDateAt(epochMs, ctx) {
  const p = localParts(epochMs, ctx);
  return `${p.year}-${p2(p.month)}-${p2(p.day)}`;
}

function localNow(epochMs, ctx) {
  const p = localParts(epochMs, ctx);
  return `${p.year}-${p2(p.month)}-${p2(p.day)}T${p2(p.hour)}:${p2(p.minute)}`;
}

function parseLocal(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(str || ''));
  if (!m) return null;
  return {
    year: Number(m[1]), month: Number(m[2]), day: Number(m[3]),
    hour: Number(m[4] || 0), minute: Number(m[5] || 0), second: Number(m[6] || 0),
  };
}

function localToIso(str, ctx) {
  const p = parseLocal(str);
  if (!p) return null;
  const base = `${p.year}-${p2(p.month)}-${p2(p.day)}T${p2(p.hour)}:${p2(p.minute)}:${p2(p.second)}`;
  if (ctx.tz) {
    const guess = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    let off = offsetAt(guess, ctx);
    let epoch = guess - off * 1000;
    const off2 = offsetAt(epoch, ctx);
    if (off2 !== off) {
      off = off2;
      epoch = guess - off * 1000;
    }
    return { iso: base + fmtOffset(off), epoch, offset: off };
  }
  const off = ctx.fixedOffset || 0;
  return { iso: base + fmtOffset(off), epoch: Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - off * 1000, offset: off };
}

function dateDiff(a, b) {
  return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / DAY_MS);
}

function dayLabel(date, today) {
  const k = dateDiff(date, today);
  if (k === 0) return '今天';
  if (k === 1) return '明天';
  if (k === 2) return '后天';
  return '周' + WEEK[new Date(date + 'T00:00:00Z').getUTCDay()];
}

function bucketFromIso(iso, today) {
  const date = iso.slice(0, 10);
  const h = Number(iso.slice(11, 13));
  const part = h < 6 ? '凌晨' : h < 12 ? '上午' : h < 18 ? '下午' : '夜间';
  return dayLabel(date, today) + part;
}

/* ============================== 统计 ============================== */

const nums = (arr) => arr.filter((x) => x != null && Number.isFinite(x));

function round(n, digits = 1) {
  if (n == null || !Number.isFinite(n)) return null;
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

function mean(arr) {
  const v = nums(arr);
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
}

function median(arr) {
  const v = nums(arr).sort((a, b) => a - b);
  return v.length ? v[(v.length - 1) >> 1] : null;
}

function spread(arr) {
  const v = nums(arr);
  return v.length > 1 ? Math.max(...v) - Math.min(...v) : 0;
}

function modeCode(arr) {
  const counts = new Map();
  for (const c of arr) {
    if (c == null) continue;
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  let best = null;
  for (const [code, n] of counts) {
    if (!best || n > best.n) best = { code, n };
  }
  return best ? best.code : null;
}

function dirText(deg) {
  if (deg == null) return '';
  return DIRS8[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

function dirMean(degs) {
  const v = nums(degs);
  if (!v.length) return null;
  let x = 0, y = 0;
  for (const d of v) {
    const r = d * Math.PI / 180;
    x += Math.sin(r);
    y += Math.cos(r);
  }
  return ((Math.atan2(x / v.length, y / v.length) * 180 / Math.PI) + 360) % 360;
}

function beaufort(ms) {
  if (ms == null) return '';
  const t = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];
  for (let i = 0; i < t.length; i++) if (ms < t[i]) return i;
  return 12;
}

function rainLevel(mm) {
  return (RAIN_LEVELS.find(([t]) => mm >= t) || [0, '无降水'])[1];
}

function isDivDay(e) {
  return e.n > 1 && (e.tSpread >= 4 || (e.prMax >= 5 && e.prMin < 1));
}

/* ============================== 预报构建 ============================== */

function valueAt(model, idx, key) {
  if (idx == null || !model.hourly || !model.hourly[key]) return null;
  const v = model.hourly[key][idx];
  return v == null || !Number.isFinite(v) ? null : v;
}

function visibilityKm(model, idx) {
  const v = valueAt(model, idx, 'visibility');
  if (v == null) return null;
  return model.hourly_units && model.hourly_units.visibility === 'm' ? v / 1000 : v;
}

function buildHourlyRows(chosen, indexes, axisTimes, start, count, ctx) {
  const rows = [];
  for (let i = start; i < Math.min(axisTimes.length, start + count); i++) {
    const t = axisTimes[i];
    const temp = [], feels = [], precip = [], prob = [], wind = [], gust = [];
    const dirs = [], cloud = [], humidity = [], pressure = [], visibility = [], codes = [];
    for (const m of chosen) {
      const idx = indexes.get(m.label).get(t);
      if (idx == null) continue;
      const push = (arr, v) => { if (v != null && Number.isFinite(v)) arr.push(v); };
      push(temp, valueAt(m, idx, 'temperature_2m'));
      push(feels, valueAt(m, idx, 'apparent_temperature'));
      push(precip, valueAt(m, idx, 'precipitation'));
      push(prob, valueAt(m, idx, 'precipitation_probability'));
      push(wind, valueAt(m, idx, 'wind_speed_10m'));
      push(gust, valueAt(m, idx, 'wind_gusts_10m'));
      push(dirs, valueAt(m, idx, 'wind_direction_10m'));
      push(cloud, valueAt(m, idx, 'cloud_cover'));
      push(humidity, valueAt(m, idx, 'relative_humidity_2m'));
      push(pressure, valueAt(m, idx, 'surface_pressure'));
      const vis = visibilityKm(m, idx);
      if (vis != null) visibility.push(vis);
      const code = valueAt(m, idx, 'weather_code');
      if (code != null) codes.push(code);
    }
    if (!temp.length && !precip.length && !prob.length && !wind.length) continue;
    const iso = localToIso(t, ctx);
    if (!iso) continue;
    const code = modeCode(codes);
    const wd = dirMean(dirs);
    const row = {
      time: iso.iso,
      temperature_c: round(mean(temp)),
      feels_like_c: round(mean(feels)),
      precipitation_mm: round(median(precip)),
      precipitation_probability_pct: round(mean(prob), 0),
      wind_speed_ms: round(mean(wind)),
      wind_gust_ms: round(mean(gust)),
      wind_direction_deg: wd == null ? null : Math.round(wd),
      wind_direction: dirText(wd),
      cloud_cover_pct: round(mean(cloud), 0),
      humidity_pct: round(mean(humidity), 0),
      pressure_hpa: round(mean(pressure)),
      visibility_km: round(mean(visibility)),
      weather_code: code,
      weather: code == null ? '' : (WMO_TEXT[code] || ''),
      model_spread: {
        temperature_c: round(spread(temp)),
        precipitation_mm: round(spread(precip)),
      },
      models_n: temp.length || wind.length || precip.length || prob.length,
    };
    Object.defineProperty(row, '_t', { value: t, enumerable: false });
    rows.push(row);
  }
  return rows;
}

function buildDailyRows(chosen, today, maxDays) {
  const map = new Map();
  for (const m of chosen) {
    const d = m.daily;
    if (!d || !d.time) continue;
    d.time.forEach((date, i) => {
      if (date < today) return;
      let e = map.get(date);
      if (!e) {
        e = { date, tmax: [], tmin: [], precip: [], prob: [], wind: [], codes: [], sunrise: null, sunset: null };
        map.set(date, e);
      }
      const push = (arr, v) => { if (v != null && Number.isFinite(v)) arr.push(v); };
      push(e.tmax, d.temperature_2m_max ? d.temperature_2m_max[i] : null);
      push(e.tmin, d.temperature_2m_min ? d.temperature_2m_min[i] : null);
      push(e.precip, d.precipitation_sum ? d.precipitation_sum[i] : null);
      push(e.prob, d.precipitation_probability_max ? d.precipitation_probability_max[i] : null);
      push(e.wind, d.wind_speed_10m_max ? d.wind_speed_10m_max[i] : null);
      if (d.weather_code && d.weather_code[i] != null) e.codes.push(d.weather_code[i]);
      if (!e.sunrise && d.sunrise && d.sunrise[i]) e.sunrise = d.sunrise[i];
      if (!e.sunset && d.sunset && d.sunset[i]) e.sunset = d.sunset[i];
    });
  }
  return [...map.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, maxDays)
    .map((e) => {
      const tmax = mean(e.tmax);
      const tmin = mean(e.tmin);
      const precip = median(e.precip);
      const n = e.tmax.length;
      const prMin = nums(e.precip).length ? Math.min(...nums(e.precip)) : null;
      const prMax = nums(e.precip).length ? Math.max(...nums(e.precip)) : null;
      const tSpread = spread(e.tmax);
      const code = modeCode(e.codes);
      const row = {
        date: e.date,
        weekday: '周' + WEEK[new Date(e.date + 'T00:00:00Z').getUTCDay()],
        weather_code: code,
        weather: code == null ? '' : (WMO_TEXT[code] || ''),
        temperature_max_c: round(tmax),
        temperature_min_c: round(tmin),
        precipitation_mm: round(precip),
        precipitation_probability_pct: round(mean(e.prob), 0),
        wind_max_ms: round(mean(e.wind)),
        temperature_spread_c: round(tSpread),
        precipitation_spread_mm: prMax != null && prMin != null ? round(prMax - prMin) : 0,
        divergent: isDivDay({ n, tSpread, prMax: prMax == null ? 0 : prMax, prMin: prMin == null ? 0 : prMin }),
        models_n: n,
      };
      Object.defineProperty(row, '_prMin', { value: prMin, enumerable: false });
      Object.defineProperty(row, '_prMax', { value: prMax, enumerable: false });
      return row;
    });
}

function buildBrief(hourly72, dailyAll, today, ctx) {
  const episodes = [];
  let cur = null;
  for (let i = 0; i < hourly72.length; i++) {
    const rainy = (hourly72[i].precipitation_mm || 0) >= 0.2;
    if (rainy) cur = cur ? { s: cur.s, e: i } : { s: i, e: i };
    else if (cur && i - cur.e > 2) { episodes.push(cur); cur = null; }
  }
  if (cur) episodes.push(cur);

  const eps = episodes.map((ep) => {
    let total = 0, peak = 0;
    for (let i = ep.s; i <= ep.e; i++) {
      const v = hourly72[i].precipitation_mm || 0;
      total += v;
      peak = Math.max(peak, v);
    }
    return { ...ep, total, peak };
  }).filter((ep) => (ep.e - ep.s + 1) >= 2 || ep.peak >= 1).slice(0, 5);

  const rainEpisodes = eps.map((ep) => {
    const a = hourly72[ep.s].time;
    const b = hourly72[ep.e].time;
    const la = bucketFromIso(a, today);
    const lb = bucketFromIso(b, today);
    return {
      start: a,
      end: b,
      total_mm: Number(ep.total.toFixed(1)),
      peak_mm: Number(ep.peak.toFixed(1)),
      label: la === lb ? la : `${la}至${lb}`,
    };
  });

  const sentences = [];
  if (rainEpisodes.length) {
    const parts = rainEpisodes.slice(0, 2).map((ep) => {
      const word = ep.total_mm >= 25 ? '降水量较大' : ep.peak_mm >= 4 ? '降水较急' : ep.peak_mm < 1 ? '零星降水' : '有降水';
      return `${ep.label}${word}（约 ${Math.round(ep.total_mm)} mm）`;
    });
    sentences.push(parts.join('，') + '。');
  } else {
    sentences.push('未来 72 小时各模型均无明显降水。');
  }

  const d0 = dailyAll[0];
  const d1 = dailyAll[1];
  let temperature = null;
  let trend = null;
  if (d0 && d0.temperature_min_c != null && d0.temperature_max_c != null) {
    const lo = d1 && d1.temperature_min_c != null ? Math.min(d0.temperature_min_c, d1.temperature_min_c) : d0.temperature_min_c;
    const hi = d1 && d1.temperature_max_c != null ? Math.max(d0.temperature_max_c, d1.temperature_max_c) : d0.temperature_max_c;
    temperature = {
      today_min_c: round(d0.temperature_min_c),
      today_max_c: round(d0.temperature_max_c),
      tomorrow_min_c: d1 ? round(d1.temperature_min_c) : null,
      tomorrow_max_c: d1 ? round(d1.temperature_max_c) : null,
    };
    let t = `今明两天 ${Math.round(lo)}~${Math.round(hi)}°C`;

    const seq = dailyAll.slice(0, 8).map((d) => d.temperature_max_c);
    let big = null;
    for (let i = 1; i < seq.length; i++) {
      if (seq[i] == null || seq[i - 1] == null) continue;
      const delta = seq[i] - seq[i - 1];
      if (!big || Math.abs(delta) > Math.abs(big.delta)) big = { i, delta };
    }
    if (big && Math.abs(big.delta) >= 4) {
      const d = dailyAll[big.i];
      trend = {
        date: d.date,
        delta_c: Number(big.delta.toFixed(1)),
        direction: big.delta < 0 ? '降温' : '升温',
      };
      t += `，${dayLabel(d.date, today)}${big.delta < 0 ? '降温' : '升温'}明显（日最高气温${big.delta < 0 ? '下降' : '上升'}约 ${Math.abs(big.delta).toFixed(0)}°C）`;
    }
    sentences.push(t + '。');
  }

  const divergences = dailyAll.slice(0, 7).filter((d) => d.divergent).map((d) => {
    const parts = [];
    if (d.temperature_spread_c >= 4) parts.push(`最高气温相差 ${d.temperature_spread_c.toFixed(0)}°C`);
    const prMin = d._prMin;
    const prMax = d._prMax;
    if (prMax != null && prMin != null && prMax >= 5 && prMin < 1) {
      parts.push(`降水 ${Math.round(prMin)}~${Math.round(prMax)} mm`);
    }
    return { date: d.date, temperature_spread_c: round(d.temperature_spread_c), precipitation_spread_mm: round(d.precipitation_spread_mm), reason: parts.join('，') };
  });
  if (divergences.length) {
    const d = divergences[0];
    sentences.push(`各模式对${dayLabel(d.date, today)}分歧较大（${d.reason}），请以临近预报为准。`);
  }

  let windAlert = null;
  let wmax = null;
  for (const r of hourly72) {
    if (r.wind_speed_ms != null && (!wmax || r.wind_speed_ms > wmax.wind_speed_ms)) wmax = r;
  }
  if (wmax && wmax.wind_speed_ms >= 10.8) {
    windAlert = {
      max_wind_ms: Number(wmax.wind_speed_ms.toFixed(1)),
      time: wmax.time,
      beaufort: beaufort(wmax.wind_speed_ms),
    };
    sentences.push(`${bucketFromIso(wmax.time, today)}风力较大，可达 ${beaufort(wmax.wind_speed_ms)} 级。`);
  }

  return {
    text: sentences.join(''),
    rain_episodes: rainEpisodes,
    temperature,
    trend,
    divergences,
    wind_alert: windAlert,
  };
}

function buildForecastV1(old, opts) {
  const nowMs = opts.nowMs || Date.now();
  const all = Array.isArray(old.models) ? old.models : [];
  const available = all.filter((m) => m && !m.error && m.hourly && m.hourly.time && m.hourly.time.length);
  const requested = opts.models && opts.models.length ? opts.models : null;
  const chosen = requested ? available.filter((m) => requested.includes(m.label)) : available;

  if (!chosen.length) {
    throw new ApiError(502, 'no_model_data', '所有模型均无可用数据', {
      models: all.map((m) => ({ label: m.label, error: m.error || 'unavailable' })),
    });
  }

  const missing = requested
    ? requested.filter((l) => !available.some((m) => m.label === l)).map((label) => {
      const raw = all.find((m) => m.label === label);
      return { label, error: (raw && raw.error) || 'unavailable' };
    })
    : all.filter((m) => m.error).map((m) => ({ label: m.label, error: m.error }));

  const tz = (chosen.find((m) => m.timezone) || {}).timezone || null;
  const ctx = makeTimeCtx(tz, opts.lon);
  const fetchedAt = Number.isFinite(old.fetchedAt) ? old.fetchedAt : nowMs;
  const ageSeconds = Math.max(0, Math.round((nowMs - fetchedAt) / 1000));
  const today = localDateAt(nowMs, ctx);
  const nowLocal = localNow(nowMs, ctx);

  let axis = chosen[0];
  for (const m of chosen) if (m.hourly.time.length > axis.hourly.time.length) axis = m;
  const indexes = new Map(chosen.map((m) => [m.label, new Map(m.hourly.time.map((t, i) => [t, i]))]));

  let start = axis.hourly.time.findIndex((t) => t >= nowLocal);
  if (start < 0) start = 0;
  const wantRows = Math.min(168, Math.max(opts.hours, 72));
  const rowsAll = buildHourlyRows(chosen, indexes, axis.hourly.time, start, wantRows, ctx);
  const hourly = rowsAll.slice(0, opts.hours);
  const briefRows = rowsAll.slice(0, 72);

  const dailyAll = buildDailyRows(chosen, today, 16);
  const daily = dailyAll.slice(0, opts.days);
  const brief = buildBrief(briefRows, dailyAll, today, ctx);

  let byModel;
  if (opts.detail) {
    const detailFields = [
      ['temperature_2m', 'temperature_c'],
      ['precipitation', 'precipitation_mm'],
      ['precipitation_probability', 'precipitation_probability_pct'],
      ['wind_speed_10m', 'wind_speed_ms'],
      ['cloud_cover', 'cloud_cover_pct'],
    ];
    byModel = {};
    for (const m of chosen) {
      byModel[m.label] = hourly.map((row) => {
        const idx = indexes.get(m.label).get(row._t);
        const out = { time: row.time };
        for (const [src, key] of detailFields) out[key] = idx == null ? null : valueAt(m, idx, src);
        return out;
      });
    }
  }

  const warnings = [];
  if (ctx.estimated) warnings.push('时区缺失，已按经度估算偏移');
  if (missing.length) warnings.push('部分模型不可用：' + missing.map((m) => m.label).join(', '));
  if (ageSeconds > 600) warnings.push('数据已超过 10 分钟；v1 不提供强制刷新');

  const nowRow = hourly[0] || null;
  const now = nowRow ? {
    ...nowRow,
    note: '当前/下一整点预报值，非实测',
  } : null;

  return {
    ok: true,
    meta: {
      endpoint: '/api/v1/forecast',
      generated_at: new Date(nowMs).toISOString(),
      fetched_at: new Date(fetchedAt).toISOString(),
      age_seconds: ageSeconds,
      stale: ageSeconds > 600,
      location: { lat: opts.lat, lon: opts.lon },
      timezone: tz,
      utc_offset_seconds: offsetAt(nowMs, ctx),
      units: UNITS,
      models: {
        requested: requested || 'all',
        available: chosen.map((m) => m.label),
        missing,
      },
      sources: [{ name: 'Open-Meteo', models: chosen.map((m) => m.label) }],
      warnings,
    },
    now,
    hourly,
    daily,
    brief,
    ...(opts.detail ? { by_model: byModel } : {}),
  };
}

/* ============================== 目录 ============================== */

function catalog(port) {
  return {
    ok: true,
    version: '1',
    read_only: true,
    base_url: `http://127.0.0.1:${port}`,
    generated_at: new Date().toISOString(),
    docs: { llms: '/llms.txt', catalog: '/api/v1/catalog' },
    conventions: {
      time: 'ISO 8601 with UTC offset, e.g. 2026-12-06T14:00:00+08:00',
      fetched_at: 'ISO 8601 UTC; age_seconds is seconds since data was fetched',
      units: UNITS,
      errors: 'HTTP 400/404/502/504/500 with { ok:false, error:{ code, message } }',
      old_api: 'The existing /api/* endpoints remain for the browser UI; use /api/v1/* for agents.',
    },
    limits: LIMITS,
    models: MODELS,
    variables: VARIABLES,
    endpoints: [
      {
        method: 'GET',
        path: '/api/v1/forecast',
        params: {
          lat: { type: 'number', required: true, min: -90, max: 90 },
          lon: { type: 'number', required: true, min: -180, max: 180 },
          hours: { type: 'integer', default: 72, min: 1, max: 168 },
          days: { type: 'integer', default: 7, min: 1, max: 16 },
          models: { type: 'string', default: 'all', example: 'EC,GFS' },
          detail: { type: '0|1', default: '0', description: '1 adds by_model hourly arrays' },
        },
        returns: ['meta', 'now', 'hourly[]', 'daily[]', 'brief', 'by_model?'],
      },
      {
        method: 'GET',
        path: '/api/v1/geocode',
        params: {
          q: { type: 'string', required: true, example: '北京' },
          limit: { type: 'integer', default: 5, min: 1, max: 10 },
        },
        returns: ['meta', 'results[]'],
      },
      { method: 'GET', path: '/api/v1/catalog', params: {}, returns: ['endpoints', 'models', 'variables', 'limits'] },
    ],
    examples: [
      '/api/v1/forecast?lat=39.9075&lon=116.39723&hours=24&days=3',
      '/api/v1/forecast?lat=40.7128&lon=-74.0060&models=EC,GFS',
      '/api/v1/geocode?q=北京&limit=3',
    ],
  };
}

/* ============================== 本机取数 ============================== */

async function fetchLocal(port, path, params, timeoutMs) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v != null) qs.set(k, String(v));
  }
  const url = `http://127.0.0.1:${port}${path}${qs.toString() ? '?' + qs.toString() : ''}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs || 30000);
  let res;
  try {
    res = await fetch(url, { signal: ctl.signal });
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === 'AbortError') throw new ApiError(504, 'upstream_timeout', `本机旧接口超时（${(timeoutMs || 30000) / 1000}s）`);
    throw new ApiError(502, 'local_service_unavailable', '本机旧接口不可用：' + (e && e.message ? e.message : e));
  }
  clearTimeout(timer);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

/* ============================== 路由处理 ============================== */

async function handleForecastV1(res, q, ctx) {
  const { lat, lon } = parseLatLon(q);
  const hours = intParam(q, 'hours', LIMITS.hours.default, LIMITS.hours.min, LIMITS.hours.max);
  const days = intParam(q, 'days', LIMITS.days.default, LIMITS.days.min, LIMITS.days.max);
  const modelSel = parseModels(q);
  const detail = q.get('detail') === '1';

  const old = await fetchLocal(ctx.port, '/api/forecast', { lat, lon }, 90000);
  if (old.status !== 200 || !old.json || old.json.ok === false) {
    const message = (old.json && old.json.error) || `旧预报接口返回 ${old.status}`;
    throw new ApiError(502, 'upstream_error', message);
  }

  const payload = buildForecastV1(old.json, {
    lat, lon, hours, days,
    models: modelSel.labels,
    detail,
  });
  ctx.sendJSON(res, 200, payload);
}

async function handleGeocodeV1(res, q, ctx) {
  const query = String(q.get('q') || '').trim();
  if (!query) throw new ApiError(400, 'invalid_query', '必须提供 q（城市名）');
  const limit = intParam(q, 'limit', LIMITS.geocodeLimit.default, LIMITS.geocodeLimit.min, LIMITS.geocodeLimit.max);

  const old = await fetchLocal(ctx.port, '/api/geocode', { q: query }, 30000);
  if (old.status !== 200 || !old.json) {
    const message = (old.json && old.json.error) || `旧地点搜索接口返回 ${old.status}`;
    throw new ApiError(502, 'upstream_error', message);
  }

  const results = (old.json.results || []).slice(0, limit).map((r) => ({
    name: r.name || '',
    admin1: r.admin1 || '',
    admin2: r.admin2 || '',
    country: r.country || '',
    country_code: r.country_code || '',
    lat: r.latitude,
    lon: r.longitude,
    timezone: r.timezone || '',
  }));

  ctx.sendJSON(res, 200, {
    ok: true,
    meta: {
      endpoint: '/api/v1/geocode',
      generated_at: new Date().toISOString(),
      query,
      count: results.length,
      source: 'Open-Meteo Geocoding',
      note: 'Use lat/lon from results with /api/v1/forecast.',
    },
    results,
  });
}

async function handleV1(res, pathname, q, ctx) {
  try {
    if (pathname === '/api/v1' || pathname === '/api/v1/') return ctx.sendJSON(res, 200, catalog(ctx.port));
    if (pathname === '/api/v1/catalog') return ctx.sendJSON(res, 200, catalog(ctx.port));
    if (pathname === '/api/v1/forecast') return await handleForecastV1(res, q, ctx);
    if (pathname === '/api/v1/geocode') return await handleGeocodeV1(res, q, ctx);
    throw new ApiError(404, 'not_found', '未知的 v1 接口：' + pathname);
  } catch (e) {
    if (e instanceof ApiError) {
      return ctx.sendJSON(res, e.status, {
        ok: false,
        error: {
          code: e.code,
          message: e.message,
          ...(e.details ? { details: e.details } : {}),
        },
      });
    }
    return ctx.sendJSON(res, 500, {
      ok: false,
      error: { code: 'internal_error', message: String(e && e.message ? e.message : e) },
    });
  }
}

module.exports = {
  handleV1,
  // 导出纯函数供 test-agent.js 使用
  _test: {
    parseLatLon,
    intParam,
    parseModels,
    offsetSecondsAt,
    localToIso,
    localDateAt,
    localNow,
    buildForecastV1,
    buildBrief,
    catalog,
    isDivDay,
    beaufort,
    dirText,
  },
};
