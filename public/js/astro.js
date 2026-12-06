/* M2 · 晴天钟模块：7Timer 天文预报 + 观星指数 + 模型云量对比 + 日月时刻 */
'use strict';

(() => {
  /* ---------- 7Timer 解码表 ---------- */
  const CLOUD_TXT = { 1: '0-6', 2: '6-19', 3: '19-31', 4: '31-44', 5: '44-56', 6: '56-69', 7: '69-81', 8: '81-94', 9: '94+' };
  const CLOUD_CLR = { 1: '#16324f', 2: '#1e4568', 3: '#2f5d84', 4: '#4a7ba3', 5: '#7aa0c2', 6: '#a8c4da', 7: '#cddceb', 8: '#e4ecf3', 9: '#f5f8fa' };
  const TRANS_TXT = { 1: '<0.3', 2: '0.3', 3: '0.45', 4: '0.6', 5: '0.75', 6: '0.9', 7: '1.1', 8: '>1.5' };
  const SEE_TXT = { 1: '<0.5', 2: '0.5', 3: '0.75', 4: '1.0', 5: '1.25', 6: '1.5', 7: '2.0', 8: '>2.5' };
  const GOODBAD = { 1: '#22591f', 2: '#2f6d2a', 3: '#4a7a2c', 4: '#77772a', 5: '#9c7426', 6: '#a55f1f', 7: '#a24a1c', 8: '#8f3a26' };
  const WIND_TXT = { 1: '<0.3', 2: '0.3-3', 3: '3-8', 4: '8-11', 5: '11-17', 6: '17-25', 7: '25-33', 8: '>33' };
  const PREC_TXT = { none: '', rain: '雨', snow: '雪', frzr: '冻雨', icep: '冰粒' };
  const DIR_ARROW = { N: '↓', NNE: '↓', NE: '↙', ENE: '←', E: '←', ESE: '←', SE: '↖', SSE: '↖', S: '↑', SSW: '↑', SW: '↗', WSW: '→', W: '→', WNW: '→', NW: '↘', NNW: '↘' };

  const PHASES = [
    [0.03, '朔（新月）'], [0.22, '娥眉月'], [0.28, '上弦月'], [0.47, '盈凸月'],
    [0.53, '望（满月）'], [0.72, '亏凸月'], [0.78, '下弦月'], [0.97, '残月'], [1.01, '朔（新月）'],
  ];
  const phaseName = (p) => (PHASES.find(([lim]) => p < lim) || [0, '朔（新月）'])[1];

  /* ---------- 日月工具 ---------- */
  const atNoon = (d) => { const x = new Date(d); x.setHours(12, 0, 0, 0); return x; };

  function astroNight(d, lat, lon) {
    let s = SunCalc.getTimes(atNoon(d), lat, lon).night;
    let e = SunCalc.getTimes(atNoon(new Date(d.getTime() + 86400e3)), lat, lon).nightEnd;
    if (isNaN(s)) s = SunCalc.getTimes(atNoon(d), lat, lon).nauticalDusk;
    if (isNaN(e)) e = SunCalc.getTimes(atNoon(new Date(d.getTime() + 86400e3)), lat, lon).nauticalDawn;
    if (isNaN(s) || isNaN(e)) return null;
    return { start: s, end: e };
  }

  const nightLenText = (win) => {
    if (!win) return '–';
    const h = (win.end - win.start) / 3600e3;
    return `${Math.floor(h)}时${String(Math.round((h % 1) * 60)).padStart(2, '0')}分`;
  };

  /* ---------- 状态：每个地点、每个数据源独立保存最后成功结果 ---------- */
  const SOURCE_CONFIG = {
    timer7: { name: '7Timer 天文预报', ttl: 45 * 60e3 },
    forecast: { name: '模型云量', ttl: 10 * 60e3 },
  };
  const sourceCache = new Map();
  let activeEntry = null;
  let timer7 = null;
  let statusTimer = null;
  const locKey = (loc) => `${loc.lat},${loc.lon}`;
  const dataTime = (s) => Number(s.data && s.data.fetchedAt) || s.receivedAt;
  const isStale = (id, s) => !!s.data && Date.now() - dataTime(s) >= SOURCE_CONFIG[id].ttl;
  const cloudValue = (v) => Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;
  function modelTime(t) {
    if (typeof t !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t)) return null;
    const d = WH.parseLocalISO(t);
    // Date 会自动进位非法月份/日期，必须回比原字符串。
    return d && `${d.getFullYear()}-${WH.fmtMD(d)}T${WH.fmtHM(d)}` === t ? d : null;
  }
  const cloudModels = (fc) => (Array.isArray(fc && fc.models) ? fc.models : []).filter((m) =>
    m && !m.error && Array.isArray(m.hourly && m.hourly.time) && Array.isArray(m.hourly.cloud_cover) &&
    m.hourly.time.some((t, i) => modelTime(t) && cloudValue(m.hourly.cloud_cover[i]) != null));

  function entryFor(loc) {
    const key = locKey(loc);
    let entry = sourceCache.get(key);
    if (!entry) {
      entry = { key, loc: { ...loc }, sources: {} };
      for (const id of Object.keys(SOURCE_CONFIG)) {
        entry.sources[id] = { data: null, receivedAt: 0, lastAttempt: 0, error: '', pending: null };
      }
    }
    sourceCache.delete(key);
    sourceCache.set(key, entry);
    if (sourceCache.size > 12) sourceCache.delete(sourceCache.keys().next().value);
    return entry;
  }

  const scoreSkeleton = () => Array.from({ length: 3 }, () => `
    <div class="score-card sk-score-card" aria-hidden="true">
      <span class="sk sk-date"></span><span class="sk sk-score"></span>
      <span class="sk sk-items"></span><span class="sk sk-items"></span>
    </div>`).join('');

  const skeletonTable = (table, cols) => {
    table.classList.add('tbl-skeleton');
    table.querySelector('thead').innerHTML = '<tr>' + '<th><span class="sk sk-line"></span></th>'.repeat(cols) + '</tr>';
    table.querySelector('tbody').innerHTML = Array.from({ length: 8 }, () =>
      '<tr>' + '<td><span class="sk"></span></td>'.repeat(cols) + '</tr>').join('');
  };

  const initTime = () => {
    if (!timer7 || !timer7.init) return null;
    const s = String(timer7.init);
    return new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10)));
  };
  const pointTime = (tp) => new Date(initTime().getTime() + tp * 3600e3);

  /* ---------- 渲染 ---------- */
  function render(el) {
    el.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <h2>观星指数</h2>
          <span class="note">未来三晚 · 满分 10 · 7Timer 不可用时按模型云量估算</span>
        </div>
        <div class="astro-sources" aria-label="晴天钟数据源">
          ${Object.entries(SOURCE_CONFIG).map(([id, cfg]) => `
            <div class="astro-source" id="astro-source-${id}">
              <div class="astro-source-head">
                <strong>${cfg.name}</strong>
                <button class="ghost hidden" type="button" id="astro-retry-${id}" aria-label="重试${cfg.name}">重试此源</button>
              </div>
              <div class="astro-source-status" id="astro-status-${id}" role="status" aria-live="polite"></div>
            </div>`).join('')}
        </div>
        <div id="astro-scores" class="score-cards"></div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>晴天钟</h2>
          <span class="note" id="st-init"></span>
          <span class="spacer"></span>
          <button class="ghost" type="button" id="st-refresh">刷新全部</button>
        </div>
        <div id="astro-blocks"><div class="sk sk-chart"></div></div>
        <div class="legend-bar">
          <span>云量（晴→阴）</span><span class="seg">${[1, 3, 5, 7, 9].map((k) => `<i style="background:${CLOUD_CLR[k]}"></i>`).join('')}</span>
          <span style="margin-left:14px">透明度 / 视宁度（好→差）</span><span class="seg">${[1, 3, 5, 7, 8].map((k) => `<i style="background:${GOODBAD[k]}"></i>`).join('')}</span>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>模型云量对比</h2>
          <span class="note">未来 72 小时（单位 %）</span>
        </div>
        <div class="tbl-wrap"><table class="tbl" id="astro-cloud"><thead></thead><tbody></tbody></table></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>日月时刻</h2><span class="note">7 天 · 当地时间</span></div>
        <div class="tbl-wrap" style="max-height:none" id="astro-sun"><table class="tbl"><thead></thead><tbody></tbody></table></div>
      </div>`;
    el.querySelector('#st-refresh').onclick = () => load(true);
    for (const id of Object.keys(SOURCE_CONFIG)) {
      el.querySelector('#astro-retry-' + id).onclick = () => load(true, id);
    }
    if (!WH.state.loc) {
      activeEntry = null;
      timer7 = null;
      el.innerHTML += '<div class="loading">请先点击右上角设置地点</div>';
      return;
    }
    activeEntry = entryFor(WH.state.loc);
    // 日月时刻为本地计算，不等待任一远程数据源。
    renderSun(el);
    return load();
  }

  function renderSourceStatus(el, entry) {
    let busy = false;
    for (const [id, cfg] of Object.entries(SOURCE_CONFIG)) {
      const s = entry.sources[id];
      const pending = !!s.pending;
      const stale = isStale(id, s);
      const missing = id === 'forecast' && s.data
        ? (s.data.models || []).filter((m) => m && m.error).map((m) => m.label).join('、') : '';
      busy = busy || pending;
      const parts = [pending ? '更新中' : s.error ? '更新失败' : s.data ? '可用' : '尚无数据'];
      if (s.data) {
        const at = new Date(dataTime(s));
        parts.push(`抓取于 ${at.getFullYear()}-${WH.fmtMD(at)} ${WH.fmtHM(at)}`);
        if (stale) parts.push('已过期，仅供参考');
        if (s.error) parts.push('已保留上次成功数据');
      } else if (s.error) {
        parts.push('暂无可保留的数据');
      }
      if (missing) parts.push(`${missing} 暂不可用`);
      if (s.error) parts.push(s.error);
      const status = el.querySelector('#astro-status-' + id);
      const text = parts.join(' · ');
      if (status.textContent !== text) status.textContent = text;
      el.querySelector('#astro-source-' + id).dataset.state = s.error && !s.data ? 'error' : s.error || stale || missing ? 'warn' : 'ok';
      const retry = el.querySelector('#astro-retry-' + id);
      retry.classList.toggle('hidden', !s.error && !stale && !missing);
      retry.disabled = pending;
      retry.textContent = pending ? '重试中…' : '重试此源';
    }
    el.querySelector('#st-refresh').disabled = busy;
  }

  function renderResults(entry) {
    if (activeEntry !== entry || !WH.state.loc || locKey(WH.state.loc) !== entry.key) return;
    const el = document.getElementById('view-astro');
    const st = entry.sources.timer7;
    const fc = entry.sources.forecast;
    timer7 = st.data;
    if (!st.data && !fc.data && (st.pending || fc.pending)) {
      el.querySelector('#astro-scores').innerHTML = scoreSkeleton();
    } else {
      renderScores(el, fc.data);
    }
    const blocks = el.querySelector('#astro-blocks');
    blocks.setAttribute('aria-busy', String(!!st.pending));
    if (st.data) renderBlocks(el);
    else {
      el.querySelector('#st-init').textContent = '';
      blocks.innerHTML = st.pending ? '<div class="sk sk-chart" aria-hidden="true"></div>'
        : '<div class="faint">7Timer 暂不可用，可重试此源；模型云量和日月时刻仍可独立查看。</div>';
    }
    const cloud = el.querySelector('#astro-cloud');
    cloud.setAttribute('aria-busy', String(!!fc.pending));
    if (!fc.data && fc.pending) skeletonTable(cloud, 6);
    else renderCloud(el, fc.data);
    renderSourceStatus(el, entry);
  }

  function validateSource(id, d) {
    if (id === 'timer7') {
      if (!/^\d{10}$/.test(String(d && d.init)) || !Array.isArray(d.dataseries) || !d.dataseries.length ||
          !d.dataseries.every((p) => p && Number.isFinite(p.timepoint))) {
        throw new Error('7Timer 未返回有效天文预报');
      }
    } else if (!cloudModels(d).length) {
      throw new Error('没有可用的模型云量数据');
    }
  }

  async function fetchSource(id, loc, force) {
    if (id === 'forecast' && !force) {
      const cached = WH.state.forecast;
      const at = Number(cached && cached.fetchedAt) || WH.state.forecastAt;
      if (cached && cached.lat === loc.lat && cached.lon === loc.lon &&
          Date.now() - at < SOURCE_CONFIG.forecast.ttl && cloudModels(cached).length) return cached;
    }
    const path = id === 'timer7' ? '/api/7timer' : '/api/forecast';
    return WH.api(`${path}?lat=${loc.lat}&lon=${loc.lon}${force ? '&refresh=1' : ''}`);
  }

  function loadSource(entry, id, force) {
    const s = entry.sources[id];
    if (s.pending) return s.pending;
    s.lastAttempt = Date.now();
    // 每个源自行收敛失败，成功源不必等另一个源完成才显示。
    s.pending = Promise.resolve().then(async () => {
      try {
        const d = await fetchSource(id, entry.loc, force);
        validateSource(id, d);
        s.data = d;
        s.receivedAt = Date.now();
        s.error = '';
        if (id === 'forecast' && activeEntry === entry && WH.state.loc && locKey(WH.state.loc) === entry.key) {
          WH.state.forecast = d;
          WH.state.forecastAt = s.receivedAt;
        }
      } catch (e) {
        s.error = e.message || '请求失败，请稍后重试';
      } finally {
        s.pending = null;
        renderResults(entry);
      }
    });
    return s.pending;
  }

  function load(force = false, only = null) {
    if (!WH.state.loc) return Promise.resolve();
    const entry = entryFor(WH.state.loc);
    activeEntry = entry;
    const jobs = [];
    for (const id of only ? [only] : Object.keys(SOURCE_CONFIG)) {
      const s = entry.sources[id];
      if (s.pending) jobs.push(s.pending);
      else if (force || ((!s.data || isStale(id, s) || s.error) && Date.now() - s.lastAttempt >= 60000)) {
        jobs.push(loadSource(entry, id, force || !!s.error));
      }
    }
    renderResults(entry);
    return Promise.all(jobs);
  }

  /* ---------- 观星指数 ---------- */
  function night7t(win) {
    const ds = (timer7 && timer7.dataseries) || [];
    const inWin = ds.filter((p) => {
      const t = pointTime(p.timepoint);
      return t >= win.start && t <= win.end && p.cloudcover > 0;
    });
    if (!inWin.length) return null;
    const avg = (arr, f) => arr.reduce((s, x) => s + f(x), 0) / arr.length;
    return {
      cloudFrac: avg(inWin, (p) => (p.cloudcover - 1) / 8),
      seePen: avg(inWin, (p) => ((p.seeing || 4.5) - 1) / 7),
      transpPen: avg(inWin, (p) => ((p.transparency || 4.5) - 1) / 7),
      n: inWin.length,
    };
  }

  function nightModelCloud(win, fc) {
    const models = cloudModels(fc);
    for (const lbl of ['EC', 'GFS', 'ICON', 'CMA', 'GEM']) {
      const m = models.find((x) => x.label === lbl);
      if (!m) continue;
      const vals = [];
      for (let i = 0; i < m.hourly.time.length; i++) {
        const d = modelTime(m.hourly.time[i]);
        const v = cloudValue(m.hourly.cloud_cover[i]);
        if (d && d >= win.start && d <= win.end && v != null) vals.push(v);
      }
      if (vals.length) return { cloudFrac: vals.reduce((a, b) => a + b, 0) / vals.length / 100, src: lbl, seePen: null, transpPen: null, n: vals.length };
    }
    return null;
  }

  function moonPenalty(win, lat, lon) {
    const mid = new Date((win.start.getTime() + win.end.getTime()) / 2);
    const illum = SunCalc.getMoonIllumination(mid).fraction;
    let up = 0, tot = 0;
    for (let t = win.start; t <= win.end; t = new Date(t.getTime() + 30 * 60e3)) {
      tot++;
      if (SunCalc.getMoonPosition(t, lat, lon).altitude > 0) up++;
    }
    return { illum, upFrac: tot ? up / tot : 0 };
  }

  /* 当晚最佳观测窗口：在 7Timer 逐 3h 块上找 6~12 小时的高分段
   * 优先长窗口；没有任何窗口 ≥6 分时取全场最优 */
  function bestWindow(win, lat, lon) {
    const ds = (timer7 && timer7.dataseries) || [];
    const blocks = [];
    for (const p of ds) {
      const t = pointTime(p.timepoint);
      if (t >= win.start && t <= win.end) blocks.push({ p, t });
    }
    if (blocks.length < 2) return null;
    const illum = SunCalc.getMoonIllumination(new Date((win.start.getTime() + win.end.getTime()) / 2)).fraction;
    const bs = blocks.map(({ p, t }) => {
      const cloud = (p.cloudcover - 1) / 8;
      const see = ((p.seeing || 4.5) - 1) / 7;
      const tr = ((p.transparency || 4.5) - 1) / 7;
      const moonUp = SunCalc.getMoonPosition(t, lat, lon).altitude > 0 ? 1 : 0;
      return 10 * (0.5 * (1 - cloud) + 0.15 * (1 - see) + 0.15 * (1 - tr) + 0.2 * (1 - illum * moonUp));
    });
    let best = null;
    for (let len = Math.min(4, blocks.length); len >= 2; len--) {
      for (let i = 0; i + len <= blocks.length; i++) {
        const avg = bs.slice(i, i + len).reduce((a, b) => a + b, 0) / len;
        if (!best || avg > best.avg + 1e-9) best = { i, len, avg };
      }
      if (best && best.len === len && best.avg >= 6) break; // 长窗口已够好，不再取更短
    }
    if (!best) return null;
    const s = blocks[best.i].t;
    const eRaw = new Date(blocks[best.i + best.len - 1].t.getTime() + 3 * 3600e3);
    const e = eRaw < win.end ? eRaw : new Date(win.end);
    return { s, e, avg: best.avg };
  }

  function renderScores(el, fc) {
    const box = el.querySelector('#astro-scores');
    if (!WH.state.loc) return;
    const { lat, lon } = WH.state.loc;
    const cards = [];
    const base = new Date(); base.setHours(12, 0, 0, 0);
    for (let i = 0; i < 3; i++) {
      const d = new Date(base.getTime() + i * 86400e3);
      const win = astroNight(d, lat, lon);
      if (!win) {
        cards.push(`<div class="score-card"><div class="date">${WH.fmtMD(d)} 夜</div><div class="score" style="color:var(--faint)">–</div><div class="muted">极昼 / 极夜</div></div>`);
        continue;
      }
      let n = timer7 ? night7t(win) : null;
      let sourceId = 'timer7';
      let src = '7Timer';
      if (!n) {
        n = nightModelCloud(win, fc);
        sourceId = 'forecast';
        src = n ? '模型云量估算（' + n.src + '）' : '无数据';
      }
      const source = activeEntry.sources[sourceId];
      const referenceOnly = !!n && (!!source.error || isStale(sourceId, source));
      if (referenceOnly) src += ' · 旧数据，仅供参考';
      const mp = moonPenalty(win, lat, lon);
      let score = null;
      if (n) {
        const seePen = n.seePen == null ? 0.4 : n.seePen;
        const trPen = n.transpPen == null ? 0.4 : n.transpPen;
        score = 10 * (0.5 * (1 - n.cloudFrac) + 0.15 * (1 - seePen) + 0.15 * (1 - trPen) + 0.2 * (1 - mp.illum * mp.upFrac));
      }
      const bw = timer7 && n && n.seePen != null ? bestWindow(win, lat, lon) : null;
      const col = score == null ? 'var(--faint)' : score >= 8 ? 'var(--score-hi)' : score >= 6 ? 'var(--score-mid)' : score >= 4 ? 'var(--score-low)' : 'var(--score-bad)';
      const lv = score == null ? '无数据' : score >= 8 ? '极佳' : score >= 6 ? '良好' : score >= 4 ? '一般' : '差';
      cards.push(`
        <div class="score-card">
          <div class="date">${i === 0 ? '今晚' : WH.fmtMD(d) + ' 夜'} · 天文夜 ${nightLenText(win)}</div>
          <div class="row1"><span class="score" style="color:${col}">${score == null ? '–' : score.toFixed(1)}</span><span class="lv" style="color:${col}">${lv}</span></div>
          <div class="items">
            <span>云量 <b>${n ? Math.round(n.cloudFrac * 100) + '%' : '–'}</b></span>
            <span>月光 <b>${Math.round(mp.illum * 100)}% × ${Math.round(mp.upFrac * 100)}%</b></span>
            <span>视宁度 <b>${n && n.seePen != null ? SEE_TXT[Math.max(1, Math.min(8, Math.round(1 + n.seePen * 7)))] + '"' : '–'}</b></span>
            <span>透明度 <b>${n && n.transpPen != null ? TRANS_TXT[Math.max(1, Math.min(8, Math.round(1 + n.transpPen * 7)))] : '–'}</b></span>
            <span style="grid-column:1/3" class="faint">${src} · ${n ? n.n : 0} 个采样</span>
          </div>
          ${bw ? `<div class="best">${referenceOnly ? '参考窗口（旧数据）' : '推荐窗口'} <b>${WH.pad(bw.s.getHours())}:00 – ${WH.pad(bw.e.getHours())}:${WH.pad(bw.e.getMinutes())}</b> · 时段评分约 ${bw.avg.toFixed(1)}</div>` : ''}
        </div>`);
    }
    box.innerHTML = cards.join('');
  }

  /* ---------- 7Timer 色块矩阵 ---------- */
  function renderBlocks(el) {
    const box = el.querySelector('#astro-blocks');
    if (!timer7 || !timer7.dataseries || !timer7.dataseries.length) {
      box.innerHTML = '<div class="faint">7Timer 暂无数据</div>';
      return;
    }
    const ds = timer7.dataseries;
    const it = initTime();
    el.querySelector('#st-init').textContent = `7Timer! 起报 ${WH.fmtMD(it)} ${WH.pad(it.getUTCHours())}:00 UTC，逐 3 小时 × ${ds.length} 点`;

    const now = Date.now();
    const cols = ds.map((p) => {
      const t = pointTime(p.timepoint);
      return { p, t, near: Math.abs(t.getTime() - now) < 90 * 60e3 };
    });

    const head = cols.map(({ t, near }) =>
      `<th scope="col"${near ? ' style="color:var(--warn)"' : ''}>${t.getHours()}<br>${WH.fmtMD(t)}</th>`).join('');

    const mkRow = (name, cells, extra = '') => `<tr${extra}><td class="rowname">${name}</td>${cells}</tr>`;
    // 背景亮度高于阈值时改用深色文字，避免浅色块（如云量 69%+）上白字不可读
    const blkTxt = (hex) => {
      const h = String(hex).replace('#', '');
      if (h.length < 6) return 'rgba(255,255,255,0.92)';
      const lum = [0, 2, 4].reduce((s, i) => s + parseInt(h.slice(i, i + 2), 16) * [0.2126, 0.7152, 0.0722][i / 2], 0);
      return lum > 150 ? '#232e3d' : 'rgba(255,255,255,0.92)';
    };
    const cell = ({ p }, key, txtMap, clrMap) => {
      const v = p[key];
      if (v == null || v < 0) return `<td><div class="blk" style="background:var(--blk-alt);color:var(--faint)">N/A</div></td>`;
      const bg = clrMap[v] || '#333';
      return `<td><div class="blk" style="background:${bg};color:${blkTxt(bg)}">${txtMap ? (txtMap[v] || v) : v}</div></td>`;
    };

    const cloudRow = mkRow('云量 %', cols.map((c) => cell(c, 'cloudcover', CLOUD_TXT, CLOUD_CLR)).join(''));
    const transRow = mkRow('透明度 mag', cols.map((c) => cell(c, 'transparency', TRANS_TXT, GOODBAD)).join(''));
    const seeRow = mkRow('视宁度 ″', cols.map((c) => cell(c, 'seeing', SEE_TXT, GOODBAD)).join(''));

    const tempCells = cols.map(({ p }) => {
      const v = p.temp2m;
      const col = v == null ? 'var(--faint)' : v <= 0 ? 'var(--tmin)' : v >= 32 ? 'var(--tmax)' : 'var(--blk-txt)';
      return `<td><div class="blk" style="background:var(--blk-bg);color:${col}">${v == null ? '–' : v + '°'}</div></td>`;
    }).join('');
    const windCells = cols.map(({ p }) => {
      const w = p.wind10m || {};
      const d = DIR_ARROW[w.direction] || '';
      return `<td><div class="blk" style="background:var(--blk-bg)" title="${WH.esc(w.direction || '')} ${WIND_TXT[w.speed] || ''} m/s">${d}${w.speed || ''}</div></td>`;
    }).join('');
    const precCells = cols.map(({ p }) => {
      const t = PREC_TXT[p.prec_type] != null ? PREC_TXT[p.prec_type] : '';
      return `<td><div class="blk" style="background:var(--blk-bg);color:var(--blk-dim)">${t || '·'}</div></td>`;
    }).join('');

    box.innerHTML = `
      <table class="blocks">
        <tr><td class="rowname"></td>${head}</tr>
        ${cloudRow}${transRow}${seeRow}
        ${mkRow('气温 °C', tempCells)}
        ${mkRow('风', windCells)}${mkRow('降水', precCells)}
      </table>`;
  }

  /* ---------- 模型云量对比表 ---------- */
  function renderCloud(el, fc) {
    const models = cloudModels(fc);
    const colors = { EC: '#e8a23c', GFS: '#5aa9e6', ICON: '#58b368', CMA: '#e06060', GEM: '#9d8cd8' };
    const thead = el.querySelector('#astro-cloud thead');
    const tbody = el.querySelector('#astro-cloud tbody');
    el.querySelector('#astro-cloud').classList.remove('tbl-skeleton');
    if (!models.length) {
      thead.innerHTML = '<tr><th scope="col">模型云量</th></tr>';
      tbody.innerHTML = '<tr><td class="txt">模型云量暂不可用，可重试此源；7Timer 和日月时刻不受影响。</td></tr>';
      return;
    }
    thead.innerHTML = '<tr><th scope="col">时间</th>' + models.map((m) => `<th scope="col"><span class="mdot" style="background:${colors[m.label] || '#888'}"></span>${m.label}</th>`).join('') + '</tr>';

    let times = [];
    for (const m of models) {
      const validTimes = m.hourly.time.filter((t) => modelTime(t));
      if (validTimes.length > times.length) times = validTimes;
    }

    const nowH = new Date(); nowH.setMinutes(0, 0, 0);
    let start = times.findIndex((t) => WH.parseLocalISO(t) >= nowH);
    if (start < 0) start = 0;
    const end = Math.min(start + 72, times.length);

    const valMaps = models.map((m) => {
      const map = new Map();
      m.hourly.time.forEach((t, i) => {
        const v = cloudValue(m.hourly.cloud_cover[i]);
        if (modelTime(t) && v != null) map.set(t, v);
      });
      return map;
    });

    let html = '';
    let lastDay = -1;
    for (let i = start; i < end; i++) {
      const t = times[i];
      const dt = WH.parseLocalISO(t);
      if (!dt) continue;
      if (dt.getDate() !== lastDay) {
        lastDay = dt.getDate();
        html += `<tr class="day-sep"><td colspan="${models.length + 1}">${WH.pad(dt.getMonth() + 1)}-${WH.pad(dt.getDate())} 周${WH.WEEK[dt.getDay()]}</td></tr>`;
      }
      const cells = models.map((m, k) => {
        const v = valMaps[k].get(t);
        const style = v == null ? ' class="val-null"' : v >= 80 ? ' style="color:var(--txt);font-weight:600"' : v >= 40 ? '' : ' style="color:var(--dim)"';
        return `<td${style}>${v == null ? '–' : Math.round(v)}</td>`;
      }).join('');
      html += `<tr><td class="txt">${WH.pad(dt.getHours())}:00</td>${cells}</tr>`;
    }
    tbody.innerHTML = html;
  }

  /* ---------- 日月时刻表 ---------- */
  function renderSun(el) {
    const table = el.querySelector('#astro-sun table');
    if (!WH.state.loc) return;
    table.classList.remove('tbl-skeleton');
    const { lat, lon } = WH.state.loc;
    const fmt = (d) => (d && !isNaN(d)) ? WH.fmtHM(d) : '–';
    table.querySelector('thead').innerHTML =
      '<tr><th scope="col">日期</th><th scope="col">日出 / 日落</th><th scope="col">民用晨昏</th><th scope="col">航海晨昏</th><th scope="col">天文晨昏</th><th scope="col">天文夜长</th><th scope="col">月出 / 月落</th><th scope="col" class="txt">月相 · 照明</th></tr>';
    const rows = [];
    const base = new Date(); base.setHours(12, 0, 0, 0);
    for (let i = 0; i < 7; i++) {
      const d = new Date(base.getTime() + i * 86400e3);
      const t = SunCalc.getTimes(d, lat, lon);
      const mt = SunCalc.getMoonTimes(d, lat, lon);
      const mi = SunCalc.getMoonIllumination(d);
      rows.push(`
        <tr>
          <td class="txt">${i === 0 ? '今天' : '周' + WH.WEEK[d.getDay()]}<span class="faint"> ${WH.fmtMD(d)}</span></td>
          <td>${fmt(t.sunrise)} / ${fmt(t.sunset)}</td>
          <td>${fmt(t.dawn)} / ${fmt(t.dusk)}</td>
          <td>${fmt(t.nauticalDawn)} / ${fmt(t.nauticalDusk)}</td>
          <td>${fmt(t.nightEnd)} / ${fmt(t.night)}</td>
          <td>${nightLenText(astroNight(d, lat, lon))}</td>
          <td>${fmt(mt.rise)} / ${fmt(mt.set)}</td>
          <td class="txt">${phaseName(mi.phase)}<span class="faint"> ${Math.round(mi.fraction * 100)}%</span></td>
        </tr>`);
    }
    table.querySelector('tbody').innerHTML = rows.join('');
  }

  WH.modules.astro = {
    inited: false,
    init(el) {
      clearInterval(statusTimer);
      statusTimer = setInterval(() => {
        if (WH.state.tab !== 'astro' || document.hidden || !activeEntry) return;
        renderSourceStatus(el, activeEntry);
        if (activeEntry.sources.timer7.data || activeEntry.sources.forecast.data) {
          renderScores(el, activeEntry.sources.forecast.data);
        }
      }, 60000);
      return render(el);
    },
    onLoc() { return render(document.getElementById('view-astro')); },
    onShow() { return load(); },
  };
})();
