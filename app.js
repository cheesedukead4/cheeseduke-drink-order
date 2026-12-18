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
    armed: null, armTimer: 0, busy: new Set(),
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
  function makeChimeUrl() {
    const sr = 22050, len = Math.floor(sr * 2.0);
    const notes = [[988, 0], [1319, 0.25], [988, 0.95], [1319, 1.2]];         // 叮咚、叮咚
    const pcm = new Int16Array(len);
    for (const [f, d] of notes) {
      const start = Math.floor(d * sr), dur = Math.floor(0.75 * sr);
      for (let i = 0; i < dur && start + i < len; i++) {
        const t = i / sr, env = Math.min(1, i / (0.008 * sr)) * Math.exp(-4 * t);
        const v = (Math.sin(2 * Math.PI * f * t) + 0.45 * Math.sin(4 * Math.PI * f * t) + 0.2 * Math.sin(6 * Math.PI * f * t)) * env * 0.5;
        pcm[start + i] = Math.max(-32768, Math.min(32767, pcm[start + i] + v * 32767));
      }
    }
    const buf = new ArrayBuffer(44 + len * 2), dv = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + len * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, 'data'); dv.setUint32(40, len * 2, true);
    for (let i = 0; i < len; i++) dv.setInt16(44 + i * 2, pcm[i], true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  let au = null, unlocked = false;
  function audioOn() { return unlocked; }
  function unlock(thenPlay) {
    try {
      if (!au) { au = new Audio(makeChimeUrl()); au.preload = 'auto'; au.volume = 1; }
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
      if (!state.cfg || !inCollect() || document.hidden || wl || !('wakeLock' in navigator)) return;
      wl = await navigator.wakeLock.request('screen');
      wl.addEventListener('release', () => { wl = null; });
    } catch {}
  }
  function releaseAwake() { if (wl) { try { wl.release(); } catch {} wl = null; } }

  /* ---------- 分頁 ---------- */
  function setView(v) {
    const collect = v === 'collect';
    $('tab-order').setAttribute('aria-selected', String(!collect));
    $('tab-collect').setAttribute('aria-selected', String(collect));
    $('view-order').hidden = collect;
    $('view-collect').hidden = !collect;
    if (state.cfg) { renderCollect(); if (collect) keepAwake(); else releaseAwake(); poll(false); schedule(); }   // 進出收單頁：更新頻率跟著換
  }
  function fromHash() { if (!location.hash.startsWith('#join=')) setView(location.hash === '#collect' ? 'collect' : 'order'); }
  $('tab-order').addEventListener('click', () => { location.hash = 'order'; });
  $('tab-collect').addEventListener('click', () => { location.hash = 'collect'; });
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
      if (added && inCollect() && state.sound) chime();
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
      await call('state', { since: force ? 0 : state.v });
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
    const ms = inCollect() ? (document.hidden ? 8000 : 2000) : (document.hidden ? 20000 : 6000);
    pollTimer = setTimeout(async () => { await poll(false); schedule(); }, ms);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(false); schedule(); keepAwake(); } });
  addEventListener('online', () => poll(false));

  /* ---------- 畫面：訂單卡片 ---------- */
  function sortedOrders(list) {
    const a = list.slice();
    if (state.sort === 'no') a.sort((x, y) => collator.compare(x.no, y.no) || x.createdAt - y.createdAt);
    else a.sort((x, y) => x.createdAt - y.createdAt);
    return a;
  }

  // mode: 'mine' | 'collect'；mini = 待收單精簡版（只有編號、飲料名稱、冷熱）
  function orderCard(o, mode, mini) {
    const done = isDone(o);
    const card = h('div', 'order' + (done ? ' done' : '') + (mini ? ' mini' : '') + (state.fresh.has(o.id) ? ' fresh' : ''));
    card.dataset.id = o.id;
    if (state.fresh.has(o.id)) card.style.animationDelay = '-' + (Date.now() - state.fresh.get(o.id)) + 'ms';   // 重畫時不重新播放動畫
    card.appendChild(h('div', 'no', o.no));

    const info = h('div');
    const d = h('div', 'drink', o.drink);
    if (!mini && o.dno) d.appendChild(h('span', 'dno', '#' + o.dno));
    info.appendChild(d);
    const meta = h('div', 'meta');
    meta.appendChild(h('span', 'tag ' + (o.temp === '熱' ? 'hot' : 'cold'), o.temp));
    if (o.seq) meta.appendChild(h('span', 'seq', '#' + o.seq));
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
    document.title = (inCollect() && pendList.length ? '(' + pendList.length + ') ' : '') + '飲料點餐系統';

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

    // 品項統計：只在「全部」顯示
    const showTally = state.filter === 'all';
    $('tally-sec').hidden = !showTally;
    if (showTally) {
      const tally = new Map();
      for (const o of list) {
        const k = o.drink + '\u0000' + o.temp + '\u0000' + o.dno;
        const cur = tally.get(k) || { drink: o.drink, temp: o.temp, dno: o.dno, n: 0, amt: 0 };
        cur.n++; cur.amt += priceOf(o); tally.set(k, cur);
      }
      const tl = $('tally'); tl.textContent = '';
      if (!tally.size) tl.appendChild(h('div', 'empty', '目前沒有品項'));
      [...tally.values()].sort((a, b) => b.n - a.n || collator.compare(a.drink, b.drink)).forEach(t => {
        const el = h('div', 't');
        el.appendChild(h('span', 'tag ' + (t.temp === '熱' ? 'hot' : 'cold'), t.temp));
        el.appendChild(h('span', '', t.drink + (t.dno ? '（#' + t.dno + '）' : '')));
        el.appendChild(h('b', '', '× ' + t.n));
        if (t.amt) el.appendChild(h('span', 'amt', money(t.amt)));
        tl.appendChild(el);
      });
      const unpriced = list.filter(o => !priceOf(o)).length;
      const tot = $('total'); tot.textContent = '';
      if (list.length) {
        tot.appendChild(h('span', '', '合計'));
        tot.appendChild(h('b', '', list.length + ' 杯'));
        tot.appendChild(h('b', 'money', money(sum(list))));
        if (unpriced) tot.appendChild(h('small', '', '（另有 ' + unpriced + ' 杯未計價）'));
      }
      tot.hidden = !list.length;
    }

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

  function renderMine() {
    const q = key($('f-no').value);
    const box = $('mine'); box.textContent = '';
    if (!q) { $('mine-hint').textContent = '輸入上方編號即可查看'; return; }
    const mine = state.orders.filter(o => key(o.no) === q).sort((a, b) => b.createdAt - a.createdAt);
    $('mine-hint').textContent = mine.length ? '編號 ' + $('f-no').value.trim() + '・共 ' + mine.length + ' 筆' : '';
    if (!mine.length) { box.appendChild(h('div', 'empty', '這個編號還沒有訂單')); return; }
    mine.forEach(o => box.appendChild(orderCard(o, 'mine', false)));
  }
  function renderAll() { renderCollect(); renderMine(); }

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

  /* ---------- 匯出 CSV ---------- */
  function csvCell(v) {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;                    // 避免 Excel 把文字當公式執行
    return '"' + s.replace(/"/g, '""') + '"';
  }
  $('btn-csv').addEventListener('click', () => {
    const rows = [['流水號', '編號', '冷熱', '飲料編號', '飲料', '價格', '下單時間', '狀態']];
    sortedOrders(state.orders).forEach(o => rows.push([
      o.seq || '', o.no, o.temp, o.dno, o.drink, priceOf(o),
      new Date(o.createdAt).toLocaleString('zh-TW', { hour12: false }), isDone(o) ? '已收單' : '待收單'
    ]));
    const csv = '\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const d = new Date();
    a.download = '飲料訂單-' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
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
    catch (e) { if (e.status !== 401) toast(failMsg, true); poll(true); }   // 失敗就跟雲端重新對齊
    finally { state.busy.delete(id); renderAll(); }
  }
  const setLocal = (id, fn) => { const o = state.orders.find(x => x.id === id); if (o) fn(o); };

  async function onListClick(e) {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const id = b.dataset.id, a = b.dataset.a;
    if (a === 'recv') {
      disarm();
      await act(id, () => setLocal(id, o => { o.receivedAt = Date.now(); }), () => call('receive', { id }), '', '操作失敗，請再試一次');
    } else if (a === 'undo') {
      await act(id, () => setLocal(id, o => { o.receivedAt = 0; }), () => call('unreceive', { id }), '', '撤銷失敗');
    } else if (a === 'del' || a === 'cancel') {
      if (state.armed !== id) { arm(id); return; }
      disarm();
      await act(id, () => { state.orders = state.orders.filter(o => o.id !== id); }, () => call('cancel', { id, collect: a === 'del' }),
        a === 'del' ? '已刪除訂單' : '已取消訂單', '刪除失敗（已收單的訂單只有收單人能刪）');
    }
  }
  $('orders').addEventListener('click', onListClick);
  $('mine').addEventListener('click', onListClick);

  function updateClearBtn() { $('btn-clear').textContent = state.armed === 'CLEAR' ? '再按一次確定：封存並清空所有訂單' : '結束活動：封存並清空所有訂單'; }
  $('btn-clear').addEventListener('click', async () => {
    if (state.armed !== 'CLEAR') { arm('CLEAR'); return; }
    disarm(); updateClearBtn();
    try { await call('clear'); toast('已封存並清空所有訂單'); } catch (e) { if (e.status !== 401) toast('清空失敗', true); }
  });

  $('sorts').addEventListener('click', e => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    state.sort = b.dataset.s;
    $('sorts').querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', String(c === b)));
    renderCollect();
  });

  /* ---------- 點餐表單 ---------- */
  const form = $('form');
  { const v = ls.get('drink-no'); if (v) $('f-no').value = v; }
  $('f-no').addEventListener('input', renderMine);
  $('f-no').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
  form.addEventListener('change', () => { $('form-err').textContent = ''; renderPick(); });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const err = $('form-err');
    const no = $('f-no').value.trim();
    const temp = (form.querySelector('input[name=temp]:checked') || {}).value;
    const m = state.menu.get(state.pick);
    if (!state.cfg) { err.textContent = '請先設定雲端連線（右上角）'; return; }
    if (!no) { err.textContent = '請填寫你的編號'; return; }
    if (!temp) { err.textContent = '請選擇冷或熱'; return; }
    if (!m) { err.textContent = '請點選一杯飲料'; return; }
    err.textContent = '';
    const btn = $('submit');
    btn.disabled = true; btn.textContent = '送出中…';
    try {
      const r = await call('order', { no, temp, dno: m.no });
      ls.set('drink-no', no);
      toast('✓ 已送出' + (r.seq ? '（第 ' + r.seq + ' 號）' : '') + '：' + no + '・' + temp + '・' + m.name);
      state.pick = '';
      form.querySelectorAll('input[name=temp]').forEach(r => { r.checked = false; });
      renderGrid(); renderMine();
    } catch (ex) {
      err.textContent = ex.status === 400 ? '這個飲料已經不在菜單裡了，請重新選一杯' : (ex.status === 403 ? '團隊通行碼不正確' : '送出失敗：連不到雲端，請確認網路後再試一次');
      toast('送出失敗', true);
    } finally {
      btn.disabled = false; btn.textContent = '送出訂單';
    }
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
