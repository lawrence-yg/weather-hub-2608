/**
 * 气象台 · 冒烟自检：node smoke.js [--remote]
 *   默认只做本地检查（文件存在、页面无 CDN 外链、本地服务健康）
 *   --remote 追加测试各上游数据源 URL 是否可达（会发起真实网络请求）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const BASE = 'http://127.0.0.1:8787';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36';

const results = [];
let failed = 0;

function record(name, ok, note = '') {
  results.push({ name, ok, note });
  if (!ok) failed++;
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${note ? '  — ' + note : ''}`);
}

function localChecks() {
  // 1. 本地库文件存在且非空（CDN 依赖已本地化）
  for (const f of ['public/vendor/echarts.min.js', 'public/vendor/leaflet.js', 'public/vendor/leaflet.css', 'public/vendor/suncalc.js']) {
    const p = path.join(ROOT, f);
    const ok = fs.existsSync(p) && fs.statSync(p).size > 1024;
    record('本地依赖 ' + f, ok, ok ? Math.round(fs.statSync(p).size / 1024) + ' KB' : '缺失或过小');
  }
  // 2. 页面不再引用外部 CDN 脚本/样式
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const cdn = [...html.matchAll(/<(script|link)[^>]+(https?:)?\/\/[^>]+>/g)].map((m) => m[0].slice(0, 80));
  record('index.html 无外链 script/link', cdn.length === 0, cdn.join(' | '));
  // 3. 前端 JS 语法（node --check 由各文件自身保证，这里至少确认存在）
  for (const f of fs.readdirSync(path.join(ROOT, 'public/js'))) {
    record('前端脚本 ' + f, /\.js$/.test(f) && fs.statSync(path.join(ROOT, 'public/js', f)).size > 0);
  }
}

async function get(url, headers = {}, timeoutMs = 10000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: ctl.signal, redirect: 'follow' });
    const body = res.body ? Buffer.from(await res.arrayBuffer()) : Buffer.alloc(0);
    return { status: res.status, body, bytes: body.length };
  } finally {
    clearTimeout(timer);
  }
}

async function serverChecks() {
  try {
    const r = await get(BASE + '/api/health');
    record('本地服务 /api/health', r.status === 200);
  } catch (e) {
    record('本地服务 /api/health', false, '服务未启动？先运行 node server.js（' + e.message + '）');
  }
  try {
    const r = await get(BASE + '/');
    record('首页可访问', r.status === 200 && r.body.includes('气象台'));
  } catch (e) {
    record('首页可访问', false, e.message);
  }
}

// 上游数据源可达性（页面实际使用的 URL 样本）
async function remoteChecks() {
  const slot = new Date(Math.floor((Date.now() - 20 * 60e3) / 600e3) * 600e3);
  const hhmm = String(slot.getUTCHours() * 100 + slot.getUTCMinutes()).padStart(4, '0');
  const ymd = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

  const targets = [
    ['高德矢量瓦片', 'https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x=836&y=387&z=10', { Referer: BASE + '/' }],
    ['高德卫星瓦片', 'https://webst01.is.autonavi.com/appmaptile?style=6&x=836&y=387&z=10', { Referer: BASE + '/' }],
    ['Open-Meteo 预报', 'https://api.open-meteo.com/v1/forecast?latitude=39.91&longitude=116.40&models=ecmwf_ifs025&daily=weather_code&timezone=auto', {}],
    ['Open-Meteo 搜索', 'https://geocoding-api.open-meteo.com/v1/search?name=beijing&count=1&language=zh&format=json', {}],
    ['7Timer 天文', 'https://www.7timer.info/bin/api.pl?lon=116.4&lat=39.9&product=astro&output=json', {}],
    ['向日葵9号图片', `https://www.data.jma.go.jp/mscweb/data/himawari/img/fd_/fd__trm_${hhmm}.jpg`, { Referer: 'https://www.data.jma.go.jp/' }],
    ['风云4B清单', 'http://img.nsmc.org.cn/CLOUDIMAGE/FY4B/AGRI/GCLR/SEC/xml/FY4B-china-72h.xml', {}],
    ['中央气象台台风', 'http://typhoon.nmc.cn/weatherservice/typhoon/jsons/list_default', { Referer: 'http://typhoon.nmc.cn/web.html' }],
    ['BigDataCloud 反查', 'https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=39.9&longitude=116.4&localityLanguage=zh', {}],
  ];

  for (const [name, url, headers] of targets) {
    try {
      const r = await get(url, headers, 12000);
      // 图片/瓦片/JSON/XML 均 200 才算通过
      record(name, r.status === 200, r.status === 200 ? r.bytes + ' B' : 'HTTP ' + r.status);
    } catch (e) {
      record(name, false, e.name === 'AbortError' ? '超时' : e.message);
    }
  }
}

(async () => {
  console.log('== 气象台 冒烟自检 ==\n');
  localChecks();
  await serverChecks();
  if (process.argv.includes('--remote')) {
    console.log('');
    await remoteChecks();
  } else {
    console.log('\n(未加 --remote，跳过上游数据源连通性测试)');
  }
  console.log(`\n== 结果：${results.length - failed}/${results.length} 通过 ==`);
  // 成功时自然退出（Windows 下立即 exit 可能触发 libuv 拆卸断言），失败才显式退出码 1
  if (failed) process.exit(1);
})();
