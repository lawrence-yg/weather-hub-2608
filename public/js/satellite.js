/* M3 · 卫星云图：向日葵9号(JMA) + 风云4B(NSMC) 动画播放器 */
'use strict';

(() => {
  const SOURCES = {
    jma: {
      name: '向日葵9号（日本气象厅）',
      areas: [
        { id: 'fd', name: '全球圆盘' },
        { id: 'ha1', name: '亚洲高分辨率 1' },
        { id: 'ha2', name: '亚洲高分辨率 2' },
        { id: 'ha3', name: '亚洲高分辨率 3' },
        { id: 'ha4', name: '亚洲高分辨率 4' },
        { id: 'ha5', name: '亚洲高分辨率 5' },
        { id: 'ha6', name: '亚洲高分辨率 6' },
        { id: 'jpn', name: '日本周边' },
      ],
      bands: [
        { id: 'trm', name: '真彩' },
        { id: 'b13', name: '红外 10.4µm' },
        { id: 'b08', name: '水汽 6.2µm' },
        { id: 'b07', name: '短波红外 3.9µm' },
        { id: 'b03', name: '可见光 0.86µm' },
      ],
      counts: [24, 48, 96, 144],
    },
    nsmc: {
      name: '风云4B（国家卫星气象中心）',
      areas: [{ id: 'china', name: '中国区域' }],
      bands: [{ id: 'gclr', name: '真彩' }],
      counts: [24, 48, 96],
    },
  };

  // 记住上次选择（区域/通道/帧数），无记录时夜间默认红外（真彩过暗）
  const SAT_KEY = 'wh_sat';
  function loadSaved() {
    try {
      const s = JSON.parse(localStorage.getItem(SAT_KEY) || 'null');
      if (!s || !SOURCES[s.src]) return null;
      if (!SOURCES[s.src].areas.some((a) => a.id === s.area)) s.area = SOURCES[s.src].areas[0].id;
      if (!SOURCES[s.src].bands.some((b) => b.id === s.band)) s.band = SOURCES[s.src].bands[0].id;
      if (!SOURCES[s.src].counts.includes(s.count)) s.count = SOURCES[s.src].counts[0];
      return s;
    } catch { return null; }
  }
  const persist = () => { try { localStorage.setItem(SAT_KEY, JSON.stringify(cur)); } catch {} };
  const savedSel = loadSaved();
  let cur = savedSel || { src: 'jma', area: 'fd', band: 'trm', count: 24 };
  if (!savedSel) {
    const hour = new Date().getHours();
    if (hour >= 19 || hour < 5) cur.band = 'b13'; // 夜间真彩过暗，默认红外
  }

  let frames = [];      // [{url, time}] 按时间正序（旧→新）
  let idx = 0;
  let playing = false;
  let timer = null;
  let speed = 1; // 帧/秒
  let loading = false;

  // 图片缓存：只预取相邻帧，边播边载，不再一次性下载全部
  const imgCache = new Map();
  const prefetch = (urls) => {
    for (const u of urls) {
      if (imgCache.has(u)) continue;
      const im = new Image();
      im.src = u;
      imgCache.set(u, im);
    }
  };
  const loadOne = (url) => new Promise((res) => {
    if (imgCache.has(url)) return res();
    const im = new Image();
    im.onload = im.onerror = () => res();
    im.src = url;
    imgCache.set(url, im);
  });

  function render(el) {
    el.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <h2>卫星云图</h2>
          <span class="muted" id="sat-note"></span>
          <button class="ghost" id="sat-reload" style="margin-left:auto">刷新</button>
        </div>
        <div class="sat-controls">
          <label class="muted">卫星</label><select id="sat-src"></select>
          <label class="muted">区域</label><select id="sat-area"></select>
          <label class="muted">通道</label><select id="sat-band"></select>
          <label class="muted">帧数</label><select id="sat-count"></select>
        </div>
        <div class="sat-viewer">
          <img id="sat-img" alt="卫星云图">
          <div class="sat-loading hidden" id="sat-loading">
            <div class="spinner"></div><div id="sat-loading-txt">加载帧中…</div>
          </div>
        </div>
        <div class="sat-toolbar">
          <button id="sat-first" title="最早帧">«</button>
          <button id="sat-prev" title="上一帧">‹</button>
          <button id="sat-play" class="play" title="播放/暂停">播放</button>
          <button id="sat-next" title="下一帧">›</button>
          <button id="sat-last" title="最新帧">»</button>
          <select id="sat-speed">
            <option value="0.5">0.5 帧/秒</option>
            <option value="1" selected>1 帧/秒</option>
            <option value="2">2 帧/秒</option>
            <option value="4">4 帧/秒</option>
          </select>
          <span id="sat-time">–</span>
          <input type="range" id="sat-slider" min="0" max="0" value="0">
        </div>
      </div>`;

    fillSelect(el.querySelector('#sat-src'), Object.entries(SOURCES).map(([id, s]) => ({ id, name: s.name })), cur.src);
    fillSelect(el.querySelector('#sat-area'), SOURCES[cur.src].areas, cur.area);
    fillSelect(el.querySelector('#sat-band'), SOURCES[cur.src].bands, cur.band);
    fillSelect(el.querySelector('#sat-count'), SOURCES[cur.src].counts.map((c) => ({ id: c, name: c + ' 帧' })), cur.count);

    el.querySelector('#sat-src').onchange = (e) => {
      cur.src = e.target.value;
      cur.area = SOURCES[cur.src].areas[0].id;
      cur.band = SOURCES[cur.src].bands[0].id;
      if (!SOURCES[cur.src].counts.includes(cur.count)) cur.count = SOURCES[cur.src].counts[0];
      fillSelect(el.querySelector('#sat-area'), SOURCES[cur.src].areas, cur.area);
      fillSelect(el.querySelector('#sat-band'), SOURCES[cur.src].bands, cur.band);
      fillSelect(el.querySelector('#sat-count'), SOURCES[cur.src].counts.map((c) => ({ id: c, name: c + ' 帧' })), cur.count);
      persist();
      load();
    };
    el.querySelector('#sat-area').onchange = (e) => { cur.area = e.target.value; persist(); load(); };
    el.querySelector('#sat-band').onchange = (e) => { cur.band = e.target.value; persist(); load(); };
    el.querySelector('#sat-count').onchange = (e) => { cur.count = Number(e.target.value); persist(); load(); };
    el.querySelector('#sat-reload').onclick = () => load(true);
    el.querySelector('#sat-play').onclick = () => { playing ? stop() : play(); };
    el.querySelector('#sat-prev').onclick = () => { stop(); show(idx - 1); };
    el.querySelector('#sat-next').onclick = () => { stop(); show(idx + 1); };
    el.querySelector('#sat-first').onclick = () => { stop(); show(0); };
    el.querySelector('#sat-last').onclick = () => { stop(); show(frames.length - 1); };
    el.querySelector('#sat-speed').onchange = (e) => {
      speed = Number(e.target.value);
      if (playing) { stop(); play(); }
    };
    el.querySelector('#sat-slider').oninput = (e) => { stop(); show(Number(e.target.value)); };

    load();
  }

  function fillSelect(sel, items, val) {
    sel.innerHTML = items.map((x) => `<option value="${x.id}" ${String(x.id) === String(val) ? 'selected' : ''}>${WH.esc(x.name)}</option>`).join('');
  }

  async function load(force) {
    if (loading) return;
    loading = true;
    stop();
    const el = document.getElementById('view-satellite');
    const overlay = el.querySelector('#sat-loading');
    const txt = el.querySelector('#sat-loading-txt');
    overlay.classList.remove('hidden');
    txt.textContent = '获取帧列表…';
    el.querySelector('#sat-note').textContent = `${SOURCES[cur.src].name}（${cur.area}，${cur.band}）`;
    imgCache.clear();

    let d;
    try {
      if (cur.src === 'jma') {
        d = await WH.api(`/api/jma?area=${cur.area}&band=${cur.band}&max=${cur.count}`);
      } else {
        d = await WH.api(`/api/nsmc?src=${cur.area}`);
        d.frames = (d.frames || []).slice(0, cur.count);
      }
      frames = (d.frames || []).filter((f) => f.url).reverse(); // 旧→新
      if (!frames.length) throw new Error('没有可用帧（区域/通道可能不存在）');
    } catch (e) {
      WH.toast('云图获取失败：' + e.message);
      overlay.classList.add('hidden');
      loading = false;
      return;
    }

    const slider = el.querySelector('#sat-slider');
    slider.max = frames.length - 1;

    // 只等最新一帧可显示，其余边播边载（播放到每帧时顺带预取后 3 帧）
    txt.textContent = '加载最新帧…';
    await Promise.all(frames.slice(-2).map((f) => loadOne(f.url)));
    overlay.classList.add('hidden');
    loading = false;
    idx = frames.length - 1;
    show(idx);
    play();
  }

  function show(i) {
    if (!frames.length) return;
    idx = Math.max(0, Math.min(frames.length - 1, i));
    const f = frames[idx];
    prefetch([1, 2, 3].map((k) => frames[(idx + k) % frames.length].url));
    document.getElementById('sat-img').src = f.url;
    const slider = document.getElementById('sat-slider');
    slider.value = idx;
    let label = '时间未知';
    if (f.time) {
      const d = new Date(f.time);
      const mins = Math.round((Date.now() - d.getTime()) / 60000);
      label = `${WH.pad(d.getMonth() + 1)}-${WH.pad(d.getDate())} ${WH.fmtHM(d)}` +
        (mins >= 0 && mins < 600 ? ` <span class="sub">（${mins} 分钟前）</span>` : '');
    }
    document.getElementById('sat-time').innerHTML = label + ` <span class="sub">· ${idx + 1}/${frames.length} 帧</span>`;
  }

  function play() {
    if (playing || frames.length < 2) return;
    playing = true;
    const btn = document.getElementById('sat-play');
    btn.textContent = '暂停';
    btn.classList.add('playing');
    timer = setInterval(() => show((idx + 1) % frames.length), 1000 / speed);
  }

  function stop() {
    playing = false;
    clearInterval(timer);
    const btn = document.getElementById('sat-play');
    if (btn) { btn.textContent = '播放'; btn.classList.remove('playing'); }
  }

  WH.modules.satellite = {
    inited: false,
    init(el) { render(el); },
    onShow() { /* 停在当前帧即可 */ },
  };
})();
