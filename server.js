/**
 * 气象台 · 本地服务（零依赖，仅用 Node 内置模块）
 * 功能：静态文件服务 + 数据源代理（绕过 CORS / 防盗链）+ 磁盘缓存
 * 启动：node server.js 或双击 start.bat
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

// v1 agent 接口：隔离加载，失败时只禁用 v1，不影响旧服务启动
let agentApi = null;
try { agentApi = require('./agent-api'); } catch (e) { console.error('[agent-api] 未启用：' + e.message); }

const PORT = Number(process.env.PORT || 8787);
const HOST = '127.0.0.1';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CACHE_DIR = path.join(ROOT, 'cache');
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

fs.mkdirSync(CACHE_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/* ============================== 磁盘缓存 ============================== */

const CACHE_MAX_BYTES = 500 * 1024 * 1024;
let pruneScheduled = false;

const cacheKey = (u) => crypto.createHash('sha1').update(u).digest('hex');

function readCache(key, ttlSec) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, key + '.meta'), 'utf8'));
    if (Date.now() - meta.ts > ttlSec * 1000) { cacheMisses++; return null; }
    cacheHits++;
    return { meta, body: fs.readFileSync(path.join(CACHE_DIR, key + '.body')) };
  } catch {
    cacheMisses++;
    return null;
  }
}

function writeCache(key, meta, body) {
  try {
    fs.writeFileSync(path.join(CACHE_DIR, key + '.body'), body);
    fs.writeFileSync(path.join(CACHE_DIR, key + '.meta'), JSON.stringify({ ...meta, ts: meta.ts || Date.now() }));
  } catch {
    /* 磁盘写失败不影响功能 */
  }
  schedulePrune();
}

function schedulePrune() {
  if (pruneScheduled) return;
  pruneScheduled = true;
  setTimeout(pruneCache, 5000).unref();
}

function pruneCache() {
  pruneScheduled = false;
  try {
    const files = fs.readdirSync(CACHE_DIR).filter((f) => f.endsWith('.body') || f.endsWith('.meta'));
    let total = 0;
    const stats = files.map((f) => {
      const p = path.join(CACHE_DIR, f);
      const st = fs.statSync(p);
      total += st.size;
      return { p, mtime: st.mtimeMs, size: st.size };
    });
    if (total < CACHE_MAX_BYTES) return;
    stats.sort((a, b) => a.mtime - b.mtime);
    const target = CACHE_MAX_BYTES * 0.6;
    let freed = 0;
    for (const s of stats) {
      if (total - freed <= target) break;
      try {
        fs.unlinkSync(s.p);
        freed += s.size;
      } catch {}
    }
  } catch {}
}

/* ============================== 数据源统计 ============================== */

const STARTED_AT = Date.now();
const srcStats = new Map(); // 源名 -> { attempts, ok, miss, fail, last:{outcome,at,ms,msg} }
let cacheHits = 0;
let cacheMisses = 0;

// outcome: ok=2xx / miss=404（上游可达但无此内容，如未发布的卫星帧）/ fail=其余
function srcRecord(src, outcome, ms, msg) {
  let s = srcStats.get(src);
  if (!s) srcStats.set(src, (s = { attempts: 0, ok: 0, miss: 0, fail: 0 }));
  s.attempts++;
  s.last = { outcome, at: Date.now(), ms, msg: msg || null };
  if (outcome === 'ok') s.ok++;
  else if (outcome === 'miss') s.miss++;
  else s.fail++;
}

let cacheDirInfo = null;
function cacheInfo() {
  if (cacheDirInfo && Date.now() - cacheDirInfo.at < 60000) return cacheDirInfo;
  let files = 0, bytes = 0;
  try {
    for (const f of fs.readdirSync(CACHE_DIR)) {
      const st = fs.statSync(path.join(CACHE_DIR, f));
      if (st.isFile()) { files++; bytes += st.size; }
    }
  } catch {}
  cacheDirInfo = { files, bytes, at: Date.now() };
  return cacheDirInfo;
}

/* ============================== 远程抓取 ============================== */

// 网络层错误尽量取底层原因（ECONNREFUSED / ENOTFOUND / 超时码等）
const netErrMsg = (e) => {
  const c = e.cause;
  return (c && (c.code || c.message)) || e.message;
};

async function fetchRemote(url, opts = {}) {
  const src = opts.src || new URL(url).hostname;
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs || 20000);
  try {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: { 'User-Agent': UA, ...(opts.headers || {}) },
      signal: ctl.signal,
      redirect: 'follow',
    });
    const body = res.body ? Buffer.from(await res.arrayBuffer()) : Buffer.alloc(0);
    const ms = Date.now() - t0;
    if (res.status === 404) srcRecord(src, 'miss', ms, 'HTTP 404（上游无此内容）');
    else if (res.status < 400) srcRecord(src, 'ok', ms);
    else srcRecord(src, 'fail', ms, `HTTP ${res.status}`);
    return { status: res.status, headers: res.headers, body };
  } catch (e) {
    srcRecord(src, 'fail', Date.now() - t0,
      e.name === 'AbortError' ? `超时（${(opts.timeoutMs || 20000) / 1000}s）` : netErrMsg(e));
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/* ============================== 响应工具 ============================== */

// 向 JSON 响应注入数据抓取时间（缓存命中用缓存写入时刻），前端据此展示真实新鲜度
function jsonWithFresh(body, ts) {
  try {
    const o = JSON.parse(body.toString('utf8'));
    o.fetchedAt = ts;
    return Buffer.from(JSON.stringify(o));
  } catch {
    return body;
  }
}

function sendBuf(res, status, contentType, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
    ...extraHeaders,
  });
  res.end(body);
}

const sendJSON = (res, status, obj, extraHeaders = {}) =>
  sendBuf(res, status, 'application/json; charset=utf-8', JSON.stringify(obj), extraHeaders);

/* ============================== 数据源 ============================== */

/* ---- Open-Meteo 多模型预报 ---- */
const OM_MODELS = [
  { id: 'ecmwf_ifs025', label: 'EC' },
  { id: 'gfs_seamless', label: 'GFS' },
  { id: 'icon_global', label: 'ICON' },
  { id: 'cma_grapes_global', label: 'CMA' },
  { id: 'gem_seamless', label: 'GEM' },
];
const OM_HOURLY_FULL = [
  'temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'apparent_temperature',
  'precipitation', 'precipitation_probability', 'weather_code', 'surface_pressure', 'cloud_cover',
  'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'visibility',
  'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m',
];
// precipitation_probability 仅部分模型支持，失败时先去掉它重试，再退到公共变量
const OM_HOURLY_MID = OM_HOURLY_FULL.filter((v) => v !== 'precipitation_probability');
const OM_HOURLY_SAFE = [
  'temperature_2m', 'relative_humidity_2m', 'apparent_temperature',
  'precipitation', 'weather_code', 'surface_pressure', 'cloud_cover',
  'wind_speed_10m', 'wind_direction_10m',
];
const OM_DAILY_FULL = [
  'weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_sum',
  'precipitation_probability_max', 'wind_speed_10m_max', 'sunrise', 'sunset',
];
const OM_DAILY_MID = OM_DAILY_FULL.filter((v) => v !== 'precipitation_probability_max');
const OM_DAILY_SAFE = [
  'weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_sum',
  'wind_speed_10m_max', 'sunrise', 'sunset',
];
// 降水概率（逐时/逐日）仅部分模型支持：三级回退，保证其余变量不丢
const OM_TIERS = [
  { hourly: OM_HOURLY_FULL, daily: OM_DAILY_FULL },
  { hourly: OM_HOURLY_MID, daily: OM_DAILY_MID },
  { hourly: OM_HOURLY_SAFE, daily: OM_DAILY_SAFE },
];

async function omFetchOne(model, lat, lon) {
  const base = 'https://api.open-meteo.com/v1/forecast';
  const loc = `latitude=${lat}&longitude=${lon}&timezone=auto&past_days=1&forecast_days=16&wind_speed_unit=ms&models=${model.id}`;
  let r = null, data = null;
  for (const tier of OM_TIERS) {
    r = await fetchRemote(`${base}?${loc}&daily=${tier.daily.join(',')}&hourly=${tier.hourly.join(',')}`, { src: 'open-meteo/' + model.label });
    data = null;
    try { data = JSON.parse(r.body.toString('utf8')); } catch {}
    if (r.status === 200 && data && !data.error) break;
  }
  if (r.status !== 200 || !data || data.error) {
    return { id: model.id, label: model.label, error: (data && data.error && data.error.reason) || `HTTP ${r.status}` };
  }
  return {
    id: model.id,
    label: model.label,
    timezone: data.timezone || '',
    hourly_units: data.hourly_units || {},
    daily_units: data.daily_units || {},
    hourly: data.hourly || {},
    daily: data.daily || {},
  };
}

async function handleForecast(res, q) {
  const lat = Number(q.get('lat'));
  const lon = Number(q.get('lon'));
  if (!isFinite(lat) || !isFinite(lon)) return sendJSON(res, 400, { ok: false, error: '缺少 lat/lon' });
  const lat2 = lat.toFixed(2), lon2 = lon.toFixed(2);
  const key = 'fc_' + lat2 + '_' + lon2;
  // 晴天钟的显式重试需要真正回源，不能再次拿到同一份缓存失败结果。
  const hit = q.get('refresh') === '1' ? null : readCache(key, 600);
  if (hit) return sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(hit.body, hit.meta.ts));

  const results = await Promise.all(OM_MODELS.map((m) => omFetchOne(m, lat2, lon2)));
  const body = JSON.stringify({ ok: true, lat, lon, models: results });
  // fetchedAt 先写进缓存体，meta 用同一时间戳：命中与回源返回完全一致
  const ts = Date.now();
  const buf = jsonWithFresh(Buffer.from(body), ts);
  writeCache(key, { ts }, buf);
  sendBuf(res, 200, 'application/json; charset=utf-8', buf);
}

/* ---- 7Timer 晴天钟 ---- */
async function handle7Timer(res, q) {
  const lat = Number(q.get('lat'));
  const lon = Number(q.get('lon'));
  const product = q.get('product') === 'civil' ? 'civil' : 'astro';
  if (!isFinite(lat) || !isFinite(lon)) return sendJSON(res, 400, { ok: false, error: '缺少 lat/lon' });
  const url = `https://www.7timer.info/bin/api.pl?lon=${lon.toFixed(2)}&lat=${lat.toFixed(2)}&product=${product}&output=json`;
  const key = 'st_' + cacheKey(url);
  const hit = q.get('refresh') === '1' ? null : readCache(key, 2700);
  if (hit) return sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(hit.body, hit.meta.ts));
  const r = await fetchRemote(url, { src: '7timer 晴天钟' });
  if (r.status !== 200) return sendJSON(res, 502, { ok: false, error: `7Timer 返回 ${r.status}` });
  writeCache(key, {}, r.body);
  sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(r.body, Date.now()));
}

/* ---- 向日葵（JMA）卫星云图 ----
 * 文件名规律（已实测）：img/<dir>/<dir>_<band>_HHMM.jpg
 *   dir: fd_（全圆盘）、ha1~ha6（亚洲高分辨率）、jpn（日本）
 *   band: trm 真彩 / b13 红外10.4µm / b08 水汽 / b07 短波红外 / b03 可见光
 *   HHMM = UTC 时刻（10分钟一帧），文件按天循环覆盖最近 24 小时
 */
const JMA_BASE = 'https://www.data.jma.go.jp/mscweb/data/himawari/img';
const JMA_DIR = (area) => (area === 'fd' ? 'fd_' : area);

async function handleJmaFrames(res, q) {
  const area = (q.get('area') || 'fd').replace(/[^a-z0-9_]/gi, '');
  const band = (q.get('band') || 'trm').replace(/[^a-z0-9_]/gi, '');
  const count = Math.min(Number(q.get('max')) || 24, 144);
  const key = `jma_${area}_${band}_${count}`;
  const hit = readCache(key, 240);
  if (hit) return sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(hit.body, hit.meta.ts));

  const dir = JMA_DIR(area);
  // 最新槽位：预留 20 分钟发布延迟，向下取整到 10 分钟
  const slot = new Date(Math.floor((Date.now() - 20 * 60e3) / 600e3) * 600e3);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const t = new Date(slot.getTime() - i * 600e3);
    const hhmm = String(t.getUTCHours() * 100 + t.getUTCMinutes()).padStart(4, '0');
    const u = `${JMA_BASE}/${dir}/${dir}_${band}_${hhmm}.jpg`;
    frames.push({ url: '/img?u=' + encodeURIComponent(u), time: t.toISOString() });
  }
  const body = JSON.stringify({ ok: true, area, band, frames });
  writeCache(key, {}, Buffer.from(body));
  sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(Buffer.from(body), Date.now()));
}

/* ---- 风云4B（NSMC）云图清单 ---- */
const NSMC_XML = {
  china: 'http://img.nsmc.org.cn/CLOUDIMAGE/FY4B/AGRI/GCLR/SEC/xml/FY4B-china-72h.xml',
};

async function handleNsmc(res, q) {
  const src = NSMC_XML[q.get('src')] ? q.get('src') : 'china';
  const url = NSMC_XML[src];
  const key = 'nsmc_' + src;
  const hit = readCache(key, 600);
  if (hit) return sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(hit.body, hit.meta.ts));

  const r = await fetchRemote(url, { timeoutMs: 25000, src: '风云4B 清单' });
  if (r.status !== 200) return sendJSON(res, 502, { ok: false, error: `NSMC 返回 ${r.status}` });
  const text = r.body.toString('utf8');
  const norm = (u) => {
    if (u.startsWith('//')) return 'http:' + u;
    if (u.startsWith('/')) return 'http://img.nsmc.org.cn' + u;
    if (!/^https?:/i.test(u)) return 'http://img.nsmc.org.cn/' + u;
    return u;
  };
  const tOf = (u) => {
    const m = u.match(/(\d{12,14})\.(?:jpg|jpeg|png)/i);
    return m ? m[1] : '';
  };
  // XML 的 <image> 节点带 url 属性（协议相对 //img.nsmc.org.cn/...），time 属性为 UTC
  // 每个时刻有原图（~17MB）与 -thumb 缩略（~1MB）两条，动画用缩略图
  let items = [...text.matchAll(/<image\b[^>]*time="([^"]*)"[^>]*url="([^"]+)"/gi)]
    .map((m) => ({ time: m[1], url: norm(m[2]) }));
  if (!items.length) {
    items = [...text.matchAll(/([\/A-Za-z0-9_\-]+\/[^\s"'<>]+?\.(?:jpg|jpeg|png))/gi)]
      .map((m) => ({ time: '', url: norm(m[1]) }));
  }
  const byTime = new Map();
  for (const it of items) {
    const k = it.time || tOf(it.url).slice(0, 14);
    const prev = byTime.get(k);
    if (!prev || (it.url.includes('-thumb') && !prev.url.includes('-thumb'))) byTime.set(k, it);
  }
  items = [...byTime.values()];
  items.sort((a, b) => (b.time || tOf(b.url)).localeCompare(a.time || tOf(a.url)));

  const seen = new Set();
  const frames = [];
  for (const it of items) {
    if (frames.length >= 96) break;
    if (seen.has(it.url)) continue;
    seen.add(it.url);
    let iso = null;
    const tm = it.time.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
    if (tm) {
      iso = new Date(`${tm[1]}-${tm[2]}-${tm[3]}T${tm[4]}:${tm[5]}:00Z`).toISOString();
    } else {
      const t = tOf(it.url);
      if (t) {
        const s = t.slice(0, 14).padEnd(14, '0');
        iso = new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}Z`).toISOString();
      }
    }
    frames.push({ url: '/img?u=' + encodeURIComponent(it.url), time: iso });
  }
  const body = JSON.stringify({ ok: true, src, frames });
  writeCache(key, {}, Buffer.from(body));
  sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(Buffer.from(body), Date.now()));
}

/* ---- 图片代理（域白名单 + 长缓存） ---- */
const IMG_HOSTS = new Set(['www.data.jma.go.jp', 'img.nsmc.org.cn', 'www.7timer.info']);
const IMG_SRC_NAME = {
  'www.data.jma.go.jp': '向日葵9号 图片',
  'img.nsmc.org.cn': '风云4B 图片',
  'www.7timer.info': '7Timer 图片',
};

async function handleImg(res, q) {
  let u;
  try { u = new URL(q.get('u')); } catch { return sendJSON(res, 400, { ok: false, error: '无效 url' }); }
  if (!IMG_HOSTS.has(u.hostname)) return sendJSON(res, 403, { ok: false, error: '域名不在白名单' });

  const key = 'img_' + cacheKey(u.href);
  const hit = readCache(key, 86400 * 30);
  if (hit) return sendBuf(res, 200, hit.meta.ct || 'image/jpeg', hit.body, { 'Cache-Control': 'public, max-age=86400' });

  const r = await fetchRemote(u.href, { src: IMG_SRC_NAME[u.hostname] || u.hostname, headers: { Referer: u.origin + '/' }, timeoutMs: 30000 });
  if (r.status !== 200) return sendBuf(res, r.status === 404 ? 404 : 502, 'text/plain; charset=utf-8', 'upstream ' + r.status);
  const ct = r.headers.get('content-type') || 'image/jpeg';
  writeCache(key, { ct }, r.body);
  sendBuf(res, 200, ct, r.body, { 'Cache-Control': 'public, max-age=86400' });
}

/* ---- 中央气象台台风 ---- */
const NMC_REFERER = 'http://typhoon.nmc.cn/web.html';
const NMC_HEADERS = { Referer: NMC_REFERER, Accept: '*/*' };

function nmcUnwrap(text) {
  let t = text.trim().replace(/^;+/, '');
  try { return JSON.parse(t); } catch {}
  // 形如 typhoon_jsons_list_default(( {...} )) 的 JS 包装（注意可能是双层括号）
  const first = t.search(/[{[]/);
  const last = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (first >= 0 && last > first) {
    try { return JSON.parse(t.slice(first, last + 1)); } catch {}
  }
  throw new Error('NMC 响应解析失败');
}

function nmcGet(url) {
  return fetchRemote(url, { src: '中央气象台台风', headers: NMC_HEADERS, timeoutMs: 25000 });
}

async function handleTyphoonList(res) {
  const key = 'ty_list';
  const hit = readCache(key, 300);
  if (hit) return sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(hit.body, hit.meta.ts));
  try {
    const r = await nmcGet('http://typhoon.nmc.cn/weatherservice/typhoon/jsons/list_default');
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const data = nmcUnwrap(r.body.toString('utf8'));
    const arr = Array.isArray(data) ? data : data.typhoonList || data.typhoons || data.list || [];
    const list = arr
      .map((x) => {
        if (Array.isArray(x)) {
          // [id, 英文名, 中文名, 编号, ?, ?, 花名释义, state]
          return { id: String(x[0]), en: x[1] || '', name: x[2] || x[1] || '', tfid: String(x[3] || x[4] || ''), state: x[x.length - 1] || '' };
        }
        return { id: String(x.id ?? ''), en: x.enName ?? x.en ?? '', name: x.name ?? x.cnName ?? x.enName ?? '', state: x.state ?? '' };
      })
      .filter((x) => x.id && x.id !== 'null');
    const body = JSON.stringify({ ok: true, list });
    writeCache(key, {}, Buffer.from(body));
    sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(Buffer.from(body), Date.now()));
  } catch (e) {
    sendJSON(res, 502, { ok: false, error: '台风列表获取失败：' + e.message });
  }
}

async function handleTyphoonDetail(res, q) {
  const id = String(q.get('id') || '').replace(/[^0-9a-zA-Z_\-]/g, '');
  if (!id) return sendJSON(res, 400, { ok: false, error: '缺少 id' });
  const key = 'ty_d_' + id;
  const hit = readCache(key, 300);
  if (hit) return sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(hit.body, hit.meta.ts));
  try {
    const r = await nmcGet('http://typhoon.nmc.cn/weatherservice/typhoon/jsons/view_' + id);
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const data = nmcUnwrap(r.body.toString('utf8'));
    const t = data.typhoon || data;

    /* 数组结构：[0]id [1]英文名 [2]中文名 [3]编号 [7]state [8]实况点数组
     * 实况点：[0]pid [1]"YYYYMMDDHHmm" [3]强度码 [4]lon [5]lat [6]气压hPa
     *         [7]风速m/s [8]移向 [9]移速km/h [10]风圈 [11]{机构:预报点数组} */
    const isArray = Array.isArray(t);
    const info = isArray
      ? { id: String(t[0]), en: t[1] || '', name: t[2] || t[1] || '', tfid: String(t[3] || ''), state: t[7] || '' }
      : { id: String(t.id ?? id), en: t.enName ?? '', name: t.name ?? t.enName ?? '', tfid: String(t.tfid ?? ''), state: t.state ?? '' };
    let rawPoints;
    if (isArray) {
      rawPoints = t.slice(8);
      // 兼容两种排布：points 整体包一层（t[8]=[[点],[点]...]）或平铺在 t[8:]
      if (Array.isArray(rawPoints[0]) && Array.isArray(rawPoints[0][0])) rawPoints = rawPoints[0];
    } else {
      rawPoints = t.points || t.track || [];
    }

    const fmtNMC = (s) => {
      const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(s || ''));
      return m ? `${m[2]}-${m[3]} ${m[4]}:${m[5]}` : String(s || '');
    };

    const track = [];
    let forecasts = {};
    for (const p of rawPoints) {
      if (!p) continue;
      const lon = isArray ? p[4] : p.lon;
      const lat = isArray ? p[5] : p.lat;
      if (lon == null || lat == null) continue;
      track.push({
        time: isArray ? fmtNMC(p[1]) : (p.time || ''),
        lon: Number(lon), lat: Number(lat),
        pressure: (isArray ? p[6] : p.pressure) != null ? Number(isArray ? p[6] : p.pressure) : null,
        wind: (isArray ? p[7] : p.windspeed) != null ? Number(isArray ? p[7] : p.windspeed) : null,
        moveDir: (isArray ? p[8] : p.movedirection) || '',
        moveSpeed: (isArray ? p[9] : p.movespeed) != null ? Number(isArray ? p[9] : p.movespeed) : null,
        strong: (isArray ? p[3] : p.strong) || '',
        radius: isArray ? (p[10] || []) : [],
      });
      const fcRaw = (isArray ? p[11] : p.forecast) || {};
      if (typeof fcRaw === 'object') {
        const fc = {};
        for (const [agency, arr] of Object.entries(fcRaw)) {
          if (!Array.isArray(arr) || !arr.length) continue;
          fc[agency.toLowerCase()] = arr
            .map((f) => {
              const fa = Array.isArray(f);
              const flon = fa ? f[2] : f.lon, flat = fa ? f[3] : f.lat;
              if (flon == null || flat == null) return null;
              return {
                lead: fa ? f[0] : (f.leadtime ?? f.time ?? ''),
                time: fa ? fmtNMC(f[1]) : (f.time || ''),
                lon: Number(flon), lat: Number(flat),
                pressure: (fa ? f[4] : f.pressure) != null ? Number(fa ? f[4] : f.pressure) : null,
                wind: (fa ? f[5] : f.windspeed) != null ? Number(fa ? f[5] : f.windspeed) : null,
                strong: (fa ? f[7] : f.strong) || '',
              };
            })
            .filter(Boolean);
        }
        if (Object.keys(fc).length) forecasts = fc;
      }
    }
    const body = JSON.stringify({ ok: true, info, track, forecasts });
    writeCache(key, {}, Buffer.from(body));
    sendBuf(res, 200, 'application/json; charset=utf-8', jsonWithFresh(Buffer.from(body), Date.now()));
  } catch (e) {
    sendJSON(res, 502, { ok: false, error: '台风详情获取失败：' + e.message });
  }
}

/* ---- 地点搜索 / 逆地理 ---- */
async function handleGeocode(res, q) {
  const name = (q.get('q') || '').trim();
  if (!name) return sendJSON(res, 400, { ok: false, error: '缺少 q' });
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=zh&format=json`;
  const key = 'geo_' + cacheKey(name);
  const hit = readCache(key, 86400);
  if (hit) return sendBuf(res, 200, 'application/json; charset=utf-8', hit.body);
  const r = await fetchRemote(url, { src: 'open-meteo/搜索' });
  if (r.status !== 200) return sendJSON(res, 502, { ok: false, error: `geocoding 返回 ${r.status}` });
  writeCache(key, {}, r.body);
  sendBuf(res, 200, 'application/json; charset=utf-8', r.body);
}

async function handleReverse(res, q) {
  const lat = Number(q.get('lat')), lon = Number(q.get('lon'));
  if (!isFinite(lat) || !isFinite(lon)) return sendJSON(res, 400, { ok: false, error: '缺少 lat/lon' });
  const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`;
  try {
    const r = await fetchRemote(url, { src: 'bigdatacloud 反查' });
    if (r.status !== 200) throw new Error('HTTP ' + r.status);
    const d = JSON.parse(r.body.toString('utf8'));
    sendJSON(res, 200, { ok: true, name: d.city || d.locality || d.principalSubdivision || d.countryName || '' });
  } catch (e) {
    sendJSON(res, 200, { ok: true, name: '' }); // 逆地理失败不阻塞定位
  }
}

/* ============================== 静态文件 ============================== */

function serveStatic(res, pathname) {
  let p = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!p.startsWith(PUBLIC_DIR)) return sendJSON(res, 403, { ok: false, error: '禁止访问' });
  fs.stat(p, (err, st) => {
    if (err || !st.isFile()) return sendJSON(res, 404, { ok: false, error: 'Not Found: ' + pathname });
    const ext = path.extname(p).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(p).pipe(res);
  });
}

/* ============================== 主服务 ============================== */

const server = http.createServer((req, res) => {
  const t0 = Date.now();
  const u = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = decodeURIComponent(u.pathname);
  const q = u.searchParams;
  const done = (status) => console.log(`${req.method} ${pathname} -> ${status} ${Date.now() - t0}ms`);

  Promise.resolve()
    .then(async () => {
      if (pathname.startsWith('/api/') || pathname === '/img') {
        switch (true) {
          case pathname === '/api/v1' || pathname.startsWith('/api/v1/'):
            if (!agentApi) {
              sendJSON(res, 503, { ok: false, error: { code: 'agent_api_unavailable', message: 'v1 未启用' } });
              break;
            }
            await agentApi.handleV1(res, pathname, q, { port: PORT, sendJSON });
            break;
          case pathname === '/api/health':
            sendJSON(res, 200, { ok: true, now: new Date().toISOString() });
            break;
          case pathname === '/api/status':
            sendJSON(res, 200, {
              ok: true,
              now: new Date().toISOString(),
              startedAt: new Date(STARTED_AT).toISOString(),
              uptimeMs: Date.now() - STARTED_AT,
              node: process.version,
              cache: { files: cacheInfo().files, bytes: cacheInfo().bytes, hits: cacheHits, misses: cacheMisses },
              sources: [...srcStats.entries()].map(([name, s]) => ({ name, ...s })),
            });
            break;
          case pathname === '/api/cache/clear': {
            if (req.method !== 'POST') { sendJSON(res, 405, { ok: false, error: '仅 POST' }); break; }
            let removed = 0, freed = 0;
            try {
              for (const f of fs.readdirSync(CACHE_DIR)) {
                const p = path.join(CACHE_DIR, f);
                const st = fs.statSync(p);
                if (!st.isFile()) continue;
                freed += st.size;
                fs.unlinkSync(p);
                removed++;
              }
              cacheHits = 0; cacheMisses = 0; cacheDirInfo = null;
              console.log(`[缓存] 已手动清空：${removed} 个文件，释放 ${freed} 字节`);
              sendJSON(res, 200, { ok: true, removed, bytes: freed });
            } catch (e) {
              sendJSON(res, 500, { ok: false, error: '清空失败：' + e.message });
            }
            break;
          }
          case pathname === '/api/geocode':
            await handleGeocode(res, q); break;
          case pathname === '/api/reverse':
            await handleReverse(res, q); break;
          case pathname === '/api/forecast':
            await handleForecast(res, q); break;
          case pathname === '/api/7timer':
            await handle7Timer(res, q); break;
          case pathname === '/api/jma':
            await handleJmaFrames(res, q); break;
          case pathname === '/api/nsmc':
            await handleNsmc(res, q); break;
          case pathname === '/api/typhoon/list':
            await handleTyphoonList(res); break;
          case pathname === '/api/typhoon/detail':
            await handleTyphoonDetail(res, q); break;
          case pathname === '/img':
            await handleImg(res, q); break;
          default:
            sendJSON(res, 404, { ok: false, error: '未知接口' });
        }
        done(res.statusCode);
      } else {
        serveStatic(res, pathname);
      }
    })
    .catch((e) => {
      console.error('请求失败', pathname, e);
      if (!res.headersSent) sendJSON(res, 500, { ok: false, error: e.message });
      else res.end();
    });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`[!] 端口 ${PORT} 已被占用，气象台可能已经在运行。`);
    console.error('    如需重启，请先关闭已有的 node 窗口，或直接访问 http://127.0.0.1:' + PORT);
  } else {
    console.error('[启动失败]', e);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log('====================================');
  console.log('  气象台已启动: ' + url);
  console.log('  关闭本窗口即停止服务');
  console.log('====================================');
  if (process.argv.includes('--no-browser')) return;
  if (process.platform === 'win32') {
    setTimeout(() => { try { spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref(); } catch {} }, 600);
  }
});
