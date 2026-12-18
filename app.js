(function () {
  'use strict';
  const $ = id => document.getElementById(id);

  /* ---------- 小工具 ---------- */
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} }
  };
  const CLOUD_RE = /^https:\/\/script\.google\.com\/(a\/macros\/[^/]+|macros)\/s\/[\w-]+\/exec$/;
  // 內建的雲端連線：打開網站就能用，不用另外拿加入連結。
  // 換通行碼（resetToken）或重新部署成新網址時，要改這裡再推送網站。
  const DEFAULT_CFG = {
    url: 'https://script.google.com/macros/s/AKfycbx9y1ou0INGDVw0USYjnRoK9cDYqKQZeHhINtIOWxNn-CA3SBjlD2XX8MVt4NIlyBmVkg/exec',
    team: '0e7cbced2d114d7b'
  };
  const loadCfg = () => {
    try {
      const c = JSON.parse(ls.get('drink-cfg') || 'null');
      // 手機裡以前存過同一個雲端網址的設定一律以內建的為準（通行碼換了也不會卡在舊的）
      if (c && CLOUD_RE.test(c.url) && c.team && c.url !== DEFAULT_CFG.url) return c;
    } catch {}
    return DEFAULT_CFG;
  };
  const state = {
    orders: [], menu: new Map(), got: false, v: 0,
    cfg: loadCfg(),
    filter: 'all', sort: 'time',
    armed: null, armTimer: 0, busy: new Set(), pending: [], over: new Map(),
    pick: '', menuDirty: false, gridSig: '',
    sound: ls.get('drink-sound') !== '0',
    known: null, fresh: new Map(), status: 'setup'
  };
  const GRID_MIN = 9;                                          // 九宮格（3×3）
  const collator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });
  const norm = s => String(s ?? '').trim().toLowerCase();
  const key = s => norm(s).replace(/^0+(?=\d)/, '');          // "01" 與 "1" 視為同一個編號
  const money = n => 'NT$ ' + Math.round(n || 0).toLocaleString('en-US');
  const isDone = o => !!o.receivedAt;
  const canEdit = () => !!state.cfg;                          // 沒有 PIN：連上雲端的人都能收單
  const inCollect = () => !$('view-collect').hidden;          // 目前停在「收單」分頁
  const isCollector = () => ls.get('drink-collector') === '1';   // 這支手機開過「收單」分頁＝收單機：切到別的分頁也照樣響鈴、更新、能收單
  const watching = () => inCollect() || isCollector();
  const priceOf = o => o.price || 0;

  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function fmtTime(ts) {
    if (!ts) return '';
    try { return new Date(ts).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }); }
    catch { return ''; }
  }
  let toastT = 0;
  function toast(msg, bad) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toastT);
    toastT = setTimeout(() => { t.className = 'toast'; }, 2600);
  }
  function showConn(msg) {
    const c = $('conn');
    c.textContent = msg || '';
    c.hidden = !msg;
  }
  const STATUS_TEXT = { ok: '已同步', sync: '同步中', offline: '離線', error: '連線失敗', setup: '尚未設定' };
  function setStatus(s) {
    state.status = s;
    const b = $('status');
    b.dataset.s = s;
    b.querySelector('span').textContent = STATUS_TEXT[s] || s;
  }

  /* ---------- 鈴聲 ----------
   手機的坑：
   ① iOS 只承認 click / touchend 才算「使用者點擊」，touchstart、pointerdown 不算 → 用 click / touchend 解鎖
   ② iOS 靜音開關會讓 WebAudio 完全無聲，<audio> 不會 → 改用 <audio> 播放自己合成的 WAV
   ③ 要先在畫面上點一下才能出聲（瀏覽器規定）→ 收單頁有「點此啟用」與「試響」按鈕 */
  const TONES = [
    { id: 'ding', name: '🔔 叮咚', len: 2.0, notes: [
      { f: 988, t: 0, d: .75, k: 4, harm: [[1, 1], [2, .45], [3, .2]] }, { f: 1319, t: .25, d: .75, k: 4, harm: [[1, 1], [2, .45], [3, .2]] },
      { f: 988, t: .95, d: .75, k: 4, harm: [[1, 1], [2, .45], [3, .2]] }, { f: 1319, t: 1.2, d: .75, k: 4, harm: [[1, 1], [2, .45], [3, .2]] }] },
    { id: 'bell', name: '🛎 大鐘', len: 3.4, notes: [
      { f: 523, t: 0, d: 2.8, k: 1.6, harm: [[1, 1], [2.76, .5], [5.4, .25], [8.9, .12]] },
      { f: 523, t: 1.4, d: 2.0, k: 1.6, harm: [[1, 1], [2.76, .5], [5.4, .25], [8.9, .12]] }] },
    { id: 'arp', name: '🎵 上行音階', len: 2.2, notes: [523, 659, 784, 1047].flatMap((f, i) => [
      { f, t: i * .14, d: 1.0, k: 3.5, harm: [[1, 1], [2, .3]] }, { f, t: 1.1 + i * .14, d: 1.0, k: 3.5, harm: [[1, 1], [2, .3]] }]) },
    { id: 'beep', name: '📟 電子嗶嗶', len: 1.9, notes: [0, .22, .44, .66, 1.1, 1.32, 1.54].map(t => ({ f: 1000, t, d: .12, k: 0, sq: true, a: .6 })) },
    { id: 'ring', name: '☎ 電話鈴', len: 2.6, notes: [
      { f: 1400, t: 0, d: .9, k: 0, am: 25, harm: [[1, 1], [2, .5]] }, { f: 1400, t: 1.3, d: .9, k: 0, am: 25, harm: [[1, 1], [2, .5]] }] },
    { id: 'siren', name: '🚨 警報', len: 2.0, notes: [0, 1].flatMap(r => [
      { f: 650, sweep: 1000, t: r, d: .5, k: 0, harm: [[1, 1], [3, .25]] }, { f: 1000, sweep: 650, t: r + .5, d: .5, k: 0, harm: [[1, 1], [3, .25]] }]) }
  ];
  const toneUrls = {};
  function makeToneUrl(id) {
    const T = TONES.find(x => x.id === id) || TONES[0];
    const sr = 22050, len = Math.floor(sr * T.len), pcm = new Float32Array(len);
    for (const n of T.notes) {
      const s0 = Math.floor(n.t * sr), cnt = Math.floor(n.d * sr), harm = n.harm || [[1, 1]];
      let ph = 0;
      for (let i = 0; i < cnt && s0 + i < len; i++) {
        const t = i / sr, f = n.sweep ? n.f + (n.sweep - n.f) * (i / cnt) : n.f;
        ph += 2 * Math.PI * f / sr;
        let v = 0;
        if (n.sq) v = Math.sign(Math.sin(ph)) * .8; else for (const [m, amp] of harm) v += Math.sin(m * ph) * amp;
        const env = Math.min(1, i / (.006 * sr)) * Math.min(1, (cnt - i) / (.015 * sr)) * Math.exp(-(n.k || 0) * t);
        const am = n.am ? .5 + .5 * Math.sin(2 * Math.PI * n.am * t) : 1;
        pcm[s0 + i] += v * env * am * (n.a ?? .5);
      }
    }
    let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(pcm[i]));
    const g = peak > 0 ? .92 / peak : 1;                       // 各鈴聲正規化成一樣大聲
    const buf = new ArrayBuffer(44 + len * 2), dv = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + len * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, 'data'); dv.setUint32(40, len * 2, true);
    for (let i = 0; i < len; i++) dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, pcm[i] * g * 32767)), true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  const toneUrl = id => toneUrls[id] || (toneUrls[id] = makeToneUrl(id));
  let tone = ls.get('drink-tone');
  if (!TONES.some(x => x.id === tone)) tone = 'ding';
  let au = null, unlocked = false;
  function audioOn() { return unlocked; }
  function unlock(thenPlay) {
    try {
      if (!au) { au = new Audio(toneUrl(tone)); au.preload = 'auto'; au.volume = 1; }
      if (unlocked) { if (thenPlay) chime(); return; }
      au.muted = true;                                         // 先靜音播一下把它解鎖
      const done = () => {
        try { au.pause(); au.currentTime = 0; au.muted = false; } catch {}
        unlocked = true; renderCollect();
        if (thenPlay) { chime(); toast('🔔 鈴聲已啟用（有聽到嗎？沒聲音請調高媒體音量、關掉靜音）'); }
      };
      const p = au.play();
      if (p && p.then) p.then(done).catch(() => { au.muted = false; }); else done();
    } catch {}
  }
  function wake() { unlock(false); }
  ['click', 'touchend', 'keydown'].forEach(ev => addEventListener(ev, wake, { capture: true, passive: true }));
  function chime() {                                           // 叮咚叮咚 + 手機震動
    if (!unlocked || !au) return;
    try {
      au.currentTime = 0;
      const p = au.play();
      if (p && p.catch) p.catch(() => { unlocked = false; renderCollect(); });   // 被系統擋掉就回到「請點此啟用」
    } catch {}
    try { if (navigator.vibrate) navigator.vibrate([250, 120, 250]); } catch {}
  }

  // 收單頁保持螢幕不熄滅（螢幕鎖定後網頁會被系統暫停，就收不到新訂單、也不會響）
  let wl = null;
  async function keepAwake() {
    try {
      if (!state.cfg || !watching() || document.hidden || wl || !('wakeLock' in navigator)) return;
      wl = await navigator.wakeLock.request('screen');
      wl.addEventListener('release', () => { wl = null; });
    } catch {}
  }
  function releaseAwake() { if (wl) { try { wl.release(); } catch {} wl = null; } }

  /* ---------- 分頁 ---------- */
  function setView(v) {
    const collect = v === 'collect', stats = v === 'stats';
    $('tab-order').setAttribute('aria-selected', String(!collect && !stats));
    $('tab-collect').setAttribute('aria-selected', String(collect));
    $('tab-stats').setAttribute('aria-selected', String(stats));
    $('view-order').hidden = collect || stats;
    $('view-collect').hidden = !collect;
    $('view-stats').hidden = !stats;
    if (state.cfg) { if (collect) ls.set('drink-collector', '1'); renderCollect(); renderStats(); if (watching()) keepAwake(); else releaseAwake(); poll(false); schedule(); }   // 進出收單頁：更新頻率跟著換
  }
  function fromHash() { if (!location.hash.startsWith('#join=')) { const hv = location.hash.slice(1); setView(hv === 'collect' || hv === 'stats' ? hv : 'order'); } }
  $('tab-order').addEventListener('click', () => { location.hash = 'order'; });
  $('tab-collect').addEventListener('click', () => { location.hash = 'collect'; });
  $('tab-stats').addEventListener('click', () => { location.hash = 'stats'; });
  addEventListener('hashchange', fromHash);

  /* ---------- 雲端連線設定（加入連結） ---------- */
  const b64u = {
    enc: s => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
    dec: s => atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  };
  function parseJoin(text) {                                   // 接受完整連結或只有 #join=… 的部分
    const m = String(text).match(/#join=([\w-]+)/);
    if (!m) return null;
    try {
      const j = JSON.parse(b64u.dec(m[1]));
      if (j && CLOUD_RE.test(j.u) && j.t) return { url: j.u, team: String(j.t) };
    } catch {}
    return null;
  }
  function saveCfg(c) {
    state.cfg = c; ls.set('drink-cfg', JSON.stringify(c));
    state.v = 0; state.got = false; state.known = null;
  }
  function inviteLink() {
    return location.origin + location.pathname + '#join=' + b64u.enc(JSON.stringify({ u: state.cfg.url, t: state.cfg.team }));
  }
  function showSetup(open) {
    $('setup').hidden = !open;
    $('cfg-clear').hidden = !state.cfg;
    $('cfg-close').hidden = !state.cfg;
    if (state.cfg) { $('cfg-url').value = state.cfg.url; $('cfg-team').value = ''; $('cfg-team').placeholder = '（已設定，要換才需重填）'; }
  }
  $('status').addEventListener('click', () => showSetup($('setup').hidden));
  $('cfg-close').addEventListener('click', () => showSetup(false));
  $('cfg-clear').addEventListener('click', () => {
    ls.del('drink-cfg'); ls.del('drink-last');
    state.cfg = null; state.orders = []; state.menu = new Map(); state.got = false; state.v = 0;
    setStatus('setup'); showSetup(true); renderMenu(); renderAll();
  });
  $('cfg-save').addEventListener('click', () => {
    const err = $('cfg-err'); err.textContent = '';
    const joined = parseJoin($('cfg-join').value);
    let cfg = joined;
    if (!cfg) {
      const url = $('cfg-url').value.trim();
      const team = $('cfg-team').value.trim() || (state.cfg && url === state.cfg.url ? state.cfg.team : '');
      if (!CLOUD_RE.test(url)) { err.textContent = '雲端網址不正確（要是 https://script.google.com/macros/s/…/exec）'; return; }
      if (!team) { err.textContent = '請填團隊通行碼'; return; }
      cfg = { url, team };
    }
    saveCfg(cfg);
    $('cfg-join').value = ''; $('cfg-team').value = '';
    showSetup(false);
    setStatus('sync');
    poll(true);
  });

  /* ---------- 與雲端溝通 ---------- */
  async function call(action, payload) {
    if (!state.cfg) throw Object.assign(new Error('not configured'), { status: 0 });
    const body = JSON.stringify(Object.assign({ action, team: state.cfg.team }, payload || {}));
    // text/plain 可以避免瀏覽器先送 CORS 預檢，Apps Script 才收得到
    const r = await fetch(state.cfg.url, { method: 'POST', body, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', cache: 'no-store' });
    let j = null;
    try { j = await r.json(); } catch {}
    if (!j) throw Object.assign(new Error('bad response'), { status: 502 });
    if (!j.ok) {
      const code = j.code || 400;
      throw Object.assign(new Error(j.error || 'error'), { status: code });
    }
    if (Array.isArray(j.orders)) applyState(j);
    return j;
  }

  function cleanOrder(x) {
    return {
      id: String(x.id),
      seq: Math.max(0, Number(x.seq) || 0),
      no: String(x.no ?? '').slice(0, 12),
      temp: x.temp === '熱' ? '熱' : '冷',
      drink: String(x.drink ?? '').slice(0, 30),
      dno: String(x.dno ?? '').slice(0, 10),
      price: Math.max(0, Number(x.price) || 0),
      createdAt: Number(x.createdAt) || 0,
      receivedAt: x.receivedAt ? Number(x.receivedAt) || 1 : 0
    };
  }
  function applyState(s, fromCache) {
    if (!fromCache && Number(s.v) < state.v) return;          // 比較舊的回應，丟掉
    state.v = Number(s.v) || 0;
    state.orders = (s.orders || []).map(cleanOrder);
    if (state.over.size) {                                     // 自己剛按下、雲端還沒確認的操作：不讓輪詢回來的舊資料蓋掉
      const now = Date.now();
      for (const [id, ov] of [...state.over]) {
        const o = state.orders.find(x => x.id === id);
        if (now - ov.t > 12000) { state.over.delete(id); continue; }
        if (ov.gone) { if (o) state.orders = state.orders.filter(x => x.id !== id); else state.over.delete(id); continue; }
        if (!o) { state.over.delete(id); continue; }
        if (!!o.receivedAt === !!ov.receivedAt) state.over.delete(id); else o.receivedAt = ov.receivedAt;
      }
    }
    const m = new Map();
    (s.menu || []).forEach(x => {
      const no = String(x.no ?? '').slice(0, 10), name = String(x.name ?? '').slice(0, 30);
      if (no && name) m.set(key(no), { no, name, price: Math.max(0, Number(x.price) || 0), cold: x.cold === true });
    });
    state.menu = m;
    state.got = true;
    if (!fromCache) {
      try { const str = JSON.stringify(s); if (str.length < 200000) ls.set('drink-last', str); } catch {}
    }

    // 新訂單：高亮 + 鈴聲（第一次載入不響）
    const ids = new Set(state.orders.map(o => o.id));
    if (state.known && !fromCache) {
      let added = 0;
      for (const o of state.orders) if (!state.known.has(o.id)) { state.fresh.set(o.id, Date.now()); added++; }
      if (added && watching() && state.sound) chime();
    }
    state.known = ids;
    for (const [id, t] of state.fresh) if (Date.now() - t > 4000 || !ids.has(id)) state.fresh.delete(id);

    renderMenu();
    renderAll();
  }

  /* 即時同步：每 2 秒輪詢一次（版本沒變時雲端只回一行，很快）；改完資料立刻再拉一次 */
  let polling = false, pollTimer = 0, failStreak = 0;
  async function poll(force) {
    if (!state.cfg) return;
    if (polling) return;
    polling = true;
    try {
      await call('state', { since: force ? 0 : state.v, bg: !watching() });   // bg：不在收單頁的人，順便幫雲端把暫存的變更寫進雲端硬碟
      failStreak = 0;
      setStatus('ok'); showConn('');
    } catch (e) {
      failStreak++;
      if (e.status === 403) { setStatus('error'); showConn('團隊通行碼不正確，請點右上角重新設定。'); }
      else if (!navigator.onLine || e instanceof TypeError) { setStatus('offline'); showConn('目前連不到雲端（離線），畫面可能不是最新。'); }
      else if (failStreak >= 2) { setStatus('error'); showConn('雲端暫時沒有回應，會自動重試。'); }
    } finally { polling = false; }
  }
  // 停在「收單」分頁的人要即時（2 秒）；點餐的人只需要看自己的訂單狀態，放慢到 6 秒，避免很多人同時開著把 Apps Script 塞滿
  function schedule() {
    clearTimeout(pollTimer);
    const ms = watching() ? (document.hidden ? 8000 : 600) : (document.hidden ? 20000 : 6000);
    pollTimer = setTimeout(async () => { await poll(false); schedule(); }, ms);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(false); schedule(); keepAwake(); } });
  addEventListener('online', () => poll(false));

  /* ---------- 畫面：訂單卡片 ---------- */
  // 收單清單：待收單在上（新進來的排最上面），已收單沉到下面（剛收的在前）
  function sortedOrders(list) {
    const byNo = (x, y) => collator.compare(x.no, y.no) || y.createdAt - x.createdAt;
    const pend = list.filter(o => !isDone(o)).sort(state.sort === 'no' ? byNo : (x, y) => y.createdAt - x.createdAt);
    const done = list.filter(isDone).sort(state.sort === 'no' ? byNo : (x, y) => y.receivedAt - x.receivedAt);
    return pend.concat(done);
  }
  const chronological = list => list.slice().sort((x, y) => x.createdAt - y.createdAt || x.seq - y.seq);   // 匯出用：照下單先後

  // mode: 'mine' | 'collect'；mini = 待收單精簡版（只有編號、飲料名稱、冷熱）
  function orderCard(o, mode, mini) {
    const done = isDone(o);
    const card = h('div', 'order ' + (done ? 'st-done' : 'st-wait') + (done ? ' done' : '') + (mini ? ' mini' : '') + (state.fresh.has(o.id) ? ' fresh' : ''));
    card.dataset.id = o.id;
    if (state.fresh.has(o.id)) card.style.animationDelay = '-' + (Date.now() - state.fresh.get(o.id)) + 'ms';   // 重畫時不重新播放動畫
    card.appendChild(h('div', 'no', o.no));

    const info = h('div', 'info');
    const d = h('div', 'drink', o.drink);
    if (!mini && o.dno) d.appendChild(h('span', 'dno', '#' + o.dno));
    info.appendChild(d);
    const meta = h('div', 'meta');
    const tag = h('span', 'tag ' + (o.temp === '熱' ? 'hot' : 'cold'), o.temp);
    if (mode === 'collect') { tag.classList.add('corner'); card.appendChild(tag); }   // 收單頁：冷熱放卡片右上角
    else meta.appendChild(tag);
    if (o.seq && String(o.seq) !== o.no) meta.appendChild(h('span', 'seq', '#' + o.seq));   // 編號就是流水號時不重複顯示
    if (!mini) {
      if (o.createdAt) meta.appendChild(h('span', '', fmtTime(o.createdAt)));
      if (priceOf(o)) meta.appendChild(h('span', '', money(priceOf(o))));
    }
    if (mode === 'mine') meta.appendChild(h('span', 'status-t' + (done ? ' ok' : ''), done ? '✓ 已收單' : '等待收單'));
    info.appendChild(meta);
    card.appendChild(info);

    const act = h('div', 'act');
    if (mode === 'collect') {
      if (canEdit()) {
        if (!done) {
          const b = h('button', 'btn', '已收單');
          b.dataset.a = 'recv'; b.dataset.id = o.id;
          act.appendChild(b);
        } else {
          act.appendChild(h('div', 'done-lbl', '✓ 已收單'));
          const u = h('button', 'link', '撤銷');
          u.dataset.a = 'undo'; u.dataset.id = o.id;
          act.appendChild(u);
        }
        const del = h('button', 'link danger' + (state.armed === o.id ? ' armed' : ''), state.armed === o.id ? '確定刪除？' : '刪除');
        del.dataset.a = 'del'; del.dataset.id = o.id;
        act.appendChild(del);
      } else {
        act.appendChild(h('div', done ? 'done-lbl' : 'status-t', done ? '✓ 已收單' : '等待收單'));
      }
    } else if (mode === 'mine' && !done) {
      const c = h('button', 'link danger' + (state.armed === o.id ? ' armed' : ''), state.armed === o.id ? '確定取消？' : '取消訂單');
      c.dataset.a = 'cancel'; c.dataset.id = o.id;
      act.appendChild(c);
    }
    if (act.childNodes.length) card.appendChild(act);
    return card;
  }

  /* ---------- 畫面：收單分頁 ---------- */
  function renderCollect() {
    const all = state.orders;
    const sum = arr => arr.reduce((s, o) => s + priceOf(o), 0);
    const doneList = all.filter(isDone), pendList = all.filter(o => !isDone(o));
    $('s-all').textContent = all.length;
    $('s-done').textContent = doneList.length;
    $('s-pending').textContent = pendList.length;
    $('a-all').textContent = money(sum(all));
    $('a-done').textContent = money(sum(doneList));
    $('a-pending').textContent = money(sum(pendList));
    const badge = $('badge');
    badge.textContent = pendList.length;
    badge.hidden = pendList.length === 0;
    document.title = (watching() && pendList.length ? '(' + pendList.length + ') ' : '') + '飲料點餐系統';

    renderFloat(pendList);
    const ed = canEdit();
    $('who').hidden = !ed;
    $('editor').hidden = !ed;
    $('clear-box').hidden = !ed;
    $('audio-hint').hidden = !(ed && inCollect() && state.sound && !audioOn());
    $('btn-sound').setAttribute('aria-pressed', String(state.sound));

    let list = all;
    if (state.filter === 'pending') list = pendList;
    else if (state.filter === 'done') list = doneList;
    list = sortedOrders(list);

    $('count-hint').textContent = list.length + ' 筆';
    const box = $('orders'); box.textContent = '';
    if (!state.cfg) { box.appendChild(h('div', 'empty', '請先設定雲端連線')); return; }
    if (!state.got) { box.appendChild(h('div', 'empty', '載入中…')); return; }
    if (!list.length) {
      box.appendChild(h('div', 'empty', state.filter === 'pending' ? '目前沒有待收單的訂單 🎉' : '沒有符合的訂單'));
      return;
    }
    const mini = false;
    list.forEach(o => box.appendChild(orderCard(o, 'collect', mini)));
  }

  // 收單機停在「點餐」「統計」分頁時：畫面下方浮出待收單清單，可直接按「已收單」
  function renderFloat(pendList) {
    const f = $('float');
    const show = !!(state.cfg && state.got && isCollector() && !inCollect() && pendList.length);
    f.hidden = !show;
    document.body.classList.toggle('has-float', show);
    f.textContent = '';
    if (!show) return;
    const head = h('div', 'fl-head');
    const t = h('button', 'fl-title', '🔔 ' + pendList.length + ' 筆待收單' + (state.sound && !audioOn() ? '（點一下啟用鈴聲）' : ''));
    t.type = 'button'; t.dataset.a = 'goto'; head.appendChild(t);
    const off = h('button', 'link', '不再顯示'); off.type = 'button'; off.dataset.a = 'stopfloat'; head.appendChild(off);
    f.appendChild(head);
    pendList.slice().sort((x, y) => y.createdAt - x.createdAt).slice(0, 3).forEach(o => {
      const row = h('div', 'fl-row');
      row.appendChild(h('div', 'no', o.no));
      row.appendChild(h('div', 'drink', o.drink));
      row.appendChild(h('span', 'tag ' + (o.temp === '熱' ? 'hot' : 'cold'), o.temp));
      const b = h('button', 'btn', '已收單'); b.type = 'button'; b.dataset.a = 'recv'; b.dataset.id = o.id;
      row.appendChild(b);
      f.appendChild(row);
    });
    if (pendList.length > 3) { const m = h('button', 'fl-more', '還有 ' + (pendList.length - 3) + ' 筆，前往收單頁 ›'); m.type = 'button'; m.dataset.a = 'goto'; f.appendChild(m); }
  }

  function myIds() { try { return JSON.parse(ls.get('drink-mine') || '[]'); } catch { return []; } }   // 這支手機送出過的訂單
  function tallyOf(list) {
    const tally = new Map();
    for (const o of list) {
      const k = o.drink + '\u0000' + o.temp + '\u0000' + o.dno;
      const cur = tally.get(k) || { drink: o.drink, temp: o.temp, dno: o.dno, n: 0, amt: 0 };
      cur.n++; cur.amt += priceOf(o); tally.set(k, cur);
    }
    return [...tally.values()].sort((a, b) => b.n - a.n || collator.compare(a.drink, b.drink));
  }
  function renderStats() {
    const list = state.orders;
    const tl = $('tally'); tl.textContent = '';
    const tot = $('total'); tot.textContent = '';
    $('btn-xlsx').disabled = !list.length;
    if (!state.cfg || !state.got || !list.length) { tot.hidden = true; tl.appendChild(h('div', 'empty', !state.cfg ? '請先設定雲端連線' : (state.got ? '目前沒有品項' : '載入中…'))); return; }
    tallyOf(list).forEach(t => {
      const el = h('div', 't');
      el.appendChild(h('span', 'tag ' + (t.temp === '熱' ? 'hot' : 'cold'), t.temp));
      el.appendChild(h('span', '', t.drink + (t.dno ? '（#' + t.dno + '）' : '')));
      el.appendChild(h('b', '', '× ' + t.n));
      if (t.amt) el.appendChild(h('span', 'amt', money(t.amt)));
      tl.appendChild(el);
    });
    const unpriced = list.filter(o => !priceOf(o)).length;
    tot.appendChild(h('span', '', '合計'));
    tot.appendChild(h('b', '', list.length + ' 杯'));
    tot.appendChild(h('b', 'money', money(list.reduce((s, o) => s + priceOf(o), 0))));
    if (unpriced) tot.appendChild(h('small', '', '（另有 ' + unpriced + ' 杯未計價）'));
    tot.hidden = false;
  }
  function renderMine() {
    const ids = new Set(myIds());
    const box = $('mine'); box.textContent = '';
    const mine = state.orders.filter(o => ids.has(o.id)).sort((a, b) => b.createdAt - a.createdAt);
    const np = state.pending.length;
    $('mine-hint').textContent = (mine.length + np) ? '共 ' + (mine.length + np) + ' 筆' : '送出後會顯示在這裡';
    state.pending.forEach(p => box.appendChild(pendingCard(p)));
    if (!mine.length) return;
    mine.forEach(o => box.appendChild(orderCard(o, 'mine', false)));
  }
  function renderAll() { renderCollect(); renderMine(); renderStats(); }

  /* ---------- 九宮格（點選飲料） ---------- */
  const menuItems = () => [...state.menu.values()].sort((a, b) => collator.compare(a.no, b.no));

  function renderGrid() {
    const items = menuItems();
    if (state.pick && !state.menu.has(state.pick)) state.pick = '';
    const sig = JSON.stringify(items);
    const grid = $('grid');
    if (sig !== state.gridSig) {                               // 菜單有變才重畫，避免點選時閃動
      state.gridSig = sig;
      grid.textContent = '';
      const total = Math.max(GRID_MIN, items.length);
      for (let i = 0; i < total; i++) {
        const m = items[i];
        if (!m) { grid.appendChild(h('div', 'cell empty', '—')); continue; }
        const b = h('button', 'cell' + (m.cold ? ' coldonly' : ''));
        b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.k = key(m.no);
        b.appendChild(h('span', 'n', m.no));
        b.appendChild(h('span', 'nm', m.name));
        if (m.price) b.appendChild(h('span', 'pr', money(m.price)));
        if (m.cold) b.appendChild(h('span', 'only', '僅冷'));
        grid.appendChild(b);
      }
    }
    grid.querySelectorAll('.cell[data-k]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.k === state.pick)));
    renderPick();
  }
  function renderPick() {
    const el = $('pick');
    const m = state.menu.get(state.pick);
    const hot = $('f-temp-hot');                                // 僅冷的飲料：自動選冷、熱不能選
    if (m && m.cold) { $('f-temp-cold').checked = true; hot.checked = false; hot.disabled = true; }
    else hot.disabled = false;
    hot.closest('label').classList.toggle('off', hot.disabled);
    const temp = (form.querySelector('input[name=temp]:checked') || {}).value;
    if (!m) { el.className = 'pick none'; el.textContent = state.menu.size ? '還沒選飲料' : (state.cfg ? '菜單載入中…' : '請先設定雲端連線'); return; }
    el.className = 'pick';
    el.textContent = '已選：' + m.no + ' ' + m.name + (m.cold ? '（僅冷）' : '') + (temp ? '・' + temp : '') + (m.price ? '・' + money(m.price) : '');
  }
  $('grid').addEventListener('click', e => {
    const b = e.target.closest('.cell[data-k]'); if (!b) return;
    state.pick = state.pick === b.dataset.k ? '' : b.dataset.k;
    $('form-err').textContent = '';
    renderGrid();
  });

  /* ---------- 菜單編輯（收單人） ---------- */
  function parseMenu(text) {
    const out = new Map();
    for (const line of String(text).split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9]{1,10})\s*[.,，、:：=\-]?\s*(.+?)(?:\s+(\d{1,5}))?(?:\s+(僅冷|只有冷))?\s*$/);
      if (m) out.set(key(m[1]), { no: m[1], name: m[2].slice(0, 30), price: m[3] ? Number(m[3]) : 0, cold: !!m[4] });
    }
    return out;
  }
  function renderMenu() {
    renderGrid();
    if (!state.menuDirty && document.activeElement !== $('menu-text')) {
      $('menu-text').value = menuItems().map(m => m.no + ' ' + m.name + (m.price ? ' ' + m.price : '') + (m.cold ? ' 僅冷' : '')).join('\n');
    }
  }
  $('menu-text').addEventListener('input', () => { state.menuDirty = true; });
  $('menu-save').addEventListener('click', async () => {
    if (!canEdit()) return;
    const next = parseMenu($('menu-text').value);
    if (!next.size && state.menu.size) { toast('菜單不能存成空白', true); return; }
    const btn = $('menu-save'); btn.disabled = true;
    try {
      await call('menu', { items: [...next.values()] });
      state.menuDirty = false;
      toast('✓ 菜單已儲存（' + next.size + ' 項）');
    } catch (e) { if (e.status !== 401) toast('儲存失敗，請再試一次', true); }
    finally { btn.disabled = false; }
  });

  /* ---------- 提示音 ---------- */
  $('audio-hint').addEventListener('click', () => unlock(true));
  TONES.forEach(t => { const o = document.createElement('option'); o.value = t.id; o.textContent = t.name; $('tone').appendChild(o); });
  $('tone').value = tone;
  $('tone').addEventListener('change', () => {
    tone = $('tone').value; ls.set('drink-tone', tone);
    if (au) { au.src = toneUrl(tone); try { au.load(); } catch {} }
    unlock(true);                                              // 換了就響一次讓你聽
  });
  $('btn-test').addEventListener('click', () => {
    unlock(true);
    if (unlocked) toast('🔔 試響中…沒聽到請調高媒體音量、關掉靜音（iPhone 側邊靜音鍵）');
  });
  $('btn-sound').addEventListener('click', () => {
    state.sound = !state.sound; ls.set('drink-sound', state.sound ? '1' : '0');
    $('btn-sound').setAttribute('aria-pressed', String(state.sound));
    if (state.sound) unlock(true); else wake();
    renderCollect();
  });
  $('btn-invite').addEventListener('click', async () => {
    if (!state.cfg) return;
    const link = inviteLink();
    try { await navigator.clipboard.writeText(link); toast('✓ 加入連結已複製，傳給同事就能用（請勿貼到公開群組）'); }
    catch { window.prompt && 0; showSetup(true); $('cfg-join').value = link; toast('請手動複製上面的連結'); }
  });

  /* ---------- 匯出 Excel（.xlsx，不需外部套件） ---------- */
  const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zipStore(files) {                                   // 只打包、不壓縮的 zip
    const enc = new TextEncoder(), out = [], cd = [];
    const u16 = n => [n & 255, (n >> 8) & 255], u32 = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
    let off = 0;
    for (const f of files) {
      const nm = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data), sz = data.length;
      const lh = Uint8Array.from([0x50, 0x4b, 3, 4, ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(sz), ...u32(sz), ...u16(nm.length), ...u16(0), ...nm]);
      cd.push(Uint8Array.from([0x50, 0x4b, 1, 2, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(sz), ...u32(sz), ...u16(nm.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off), ...nm]));
      out.push(lh, data); off += lh.length + sz;
    }
    const cdSize = cd.reduce((s, x) => s + x.length, 0);
    const end = Uint8Array.from([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(files.length), ...u16(files.length), ...u32(cdSize), ...u32(off), 0, 0]);
    return new Blob([...out, ...cd, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  const xesc = s => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function sheetXml(rows, widths) {
    const col = i => String.fromCharCode(65 + i);
    const body = rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) => {
      const ref = col(ci) + (ri + 1), st = ri === 0 || (r._bold) ? ' s="1"' : '';
      if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"' + st + '><v>' + v + '</v></c>';
      return '<c r="' + ref + '"' + st + ' t="inlineStr"><is><t xml:space="preserve">' + xesc(v ?? '') + '</t></is></c>';
    }).join('') + '</row>').join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' +
      widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('') + '</cols><sheetData>' + body + '</sheetData></worksheet>';
  }
  function buildXlsx(sheets) {                                 // sheets: [{name, rows, widths}]
    const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const files = [
      { name: '[Content_Types].xml', text: X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets.map((s, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') + '</Types>' },
      { name: '_rels/.rels', text: X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', text: X + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        sheets.map((s, i) => '<sheet name="' + xesc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', text: X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets.map((s, i) => '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') +
        '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', text: X + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' }
    ];
    sheets.forEach((s, i) => files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', text: sheetXml(s.rows, s.widths) }));
    return zipStore(files);
  }
  $('btn-xlsx').addEventListener('click', () => {
    const list = chronological(state.orders);
    if (!list.length) { toast('目前沒有訂單可以匯出', true); return; }
    const tallyRows = tallyOf(list).map(t => [t.temp, t.dno, t.drink, t.n, t.n ? Math.round(t.amt / t.n) : 0, t.amt]);
    const totalRow = ['合計', '', '', list.length, '', list.reduce((s, o) => s + priceOf(o), 0)]; totalRow._bold = true;
    const sum = [['冷熱', '飲料編號', '飲料', '杯數', '單價', '金額'], ...tallyRows, totalRow];
    const det = [['流水號', '編號', '冷熱', '飲料編號', '飲料', '價格', '下單時間', '狀態']];
    list.forEach(o => det.push([o.seq || '', /^\d+$/.test(o.no) ? Number(o.no) : o.no, o.temp, o.dno, o.drink, priceOf(o),
      new Date(o.createdAt).toLocaleString('zh-TW', { hour12: false }), isDone(o) ? '已收單' : '待收單']));
    const blob = buildXlsx([{ name: '品項統計', rows: sum, widths: [8, 10, 22, 8, 8, 10] }, { name: '訂單明細', rows: det, widths: [8, 8, 8, 10, 22, 8, 20, 10] }]);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const d = new Date();
    a.download = '飲料統計-' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '.xlsx';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('✓ 已匯出 Excel');
  });

  /* ---------- 訂單操作（先改畫面，再通知雲端） ---------- */
  function arm(id) {
    state.armed = id;
    clearTimeout(state.armTimer);
    state.armTimer = setTimeout(() => { state.armed = null; renderAll(); updateClearBtn(); }, 4000);
    renderAll(); updateClearBtn();
  }
  function disarm() { state.armed = null; clearTimeout(state.armTimer); }

  async function act(id, optimistic, run, okMsg, failMsg) {
    if (state.busy.has(id)) return;
    state.busy.add(id);
    optimistic();
    renderAll();
    try { await run(); if (okMsg) toast(okMsg); }
    catch (e) { state.over.delete(id); if (e.status !== 401) toast(failMsg, true); poll(true); }   // 失敗就跟雲端重新對齊
    finally { state.busy.delete(id); renderAll(); }
  }
  const setLocal = (id, fn) => { const o = state.orders.find(x => x.id === id); if (o) fn(o); };

  async function onListClick(e) {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const id = b.dataset.id, a = b.dataset.a;
    if (a === 'retry') { const p = state.pending.find(x => x.pid === id); if (p) { p.failed = false; renderMine(); sendOrder(p); } return; }
    if (a === 'drop') { state.pending = state.pending.filter(x => x.pid !== id); renderMine(); return; }
    if (a === 'recv') {
      disarm();
      await act(id, () => { state.over.set(id, { receivedAt: Date.now(), t: Date.now() }); setLocal(id, o => { o.receivedAt = Date.now(); }); }, () => call('receive', { id }), '', '操作失敗，請再試一次');
    } else if (a === 'undo') {
      await act(id, () => { state.over.set(id, { receivedAt: 0, t: Date.now() }); setLocal(id, o => { o.receivedAt = 0; }); }, () => call('unreceive', { id }), '', '撤銷失敗');
    } else if (a === 'del' || a === 'cancel') {
      if (state.armed !== id) { arm(id); return; }
      disarm();
      await act(id, () => { state.over.set(id, { gone: true, t: Date.now() }); state.orders = state.orders.filter(o => o.id !== id); }, () => call('cancel', { id, collect: a === 'del' }),
        a === 'del' ? '已刪除訂單' : '已取消訂單', '刪除失敗（已收單的訂單只有收單人能刪）');
    }
  }
  $('orders').addEventListener('click', onListClick);
  $('mine').addEventListener('click', onListClick);
  $('float').addEventListener('click', e => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    if (b.dataset.a === 'goto') { location.hash = 'collect'; return; }
    if (b.dataset.a === 'stopfloat') { ls.set('drink-collector', '0'); releaseAwake(); renderCollect(); schedule(); toast('已隱藏；再開一次「收單」分頁就會恢復'); return; }
    onListClick(e);
  });

  function updateClearBtn() { $('btn-clear').textContent = state.armed === 'CLEAR' ? '再按一次確定：封存並清空所有訂單' : '結束活動：封存並清空所有訂單'; }
  $('btn-clear').addEventListener('click', async () => {
    if (state.armed !== 'CLEAR') { arm('CLEAR'); return; }
    disarm(); updateClearBtn();
    try { await call('clear'); $('clear-box').open = false; toast('已封存並清空所有訂單'); } catch (e) { if (e.status !== 401) toast('清空失敗', true); }
  });

  $('sorts').addEventListener('click', e => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    state.sort = b.dataset.s;
    $('sorts').querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', String(c === b)));
    renderCollect();
  });

  /* ---------- 點餐表單 ---------- */
  const form = $('form');
  form.addEventListener('change', () => { $('form-err').textContent = ''; renderPick(); });

  function pendingCard(p) {                                    // 還在送出中（或送出失敗）的訂單
    const card = h('div', 'order pending' + (p.failed ? ' failed' : ''));
    card.appendChild(h('div', 'no', '…'));
    const info = h('div');
    info.appendChild(h('div', 'drink', p.m.name));
    const meta = h('div', 'meta');
    meta.appendChild(h('span', 'tag ' + (p.temp === '熱' ? 'hot' : 'cold'), p.temp));
    meta.appendChild(h('span', 'status-t', p.failed ? (p.err || '送出失敗') : '送出中…'));
    info.appendChild(meta); card.appendChild(info);
    if (p.failed) {
      const act = h('div', 'act');
      const r = h('button', 'btn', '重送'); r.dataset.a = 'retry'; r.dataset.id = p.pid; act.appendChild(r);
      const d = h('button', 'link danger', '放棄'); d.dataset.a = 'drop'; d.dataset.id = p.pid; act.appendChild(d);
      card.appendChild(act);
    }
    return card;
  }
  // 背景送出：失敗自動重試 3 次；帶 cid，雲端認得同一張單，重送也不會重複
  async function sendOrder(p) {
    let last;
    for (let k = 0; k < 3; k++) {
      try {
        const r = await call('order', { no: '', temp: p.temp, dno: p.m.no, cid: p.pid });
        const mine = (r.orders || []).find(o => o.seq === r.seq);
        if (mine) ls.set('drink-mine', JSON.stringify([...myIds(), mine.id].slice(-60)));
        state.pending = state.pending.filter(x => x !== p);
        $('f-no').value = r.seq || '';
        renderMine();
        toast('✓ 已收到：你的編號是 ' + (r.seq || '') + '・' + p.temp + '・' + p.m.name);
        return;
      } catch (ex) {
        last = ex;
        if (ex.status === 400 || ex.status === 403 || ex.status === 507) break;     // 重試也沒用
        await new Promise(r => setTimeout(r, 700 * (k + 1)));
      }
    }
    p.failed = true;
    p.err = last && last.status === 400 ? '飲料已不在菜單，請放棄後重選' : (last && last.status === 403 ? '團隊通行碼不正確' : '送出失敗：連不到雲端');
    renderMine();
    toast('送出失敗，請在下方「我的訂單」按重送', true);
  }

  form.addEventListener('submit', e => {
    e.preventDefault();
    const err = $('form-err');
    const temp = (form.querySelector('input[name=temp]:checked') || {}).value;
    const m = state.menu.get(state.pick);
    if (!state.cfg) { err.textContent = '請先設定雲端連線（右上角）'; return; }
    if (!temp) { err.textContent = '請選擇冷或熱'; return; }
    if (!m) { err.textContent = '請點選一杯飲料'; return; }
    err.textContent = '';
    // 先在畫面上顯示「送出中」並立刻清空表單，背景再送；不用等雲端回應就能點下一杯
    const p = { pid: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), temp, m, failed: false };
    state.pending.push(p);
    state.pick = '';
    form.querySelectorAll('input[name=temp]').forEach(r => { r.checked = false; });
    renderGrid(); renderMine();
    toast('✓ 已送出：' + temp + '・' + m.name + '（取號中…）');
    sendOrder(p);
  });

  /* ---------- 啟動 ---------- */
  const joined = parseJoin(location.hash);
  if (joined) {                                                // 開的是「加入連結」：存好設定，並把網址列清乾淨
    saveCfg(joined);
    history.replaceState(null, '', location.pathname + '#order');
  }
  fromHash();
  if (state.cfg) {
    try { const last = JSON.parse(ls.get('drink-last') || 'null'); if (last && Array.isArray(last.orders)) applyState(last, true); } catch {}
    setStatus(navigator.onLine ? 'sync' : 'offline');
    poll(true).then(schedule);
  } else {
    setStatus('setup'); showSetup(true);
  }
  renderMenu(); renderAll();

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  }
})();
