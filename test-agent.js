/**
 * weather-hub · /api/v1 agent 接口自检
 *
 * 用法：
 *   1) node server.js --no-browser   （另开窗口）
 *   2) node test-agent.js
 *
 * 先跑纯函数测试，再跑本机端点测试；不依赖任何测试框架。
 */
'use strict';

const assert = require('assert/strict');
const { _test: T } = require('./agent-api');

const BASE = 'http://127.0.0.1:8787';
let passed = 0;
let failed = 0;

function ok(name, fn) {
  try {
    fn();
    passed++;
    console.log('[PASS] ' + name);
  } catch (e) {
    failed++;
    console.error('[FAIL] ' + name + ' — ' + e.message);
  }
}

async function okAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log('[PASS] ' + name);
  } catch (e) {
    failed++;
    console.error('[FAIL] ' + name + ' — ' + e.message);
  }
}

function fixture() {
  const hourly = (tmp, pr, prob) => ({
    time: ['2026-12-05T18:00', '2026-12-05T19:00', '2026-12-05T20:00'],
    temperature_2m: tmp,
    apparent_temperature: tmp.map((v) => v - 1),
    precipitation: pr,
    precipitation_probability: prob,
    wind_speed_10m: [3, 4, 5],
    wind_direction_10m: [0, 90, 180],
    wind_gusts_10m: [6, 7, 8],
    cloud_cover: [20, 40, 60],
    relative_humidity_2m: [50, 60, 70],
    surface_pressure: [1010, 1011, 1012],
    visibility: [10000, 9000, 8000],
    weather_code: [0, 3, 61],
  });
  const daily = (mx, mn, pr, prob) => ({
    time: ['2026-12-05', '2026-12-06'],
    temperature_2m_max: mx,
    temperature_2m_min: mn,
    precipitation_sum: pr,
    precipitation_probability_max: prob,
    wind_speed_10m_max: [5, 6],
    weather_code: [0, 61],
  });
  return {
    fetchedAt: Date.UTC(2026, 11, 5, 10, 0),
    models: [
      {
        label: 'EC', timezone: 'Asia/Shanghai', hourly_units: { visibility: 'm' },
        hourly: hourly([10, 11, 12], [0, 1, 2], [10, 50, 90]),
        daily: daily([15, 16], [5, 6], [0, 8], [10, 80]),
      },
      {
        label: 'GFS', timezone: 'Asia/Shanghai', hourly_units: { visibility: 'm' },
        hourly: hourly([12, 13, 14], [0, 0, 2], [20, 60, 100]),
        daily: daily([17, 18], [7, 8], [0, 0], [20, 90]),
      },
      { label: 'CMA', error: 'unsupported variable' },
    ],
  };
}

function testPure() {
  const bj = { tz: 'Asia/Shanghai', estimated: false, fixedOffset: null };
  const ny = { tz: 'America/New_York', estimated: false, fixedOffset: null };

  ok('时区：北京 +08:00', () => {
    assert.equal(T.localToIso('2026-12-06T14:00', bj).iso, '2026-12-06T14:00:00+08:00');
  });
  ok('时区：纽约冬令时 -05:00', () => {
    assert.equal(T.localToIso('2026-01-15T09:00', ny).iso, '2026-01-15T09:00:00-05:00');
  });
  ok('时区：纽约夏令时 -04:00', () => {
    assert.equal(T.localToIso('2026-07-15T09:00', ny).iso, '2026-07-15T09:00:00-04:00');
  });
  ok('本地日期/时间（北京）', () => {
    const ts = Date.UTC(2026, 11, 5, 10, 0);
    assert.equal(T.localDateAt(ts, bj), '2026-12-05');
    assert.equal(T.localNow(ts, bj), '2026-12-05T18:00');
  });

  ok('lat/lon 严格校验', () => {
    assert.deepEqual(T.parseLatLon(new URLSearchParams('lat=39.9&lon=116.4')), { lat: 39.9, lon: 116.4 });
    assert.throws(() => T.parseLatLon(new URLSearchParams('lon=116.4')), (e) => e.code === 'invalid_latlon');
    assert.throws(() => T.parseLatLon(new URLSearchParams('lat=abc&lon=116.4')), (e) => e.code === 'invalid_latlon');
    assert.throws(() => T.parseLatLon(new URLSearchParams('lat=91&lon=116.4')), (e) => e.code === 'invalid_latlon');
  });

  ok('hours/days 越界拒绝', () => {
    assert.equal(T.intParam(new URLSearchParams(''), 'hours', 72, 1, 168), 72);
    assert.throws(() => T.intParam(new URLSearchParams('hours=0'), 'hours', 72, 1, 168), (e) => e.code === 'invalid_param');
    assert.throws(() => T.intParam(new URLSearchParams('days=17'), 'days', 7, 1, 16), (e) => e.code === 'invalid_param');
  });

  ok('models 过滤与未知模型', () => {
    assert.deepEqual(T.parseModels(new URLSearchParams('')), { all: true, labels: null });
    assert.deepEqual(T.parseModels(new URLSearchParams('models=EC,GFS')).labels, ['EC', 'GFS']);
    assert.throws(() => T.parseModels(new URLSearchParams('models=EC,XYZ')), (e) => e.code === 'invalid_models');
  });

  const out = T.buildForecastV1(fixture(), {
    lat: 39.9, lon: 116.4, hours: 3, days: 2, models: null, detail: true,
    nowMs: Date.UTC(2026, 11, 5, 10, 0),
  });

  ok('forecast：元数据/时区/缺口', () => {
    assert.equal(out.ok, true);
    assert.equal(out.meta.timezone, 'Asia/Shanghai');
    assert.equal(out.meta.utc_offset_seconds, 28800);
    assert.deepEqual(out.meta.models.available, ['EC', 'GFS']);
    assert.equal(out.meta.models.missing.length, 1);
    assert.equal(out.meta.models.missing[0].label, 'CMA');
    assert.ok(out.meta.fetched_at.endsWith('Z'));
    assert.equal(out.meta.age_seconds >= 0, true);
  });

  ok('forecast：逐时共识/中位数/模型差', () => {
    assert.equal(out.hourly.length, 3);
    assert.deepEqual(out.hourly.map((h) => h.temperature_c), [11, 12, 13]);
    assert.deepEqual(out.hourly.map((h) => h.precipitation_mm), [0, 0, 2]);
    assert.deepEqual(out.hourly.map((h) => h.models_n), [2, 2, 2]);
    assert.deepEqual(out.hourly.map((h) => h.model_spread.temperature_c), [2, 2, 2]);
    assert.ok(out.hourly.every((h) => /\+\d{2}:\d{2}$/.test(h.time)));
  });

  ok('forecast：逐日分歧标记', () => {
    assert.equal(out.daily.length, 2);
    assert.equal(out.daily[1].divergent, true);
    assert.equal(out.daily[1].models_n, 2);
    assert.equal(out.daily[1].precipitation_spread_mm, 8);
  });

  ok('forecast：now 标注为非实测', () => {
    assert.ok(out.now);
    assert.match(out.now.note, /非实测/);
  });

  ok('forecast：纯文本简报无 HTML', () => {
    assert.equal(typeof out.brief.text, 'string');
    assert.ok(out.brief.text.length > 0);
    assert.equal(out.brief.text.includes('<'), false);
    assert.ok(Array.isArray(out.brief.rain_episodes));
  });

  ok('forecast：detail=1 返回逐模型数组', () => {
    assert.ok(out.by_model.EC);
    assert.ok(out.by_model.GFS);
    assert.equal(out.by_model.CMA, undefined);
    assert.equal(out.by_model.EC.length, 3);
    assert.equal(out.by_model.EC[0].temperature_c, 10);
  });
}

async function fetchJson(path) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 120000);
  try {
    const r = await fetch(BASE + path, { signal: ctl.signal });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text, headers: r.headers };
  } finally {
    clearTimeout(timer);
  }
}

async function testEndpoints() {
  let health;
  try {
    health = await fetchJson('/api/health');
  } catch (e) {
    console.error('\n[SKIP] 本机服务未启动，端点测试跳过。先运行：node server.js --no-browser');
    failed++;
    return;
  }
  if (health.status !== 200) {
    console.error('\n[SKIP] /api/health 返回 ' + health.status + '，端点测试跳过');
    failed++;
    return;
  }

  await okAsync('catalog：端点/模型/限制', async () => {
    const r = await fetchJson('/api/v1/catalog');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.ok(r.json.endpoints.some((e) => e.path === '/api/v1/forecast'));
    assert.ok(r.json.endpoints.some((e) => e.path === '/api/v1/geocode'));
    assert.deepEqual(r.json.models.map((m) => m.label), ['EC', 'GFS', 'ICON', 'CMA', 'GEM']);
    assert.equal(r.json.limits.hours.max, 168);
  });

  await okAsync('forecast：北京 24h/3d 形状与时间偏移', async () => {
    const r = await fetchJson('/api/v1/forecast?lat=39.9075&lon=116.39723&hours=24&days=3');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.meta.timezone, 'Asia/Shanghai');
    assert.equal(r.json.meta.utc_offset_seconds, 28800);
    assert.ok(r.json.hourly.length > 0 && r.json.hourly.length <= 24);
    assert.ok(r.json.daily.length > 0 && r.json.daily.length <= 3);
    assert.ok(r.json.hourly.every((h) => /T\d{2}:\d{2}:00\+08:00$/.test(h.time)));
    assert.ok(r.json.brief.text.length > 0);
    assert.equal(r.json.brief.text.includes('<'), false);
    assert.ok(r.json.now && r.json.now.time);
  });

  await okAsync('forecast：缺 lat 返回 400 invalid_latlon', async () => {
    const r = await fetchJson('/api/v1/forecast?lon=116.4');
    assert.equal(r.status, 400);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error.code, 'invalid_latlon');
  });

  await okAsync('forecast：lat=abc 返回 400', async () => {
    const r = await fetchJson('/api/v1/forecast?lat=abc&lon=116.4');
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'invalid_latlon');
  });

  await okAsync('forecast：纽约时区偏移与 ISO', async () => {
    const r = await fetchJson('/api/v1/forecast?lat=40.7128&lon=-74.0060&hours=6&days=2');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.match(r.json.meta.timezone, /New_York/);
    assert.ok(r.json.hourly.length > 0);
    assert.ok(r.json.hourly.every((h) => /-(05|04):00$/.test(h.time)));
  });

  await okAsync('geocode：紧凑结果', async () => {
    const r = await fetchJson('/api/v1/geocode?q=%E5%8C%97%E4%BA%AC&limit=3');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.ok(Array.isArray(r.json.results));
    assert.ok(r.json.results.length > 0 && r.json.results.length <= 3);
    assert.ok(r.json.results.every((x) => typeof x.lat === 'number' && typeof x.lon === 'number'));
  });

  await okAsync('旧接口回归：/api/forecast 仍为原结构', async () => {
    const r = await fetchJson('/api/forecast?lat=39.9075&lon=116.39723');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.ok(Array.isArray(r.json.models));
    assert.ok(r.json.fetchedAt);
  });

  await okAsync('llms.txt：text/plain 且含 v1 说明', async () => {
    const r = await fetchJson('/llms.txt');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') || '', /text\/plain/);
    assert.ok(r.text.includes('/api/v1/forecast'));
  });

  await okAsync('体积对比：v1 显著小于旧接口', async () => {
    const [oldR, v1R] = await Promise.all([
      fetchJson('/api/forecast?lat=39.9075&lon=116.39723'),
      fetchJson('/api/v1/forecast?lat=39.9075&lon=116.39723&hours=72&days=7'),
    ]);
    const oldBytes = Buffer.byteLength(oldR.text, 'utf8');
    const v1Bytes = Buffer.byteLength(v1R.text, 'utf8');
    console.log(`      旧接口 ${oldBytes} B / v1 ${v1Bytes} B（${(oldBytes / v1Bytes).toFixed(1)}×）`);
    assert.ok(v1Bytes < oldBytes);
  });
}

(async () => {
  console.log('== weather-hub agent API 自检 ==');
  console.log('\n-- 纯函数 --');
  testPure();
  console.log('\n-- 本机端点 --');
  await testEndpoints();
  console.log(`\n== 结果：${passed} 通过 / ${failed} 失败 ==`);
  if (failed) process.exitCode = 1;
})();
