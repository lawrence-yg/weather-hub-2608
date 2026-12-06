'use strict';

// Zero dependencies, real production IIFEs/handlers, no sockets or disk writes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SunCalc = require(path.join(__dirname, 'public/vendor/suncalc.js'));
const astroPath = path.join(__dirname, 'public/js/astro.js');
const astroCode = fs.readFileSync(astroPath, 'utf8');
const serverPath = path.join(__dirname, 'server.js');
const serverCode = fs.readFileSync(serverPath, 'utf8');
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const NOW = new Date(2026, 10, 20, 12).getTime();
const A = { lat: 39.9, lon: 116.4, name: 'A' };
const B = { lat: 22.5, lon: 114.1, name: 'B' };
const ids = ['timer7', 'forecast'];
const pad = (n) => String(n).padStart(2, '0');
const fmtMD = (d) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtHM = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const localISO = (d) => `${d.getFullYear()}-${fmtMD(d)}T${fmtHM(d)}`;
const fetchedText = (at) => `抓取于 ${new Date(at).getFullYear()}-${fmtMD(new Date(at))} ${fmtHM(new Date(at))}`;
const flush = () => new Promise((resolve) => setImmediate(resolve));

function clockAt(now = NOW) {
  const clock = { now };
  clock.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.now])); }
    static now() { return clock.now; }
  };
  return clock;
}

// Only selectors/HTML writes used by astro are implemented. Parsing the actual
// rendered scaffold (rather than inventing selectors) catches missing elements.
// Descendant queries share node identity; replacing innerHTML discards old nodes.
class Element {
  constructor(tag, attrs = {}) {
    this.tag = tag;
    this.attrs = attrs;
    this.dataset = {};
    this.disabled = false;
    this.onclick = null;
    this.innerHTML = '';
    const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    this.classList = {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (n) => classes.has(n),
      toggle: (n, force = !classes.has(n)) => {
        if (force) classes.add(n); else classes.delete(n);
        return force;
      },
    };
  }
  set innerHTML(value) { this.html = String(value); this.children = null; this.text = null; }
  get innerHTML() { return this.html; }
  set textContent(value) { this.innerHTML = String(value); this.text = String(value); }
  get textContent() { return this.text ?? this.html.replace(/<[^>]*>/g, ''); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  descendants() {
    if (!this.children) {
      this.children = [];
      const stack = [{ node: this, start: 0 }];
      for (const m of this.html.matchAll(/<(\/?)([a-z][\w-]*)\b([^>]*)>/gi)) {
        const tag = m[2].toLowerCase();
        if (m[1]) {
          if (stack.length > 1 && stack.at(-1).node.tag === tag) {
            const item = stack.pop();
            item.node.html = this.html.slice(item.start, m.index);
          }
        } else {
          const attrs = Object.fromEntries([...m[3].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
          const node = new Element(tag, attrs);
          node.children = [];
          stack.at(-1).node.children.push(node);
          if (!['br', 'hr', 'img', 'input', 'meta', 'link'].includes(tag)) {
            stack.push({ node, start: m.index + m[0].length });
          }
        }
      }
    }
    return this.children.flatMap((node) => [node, ...node.descendants()]);
  }
  querySelector(selector) {
    let candidates = [this];
    for (const part of selector.trim().split(/\s+/)) {
      candidates = candidates.flatMap((node) => node.descendants()).filter((node) =>
        part.startsWith('#') ? node.attrs.id === part.slice(1) : node.tag === part);
    }
    return candidates[0] || null;
  }
}

function timerData({ temp = 11, fetchedAt = NOW, loc = A } = {}) {
  const base = new Date(NOW - 24 * HOUR);
  return {
    ...loc, fetchedAt,
    init: `${base.getUTCFullYear()}${pad(base.getUTCMonth() + 1)}${pad(base.getUTCDate())}${pad(base.getUTCHours())}`,
    dataseries: Array.from({ length: 40 }, (_, i) => ({
      timepoint: i * 3, cloudcover: 1, seeing: 2, transparency: 2,
      temp2m: temp, wind10m: { direction: 'N', speed: 2 }, prec_type: 'none',
    })),
  };
}

function forecastData({ cloud = 23, fetchedAt = NOW, loc = A } = {}) {
  return {
    ...loc, fetchedAt,
    models: ['EC', 'GFS'].map((label) => ({
      label,
      hourly: {
        time: Array.from({ length: 120 }, (_, i) => localISO(new Date(NOW + (i - 24) * HOUR))),
        cloud_cover: Array(120).fill(cloud),
      },
    })),
  };
}

function harness({ forecast = null } = {}) {
  const clock = clockAt();
  const root = new Element('section', { id: 'view-astro' });
  const document = {
    hidden: false,
    getElementById: (id) => id === 'view-astro' ? root : root.querySelector('#' + id),
  };
  const requests = [];
  const intervals = new Map();
  let nextInterval = 0;
  const WH = {
    modules: {}, state: { loc: { ...A }, tab: 'astro', forecast, forecastAt: forecast?.fetchedAt || 0 },
    pad, fmtMD, fmtHM, WEEK: ['日', '一', '二', '三', '四', '五', '六'],
    esc: (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    parseLocalISO: (value) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(value || '');
      return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : null;
    },
    api: (url) => new Promise((resolve, reject) => {
      const u = new URL(url, 'http://test.invalid');
      assert.ok(['/api/7timer', '/api/forecast'].includes(u.pathname));
      requests.push({
        url: u, id: u.pathname === '/api/7timer' ? 'timer7' : 'forecast',
        lat: Number(u.searchParams.get('lat')), lon: Number(u.searchParams.get('lon')),
        resolve, reject, settled: false,
      });
    }),
  };
  vm.runInNewContext(astroCode, {
    WH, document, SunCalc, Date: clock.Date,
    setInterval: (fn, ms) => { const id = ++nextInterval; intervals.set(id, { fn, ms }); return id; },
    clearInterval: (id) => intervals.delete(id),
  }, { filename: astroPath, timeout: 1000 });
  const node = (selector) => {
    const found = root.querySelector(selector);
    assert.ok(found, `Rendered DOM lacks ${selector}`);
    return found;
  };
  function settle(id, value, loc, failure) {
    const pending = requests.filter((r) => !r.settled && r.id === id && r.lat === loc.lat && r.lon === loc.lon);
    assert.equal(pending.length, 1, `Expected one pending ${id} request for ${loc.name}`);
    pending[0].settled = true;
    pending[0][failure ? 'reject' : 'resolve'](value);
  }
  return {
    WH, root, document, clock, requests, intervals, node,
    html: (selector) => node(selector).innerHTML,
    status: (id) => node('#astro-status-' + id).textContent,
    init: () => WH.modules.astro.init(root),
    onShow: () => WH.modules.astro.onShow(),
    onLoc: (loc) => { WH.state.loc = { ...loc }; return WH.modules.astro.onLoc(); },
    click: (selector) => { const button = node(selector); assert.equal(typeof button.onclick, 'function'); return button.onclick(); },
    reply: (id, value, loc = A) => settle(id, value, loc, false),
    fail: (id, message = `${id} offline`, loc = A) => settle(id, new Error(message), loc, true),
    advance: (ms) => { clock.now += ms; },
    tick: () => intervals.forEach(({ fn, ms }) => { assert.equal(ms, MINUTE); fn(); }),
  };
}

function promiseOf(value) { assert.equal(typeof value?.then, 'function', 'Lifecycle/button must return a Promise'); return value; }
function sunVisible(h) {
  assert.match(h.html('#astro-sun table thead'), /日出 \/ 日落/);
  assert.equal((h.html('#astro-sun table tbody').match(/<tr>/g) || []).length, 7);
  assert.match(h.html('#astro-sun table tbody'), /\d{2}:\d{2} \/ \d{2}:\d{2}/);
}
function scoresFrom(h, source) {
  const html = h.html('#astro-scores');
  assert.equal((html.match(/class="score-card"/g) || []).length, 3);
  assert.match(html, source);
  assert.doesNotMatch(html, /sk-score|NaN|Infinity/);
  assert.equal((html.match(/class="score"[^>]*>\d+\.\d</g) || []).length, 3);
}
function timerVisible(h, temp = 11) { assert.match(h.html('#astro-blocks'), new RegExp(`>${temp}°<`)); }
function cloudVisible(h, cloud = 23) {
  assert.match(h.html('#astro-cloud thead'), />EC<\/span>|<\/span>EC<\/th>/);
  assert.match(h.html('#astro-cloud tbody'), new RegExp(`>${cloud}<\/td>`));
  assert.equal(h.node('#astro-cloud').classList.contains('tbl-skeleton'), false);
}
async function bootSuccess(h, timer = timerData(), forecast = forecastData()) {
  const ready = promiseOf(h.init());
  await flush();
  h.reply('timer7', timer);
  h.reply('forecast', forecast);
  await ready;
}

// All public astro interactions below use lifecycle methods or real onclicks.
test('two sources succeed; local sun/moon render before requests; fresh cache is reused', async () => {
  const h = harness();
  const ready = promiseOf(h.init());
  sunVisible(h);
  assert.strictEqual(h.node('#astro-cloud thead'), h.node('#astro-cloud').querySelector('thead'));
  assert.strictEqual(h.node('#astro-cloud tbody'), h.node('#astro-cloud').querySelector('tbody'));
  await flush();
  assert.equal(h.requests.length, 2);
  for (const r of h.requests) assert.equal(r.url.searchParams.has('refresh'), false);
  for (const id of ids) assert.match(h.status(id), /更新中/);
  h.reply('timer7', timerData());
  h.reply('forecast', forecastData());
  await ready;
  timerVisible(h); cloudVisible(h); scoresFrom(h, /7Timer/);
  for (const id of ids) {
    assert.match(h.status(id), /可用/);
    assert.ok(h.status(id).includes(fetchedText(NOW)));
    assert.equal(h.node('#astro-retry-' + id).classList.contains('hidden'), true);
    assert.equal(h.node('#astro-source-' + id).dataset.state, 'ok');
  }
  assert.equal(h.node('#st-refresh').disabled, false);
  await promiseOf(h.onShow());
  await promiseOf(h.onLoc(A));
  assert.equal(h.requests.length, 2);
  await promiseOf(h.init());
  assert.equal(h.intervals.size, 1, 'Re-init must replace the minute interval');
});

for (const failed of ids) {
  test(`${failed} fails independently; retry only that source with refresh=1 and recover`, async () => {
    const h = harness();
    const healthy = failed === 'timer7' ? 'forecast' : 'timer7';
    const ready = promiseOf(h.init());
    await flush();
    h.fail(failed);
    h.reply(healthy, healthy === 'timer7' ? timerData() : forecastData());
    await ready;
    sunVisible(h);
    scoresFrom(h, failed === 'timer7' ? /模型云量估算（EC）/ : /7Timer/);
    if (failed === 'timer7') cloudVisible(h); else timerVisible(h);
    assert.match(h.status(failed), /更新失败.*暂无可保留的数据.*offline/);
    assert.equal(h.node('#astro-source-' + failed).dataset.state, 'error');
    assert.equal(h.node('#astro-retry-' + failed).classList.contains('hidden'), false);
    assert.equal(h.node('#astro-retry-' + healthy).classList.contains('hidden'), true);
    const goodBefore = h.status(healthy);
    const retry = promiseOf(h.click('#astro-retry-' + failed));
    await flush();
    assert.equal(h.requests.length, 3);
    assert.equal(h.requests.at(-1).id, failed);
    assert.equal(h.requests.at(-1).url.searchParams.get('refresh'), '1');
    assert.equal(h.node('#astro-retry-' + failed).disabled, true);
    assert.equal(h.status(healthy), goodBefore);
    h.reply(failed, failed === 'timer7' ? timerData() : forecastData());
    await retry;
    timerVisible(h); cloudVisible(h); scoresFrom(h, /7Timer/);
    assert.doesNotMatch(h.status(failed), /失败|offline/);
    assert.equal(h.node('#astro-retry-' + failed).classList.contains('hidden'), true);
    assert.equal(h.node('#astro-retry-' + failed).disabled, false);
  });
}

test('first load: both failures settle without hiding locally computed sun/moon', async () => {
  const h = harness();
  const ready = promiseOf(h.init());
  sunVisible(h);
  const sun = h.html('#astro-sun table tbody');
  await flush();
  for (const id of ids) h.fail(id);
  await ready;
  assert.equal(h.html('#astro-sun table tbody'), sun);
  assert.match(h.html('#astro-scores'), /无数据/);
  assert.doesNotMatch(h.html('#astro-scores'), /sk-score/);
  assert.match(h.html('#astro-blocks'), /7Timer 暂不可用/);
  assert.match(h.html('#astro-cloud tbody'), /模型云量暂不可用/);
  for (const id of ids) assert.match(h.status(id), /更新失败.*暂无可保留的数据/);
  assert.equal(h.node('#st-refresh').disabled, false);
});

for (const fast of ids) {
  test(`${fast} renders and scores before the other slow source settles`, async () => {
    const h = harness();
    const slow = fast === 'timer7' ? 'forecast' : 'timer7';
    let complete = false;
    const ready = promiseOf(h.init());
    ready.then(() => { complete = true; });
    await flush();
    h.reply(fast, fast === 'timer7' ? timerData() : forecastData());
    await flush();
    assert.equal(complete, false);
    if (fast === 'timer7') timerVisible(h); else cloudVisible(h);
    scoresFrom(h, fast === 'timer7' ? /7Timer/ : /模型云量估算（EC）/);
    assert.match(h.status(fast), /可用/);
    assert.match(h.status(slow), /更新中/);
    assert.equal(h.node(fast === 'timer7' ? '#astro-blocks' : '#astro-cloud').getAttribute('aria-busy'), 'false');
    assert.equal(h.node(slow === 'timer7' ? '#astro-blocks' : '#astro-cloud').getAttribute('aria-busy'), 'true');
    assert.equal(h.node('#st-refresh').disabled, true);
    h.fail(slow);
    await ready;
  });
}

test('refresh-all failures preserve both last-good payloads and original fetch timestamps', async () => {
  const h = harness();
  const stAt = NOW - 5 * MINUTE, fcAt = NOW - 2 * MINUTE;
  await bootSuccess(h, timerData({ fetchedAt: stAt }), forecastData({ fetchedAt: fcAt }));
  const blocks = h.html('#astro-blocks'), cloud = h.html('#astro-cloud tbody');
  const init = h.node('#st-init').textContent;
  const shared = h.WH.state.forecast, sharedAt = h.WH.state.forecastAt;
  h.advance(2 * MINUTE);
  const refresh = promiseOf(h.click('#st-refresh'));
  await flush();
  assert.equal(h.requests.length, 4);
  for (const r of h.requests.slice(2)) assert.equal(r.url.searchParams.get('refresh'), '1');
  assert.equal(h.html('#astro-blocks'), blocks);
  assert.equal(h.html('#astro-cloud tbody'), cloud);
  for (const id of ids) h.fail(id, 'refresh offline');
  await refresh;
  assert.equal(h.html('#astro-blocks'), blocks);
  assert.equal(h.html('#astro-cloud tbody'), cloud);
  assert.equal(h.node('#st-init').textContent, init);
  assert.strictEqual(h.WH.state.forecast, shared);
  assert.equal(h.WH.state.forecastAt, sharedAt);
  for (const [id, at] of [['timer7', stAt], ['forecast', fcAt]]) {
    assert.match(h.status(id), /更新失败.*已保留上次成功数据.*refresh offline/);
    assert.ok(h.status(id).includes(fetchedText(at)));
    assert.equal(h.node('#astro-source-' + id).dataset.state, 'warn');
  }
  scoresFrom(h, /旧数据，仅供参考/);
});

test('partial models are useful; all-model errors and malformed responses cannot replace good data', async () => {
  const h = harness();
  const partial = forecastData();
  partial.models[1] = { label: 'GFS', error: 'unavailable' };
  await bootSuccess(h, timerData(), partial);
  cloudVisible(h);
  assert.doesNotMatch(h.html('#astro-cloud thead'), /GFS/);
  assert.match(h.status('forecast'), /GFS 暂不可用/);
  assert.equal(h.node('#astro-retry-forecast').classList.contains('hidden'), false);
  const cloud = h.html('#astro-cloud tbody'), blocks = h.html('#astro-blocks');
  const malformed = [
    { models: [{ label: 'EC', error: 'offline' }, { label: 'GFS', error: 'offline' }] },
    null, {}, { models: [] }, { models: [null] },
    { models: [{ label: 'EC', hourly: { time: [], cloud_cover: [] } }] },
    { models: [{ label: 'EC', hourly: { time: ['2026-11-20T20:00'], cloud_cover: ['20'] } }] },
    { models: [{ label: 'EC', hourly: { time: ['2026-11-20T20:00'], cloud_cover: [101] } }] },
  ];
  for (const bad of malformed) {
    const retry = promiseOf(h.click('#astro-retry-forecast'));
    await flush(); h.reply('forecast', bad); await retry;
    assert.equal(h.html('#astro-cloud tbody'), cloud);
    assert.strictEqual(h.WH.state.forecast, partial);
    assert.match(h.status('forecast'), /更新失败.*已保留上次成功数据/);
    assert.ok(h.status('forecast').includes(fetchedText(NOW)));
  }
  for (const bad of [null, {}, { init: 'bad', dataseries: [{ timepoint: 3 }] },
    { init: timerData().init, dataseries: [] }, { init: timerData().init, dataseries: [{ timepoint: '3' }] }]) {
    const retry = promiseOf(h.click('#astro-retry-timer7'));
    await flush(); h.reply('timer7', bad); await retry;
    assert.equal(h.html('#astro-blocks'), blocks);
    assert.match(h.status('timer7'), /更新失败.*已保留上次成功数据/);
  }
});

test('invalid model dates must not replace last-good cloud data', async () => {
  const h = harness();
  const good = forecastData();
  await bootSuccess(h, timerData(), good);
  const before = h.html('#astro-cloud tbody');
  const retry = promiseOf(h.click('#astro-retry-forecast'));
  await flush();
  h.reply('forecast', { fetchedAt: NOW + MINUTE, models: [
    { label: 'EC', hourly: { time: ['not-a-date'], cloud_cover: [42] } },
  ] });
  await retry;
  assert.equal(h.html('#astro-cloud tbody') === before, true, 'Unparseable dates must be rejected, not erase last-good rows');
  assert.strictEqual(h.WH.state.forecast, good);
  assert.match(h.status('forecast'), /更新失败.*已保留上次成功数据/);
});

test('mixed invalid cloud samples must not produce NaN fallback scores or table cells', async () => {
  const h = harness();
  const ready = promiseOf(h.init());
  await flush();
  const mixed = forecastData();
  for (const m of mixed.models) m.hourly.cloud_cover = m.hourly.cloud_cover.map((v, i) => i % 2 ? 'bad' : v);
  h.fail('timer7');
  h.reply('forecast', mixed);
  await ready;
  assert.deepEqual({
    invalidScores: /NaN|Infinity/.test(h.html('#astro-scores')),
    invalidCloudCells: /NaN|Infinity/.test(h.html('#astro-cloud tbody')),
  }, { invalidScores: false, invalidCloudCells: false }, 'Ignore invalid samples or reject the source');
});

test('location changes keep independent last-good caches and never show previous-location data', async () => {
  const h = harness();
  await bootSuccess(h);
  const sunA = h.html('#astro-sun table tbody');
  const toB = promiseOf(h.onLoc(B));
  sunVisible(h);
  assert.notEqual(h.html('#astro-sun table tbody'), sunA);
  assert.doesNotMatch(h.html('#astro-blocks'), />11°</);
  assert.doesNotMatch(h.html('#astro-cloud tbody'), />23<\/td>/);
  await flush();
  h.reply('timer7', timerData({ loc: B, temp: 27 }), B);
  h.reply('forecast', forecastData({ loc: B, cloud: 71 }), B);
  await toB;
  timerVisible(h, 27); cloudVisible(h, 71);
  const back = promiseOf(h.onLoc(A));
  timerVisible(h); cloudVisible(h);
  assert.equal(h.html('#astro-sun table tbody'), sunA);
  await back;
  assert.equal(h.requests.length, 4);
  const refreshB = promiseOf(h.onLoc(B));
  await refreshB;
  const failB = promiseOf(h.click('#st-refresh'));
  await flush();
  for (const id of ids) h.fail(id, 'B offline', B);
  await failB;
  timerVisible(h, 27); cloudVisible(h, 71);
  await promiseOf(h.onLoc(A));
  for (const id of ids) assert.doesNotMatch(h.status(id), /B offline/);
});

test('rapid A-B-A reuses A in-flight requests; early and late B responses cannot contaminate A', async () => {
  const h = harness();
  const firstA = promiseOf(h.init());
  await flush();
  const toB = promiseOf(h.onLoc(B));
  await flush();
  const backA = promiseOf(h.onLoc(A));
  await flush();
  assert.equal(h.requests.length, 4);
  h.reply('timer7', timerData({ loc: B, temp: 27 }), B);
  await flush();
  assert.doesNotMatch(h.html('#astro-blocks'), />27°</);
  assert.match(h.status('timer7'), /更新中/);
  const aForecast = forecastData();
  h.reply('timer7', timerData()); h.reply('forecast', aForecast);
  await Promise.all([firstA, backA]);
  const blocks = h.html('#astro-blocks'), cloud = h.html('#astro-cloud tbody');
  h.reply('forecast', forecastData({ loc: B, cloud: 71 }), B);
  await toB;
  assert.equal(h.html('#astro-blocks'), blocks);
  assert.equal(h.html('#astro-cloud tbody'), cloud);
  assert.strictEqual(h.WH.state.forecast, aForecast);
  await promiseOf(h.onLoc(B));
  timerVisible(h, 27); cloudVisible(h, 71);
  assert.equal(h.requests.length, 4, 'Inactive results should still populate their own cache');
});

test('concurrent lifecycle and button calls deduplicate by location and source', async () => {
  const h = harness();
  const jobs = [h.init(), h.onShow(), h.click('#st-refresh'), h.click('#astro-retry-timer7'),
    h.click('#astro-retry-forecast'), h.onLoc(A)];
  jobs.forEach(promiseOf);
  await flush();
  assert.equal(h.requests.length, 2);
  h.reply('timer7', timerData()); h.reply('forecast', forecastData());
  await Promise.all(jobs);
  const retries = [h.click('#astro-retry-forecast'), h.click('#astro-retry-forecast'), h.onShow()];
  await flush();
  assert.equal(h.requests.length, 3);
  assert.equal(h.requests.at(-1).id, 'forecast');
  h.reply('forecast', forecastData());
  await Promise.all(retries);
});

test('minute status ticks respect visibility; per-source TTL prompts and onShow refreshes stale data', async () => {
  const h = harness();
  await bootSuccess(h);
  h.advance(10 * MINUTE);
  h.document.hidden = true; h.tick();
  assert.doesNotMatch(h.status('forecast'), /已过期/);
  h.document.hidden = false; h.WH.state.tab = 'forecast'; h.tick();
  assert.doesNotMatch(h.status('forecast'), /已过期/);
  h.WH.state.tab = 'astro'; h.tick();
  assert.match(h.status('forecast'), /已过期，仅供参考/);
  assert.doesNotMatch(h.status('timer7'), /已过期/);
  assert.equal(h.node('#astro-retry-forecast').classList.contains('hidden'), false);
  assert.equal(h.requests.length, 2, 'Minute status updates must not start network requests');
  const refresh = promiseOf(h.onShow());
  await flush();
  assert.equal(h.requests.length, 3);
  assert.equal(h.requests.at(-1).id, 'forecast');
  h.reply('forecast', forecastData({ fetchedAt: h.clock.now }));
  await refresh;
  assert.doesNotMatch(h.status('forecast'), /已过期/);
  h.advance(35 * MINUTE); h.tick();
  assert.match(h.status('timer7'), /已过期，仅供参考/);
  scoresFrom(h, /旧数据，仅供参考/);
  const both = promiseOf(h.onShow());
  await flush();
  assert.equal(h.requests.length, 5);
  h.reply('timer7', timerData({ fetchedAt: h.clock.now }));
  h.reply('forecast', forecastData({ fetchedAt: h.clock.now }));
  await both;
  for (const id of ids) assert.doesNotMatch(h.status(id), /已过期/);
});

test('shared forecast cache is reused only when fresh, usable and for this location', async () => {
  for (const [cached, reusable] of [
    [forecastData({ fetchedAt: NOW - MINUTE }), true],
    [forecastData({ fetchedAt: NOW - 10 * MINUTE }), false],
    [forecastData({ loc: B }), false],
    [{ ...forecastData(), models: [] }, false],
  ]) {
    const h = harness({ forecast: cached });
    const ready = promiseOf(h.init());
    await flush();
    assert.equal(h.requests.length, reusable ? 1 : 2);
    if (reusable) {
      cloudVisible(h);
      assert.ok(h.status('forecast').includes(fetchedText(cached.fetchedAt)));
    } else h.reply('forecast', forecastData());
    h.reply('timer7', timerData());
    await ready;
  }
});

// Execute the complete server with HTTP/filesystem/fetch capabilities replaced.
// listen is a no-op: even server startup cannot create sockets, files or browsers.
function serverHarness() {
  const clock = clockAt();
  const files = new Map(), requests = [];
  let route;
  const mockFS = {
    mkdirSync() {},
    readFileSync: (file, encoding) => {
      if (!files.has(file)) throw new Error('ENOENT');
      return encoding ? files.get(file).toString(encoding) : Buffer.from(files.get(file));
    },
    writeFileSync: (file, body) => files.set(file, Buffer.from(body)),
  };
  const mockHTTP = { createServer: (handler) => {
    route = handler;
    return { on() { return this; }, listen() { return this; } };
  } };
  let version = 1;
  const fetch = async (url) => {
    requests.push(url);
    const body = Buffer.from(JSON.stringify(url.includes('7timer.info')
      ? { ...timerData(), version }
      : { hourly: forecastData({ cloud: version * 10 }).models[0].hourly }));
    return { status: 200, body: true, headers: { get: () => 'application/json' }, arrayBuffer: async () => body };
  };
  vm.runInNewContext(serverCode, {
    __dirname, Buffer, URL, AbortController, Date: clock.Date, fetch,
    console: { log() {}, error() {} },
    process: { env: {}, argv: ['--no-browser'], platform: 'test', exit: () => assert.fail('Unexpected server exit') },
    setTimeout: () => ({ unref() {} }), clearTimeout() {},
    require: (name) => {
      if (name === 'http') return mockHTTP;
      if (name === 'fs') return mockFS;
      if (name === 'path') return path;
      if (name === 'crypto') return require('node:crypto');
      if (name === 'child_process') return { spawn: () => assert.fail('Browser launch is forbidden') };
      assert.fail(`Unexpected server dependency: ${name}`);
    },
  }, { filename: serverPath, timeout: 1000 });
  return {
    clock, requests, files,
    bump: () => { version++; clock.now += MINUTE; },
    request: (url) => new Promise((resolve, reject) => {
      const res = {
        headersSent: false,
        writeHead(status) { this.statusCode = status; this.headersSent = true; },
        end(body) {
          try { resolve({ status: this.statusCode, data: JSON.parse(body.toString()) }); }
          catch (e) { reject(e); }
        },
      };
      route({ url, method: 'GET' }, res);
    }),
  };
}

for (const [endpoint, upstreamCount] of [['7timer', 1], ['forecast', 5]]) {
  test(`server /api/${endpoint}: refresh=1 bypasses a warm cache and replaces it`, async () => {
    const h = serverHarness();
    const url = `/api/${endpoint}?lat=${A.lat}&lon=${A.lon}`;
    const first = await h.request(url);
    assert.equal(first.status, 200);
    assert.equal(first.data.fetchedAt, NOW);
    assert.equal(h.requests.length, upstreamCount);
    assert.equal(h.files.size, 2, 'Cache lives only in the mocked filesystem');
    h.bump();
    const cached = await h.request(url);
    assert.deepEqual(cached, first);
    assert.equal(h.requests.length, upstreamCount);
    assert.deepEqual(await h.request(url + '&refresh=0'), first);
    assert.equal(h.requests.length, upstreamCount);
    const fresh = await h.request(url + '&refresh=1');
    assert.equal(fresh.status, 200);
    assert.equal(fresh.data.fetchedAt, NOW + MINUTE);
    assert.equal(h.requests.length, upstreamCount * 2);
    if (endpoint === '7timer') assert.equal(fresh.data.version, 2);
    else {
      assert.equal(fresh.data.models.length, 5);
      for (const m of fresh.data.models) assert.equal(m.hourly.cloud_cover[0], 20);
    }
    assert.deepEqual(await h.request(url), fresh);
    assert.equal(h.requests.length, upstreamCount * 2);
  });
}
