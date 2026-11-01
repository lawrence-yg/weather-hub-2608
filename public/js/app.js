/* 气象台 · 公共核心：状态 / 工具 / Tab / 地点管理 */
'use strict';

window.WH = (() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  const state = {
    loc: JSON.parse(localStorage.getItem('wh_loc') || 'null'), // {name, lat, lon}
    saved: JSON.parse(localStorage.getItem('wh_saved') || '[]'),
    autoLoc: localStorage.getItem('wh_autoloc') !== '0',
    tab: 'forecast',
    forecast: null,
    forecastAt: 0,
  };
  const modules = {};

  /* ---------- 主题（暗色 / 浅色） ---------- */
  const THEME_KEY = 'wh_theme';
  const theme = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

  function applyTheme(t, { persist = true } = {}) {
    const next = t === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    if (persist) { try { localStorage.setItem(THEME_KEY, next); } catch {} }
    const btn = $('#theme-toggle');
    if (btn) {
      const label = next === 'light' ? '切换到深色模式' : '切换到浅色模式';
      btn.setAttribute('aria-label', label);
      btn.title = label;
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    document.dispatchEvent(new CustomEvent('wh-theme', { detail: { theme: next } }));
  }

  function toggleTheme() { applyTheme(theme() === 'dark' ? 'light' : 'dark'); }

  // canvas 里用不了 CSS 变量，图表渲染时从当前主题取实际颜色
  function palette() {
    const cs = getComputedStyle(document.documentElement);
    const get = (name, fb) => cs.getPropertyValue(name).trim() || fb;
    return {
      txt: get('--txt', '#d8dee7'),
      dim: get('--dim', '#8b97a8'),
      faint: get('--faint', '#7d8996'),
      card: get('--card', '#151a21'),
      line: get('--line', '#232b36'),
      grid: get('--chart-grid', '#1a212b'),
      inactive: get('--chart-inactive', '#3a4350'),
      rain: get('--rain', '#5aa9e6'),
      tmax: get('--tmax', '#e8a06b'),
      tmin: get('--tmin', '#7fb8e8'),
    };
  }

  /* ---------- 基础工具 ---------- */
  // 网络层失败（服务未就绪/瞬断）自动重试，避免直接抛 "Failed to fetch"
  async function api(path, retries = 2) {
    let lastErr = null;
    for (let i = 0; i <= retries; i++) {
      try {
        const r = await fetch(path);
        let j = null;
        try { j = await r.json(); } catch {}
        if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || `HTTP ${r.status}`);
        return j;
      } catch (e) {
        lastErr = e;
        if (!(e instanceof TypeError) || i === retries) break;
        await new Promise((res) => setTimeout(res, 500 * (i + 1)));
      }
    }
    throw lastErr instanceof TypeError
      ? new Error('连不上本地服务，请双击 start.bat 启动')
      : lastErr;
  }

  let toastTimer = null;
  function toast(msg, kind = 'err') {
    const el = $('#toast');
    el.textContent = msg;
    el.className = kind === 'info' ? 'info' : '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
    if (kind !== 'info') refreshSrcDot(30000); // 出错提示后顺带刷新顶栏状态点
  }

  const pad = (n) => String(n).padStart(2, '0');
  const fmtMD = (d) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fmtHM = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  // Open-Meteo 返回地点当地时间的 ISO 字符串（逐日为纯日期），按字面解析用于显示
  function parseLocalISO(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(s || '');
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  }

  const DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const windDirText = (deg) => DIRS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

  function dirArrow(deg) {
    const arrows = ['↓', '↙', '→', '↖', '↑', '↗', '←', '↘'];
    return arrows[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
  }

  function beaufort(ms) {
    if (ms == null) return '';
    const t = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];
    for (let i = 0; i < t.length; i++) if (ms < t[i]) return i;
    return 12;
  }

  // WMO 天气码 → 文本
  function wmoText(code) {
    const M = {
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
    return M[code] || '';
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- 数据源状态 ---------- */
  let srcData = null;
  let srcPoll = null;
  let srcFetchedAt = 0;

  const SRC_STATE_TXT = { ok: '正常', miss: '内容缺失', fail: '异常', idle: '未使用' };
  const srcOutcome = (s) => (s.attempts > 0 && s.last ? s.last.outcome : 'idle');

  function applySrcDot() {
    const dot = $('#src-dot');
    const btn = $('#src-status');
    if (!dot || !btn) return;
    const list = (srcData && srcData.sources) || [];
    const used = list.filter((s) => s.attempts > 0);
    const fails = used.filter((s) => srcOutcome(s) === 'fail');
    const misses = used.filter((s) => srcOutcome(s) === 'miss');
    const st = !used.length ? 'idle' : fails.length ? 'fail' : misses.length ? 'miss' : 'ok';
    dot.className = 'st-dot ' + st;
    const label = !used.length ? '数据源状态：本次启动尚未请求外部数据'
      : fails.length ? `数据源状态：${fails.length} 个源异常（${fails.map((s) => s.name).join('、')}）`
      : misses.length ? '数据源状态：部分内容缺失（多为未发布的卫星帧，可点开查看）'
      : `数据源状态：正常（${used.length} 个源）`;
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }

  async function fetchSrcStatus() {
    srcFetchedAt = Date.now();
    try {
      srcData = await api('/api/status');
    } catch {
      srcData = null;
    }
    applySrcDot();
    return srcData;
  }

  function refreshSrcDot(minGapMs) {
    if (Date.now() - srcFetchedAt < minGapMs) return;
    fetchSrcStatus();
  }

  const fmtBytes = (n) =>
    n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  // 接口透传的 fetchedAt（数据抓取时刻）→ "数据 HH:MM · N 分钟前"
  function freshText(ts) {
    if (!ts) return null;
    const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
    const age = mins < 1 ? '刚刚' : mins < 60 ? mins + ' 分钟前' : Math.floor(mins / 60) + ' 小时前';
    return `数据 ${fmtHM(new Date(ts))} · ${age}`;
  }
  const fmtUptime = (ms) => {
    const m = Math.floor(ms / 60000);
    return m < 60 ? m + ' 分钟' : Math.floor(m / 60) + ' 小时' + (m % 60 ? ` ${m % 60} 分` : '');
  };

  function srcRow(s) {
    const st = srcOutcome(s);
    const last = s.last || {};
    const bits = [];
    if (st === 'fail' && last.msg) bits.push(`最近失败 ${last.at ? fmtHM(new Date(last.at)) : ''} · ${esc(last.msg)}`);
    else if (last.at) bits.push(`最近尝试 ${fmtHM(new Date(last.at))} · ${last.ms}ms`);
    const counts = [`成功 ${s.ok}`];
    if (s.miss) counts.push(`缺失 ${s.miss}`);
    if (s.fail) counts.push(`失败 ${s.fail}`);
    bits.push(counts.join(' / '));
    return `<div class="src-row">
      <i class="st-dot ${st}"></i>
      <div class="src-info">
        <div class="src-name">${esc(s.name)}<span class="src-state ${st}">${SRC_STATE_TXT[st]}</span></div>
        <div class="src-sub">${bits.join(' · ')}</div>
      </div>
    </div>`;
  }

  function renderSrcPanel(d) {
    const body = $('#src-body');
    if (!body) return;
    if (!d) {
      body.innerHTML = '<div class="loc-hint">状态读取失败，请确认本地服务已重启到新版本。</div>';
      $('#src-meta').textContent = '';
      return;
    }
    const list = d.sources || [];
    body.innerHTML = list.length
      ? list.map(srcRow).join('')
      : '<div class="loc-hint">本次启动还没有请求过任何外部数据源。切换模块或搜索地点后，这里会出现各源的请求记录。</div>';
    const c = d.cache || {};
    $('#src-meta').textContent =
      `服务运行 ${fmtUptime(d.uptimeMs)} · 缓存 ${c.files || 0} 文件 / ${fmtBytes(c.bytes || 0)} · 命中 ${c.hits || 0} / 回源 ${c.misses || 0}`;
  }

  function openSrcModal() {
    $('#src-modal').classList.remove('hidden');
    renderSrcPanel(srcData);
    fetchSrcStatus().then(renderSrcPanel);
    clearInterval(srcPoll);
    srcPoll = setInterval(async () => renderSrcPanel(await fetchSrcStatus()), 5000);
  }

  function closeSrcModal() {
    $('#src-modal').classList.add('hidden');
    clearInterval(srcPoll);
    srcPoll = null;
  }

  // 清空磁盘缓存：两段式确认，3 秒内再点一次才执行
  let clearArmed = null;
  async function clearCache() {
    const btn = $('#src-clear');
    if (!btn) return;
    if (!clearArmed) {
      btn.textContent = '再点一次确认';
      btn.classList.add('danger');
      clearArmed = setTimeout(() => {
        clearArmed = null;
        btn.textContent = '清空缓存';
        btn.classList.remove('danger');
      }, 3000);
      return;
    }
    clearTimeout(clearArmed);
    clearArmed = null;
    btn.disabled = true;
    btn.textContent = '清空中…';
    try {
      const r = await fetch('/api/cache/clear', { method: 'POST' });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
      toast(`缓存已清空（${d.removed} 个文件）`, 'info');
    } catch (e) {
      toast('清空失败：' + e.message);
    }
    btn.disabled = false;
    btn.textContent = '清空缓存';
    btn.classList.remove('danger');
    renderSrcPanel(await fetchSrcStatus());
  }

  async function copySrcDiag() {    if (!srcData) return;
    const text = JSON.stringify(srcData, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      toast('诊断信息已复制', 'info');
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        toast(ok ? '诊断信息已复制' : '复制失败：浏览器未授权剪贴板', ok ? 'info' : 'err');
      } catch {
        toast('复制失败：浏览器未授权剪贴板');
      }
    }
  }

  /* ---------- Tab 切换 ---------- */
  function switchTab(name) {
    if (!modules[name]) name = 'forecast';
    state.tab = name;
    $$('.tab').forEach((b) => {
      const on = b.dataset.tab === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-current', on ? 'page' : 'false');
    });
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
    try { history.replaceState(null, '', '#' + name); } catch {}
    const m = modules[name];
    if (m && !m.inited) {
      m.inited = true;
      try { m.init($('#view-' + name)); } catch (e) { console.error(e); toast(name + ' 模块初始化失败：' + e.message); }
    }
    if (m && m.onShow) { try { m.onShow(); } catch {} }
    refreshSrcDot(60000); // 切标签时低频刷新顶栏状态点
  }

  /* ---------- 地点管理 ---------- */
  function saveLocState() {
    localStorage.setItem('wh_loc', JSON.stringify(state.loc));
    localStorage.setItem('wh_saved', JSON.stringify(state.saved));
  }

  function applyLocation(loc, { save = false } = {}) {
    state.loc = loc;
    state.forecast = null;
    saveLocState();
    $('#loc-current').textContent = loc.name;
    $('#loc-modal').classList.add('hidden');
    if (save && !state.saved.some((x) => x.lat === loc.lat && x.lon === loc.lon)) {
      state.saved.unshift(loc);
      if (state.saved.length > 12) state.saved.pop();
      saveLocState();
      renderSaved();
    }
    for (const k of Object.keys(modules)) {
      const m = modules[k];
      if (m && m.inited && m.onLoc) { try { m.onLoc(); } catch (e) { console.error(e); } }
    }
  }

  function renderSaved() {
    const wrap = $('#loc-saved-wrap');
    const list = $('#loc-saved');
    list.innerHTML = '';
    if (!state.saved.length) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    for (const s of state.saved) {
      const div = document.createElement('div');
      div.className = 'loc-item';
      div.innerHTML = `<span>${esc(s.name)}</span><span><span class="sub">${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}</span> <span class="del" title="删除">×</span></span>`;
      div.querySelector('.del').onclick = (e) => {
        e.stopPropagation();
        state.saved = state.saved.filter((x) => x.lat !== s.lat || x.lon !== s.lon);
        saveLocState(); renderSaved();
      };
      div.onclick = () => applyLocation(s);
      list.appendChild(div);
    }
  }

  function fmtCoord(lat, lon) {
    return `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
  }

  async function reverseName(lat, lon) {
    try {
      const d = await api(`/api/reverse?lat=${lat}&lon=${lon}`);
      if (d && d.name) return d.name;
    } catch {}
    return null;
  }

  async function useCoords(lat, lon, { save = true } = {}) {
    lat = Math.round(lat * 10000) / 10000;
    lon = Math.round(lon * 10000) / 10000;
    const name = (await reverseName(lat, lon)) || `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
    applyLocation({ name, lat, lon }, { save });
    toast('已定位：' + name, 'info');
  }

  /* ---------- 搜索 ---------- */
  async function searchLoc() {
    const raw = $('#loc-search').value.trim();
    const box = $('#loc-results');
    if (!raw) return;

    // 直接输入了坐标
    const cm = raw.match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,，\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
    if (cm) {
      const lat = Number(cm[1]), lon = Number(cm[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        box.innerHTML = `<div class="loc-item"><span>使用坐标 ${fmtCoord(lat, lon)}</span></div>`;
        box.firstChild.onclick = () => useCoords(lat, lon);
        return;
      }
    }

    box.innerHTML = '<div class="loc-hint">搜索中…</div>';
    try {
      const d = await api('/api/geocode?q=' + encodeURIComponent(raw));
      const rs = (d.results || []).filter((r) => r.latitude != null);
      if (!rs.length) { box.innerHTML = '<div class="loc-hint">没有找到，换个名称或直接输入坐标</div>'; return; }
      box.innerHTML = '';
      for (const r of rs) {
        const parts = [r.name, r.admin2, r.admin1, r.country].filter(Boolean);
        const seen = new Set();
        const title = parts.filter((p) => !seen.has(p) && seen.add(p)).join(' · ');
        const short = [r.name, r.admin2 && r.admin2 !== r.name ? r.admin2 : '', r.admin1 && r.admin1 !== r.name && r.admin1 !== r.admin2 ? r.admin1 : '']
          .filter(Boolean).join('·');
        const div = document.createElement('div');
        div.className = 'loc-item';
        div.innerHTML = `<span>${esc(title)}</span><span class="sub">${r.latitude.toFixed(2)}, ${r.longitude.toFixed(2)}</span>`;
        div.onclick = () => applyLocation({ name: short, lat: r.latitude, lon: r.longitude }, { save: true });
        box.appendChild(div);
      }
    } catch (e) {
      box.innerHTML = `<div class="loc-hint">搜索失败：${esc(e.message)}</div>`;
    }
  }

  /* ---------- 地图选点 ---------- */
  let pickMap = null;
  let pickMarker = null;
  let pickPos = null;

  function initPickMap() {
    if (pickMap) return;
    const el = $('#loc-map');
    el.classList.remove('hidden');
    pickMap = L.map(el, { zoomControl: true, attributionControl: false });
    L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}', { subdomains: '1234' }).addTo(pickMap);
    const c = state.loc || { lat: 35, lon: 110 };
    pickMap.setView([c.lat, c.lon], state.loc ? 9 : 4);
    pickMap.on('click', (e) => setPick(e.latlng.lat, e.latlng.lng));
    setTimeout(() => pickMap.invalidateSize(), 80);
  }

  function setPick(lat, lon) {
    lat = Math.round(lat * 10000) / 10000;
    lon = Math.round(lon * 10000) / 10000;
    pickPos = { lat, lon };
    if (!pickMarker) {
      pickMarker = L.marker([lat, lon], { draggable: true }).addTo(pickMap);
      pickMarker.on('dragend', () => setPick(pickMarker.getLatLng().lat, pickMarker.getLatLng().lng));
    } else {
      pickMarker.setLatLng([lat, lon]);
    }
    $('#loc-lat').value = lat.toFixed(4);
    $('#loc-lon').value = lon.toFixed(4);
    $('#loc-map-coords').textContent = fmtCoord(lat, lon);
    $('#loc-map-use').classList.remove('hidden');
  }

  const distanceKm = (a, b) => {
    const rad = (x) => (x * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h));
  };

  let geoBusy = false;

  // fromModal：弹层内手动触发；force：即使与当前地点接近也重新应用
  function geoLocate({ fromModal = false, force = false } = {}) {
    if (!navigator.geolocation) {
      if (fromModal) toast('浏览器不支持定位');
      else if (!state.loc) openLocModal();
      return;
    }
    if (geoBusy) return;
    geoBusy = true;
    const btn = $('#loc-geo');
    const btnText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '定位中…'; }
    if (fromModal) $('#loc-map-coords').textContent = '定位中…';
    const done = () => {
      geoBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = btnText; }
    };
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        done();
        const { latitude, longitude } = pos.coords;
        $('#loc-lat').value = latitude.toFixed(4);
        $('#loc-lon').value = longitude.toFixed(4);
        if (fromModal) $('#loc-map-coords').textContent = fmtCoord(latitude, longitude);
        // 启动自动定位时，当前地点已在附近就不重复刷新
        if (!force && state.loc && distanceKm(state.loc, { lat: latitude, lon: longitude }) < 2) return;
        await useCoords(latitude, longitude, { save: false });
      },
      () => {
        done();
        if (fromModal) {
          $('#loc-map-coords').textContent = pickPos ? fmtCoord(pickPos.lat, pickPos.lon) : '未选点';
          toast('定位失败，可以搜索、地图选点或输入坐标');
        } else if (!state.loc) {
          openLocModal();
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5 * 60 * 1000 }
    );
  }

  function openLocModal() {
    $('#loc-modal').classList.remove('hidden');
    $('#loc-search').value = '';
    $('#loc-results').innerHTML = '<div class="loc-hint">输入城市名后回车，或直接输入「纬度,经度」</div>';
    renderSaved();
    if (pickMap) setTimeout(() => pickMap.invalidateSize(), 60);
    setTimeout(() => $('#loc-search').focus(), 50);
  }

  /* ---------- 启动 ---------- */
  function boot() {
    const themeBtn = $('#theme-toggle');
    if (themeBtn) themeBtn.addEventListener('click', toggleTheme);
    applyTheme(theme());

    $$('.tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
    $('#loc-current').addEventListener('click', openLocModal);
    $('#loc-close').addEventListener('click', () => $('#loc-modal').classList.add('hidden'));
    $('#loc-modal').addEventListener('click', (e) => { if (e.target.id === 'loc-modal') $('#loc-modal').classList.add('hidden'); });
    $('#src-status').addEventListener('click', openSrcModal);
    $('#src-close').addEventListener('click', closeSrcModal);
    $('#src-copy').addEventListener('click', copySrcDiag);
    $('#src-clear').addEventListener('click', clearCache);
    $('#src-modal').addEventListener('click', (e) => { if (e.target.id === 'src-modal') closeSrcModal(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!$('#loc-modal').classList.contains('hidden')) $('#loc-modal').classList.add('hidden');
        if (!$('#src-modal').classList.contains('hidden')) closeSrcModal();
      }
    });
    $('#loc-search-btn').addEventListener('click', searchLoc);
    $('#loc-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchLoc(); });
    $('#loc-geo').addEventListener('click', () => geoLocate({ fromModal: true, force: true }));
    $('#loc-map-open').addEventListener('click', () => {
      const mapEl = $('#loc-map');
      const btn = $('#loc-map-open');
      if (mapEl.classList.contains('hidden')) {
        mapEl.classList.remove('hidden');
        initPickMap();
        btn.textContent = '收起地图';
        setTimeout(() => pickMap && pickMap.invalidateSize(), 80);
      } else {
        mapEl.classList.add('hidden');
        btn.textContent = '地图选点';
      }
    });
    $('#loc-map-use').addEventListener('click', () => {
      if (pickPos) useCoords(pickPos.lat, pickPos.lon);
    });
    $('#loc-coord-use').addEventListener('click', () => {
      const lat = Number($('#loc-lat').value), lon = Number($('#loc-lon').value);
      if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        toast('坐标格式不正确'); return;
      }
      useCoords(lat, lon);
    });

    const autoBox = $('#loc-auto');
    if (autoBox) {
      autoBox.checked = state.autoLoc;
      autoBox.addEventListener('change', () => {
        state.autoLoc = autoBox.checked;
        try { localStorage.setItem('wh_autoloc', state.autoLoc ? '1' : '0'); } catch {}
      });
    }

    if (state.loc) $('#loc-current').textContent = state.loc.name;
    fetchSrcStatus();
    if (state.autoLoc) geoLocate();
    else if (!state.loc) openLocModal();
    window.addEventListener('hashchange', () => {
      const h = location.hash.replace('#', '');
      if (modules[h] && h !== state.tab) switchTab(h);
    });
    const hashTab = location.hash.replace('#', '');
    switchTab(modules[hashTab] ? hashTab : 'forecast');
  }

  document.addEventListener('DOMContentLoaded', boot);

  return {
    state, modules, api, toast, $, $$, esc,
    fmtMD, fmtHM, pad, parseLocalISO, WEEK, freshText,
    windDirText, dirArrow, beaufort, wmoText, applyLocation,
    theme, applyTheme, toggleTheme, palette,
  };
})();
