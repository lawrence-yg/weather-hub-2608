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

  /* ---------- 状态 ---------- */
  let timer7 = null;
  let lastLoad = 0;
  let pendingKey = null;
  let loadVersion = 0;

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

  function showSkeleton(el) {
    el.setAttribute('aria-busy', 'true');
    el.querySelector('#astro-scores').innerHTML = scoreSkeleton();
    skeletonTable(el.querySelector('#astro-cloud'), 6);
    skeletonTable(el.querySelector('#astro-sun table'), 8);
  }

  const initTime = () => {
    if (!timer7 || !timer7.init) return null;
    const s = timer7.init;
    return new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10)));
  };
  const pointTime = (tp) => new Date(initTime().getTime() + tp * 3600e3);

  /* ---------- 渲染 ---------- */
  function render(el) {
    el.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <h2>观星指数</h2>
          <span class="note">未来三晚 · 综合 7Timer 云量、视宁度、透明度与月照，满分 10</span>
        </div>
        <div id="astro-scores" class="score-cards"></div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>晴天钟</h2>
          <span class="note" id="st-init"></span>
          <span class="spacer"></span>
          <button class="ghost" id="st-refresh">刷新</button>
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
          <span class="note">未来 72 小时 · 底色行为天文夜间（单位 %）</span>
        </div>
        <div class="tbl-wrap"><table class="tbl" id="astro-cloud"><thead></thead><tbody></tbody></table></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>日月时刻</h2><span class="note">7 天 · 当地时间</span></div>
        <div class="tbl-wrap" style="max-height:none" id="astro-sun"><table class="tbl"><thead></thead><tbody></tbody></table></div>
      </div>`;
    el.querySelector('#st-refresh').onclick = () => load(true);
    if (!WH.state.loc) {
      el.innerHTML += '<div class="loading">请先点击右上角设置地点</div>';
      return;
    }
    showSkeleton(el);
    load();
  }

  async function load(force) {
    const el = document.getElementById('view-astro');
    if (!WH.state.loc) return;
    const loc = WH.state.loc;
    const { lat, lon } = loc;
    const key = `${lat},${lon}`;
    if (pendingKey === key) return;
    if (!force && timer7 && Date.now() - lastLoad < 30 * 60 * 1000) {
      el.removeAttribute('aria-busy');
      return;
    }
    const version = ++loadVersion;
    pendingKey = key;
    el.setAttribute('aria-busy', 'true');
    try {
      const [st, fc] = await Promise.all([WH.api(`/api/7timer?lat=${lat}&lon=${lon}`), ensureForecast(loc)]);
      if (version !== loadVersion) return;
      timer7 = st;
      lastLoad = Date.now();
      renderScores(el);
      renderBlocks(el);
      renderCloud(el, fc);
      renderSun(el);
    } catch (e) {
      if (version !== loadVersion) return;
      WH.toast('晴天钟数据获取失败：' + e.message);
      el.querySelector('#astro-scores').innerHTML = `<div class="loading" style="color:var(--err)">${WH.esc(e.message)}</div>`;
      el.querySelector('#astro-blocks').innerHTML = '<div class="faint">晴天钟数据暂不可用</div>';
      const cloud = el.querySelector('#astro-cloud');
      cloud.classList.remove('tbl-skeleton');
      cloud.querySelector('thead').innerHTML = '';
      cloud.querySelector('tbody').innerHTML = '';
      renderSun(el);
    } finally {
      if (version === loadVersion) {
        pendingKey = null;
        el.removeAttribute('aria-busy');
      }
    }
  }

  async function ensureForecast(loc) {
    if (WH.state.forecast && Date.now() - WH.state.forecastAt < 10 * 60 * 1000) return WH.state.forecast;
    const { lat, lon } = loc;
    const d = await WH.api(`/api/forecast?lat=${lat}&lon=${lon}`);
    if (WH.state.loc === loc) {
      WH.state.forecast = d;
      WH.state.forecastAt = Date.now();
    }
    return d;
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
    const models = (fc && fc.models || []).filter((m) => !m.error && m.hourly && m.hourly.cloud_cover);
    for (const lbl of ['EC', 'GFS', 'ICON', 'CMA']) {
      const m = models.find((x) => x.label === lbl);
      if (!m) continue;
      const vals = [];
      for (let i = 0; i < m.hourly.time.length; i++) {
        const d = WH.parseLocalISO(m.hourly.time[i]);
        if (d >= win.start && d <= win.end && m.hourly.cloud_cover[i] != null) vals.push(m.hourly.cloud_cover[i]);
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

  function renderScores(el) {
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
      let src = '7Timer';
      if (!n) {
        n = nightModelCloud(win, WH.state.forecast);
        src = n ? '模型云量（' + n.src + '）' : '无数据';
      }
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
          ${bw ? `<div class="best">推荐窗口 <b>${WH.pad(bw.s.getHours())}:00 – ${WH.pad(bw.e.getHours())}:${WH.pad(bw.e.getMinutes())}</b> · 时段评分约 ${bw.avg.toFixed(1)}</div>` : ''}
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
    const models = (fc.models || []).filter((m) => !m.error && m.hourly && m.hourly.cloud_cover);
    const colors = { EC: '#e8a23c', GFS: '#5aa9e6', ICON: '#58b368', CMA: '#e06060', GEM: '#9d8cd8' };
    const thead = el.querySelector('#astro-cloud thead');
    const tbody = el.querySelector('#astro-cloud tbody');
    el.querySelector('#astro-cloud').classList.remove('tbl-skeleton');
    if (!models.length) { tbody.innerHTML = ''; return; }
    thead.innerHTML = '<tr><th scope="col">时间</th>' + models.map((m) => `<th scope="col"><span class="mdot" style="background:${colors[m.label] || '#888'}"></span>${m.label}</th>`).join('') + '</tr>';

    let axis = models[0];
    for (const m of models) if (m.hourly.time.length > axis.hourly.time.length) axis = m;
    const times = axis.hourly.time;

    const { lat, lon } = WH.state.loc;
    const nightSet = new Set();
    const base = new Date(); base.setHours(12, 0, 0, 0);
    for (let i = -1; i < 4; i++) {
      const win = astroNight(new Date(base.getTime() + i * 86400e3), lat, lon);
      if (!win) continue;
      for (let k = 0; k < times.length; k++) {
        const d = WH.parseLocalISO(times[k]);
        if (d >= win.start && d <= win.end) nightSet.add(times[k]);
      }
    }

    const nowH = new Date(); nowH.setMinutes(0, 0, 0);
    let start = times.findIndex((t) => WH.parseLocalISO(t) >= nowH);
    if (start < 0) start = 0;
    const end = Math.min(start + 72, times.length);

    const valMaps = models.map((m) => {
      const map = new Map();
      m.hourly.time.forEach((t, i) => { if (m.hourly.cloud_cover[i] != null) map.set(t, m.hourly.cloud_cover[i]); });
      return map;
    });

    let html = '';
    let lastDay = -1;
    for (let i = start; i < end; i++) {
      const t = times[i];
      const dt = WH.parseLocalISO(t);
      if (!dt) continue;
      const night = nightSet.has(t);
      if (dt.getDate() !== lastDay) {
        lastDay = dt.getDate();
        html += `<tr class="day-sep"><td colspan="${models.length + 1}">${WH.pad(dt.getMonth() + 1)}-${WH.pad(dt.getDate())} 周${WH.WEEK[dt.getDay()]}${night ? ' · 入夜' : ''}</td></tr>`;
      }
      const cells = models.map((m, k) => {
        const v = valMaps[k].get(t);
        const style = v == null ? ' class="val-null"' : v >= 80 ? ' style="color:var(--txt);font-weight:600"' : v >= 40 ? '' : ' style="color:var(--dim)"';
        return `<td${style}>${v == null ? '–' : Math.round(v)}</td>`;
      }).join('');
      html += `<tr${night ? ' class="night"' : ''}><td class="txt">${WH.pad(dt.getHours())}:00</td>${cells}</tr>`;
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
    init(el) { render(el); },
    onLoc() { loadVersion++; pendingKey = null; timer7 = null; lastLoad = 0; render(document.getElementById('view-astro')); },
    onShow() { if (Date.now() - lastLoad > 30 * 60 * 1000) load(true); },
  };
})();
