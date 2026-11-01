/* M4 · 台风模块：中央气象台数据 + Leaflet 路径图 + 多机构预报对比 */
'use strict';

(() => {
  // 强度等级 → 颜色（兼容 NMC 英文码与中文写法）
  const STRONG = [
    [/^(SuperTY|超强台风)/, '超强台风', '#d500f9'],
    [/^(STY|强台风)/, '强台风', '#e53935'],
    [/^(TY|台风)$/, '台风', '#fb8c00'],
    [/^(STS|强热带风暴)/, '强热带风暴', '#fdd835'],
    [/^(TS|热带风暴)/, '热带风暴', '#1e88e5'],
    [/^(TD|热带低压)/, '热带低压', '#43a047'],
  ];
  const strongStyle = (s) => STRONG.find(([re]) => re.test(String(s || ''))) || [null, s || '未知', '#8b98b4'];

  const MOVE_CN = { N: '北', NNE: '北偏东北', NE: '东北', ENE: '东偏东北', E: '东', ESE: '东偏东南', SE: '东南', SSE: '南偏东南', S: '南', SSW: '南偏西南', SW: '西南', WSW: '西偏西南', W: '西', WNW: '西偏西北', NW: '西北', NNW: '北偏西北' };
  const moveCN = (d) => MOVE_CN[String(d || '').toUpperCase()] || d || '';

  const AGENCY = {
    babj: { name: 'CMA 中央气象台', color: '#f5c518' },
    rjtd: { name: 'JMA 日本气象厅', color: '#4fc3f7' },
    pgtw: { name: 'JTWC 美国联合台风警报中心', color: '#ef5350' },
  };
  const agencyStyle = (a) => AGENCY[a] || { name: a.toUpperCase(), color: '#9e9e9e' };

  /* 与所选地点的距离 / 方位 / 预计最近点 */
  const R_EARTH = 6371;
  const distKm = (a, b) => {
    const r = Math.PI / 180;
    const dLa = (b.lat - a.lat) * r, dLo = (b.lon - a.lon) * r;
    const s = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.sqrt(s));
  };
  const fmtKm = (d) => Math.round(d).toLocaleString('zh-CN');
  // 各机构预报中距地点最近的点（优先 CMA）
  function closestApproach(ty, loc) {
    const fa = ty.forecasts || {};
    const pts = fa.babj || fa.cma || Object.values(fa)[0] || [];
    let cpa = null;
    for (const p of pts) {
      const d = distKm(loc, p);
      if (!cpa || d < cpa.d) cpa = { d, t: p.time };
    }
    return cpa;
  }

  let map = null;
  let layer = null;        // 台风图层
  let markers = {};        // id -> 最新位置 marker
  let data = [];           // [{info, track, forecasts}]
  let selected = null;
  let lastLoad = 0;

  function render(el) {
    el.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <h2>西北太平洋 · 台风监测</h2>
          <span class="muted" id="ty-updated"></span>
          <button class="ghost" id="ty-refresh" style="margin-left:auto">刷新</button>
        </div>
        <div class="ty-layout">
          <div class="ty-side">
            <div id="ty-list"><div class="sk-wrap"><div class="sk sk-card"></div><div class="sk sk-card"></div></div></div>
            <div class="ty-legend panel" style="margin:0">
              <div class="cap"><b>强度</b></div>
              ${STRONG.map(([, n, c]) => `<div class="li"><i style="background:${c}"></i>${n}</div>`).join('')}
              <div class="cap" style="margin-top:10px"><b>预报路径（虚线）</b></div>
              <div id="ty-agencies">读取中…</div>
            </div>
          </div>
          <div id="ty-map"></div>
        </div>
      </div>`;
    el.querySelector('#ty-refresh').onclick = () => load(true);

    map = L.map(el.querySelector('#ty-map'), { worldCopyJump: true, zoomControl: true });
    const dark = L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}', {
      subdomains: '1234', maxZoom: 18, className: 'ty-dark-tiles', attribution: '&copy; 高德地图',
    });
    const sat = L.tileLayer('https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}', {
      subdomains: '1234', maxZoom: 18, attribution: '&copy; 高德地图',
    });
    dark.addTo(map);
    L.control.layers({ '矢量地图': dark, '卫星影像': sat }, {}).addTo(map);
    layer = L.layerGroup().addTo(map);
    map.setView([18, 132], 4);
    load();
  }

  async function load(force) {
    const el = document.getElementById('view-typhoon');
    if (!force && Date.now() - lastLoad < 10 * 60 * 1000 && data.length) return;
    const listEl = el.querySelector('#ty-list');
    try {
      const d = await WH.api('/api/typhoon/list');
      lastLoad = Date.now();
      const active = (d.list || []).filter((t) => !t.state || t.state === 'start');
      if (!active.length) {
        data = [];
        layer.clearLayers();
        listEl.innerHTML = `<div class="ty-card"><div class="nm">当前无活跃台风</div><div class="meta empty">西北太平洋暂无编号热带气旋活动</div></div>`;
        el.querySelector('#ty-updated').textContent = WH.freshText(d.fetchedAt) || `更新于 ${WH.fmtHM(new Date())}`;
        return;
      }
      listEl.innerHTML = '<div class="sk-wrap"><div class="sk sk-card"></div><div class="sk sk-card"></div></div>';
      const details = await Promise.all(active.map((t) => WH.api('/api/typhoon/detail?id=' + encodeURIComponent(t.id)).catch(() => null)));
      data = details.filter((x) => x && x.track && x.track.length);
      if (selected && !data.some((x) => x.info.id === selected)) selected = null;
      el.querySelector('#ty-updated').textContent = WH.freshText(d.fetchedAt) || `更新于 ${WH.fmtHM(new Date())}`;
      draw();
    } catch (e) {
      WH.toast('台风数据获取失败：' + e.message);
      listEl.innerHTML = `<div class="loading" style="color:var(--err)">${WH.esc(e.message)}</div>`;
    }
  }

  function draw() {
    const listEl = document.querySelector('#ty-list');
    layer.clearLayers();
    markers = {};
    listEl.innerHTML = '';
    if (!data.length) {
      listEl.innerHTML = '<div class="muted">无数据</div>';
      return;
    }

    const allPts = [];
    for (const ty of data) {
      drawTyphoon(ty, allPts);
      const last = ty.track[ty.track.length - 1];
      const [, sname, scolor] = strongStyle(last.strong);
      const loc = WH.state.loc;
      let locBlock = '';
      if (loc) {
        const dNow = distKm(loc, last);
        const cpa = closestApproach(ty, loc);
        let detail = '';
        if (last.moveDir) detail += `<span class="wide">移向 ${WH.esc(moveCN(last.moveDir))}${last.moveSpeed != null ? ' · ' + last.moveSpeed + ' km/h' : ''}</span>`;
        if (cpa && cpa.t) {
          if (cpa.d < dNow - 50) detail += `<span class="wide">预计最近约 <b>${fmtKm(cpa.d)} km</b>（${WH.esc(cpa.t)} 前后）</span>`;
          else if (cpa.d > dNow + 50) detail += `<span class="wide">预计逐渐远离</span>`;
        }
        if (!detail) detail = '<span class="wide">暂无移动信息</span>';
        locBlock = `
          <button type="button" class="ty-loc-toggle" aria-expanded="false">
            <span class="lbl">距${WH.esc(loc.name)} <b>${fmtKm(dNow)} km</b></span><span class="chev">▾</span>
          </button>
          <div class="ty-loc-detail hidden"><div class="meta">${detail}</div></div>`;
      }
      const card = document.createElement('div');
      card.className = 'ty-card clickable' + (selected === ty.info.id ? ' active' : '');
      card.innerHTML = `
        <div class="nm">${WH.esc(ty.info.name || ty.info.en)}<span class="en">${WH.esc(ty.info.en || '')} · ${WH.esc(ty.info.tfid || ty.info.id)}</span></div>
        <div class="badge" style="color:${scolor}">${sname}</div>
        <div class="meta">
          <span>气压 ${last.pressure ? last.pressure + ' hPa' : '–'}</span>
          <span>风速 ${last.wind ? last.wind + ' m/s（' + WH.beaufort(last.wind) + '级）' : '–'}</span>
          <span class="wide">位置 ${last.lat.toFixed(1)}°N ${last.lon.toFixed(1)}°E</span>
          <span class="wide">时间 ${WH.esc(last.time || '–')}</span>
        </div>
        ${locBlock}`;
      const locTog = card.querySelector('.ty-loc-toggle');
      if (locTog) {
        locTog.addEventListener('click', (e) => {
          e.stopPropagation();
          const det = card.querySelector('.ty-loc-detail');
          const open = !det.classList.toggle('hidden');
          locTog.setAttribute('aria-expanded', open ? 'true' : 'false');
          locTog.querySelector('.chev').textContent = open ? '▴' : '▾';
        });
      }
      card.onclick = () => {
        selected = ty.info.id;
        draw();
        const pts = ty.track.map((p) => [p.lat, p.lon]);
        map.fitBounds(L.latLngBounds(pts).pad(0.5));
      };
      listEl.appendChild(card);
    }

    if (allPts.length) map.fitBounds(L.latLngBounds(allPts).pad(0.15));
    updateAgencyLegend();
  }

  /* 图例只列当前数据里实际提供预报的机构（NMC 只在 JMA/JTWC 发布时才带回它们） */
  function updateAgencyLegend() {
    const box = document.querySelector('#ty-agencies');
    if (!box) return;
    const used = new Map();
    for (const ty of data) {
      for (const [k, pts] of Object.entries(ty.forecasts || {})) {
        if (pts.length) used.set(k, (used.get(k) || 0) + 1);
      }
    }
    if (!used.size) {
      box.innerHTML = '<div class="li">暂无机构预报路径</div>';
      return;
    }
    box.innerHTML = [...used.keys()].map((k) => {
      const a = agencyStyle(k);
      return `<div class="li"><i style="background:${a.color};opacity:.65"></i>${WH.esc(a.name)}</div>`;
    }).join('');
  }

  function drawTyphoon(ty, allPts) {
    const tr = ty.track;
    // 分段折线（按强度着色），悬停显示该段到达时间
    for (let i = 1; i < tr.length; i++) {
      const [, , c] = strongStyle(tr[i].strong);
      L.polyline([[tr[i - 1].lat, tr[i - 1].lon], [tr[i].lat, tr[i].lon]], { color: c, weight: 3, opacity: 0.95 })
        .bindTooltip(`${WH.esc(ty.info.name || '')} ${WH.esc(tr[i].time || '')}`, { sticky: true, direction: 'top', className: 'ty-tip' })
        .bindPopup(pointPopup(tr[i], ty))
        .addTo(layer);
    }
    // 历史点
    for (let i = 0; i < tr.length; i++) {
      const p = tr[i];
      allPts.push([p.lat, p.lon]);
      const [, , c] = strongStyle(p.strong);
      L.circleMarker([p.lat, p.lon], { radius: 3, color: c, fillOpacity: 1 })
        .bindPopup(pointPopup(p, ty))
        .addTo(layer);
    }
    // 最新位置：SVG 螺旋标记，按强度着色
    const last = tr[tr.length - 1];
    const [, sname, scolor] = strongStyle(last.strong);
    const icon = L.divIcon({
      className: 'ty-now-icon',
      html: `<div class="ty-icon"><svg width="30" height="30" viewBox="0 0 24 24" style="filter:drop-shadow(0 0 3px ${scolor})">
        <path d="M12 2.5a9.5 9.5 0 1 1-9.5 9.5" fill="none" stroke="${scolor}" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M12 6.5a5.5 5.5 0 1 1-5.5 5.5" fill="none" stroke="${scolor}" stroke-width="2.2" stroke-linecap="round"/>
        <circle cx="12" cy="12" r="1.6" fill="${scolor}"/>
      </svg></div>`,
      iconSize: [30, 30], iconAnchor: [15, 15],
    });
    const m = L.marker([last.lat, last.lon], { icon, zIndexOffset: 1000 })
      .bindPopup(pointPopup(last, ty))
      .addTo(layer);
    markers[ty.info.id] = m;

    // 多机构预报（虚线）
    for (const [agency, points] of Object.entries(ty.forecasts || {})) {
      if (!points.length) continue;
      const a = agencyStyle(agency);
      const line = [[last.lat, last.lon], ...points.map((p) => [p.lat, p.lon])];
      L.polyline(line, { color: a.color, weight: 2.5, dashArray: '8 6', opacity: 0.85 })
        .bindTooltip(`${WH.esc(a.name)} 预报路径`, { sticky: true, direction: 'top', className: 'ty-tip' })
        .addTo(layer);
      const end = points[points.length - 1];
      allPts.push([end.lat, end.lon]); // 预报线终点也纳入视野，避免被裁到屏幕外
      L.circleMarker([end.lat, end.lon], {
        radius: 5, color: a.color, fillColor: a.color, fillOpacity: 0.9, weight: 1,
      })
        .bindPopup(`
          <b>${WH.esc(ty.info.name)} · ${WH.esc(a.name)} 预报</b><br>
          时效 +${WH.esc(String(end.lead ?? '-'))} 小时（起报 ${WH.esc(end.time || '-')}）<br>
          ${end.strong ? '强度 ' + WH.esc(strongStyle(end.strong)[1]) + '<br>' : ''}
          ${end.pressure ? '气压 ' + end.pressure + ' hPa<br>' : ''}
          ${end.wind ? '风速 ' + end.wind + ' m/s（' + WH.beaufort(end.wind) + '级）<br>' : ''}
          位置 ${end.lat.toFixed(1)}N ${end.lon.toFixed(1)}E`)
        .addTo(layer);
    }
  }

  function pointPopup(p, ty) {
    const [, sname, scolor] = strongStyle(p.strong);
    return `
      <b>${WH.esc(ty.info.name || '')} <span style="color:${scolor}">${WH.esc(sname)}</span></b><br>
      ${WH.esc(p.time || '-')}（北京时） · ${p.lat.toFixed(1)}°N ${p.lon.toFixed(1)}°E<br>
      ${p.pressure ? '中心气压 ' + p.pressure + ' hPa · ' : ''}${p.wind ? '最大风速 ' + p.wind + ' m/s（' + WH.beaufort(p.wind) + '级）<br>' : ''}
      ${p.moveDir || p.moveSpeed ? '移向 ' + WH.esc(moveCN(p.moveDir)) + ' ' + (p.moveSpeed ?? '-') + ' km/h' : ''}`;
  }

  WH.modules.typhoon = {
    inited: false,
    init(el) { render(el); },
    onShow() { if (Date.now() - lastLoad > 10 * 60 * 1000) load(true); },
  };
})();
