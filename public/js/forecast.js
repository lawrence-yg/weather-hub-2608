/* M1 · 预报模块：逐日概览（柱+线）/ 逐时多模型对比表格 / 单模型明细 */
'use strict';

(() => {
  const MODELS = [
    { id: 'ecmwf_ifs025', label: 'EC', color: '#e8a23c', full: 'EC · ECMWF 欧洲中期' },
    { id: 'gfs_seamless', label: 'GFS', color: '#5aa9e6', full: 'GFS · 美国' },
    { id: 'icon_global', label: 'ICON', color: '#58b368', full: 'ICON · 德国' },
    { id: 'cma_grapes_global', label: 'CMA', color: '#e06060', full: 'CMA · 中国' },
    { id: 'gem_seamless', label: 'GEM', color: '#9d8cd8', full: 'GEM · 加拿大' },
  ];

  const VARS = [
    { key: 'temperature_2m', name: '温度', unit: '°C', fmt: (v) => v == null ? null : Math.round(v) },
    { key: 'precipitation', name: '降水', unit: 'mm', fmt: (v) => v == null ? null : (v === 0 ? '0.0' : v.toFixed(1)) },
    { key: 'precipitation_probability', name: '降水概率', unit: '%', fmt: (v) => v == null ? null : Math.round(v) },
    { key: 'wind_speed_10m', name: '风速', unit: 'm/s', fmt: (v) => v == null ? null : v.toFixed(1) },
    { key: 'wind_gusts_10m', name: '阵风', unit: 'm/s', fmt: (v) => v == null ? null : v.toFixed(1) },
    { key: 'wind_direction_10m', name: '风向', unit: '', fmt: (v) => v == null ? null : WH.windDirText(v) },
    { key: 'cloud_cover', name: '云量', unit: '%', fmt: (v) => v == null ? null : Math.round(v) },
    { key: 'relative_humidity_2m', name: '湿度', unit: '%', fmt: (v) => v == null ? null : Math.round(v) },
    { key: 'surface_pressure', name: '气压', unit: 'hPa', fmt: (v) => v == null ? null : Math.round(v) },
    { key: 'visibility', name: '能见度', unit: 'km', fmt: (v, unit) => v == null ? null : ((unit === 'm' ? v / 1000 : v)).toFixed(1) },
  ];

  const RAIN_LEVEL = [[250, '特大暴雨'], [100, '大暴雨'], [50, '暴雨'], [25, '大雨'], [10, '中雨'], [0.1, '小雨']];
  const rainLevel = (mm) => RAIN_LEVEL.find(([t]) => mm >= t)?.[1] || '无降水';

  let dailyChart = null;
  let curVar = 'temperature_2m';
  let curRange = 72; // 小时
  let tableModel = null;
  let dailyModel = null;
  let pendingKey = null;
  let loadVersion = 0;

  const okModels = () => (WH.state.forecast ? WH.state.forecast.models.filter((m) => !m.error && m.hourly && m.hourly.time) : []);

  const mean = (a) => { const v = a.filter((x) => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };

  /* 跨模型逐日聚合：均值、范围与分歧度 */
  function dailyEnsemble(models) {
    const map = new Map();
    for (const m of models) {
      const d = m.daily;
      if (!d || !d.time) continue;
      d.time.forEach((t, i) => {
        const dt = WH.parseLocalISO(t);
        if (!dt) return;
        let e = map.get(t.slice(0, 10));
        if (!e) { e = { dt, tmax: [], tmin: [], pr: [], pp: [] }; map.set(t.slice(0, 10), e); }
        if (d.temperature_2m_max && d.temperature_2m_max[i] != null) e.tmax.push(d.temperature_2m_max[i]);
        if (d.temperature_2m_min && d.temperature_2m_min[i] != null) e.tmin.push(d.temperature_2m_min[i]);
        if (d.precipitation_sum && d.precipitation_sum[i] != null) e.pr.push(d.precipitation_sum[i]);
        if (d.precipitation_probability_max && d.precipitation_probability_max[i] != null) e.pp.push(d.precipitation_probability_max[i]);
      });
    }
    return [...map.entries()].sort((a, b) => a[1].dt - b[1].dt).map(([day, e]) => ({
      day, dt: e.dt,
      tmax: mean(e.tmax), tmin: mean(e.tmin), pr: mean(e.pr), pp: mean(e.pp),
      lo: e.tmin.length ? Math.min(...e.tmin) : null,
      hi: e.tmax.length ? Math.max(...e.tmax) : null,
      tSpread: e.tmax.length > 1 ? Math.max(...e.tmax) - Math.min(...e.tmax) : 0,
      prMax: e.pr.length ? Math.max(...e.pr) : 0,
      prMin: e.pr.length ? Math.min(...e.pr) : 0,
      n: e.tmax.length,
    }));
  }

  // 分歧日：各模型最高气温相差 ≥4°C，或降水有的报 ≥5mm 有的 <1mm
  const isDivDay = (e) => e && e.n > 1 && (e.tSpread >= 4 || (e.prMax >= 5 && e.prMin < 1));

  const skeletonTable = (table, cols) => {
    table.classList.add('tbl-skeleton');
    table.querySelector('thead').innerHTML = '<tr>' + '<th><span class="sk sk-line"></span></th>'.repeat(cols) + '</tr>';
    table.querySelector('tbody').innerHTML = Array.from({ length: 9 }, () =>
      '<tr>' + '<td><span class="sk"></span></td>'.repeat(cols) + '</tr>').join('');
  };

  function showSections(el) {
    const chart = el.querySelector('#fc-daily-chart');
    chart.classList.remove('is-error');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', '逐日预报趋势图：温度曲线与降水柱状');
    el.querySelector('#fc-daily-strip').classList.remove('hidden');
    [...el.querySelectorAll('.panel')].slice(2).forEach((panel) => panel.classList.remove('hidden'));
  }

  function showSkeleton(el) {
    showSections(el);
    el.setAttribute('aria-busy', 'true');
    el.querySelector('#fc-summary-body').innerHTML = '<div class="sk-summary" aria-hidden="true"><span class="sk sk-line"></span><span class="sk sk-line"></span></div>';
    el.querySelector('#fc-daily-chart').innerHTML = '<div class="sk sk-chart" aria-hidden="true"></div>';
    el.querySelector('#fc-daily-strip').innerHTML = Array.from({ length: 16 }, () =>
      '<div class="day-cell sk-day-cell" aria-hidden="true"><span class="sk"></span><span class="sk"></span><span class="sk"></span><span class="sk"></span></div>').join('');
    skeletonTable(el.querySelector('#fc-cmp'), 6);
    skeletonTable(el.querySelector('#fc-detail'), 10);
  }

  function showError(el) {
    if (dailyChart) { dailyChart.dispose(); dailyChart = null; }
    el.querySelector('#fc-summary-body').textContent = '当前无法生成天气简报';
    el.querySelector('#fc-daily-models').innerHTML = '';
    el.querySelector('#fc-daily-src').textContent = '';
    const chart = el.querySelector('#fc-daily-chart');
    chart.classList.add('is-error');
    chart.setAttribute('role', 'status');
    chart.removeAttribute('aria-label');
    chart.innerHTML = '<div class="fc-error"><div><strong>预报暂时无法获取</strong><p>请检查网络连接，或稍后重试。</p></div><button class="ghost" type="button">重试</button></div>';
    chart.querySelector('button').onclick = () => load(true, el.querySelector('#fc-refresh'));
    const strip = el.querySelector('#fc-daily-strip');
    strip.innerHTML = '';
    strip.classList.add('hidden');
    [...el.querySelectorAll('.panel')].slice(2).forEach((panel) => panel.classList.add('hidden'));
    for (const id of ['#fc-cmp', '#fc-detail']) {
      const table = el.querySelector(id);
      table.classList.remove('tbl-skeleton');
      table.querySelector('thead').innerHTML = '';
      table.querySelector('tbody').innerHTML = '';
    }
  }

  function render(el) {
    el.innerHTML = `
      <div class="panel">
        <div class="summary-card">
          <div class="summary-label">每日天气简报<span>多模式综合</span></div>
          <div class="summary-body" id="fc-summary-body"><span class="faint">生成中…</span></div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>逐日概览</h2>
          <div class="seg" id="fc-daily-models"></div>
          <span class="note" id="fc-daily-src"></span>
          <span class="spacer"></span><span class="note" id="fc-updated"></span>
          <button class="ghost" id="fc-refresh">刷新</button>
        </div>
        <div id="fc-daily-chart" class="chart" role="img" aria-label="逐日预报趋势图：温度曲线与降水柱状"></div>
        <div id="fc-daily-strip" class="day-strip"></div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>逐时对比</h2>
          <div class="fc-tbl-tools" style="margin:0">
            <div class="seg" id="fc-vars"></div>
            <div class="seg" id="fc-range"></div>
          </div>
        </div>
        <div class="tbl-wrap"><table class="tbl" id="fc-cmp"><thead></thead><tbody></tbody></table></div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>单模型逐小时明细</h2>
          <select id="fc-table-model"></select>
        </div>
        <div class="tbl-wrap"><table class="tbl" id="fc-detail"><thead></thead><tbody></tbody></table></div>
      </div>`;

    const varSeg = el.querySelector('#fc-vars');
    VARS.forEach((v) => {
      const b = document.createElement('button');
      b.textContent = v.name;
      b.className = v.key === curVar ? 'active' : '';
      b.onclick = () => {
        curVar = v.key;
        varSeg.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        renderCmp(el);
      };
      varSeg.appendChild(b);
    });
    const rangeSeg = el.querySelector('#fc-range');
    [[24, '24小时'], [72, '3天'], [168, '7天']].forEach(([h, n]) => {
      const b = document.createElement('button');
      b.textContent = n;
      b.className = h === curRange ? 'active' : '';
      b.onclick = () => {
        curRange = h;
        rangeSeg.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        renderCmp(el);
      };
      rangeSeg.appendChild(b);
    });
    el.querySelector('#fc-refresh').onclick = () => load(true, el.querySelector('#fc-refresh'));

    if (!WH.state.loc) {
      el.innerHTML += '<div class="loading">请先点击右上角设置地点</div>';
      return;
    }
    showSkeleton(el);
    load();
  }

  async function load(force, btn) {
    const el = document.getElementById('view-forecast');
    if (!WH.state.loc) return;
    const { lat, lon } = WH.state.loc;
    const key = `${lat},${lon}`;
    if (pendingKey === key) return;
    if (!force && WH.state.forecast && Date.now() - WH.state.forecastAt < 10 * 60 * 1000) {
      renderData(el);
      el.removeAttribute('aria-busy');
      return;
    }
    const version = ++loadVersion;
    pendingKey = key;
    if (el.querySelector('#fc-daily-chart').classList.contains('is-error')) showSkeleton(el);
    if (btn) { btn.disabled = true; }
    el.setAttribute('aria-busy', 'true');
    try {
      const d = await WH.api(`/api/forecast?lat=${lat}&lon=${lon}`);
      if (version !== loadVersion) return;
      WH.state.forecast = d;
      WH.state.forecastAt = Date.now();
      renderData(el);
    } catch (e) {
      if (version !== loadVersion) return;
      if (okModels().length) WH.toast('更新失败，已保留现有预报');
      else showError(el);
    } finally {
      if (version === loadVersion) {
        pendingKey = null;
        el.removeAttribute('aria-busy');
        if (btn) { btn.disabled = false; }
      }
    }
  }

  function renderData(el) {
    const models = okModels();
    const errs = (WH.state.forecast.models || []).filter((m) => m.error);
    el.querySelector('#fc-updated').textContent =
      (WH.freshText(WH.state.forecast.fetchedAt) || `更新于 ${WH.fmtHM(new Date())}`) + (errs.length ? ` · ${errs.map((m) => m.label).join('/')} 暂不可用` : '');
    if (!models.length) {
      showError(el);
      return;
    }
    showSections(el);
    const pick = renderDailyPicker(el, models);
    if (pick && pick.label === '综合') renderDailyEns(el, models);
    else renderDaily(el, pick);
    renderCmp(el);
    renderDetail(el);
    renderSummary(el);
  }

  /* ---------- 天气小结：多模型数据 → 中文短句 ---------- */
  function renderSummary(el) {
    const box = el.querySelector('#fc-summary-body');
    if (!box) return;
    const models = okModels();
    box.innerHTML = models.length ? buildSummary(models) : '<span class="faint">暂无数据</span>';
  }

  function buildSummary(models) {
    const S = [];
    const med = (a) => {
      const v = a.filter((x) => x != null && !Number.isNaN(x)).sort((p, q) => p - q);
      return v.length ? v[(v.length - 1) >> 1] : null;
    };
    const spread = (a) => {
      const v = a.filter((x) => x != null);
      return v.length ? Math.max(...v) - Math.min(...v) : 0;
    };
    const today0 = new Date(); today0.setHours(0, 0, 0, 0);
    const dayDiff = (dt) => {
      const d = new Date(dt); d.setHours(0, 0, 0, 0);
      return Math.round((d - today0) / 864e5);
    };
    const dayName = (dt) => {
      const k = dayDiff(dt);
      return k === 0 ? '今天' : k === 1 ? '明天' : k === 2 ? '后天' : '周' + WH.WEEK[dt.getDay()];
    };
    const bucket = (dt) => {
      const h = dt.getHours();
      return dayName(dt) + (h < 6 ? '凌晨' : h < 12 ? '上午' : h < 18 ? '下午' : '夜间');
    };

    /* 逐日聚合（跨模型） */
    const dayMap = new Map();
    for (const m of models) {
      const d = m.daily;
      if (!d || !d.time) continue;
      d.time.forEach((t, i) => {
        const dt = WH.parseLocalISO(t);
        if (!dt || dayDiff(dt) < 0) return;
        let day = dayMap.get(t.slice(0, 10));
        if (!day) { day = { dt, max: [], min: [] }; dayMap.set(t.slice(0, 10), day); }
        if (d.temperature_2m_max && d.temperature_2m_max[i] != null) day.max.push(d.temperature_2m_max[i]);
        if (d.temperature_2m_min && d.temperature_2m_min[i] != null) day.min.push(d.temperature_2m_min[i]);
      });
    }
    const days = [...dayMap.values()].sort((a, b) => a.dt - b.dt);

    /* 逐时聚合（未来 72h，跨模型票数/中位数） */
    let axis = models[0];
    for (const m of models) if (m.hourly.time.length > axis.hourly.time.length) axis = m;
    const nowH = new Date(); nowH.setMinutes(0, 0, 0);
    let hStart = axis.hourly.time.findIndex((t) => WH.parseLocalISO(t) >= nowH);
    if (hStart < 0) hStart = 0;
    const hEnd = Math.min(hStart + 72, axis.hourly.time.length);
    const idxOf = models.map((m) => {
      const map = new Map();
      m.hourly.time.forEach((t, i) => map.set(t, i));
      return map;
    });
    const hours = [];
    for (let i = hStart; i < hEnd; i++) {
      const t = axis.hourly.time[i];
      const pr = [], ws = [];
      models.forEach((m, k) => {
        const idx = idxOf[k].get(t);
        if (idx == null) return;
        if (m.hourly.precipitation && m.hourly.precipitation[idx] != null) pr.push(m.hourly.precipitation[idx]);
        if (m.hourly.wind_speed_10m && m.hourly.wind_speed_10m[idx] != null) ws.push(m.hourly.wind_speed_10m[idx]);
      });
      hours.push({ dt: WH.parseLocalISO(t), votes: pr.filter((x) => x >= 0.2).length, n: pr.length, prMed: med(pr) || 0, wsMed: med(ws) });
    }

    /* 降雨时段（≥半数模型有雨，允许 2h 间隙合并） */
    const rainy = hours.map((h) => h.n > 0 && h.votes >= Math.ceil(h.n / 2));
    const raw = [];
    let cur = null;
    for (let i = 0; i < rainy.length; i++) {
      if (rainy[i]) { cur = cur ? { s: cur.s, e: i } : { s: i, e: i }; }
      else if (cur && i - cur.e > 2) { raw.push(cur); cur = null; }
    }
    if (cur) raw.push(cur);
    const eps = raw.map((ep) => {
      let peak = 0, total = 0;
      for (let i = ep.s; i <= ep.e; i++) { peak = Math.max(peak, hours[i].prMed); total += hours[i].prMed; }
      return { ...ep, peak, total };
    }).filter((ep) => (ep.e - ep.s + 1) >= 2 || ep.peak >= 1);

    if (eps.length) {
      const parts = eps.slice(0, 2).map((ep) => {
        const a = hours[ep.s].dt, b = hours[ep.e].dt;
        const span = bucket(a) === bucket(b) ? bucket(a) : `${bucket(a)}至${bucket(b)}`;
        const word = ep.total >= 25 ? '雨量较大' : ep.peak >= 4 ? '雨势较急' : ep.peak < 1 ? '零星小雨' : '有降雨';
        return `<b>${span}</b>${word}（约 ${ep.total.toFixed(0)} mm）`;
      });
      S.push(parts.join('，') + '。');
      const rest = hours.slice(eps[eps.length - 1].e + 1);
      if (rest.length >= 24 && rest.every((h) => h.prMed < 0.2)) {
        S.push(`雨止后约 ${Math.max(1, Math.round(rest.length / 24))} 天无明显降水。`);
      }
    } else {
      S.push('未来 72 小时各模式均无明显降水。');
    }

    /* 气温范围 + 趋势 + 分歧 */
    if (days.length >= 2) {
      const hi = med(days[0].max.concat(days[1].max));
      const lo = med(days[0].min.concat(days[1].min));
      if (hi != null && lo != null) {
        let t = `今明两天 <b>${lo.toFixed(0)}~${hi.toFixed(0)}°C</b>`;
        const dmax = days.slice(0, 8).map((d) => med(d.max));
        let big = null;
        for (let i = 1; i < dmax.length; i++) {
          if (dmax[i] == null || dmax[i - 1] == null) continue;
          const delta = dmax[i] - dmax[i - 1];
          if (!big || Math.abs(delta) > Math.abs(big.delta)) big = { i, delta };
        }
        if (big && Math.abs(big.delta) >= 4) {
          t += `，<b>${dayName(days[big.i].dt)}</b>${big.delta < 0 ? '降温' : '升温'}明显（日最高气温${big.delta < 0 ? '下降' : '上升'}约 ${Math.abs(big.delta).toFixed(0)}°C）`;
        }
        S.push(t + '。');
      }
      /* 多模型分歧（未来 7 天首个分歧日） */
      const ens7 = dailyEnsemble(models).filter((e) => dayDiff(e.dt) >= 0 && dayDiff(e.dt) < 7 && isDivDay(e));
      if (ens7.length) {
        const e = ens7[0];
        const parts = [];
        if (e.tSpread >= 4) parts.push(`最高气温相差 ${e.tSpread.toFixed(0)}°C`);
        if (e.prMax >= 5 && e.prMin < 1) parts.push(`降水 ${e.prMin.toFixed(0)}~${e.prMax.toFixed(0)} mm`);
        if (parts.length) S.push(`各模式对<b>${dayName(e.dt)}</b>分歧较大（${parts.join('，')}），请以临近预报为准。`);
      }
    }

    /* 大风 */
    let wmax = null;
    for (const h of hours) if (h.wsMed != null && (!wmax || h.wsMed > wmax.wsMed)) wmax = h;
    if (wmax && wmax.wsMed >= 10.8) {
      S.push(`${bucket(wmax.dt)}风力较大，可达 <b>${WH.beaufort(wmax.wsMed)} 级</b>。`);
    }

    return S.join('');
  }

  /* ---------- 逐日概览：模型切换（返回当前选中模型或 '综合'） ---------- */
  function renderDailyPicker(el, models) {
    const seg = el.querySelector('#fc-daily-models');
    const avail = models.filter((m) => m.daily && m.daily.time).map((m) => m.label);
    if (!dailyModel || (dailyModel !== '综合' && !avail.includes(dailyModel))) {
      dailyModel = avail.includes('EC') ? 'EC' : (models.length > 1 ? '综合' : avail[0]);
    }
    seg.innerHTML = '';
    const addBtn = (lbl, color, full) => {
      const b = document.createElement('button');
      b.innerHTML = `<span class="mdot" style="background:${color}"></span>${lbl}`;
      b.title = full || '';
      b.className = lbl === dailyModel ? 'active' : '';
      b.onclick = () => {
        dailyModel = lbl;
        seg.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        if (lbl === '综合') renderDailyEns(el, models);
        else renderDaily(el, models.find((x) => x.label === lbl));
      };
      seg.appendChild(b);
    };
    if (models.length > 1) addBtn('综合', 'var(--accent)', '多模型平均，阴影为各模型预报范围');
    avail.forEach((lbl) => {
      const meta = MODELS.find((x) => x.label === lbl) || { color: '#888', full: lbl };
      addBtn(lbl, meta.color, meta.full);
    });
    return dailyModel === '综合' ? { label: '综合' } : models.find((x) => x.label === dailyModel);
  }

  /* ---------- 逐日：柱（降水）+ 线（气温） ---------- */
  function ensureDailyChart(el) {
    if (!dailyChart) {
      const chartEl = el.querySelector('#fc-daily-chart');
      chartEl.innerHTML = '';
      dailyChart = echarts.init(chartEl);
      window.addEventListener('resize', () => dailyChart && dailyChart.resize());
    }
    return dailyChart;
  }

  const dailyTooltip = {
    trigger: 'axis',
    backgroundColor: 'transparent', borderColor: 'transparent', padding: 0, borderWidth: 0,
    formatter: (ps) => {
      if (!Array.isArray(ps) || !ps.length) return '';
      const SKIP = new Set(['范围底', '范围']);
      let h = `<div style="background:var(--card);border:1px solid var(--line);border-radius:8px;padding:8px 10px;font-size:12px">${ps[0].axisValue}`;
      for (const p of ps) {
        if (SKIP.has(p.seriesName)) continue;
        let v = p.value == null ? '-' : p.value;
        if (p.seriesName.startsWith('降水') && p.value != null) v = `${p.value} mm（${rainLevel(p.value)}）`;
        else if (p.value != null) v = `${p.value}°C`;
        h += `<br/>${p.marker}${p.seriesName}　${v}`;
      }
      return h + '</div>';
    },
  };
  // 图例项（含单位）；Y 轴不另标单位，避免与图例重叠
  const DAILY_LEGEND = ['降水 mm', '最高 °C', '最低 °C'];

  /* 综合：多模型均值 + 全模型范围带 */
  function renderDailyEns(el, models) {
    const ens = dailyEnsemble(models);
    if (!ens.length) { el.querySelector('#fc-daily-src').textContent = '无逐日数据'; return; }
    const multi = models.filter((m) => m.daily && m.daily.time).length;
    el.querySelector('#fc-daily-src').textContent = `（${multi} 模型平均 · 阴影为各模型范围）`;
    const labels = ens.map((e) => `${WH.pad(e.dt.getMonth() + 1)}/${WH.pad(e.dt.getDate())}`);
    const r0 = (x) => x == null ? null : Math.round(x);
    const f1 = (x) => x == null ? null : +x.toFixed(1);
    const precip = ens.map((e) => f1(e.pr) ?? 0);
    const tmax = ens.map((e) => r0(e.tmax));
    const tmin = ens.map((e) => r0(e.tmin));
    const lo = ens.map((e) => r0(e.lo));
    const band = ens.map((e, i) => (e.hi != null && lo[i] != null ? r0(e.hi) - lo[i] : 0));
    const chart = ensureDailyChart(el);
    const P = WH.palette();
    chart.setOption({
      backgroundColor: 'transparent',
      textStyle: { color: P.dim, fontFamily: 'inherit' },
      tooltip: dailyTooltip,
      legend: { data: DAILY_LEGEND, top: 0, left: 0, textStyle: { color: P.dim }, inactiveColor: P.inactive, itemWidth: 14 },
      grid: { left: 40, right: 40, top: 30, bottom: 24 },
      xAxis: {
        type: 'category', data: labels,
        axisLine: { lineStyle: { color: P.line } }, axisTick: { show: false },
        axisLabel: { color: P.dim },
      },
      yAxis: [
        { type: 'value', splitLine: { lineStyle: { color: P.grid } }, axisLabel: { color: P.dim } },
        { type: 'value', splitLine: { show: false }, axisLabel: { color: P.dim }, scale: true },
      ],
      series: [
        { name: '降水 mm', type: 'bar', data: precip, barWidth: 14, itemStyle: { color: P.rain, opacity: 0.75 }, yAxisIndex: 0 },
        { name: '范围底', type: 'line', data: lo, stack: 'ens', symbol: 'none', lineStyle: { opacity: 0 }, silent: true, yAxisIndex: 1, z: 1 },
        { name: '范围', type: 'line', data: band, stack: 'ens', symbol: 'none', lineStyle: { opacity: 0 }, silent: true, areaStyle: { color: P.faint, opacity: 0.18 }, yAxisIndex: 1, z: 1 },
        { name: '最高 °C', type: 'line', data: tmax, symbol: 'circle', symbolSize: 5, lineStyle: { width: 2, color: P.tmax }, itemStyle: { color: P.tmax }, yAxisIndex: 1, z: 3 },
        { name: '最低 °C', type: 'line', data: tmin, symbol: 'circle', symbolSize: 5, lineStyle: { width: 2, color: P.tmin }, itemStyle: { color: P.tmin }, yAxisIndex: 1, z: 3 },
      ],
    }, { notMerge: true });
    renderDayStrip(el, ens);
  }

  function renderDaily(el, m) {
    if (!m || !m.daily || !m.daily.time) { el.querySelector('#fc-daily-src').textContent = '无逐日数据'; return; }
    const meta = MODELS.find((x) => x.label === m.label) || { full: m.label };
    el.querySelector('#fc-daily-src').textContent = `（${meta.full}）`;
    const d = m.daily;
    const n = d.time.length;
    const labels = [], precip = [], tmax = [], tmin = [];
    for (let i = 0; i < n; i++) {
      const dt = WH.parseLocalISO(d.time[i]);
      if (!dt) continue;
      const has = (d.temperature_2m_max && d.temperature_2m_max[i] != null) || (d.precipitation_sum && d.precipitation_sum[i] != null);
      if (!has) continue;
      labels.push(`${WH.pad(dt.getMonth() + 1)}/${WH.pad(dt.getDate())}`);
      precip.push(d.precipitation_sum ? +(d.precipitation_sum[i] || 0).toFixed(1) : 0);
      tmax.push(d.temperature_2m_max && d.temperature_2m_max[i] != null ? Math.round(d.temperature_2m_max[i]) : null);
      tmin.push(d.temperature_2m_min && d.temperature_2m_min[i] != null ? Math.round(d.temperature_2m_min[i]) : null);
    }

    const chart = ensureDailyChart(el);
    const P = WH.palette();
    chart.setOption({
      backgroundColor: 'transparent',
      textStyle: { color: P.dim, fontFamily: 'inherit' },
      tooltip: dailyTooltip,
      legend: { data: DAILY_LEGEND, top: 0, left: 0, textStyle: { color: P.dim }, inactiveColor: P.inactive, itemWidth: 14 },
      grid: { left: 40, right: 40, top: 30, bottom: 24 },
      xAxis: {
        type: 'category', data: labels,
        axisLine: { lineStyle: { color: P.line } }, axisTick: { show: false },
        axisLabel: { color: P.dim },
      },
      yAxis: [
        { type: 'value', splitLine: { lineStyle: { color: P.grid } }, axisLabel: { color: P.dim } },
        { type: 'value', splitLine: { show: false }, axisLabel: { color: P.dim }, scale: true },
      ],
      series: [
        { name: '降水 mm', type: 'bar', data: precip, barWidth: 14, itemStyle: { color: P.rain }, yAxisIndex: 0 },
        { name: '最高 °C', type: 'line', data: tmax, symbol: 'circle', symbolSize: 5, lineStyle: { width: 2, color: P.tmax }, itemStyle: { color: P.tmax }, yAxisIndex: 1 },
        { name: '最低 °C', type: 'line', data: tmin, symbol: 'circle', symbolSize: 5, lineStyle: { width: 2, color: P.tmin }, itemStyle: { color: P.tmin }, yAxisIndex: 1 },
      ],
    }, { notMerge: true });
    renderDayStrip(el, null, m);
  }

  /* 日条：ens 传入时按综合数据渲染；divMap 跨模型分歧标记（按 'MM-DD' 日期） */
  function renderDayStrip(el, ens, m) {
    const strip = el.querySelector('#fc-daily-strip');
    const divMap = new Map();
    if (ens == null && okModels().length > 1) {
      for (const e of dailyEnsemble(okModels())) if (isDivDay(e)) divMap.set(e.day, e);
    }
    let html = '';
    const today = new Date().toDateString();
    const rows = [];
    if (ens) {
      for (const e of ens) rows.push({ dt: e.dt, div: isDivDay(e) ? e : null, wx: '', tmax: e.tmax, tmin: e.tmin, pr: e.pr, pp: e.pp });
    } else {
      const d = m.daily;
      for (let i = 0; i < d.time.length; i++) {
        const dt = WH.parseLocalISO(d.time[i]);
        if (!dt) continue;
        const has = (d.temperature_2m_max && d.temperature_2m_max[i] != null) || (d.precipitation_sum && d.precipitation_sum[i] != null);
        if (!has) continue;
        rows.push({
          dt, div: divMap.get(d.time[i].slice(0, 10)) || null,
          wx: WH.wmoText(d.weather_code ? d.weather_code[i] : null),
          tmax: d.temperature_2m_max && d.temperature_2m_max[i] != null ? d.temperature_2m_max[i] : null,
          tmin: d.temperature_2m_min && d.temperature_2m_min[i] != null ? d.temperature_2m_min[i] : null,
          pr: d.precipitation_sum && d.precipitation_sum[i] != null ? d.precipitation_sum[i] : null,
          pp: d.precipitation_probability_max && d.precipitation_probability_max[i] != null ? d.precipitation_probability_max[i] : null,
        });
      }
    }
    for (const r of rows) {
      const isToday = r.dt.toDateString() === today;
      const divTag = r.div ? `<span class="div-flag" title="${WH.esc(divTitle(r.div))}">分歧</span>` : '';
      const prTxt = r.pr != null ? r.pr.toFixed(1) + ' mm' + (r.pr >= 0.1 ? ' · ' + rainLevel(r.pr) : '') : '–';
      const ppTxt = r.pp != null ? Math.round(r.pp) + '%' : '';
      html += `
        <div class="day-cell${isToday ? ' today' : ''}">
          <div class="d"><span>${isToday ? '今天' : '周' + WH.WEEK[r.dt.getDay()]}${divTag}</span><span>${WH.fmtMD(r.dt)}</span></div>
          <div class="wx">${WH.esc(r.wx)}</div>
          <div class="t"><span class="tmax">${r.tmax != null ? Math.round(r.tmax) : '–'}</span> <span class="tmin">${r.tmin != null ? Math.round(r.tmin) : '–'}</span></div>
          <div class="pr">${prTxt}${ppTxt ? ' · ' + ppTxt : ''}</div>
        </div>`;
    }
    strip.innerHTML = html;
  }

  const divTitle = (e) => {
    const parts = [];
    if (e.tSpread >= 4) parts.push(`各模型最高气温相差 ${e.tSpread.toFixed(0)}°C`);
    if (e.prMax >= 5 && e.prMin < 1) parts.push(`降水分歧 ${e.prMin.toFixed(0)}~${e.prMax.toFixed(0)} mm`);
    return parts.join('，') + '，请以临近预报为准';
  };

  /* ---------- 逐时多模型对比表 ---------- */
  function renderCmp(el) {
    const models = okModels();
    const v = VARS.find((x) => x.key === curVar);
    const thead = el.querySelector('#fc-cmp thead');
    const tbody = el.querySelector('#fc-cmp tbody');
    el.querySelector('#fc-cmp').classList.remove('tbl-skeleton');

    let axis = models[0];
    for (const m of models) if (m.hourly.time.length > axis.hourly.time.length) axis = m;
    const times = axis.hourly.time;

    const nowH = new Date(); nowH.setMinutes(0, 0, 0);
    let start = times.findIndex((t) => WH.parseLocalISO(t) >= nowH);
    if (start < 0) start = 0;
    const end = Math.min(start + curRange, times.length);

    thead.innerHTML = '<tr><th scope="col">时间</th>' + models.map((m) => {
      const meta = MODELS.find((x) => x.label === m.label) || { color: '#888' };
      return `<th scope="col"><span class="mdot" style="background:${meta.color}"></span>${m.label}${v.unit ? ' ' + v.unit : ''}</th>`;
    }).join('') + '</tr>';

    // 各模型 time→值 索引
    const valMaps = models.map((m) => {
      const map = new Map();
      const arr = m.hourly[v.key];
      if (arr) m.hourly.time.forEach((t, i) => map.set(t, arr[i]));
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
        const raw = valMaps[k].get(t);
        const unit = m.hourly_units ? m.hourly_units[v.key] : '';
        const val = raw == null ? null : v.fmt(raw, unit);
        return `<td${val == null ? ' class="val-null"' : ''}>${val == null ? '–' : val}</td>`;
      }).join('');
      html += `<tr><td class="txt">${WH.pad(dt.getHours())}:00</td>${cells}</tr>`;
    }
    tbody.innerHTML = html;
  }

  /* ---------- 单模型明细表 ---------- */
  function renderDetail(el) {
    const models = okModels();
    const sel = el.querySelector('#fc-table-model');
    el.querySelector('#fc-detail').classList.remove('tbl-skeleton');
    const avail = models.map((m) => m.label);
    if (!tableModel || !avail.includes(tableModel)) tableModel = avail.includes('EC') ? 'EC' : avail[0];
    sel.innerHTML = models.map((m) => {
      const meta = MODELS.find((x) => x.label === m.label) || { full: m.label };
      return `<option value="${m.label}" ${m.label === tableModel ? 'selected' : ''}>${WH.esc(meta.full)}</option>`;
    }).join('');
    sel.onchange = () => { tableModel = sel.value; renderDetailBody(el); };
    renderDetailBody(el);
  }

  function renderDetailBody(el) {
    const m = okModels().find((x) => x.label === tableModel);
    const thead = el.querySelector('#fc-detail thead');
    const tbody = el.querySelector('#fc-detail tbody');
    if (!m) { tbody.innerHTML = ''; return; }
    const h = m.hourly;
    thead.innerHTML = '<tr><th scope="col">时间</th><th scope="col" class="txt">天气</th><th scope="col">温度°C</th><th scope="col">体感°C</th><th scope="col">降水mm</th><th scope="col">降水%</th><th scope="col">云量%</th><th scope="col">风</th><th scope="col">阵风m/s</th><th scope="col">湿度%</th><th scope="col">hPa</th><th scope="col">能见km</th></tr>';

    const nowH = new Date(); nowH.setMinutes(0, 0, 0);
    let start = h.time.findIndex((t) => WH.parseLocalISO(t) >= nowH);
    if (start < 0) start = 0;
    const end = Math.min(start + 72, h.time.length);
    const num = (arr, i, fix = 0) => (arr && arr[i] != null ? (+arr[i]).toFixed(fix) : '<span class="val-null">–</span>');
    let html = '';
    let lastDay = -1;
    for (let i = start; i < end; i++) {
      const dt = WH.parseLocalISO(h.time[i]);
      if (!dt) continue;
      if (dt.getDate() !== lastDay) {
        lastDay = dt.getDate();
        html += `<tr class="day-sep"><td colspan="12">${dt.getFullYear()}-${WH.pad(dt.getMonth() + 1)}-${WH.pad(dt.getDate())} 周${WH.WEEK[dt.getDay()]}</td></tr>`;
      }
      const wd = h.wind_direction_10m ? h.wind_direction_10m[i] : null;
      const ws = h.wind_speed_10m ? h.wind_speed_10m[i] : null;
      const vis = h.visibility && h.visibility[i] != null ? ((m.hourly_units.visibility === 'm' ? h.visibility[i] / 1000 : h.visibility[i])).toFixed(1) : null;
      html += `
        <tr>
          <td class="txt">${WH.pad(dt.getHours())}:00</td>
          <td class="txt muted">${WH.esc(WH.wmoText(h.weather_code ? h.weather_code[i] : null)) || '<span class="val-null">–</span>'}</td>
          <td>${num(h.temperature_2m, i)}</td>
          <td>${num(h.apparent_temperature, i)}</td>
          <td>${h.precipitation && h.precipitation[i] != null ? (h.precipitation[i] === 0 ? '0.0' : h.precipitation[i].toFixed(1)) : '<span class="val-null">–</span>'}</td>
          <td>${num(h.precipitation_probability, i)}</td>
          <td>${num(h.cloud_cover, i)}</td>
          <td>${wd != null && ws != null ? `${WH.windDirText(wd)} ${WH.dirArrow(wd)} ${ws.toFixed(1)} ${WH.beaufort(ws)}级` : '<span class="val-null">–</span>'}</td>
          <td>${num(h.wind_gusts_10m, i, 1)}</td>
          <td>${num(h.relative_humidity_2m, i)}</td>
          <td>${num(h.surface_pressure, i)}</td>
          <td>${vis != null ? vis : '<span class="val-null">–</span>'}</td>
        </tr>`;
    }
    tbody.innerHTML = html;
  }

  // 主题切换后重绘图表（canvas 内颜色不跟随 CSS 变量）
  document.addEventListener('wh-theme', () => {
    if (!dailyChart || !WH.state.forecast) return;
    const models = okModels();
    if (dailyModel === '综合') renderDailyEns(document.getElementById('view-forecast'), models);
    else {
      const m = models.find((x) => x.label === dailyModel);
      if (m) renderDaily(document.getElementById('view-forecast'), m);
    }
  });

  WH.modules.forecast = {
    inited: false,
    init(el) { render(el); },
    onLoc() {
      loadVersion++;
      pendingKey = null;
      if (dailyChart) dailyChart.dispose();
      dailyChart = null;
      WH.state.forecast = null;
      render(document.getElementById('view-forecast'));
    },
    onShow() { if (Date.now() - WH.state.forecastAt > 15 * 60 * 1000) load(true); },
    load,
  };
})();
