// ==UserScript==
// @name         Mudae 小助手
// @namespace    mudae-helper
// @version      17.3
// @description  網頁版 Discord 的 Mudae 介面：抽卡、背包、祈願、排行榜、好友、交易／贈送、能力提升、kakera 塔、教學任務、倒數計時
// @match        https://discord.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      mudae.net
// @connect      api.bgm.tv
// @connect      lain.bgm.tv
// @require      https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/dist/umd/cn2t.js
// @require      https://raw.githubusercontent.com/danielwang9299/mudae-helper/main/bgm_index.js
// @updateURL    https://raw.githubusercontent.com/danielwang9299/mudae-helper/main/mudae-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/danielwang9299/mudae-helper/main/mudae-helper.user.js
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // =====================================================================
  //  基本資料
  // =====================================================================
  const BADGES = [
    { key: 'Bronze',   zh: '銅',     cmd: '$bronze',   effect: '願望清單 +1 格（IV：claim 自己的願望角色 +500 ka）' },
    { key: 'Silver',   zh: '銀',     cmd: '$silver',   effect: '願望角色出現率 +25%（IV：別人 claim 你的願望 +200 ka）' },
    { key: 'Gold',     zh: '金',     cmd: '$gold',     effect: '點 kakera 消耗 power -10%（IV：領每日 kakera 時回滿 power）' },
    { key: 'Sapphire', zh: '藍寶石', cmd: '$sapphire', effect: '每級永久 +1 roll' },
    { key: 'Ruby',     zh: '紅寶石', cmd: '$ruby',     effect: 'I 願望+2格／II 願望率+50%／III power -20%／IV +2 roll、徽章 75 折' },
    { key: 'Emerald',  zh: '祖母綠', cmd: '$emerald',  effect: 'I 解鎖「重置結婚」／II～IV 重置結婚冷卻 -10 小時' },
    { key: 'Diamond',  zh: '鑽石',   cmd: '$diamond',  effect: '每級每天多 1 次開寶箱（IV 再多 1 次）' },
  ];
  const ROMAN = { '0': 0, I: 1, II: 2, III: 3, IV: 4 };
  const ROMAN_S = ['0', 'I', 'II', 'III', 'IV'];

  // =====================================================================
  //  儲存
  // =====================================================================
  const mem = {};
  const load = (k, d) => {
    try { const v = GM_getValue(k); return v === undefined ? d : v; }
    catch { return k in mem ? mem[k] : d; }
  };
  const store = (k, v) => {
    try { GM_setValue(k, v); } catch { mem[k] = v; }
  };

  const settings = Object.assign({
    rollCount: 10,
    rollDelayMin: 1000,
    rollDelayMax: 1500,
    highValue: 100,
    accountOverride: '',
    lobby: '',          // Mudae 大廳：固定的頻道網址（/channels/伺服器ID/頻道ID）
    rollType: '$wa',    // 首頁抽卡選的種類
    friends: [],        // 交易好友名單：[{ name, id }]
    uiZoom: 100,
  }, load('settings', {}));
  if (Number(settings.highValue) === 200) settings.highValue = 100;
  // 舊的連抽間隔預設（1500~2300）沒改過的，換成新的 1000~1500
  if (settings.rollDelayMin === 1500 && settings.rollDelayMax === 2300) { settings.rollDelayMin = 1000; settings.rollDelayMax = 1500; }
  const db = Object.assign({ accounts: {}, rolls: [] }, load('db', {}));
  // 舊資料修正：背包名字少了右括號的（「Lily (V」→「Lily (V)」）
  for (const a of Object.values(db.accounts)) for (const pg of Object.values(a.harem?.pages || {})) for (const c of pg || []) {
    const o = (c.name.match(/\(/g) || []).length, cl = (c.name.match(/\)/g) || []).length;
    if (o > cl) c.name += ')'.repeat(o - cl);
  }

  // ---- 存檔 ----
  // ① 資料一直變的時候也保證 1.5 秒內寫一次（以前會被一直往後延，按 F5 就沒存到）
  // ② 關頁／重新整理前補存
  // ③ 開好幾個 Discord 分頁時：寫入前先看別的分頁有沒有寫過，有就先合併（比較新的留下），不會互相蓋掉
  const TAB_ID = Math.random().toString(36).slice(2, 10);
  let lastRev = load('dbrev', null)?.n ?? null;
  let saveTimer = null;
  let saveFirst = 0;
  const isPlain = (x) => x && typeof x === 'object' && !Array.isArray(x);
  function mergeById(local, remote, cap, sortAt) {
    const have = new Set(local.map((x) => x?.id));
    const out = local.concat(remote.filter((x) => x?.id != null && !have.has(x.id)));
    if (sortAt) out.sort((a, b) => (b.at || 0) - (a.at || 0));
    return cap ? out.slice(0, cap) : out;
  }
  // 把別的分頁存的資料併進來：有時間戳（at）的整塊比新舊，名單類用 id 合併，其他保留自己的
  function mergeNewer(local, remote) {
    for (const k of Object.keys(remote)) {
      const r = remote[k];
      const l = local[k];
      if (l === undefined) { local[k] = r; continue; }
      if (Array.isArray(l) && Array.isArray(r)) {
        if (k === 'rolls') local[k] = mergeById(l, r, 100, true);
        else if (k === 'notifs') local[k] = mergeById(l, r, 50, false);
        continue;
      }
      if (isPlain(l) && isPlain(r)) {
        if (typeof l.at === 'number' || typeof r.at === 'number') { if ((r.at || 0) > (l.at || 0)) local[k] = r; continue; }
        mergeNewer(l, r);
        continue;
      }
      // 數值旁邊有「xxxAt」時間的（例如 kakera／kakeraAt）：比時間
      if (!k.endsWith('At') && typeof remote[`${k}At`] === 'number' && remote[`${k}At`] > (local[`${k}At`] || 0)) {
        local[k] = r;
        local[`${k}At`] = remote[`${k}At`];
      }
    }
  }
  function writeDb() {
    clearTimeout(saveTimer);
    saveTimer = null;
    saveFirst = 0;
    const rev = load('dbrev', null);
    if (rev && rev.n !== lastRev && rev.tab !== TAB_ID) {
      const remote = load('db', null);
      if (isPlain(remote)) mergeNewer(db, remote);
    }
    const n = `${Date.now()}-${TAB_ID}`;
    store('db', db);
    store('dbrev', { tab: TAB_ID, n });
    lastRev = n;
    try { dbChannel?.postMessage({ type: 'db', n }); } catch { /* 別的分頁收不到也沒關係 */ }
  }
  const save = () => {
    const now = Date.now();
    if (!saveFirst) saveFirst = now;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(writeDb, Math.max(0, Math.min(300, saveFirst + 1500 - now)));
  };
  // 別的分頁存檔了：把它的新資料併進來（Tampermonkey 同步資料要一點時間，對不上就稍等再看）
  const dbChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('mudae-helper-db') : null;
  let syncRedraw = null;
  if (dbChannel) dbChannel.onmessage = (e) => {
    if (e.data?.type !== 'db' || e.data.n === lastRev) return;
    let tries = 0;
    const pull = () => {
      const rev = load('dbrev', null);
      if (rev?.n !== e.data.n) { if (++tries < 15) setTimeout(pull, 200); return; }
      const remote = load('db', null);
      if (isPlain(remote)) mergeNewer(db, remote);
      lastRev = rev.n;
      clearTimeout(syncRedraw);
      syncRedraw = setTimeout(() => { try { if (panel && panel.style.display !== 'none') render(); } catch { /* 面板還沒建好 */ } }, 400);
    };
    pull();
  };
  window.addEventListener('pagehide', () => { if (saveTimer) writeDb(); });
  const saveSettings = () => store('settings', settings);

  // =====================================================================
  //  小工具
  // =====================================================================
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  const toNum = (s) => Number(String(s).replace(/[^\d]/g, '')) || 0;
  const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString());
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const timeAgo = (t) => {
    if (!t) return '從未';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return '剛剛';
    if (m < 60) return `${m} 分鐘前`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h} 小時前`;
    return `${Math.round(h / 24)} 天前`;
  };

  // =====================================================================
  //  角色資料（圖片、中文名、作品）：mudae.net + Bangumi
  // =====================================================================
  const charInfo = load('charinfo', {});
  // 名字有「(作品縮寫)」又查不到的，清掉讓它用新方法重查一次
  for (const [k, v] of Object.entries(charInfo)) if (!v?.found && /\([^()]{1,12}\)\s*$/.test(k)) delete charInfo[k];
  let infoTimer = null;
  const saveInfo = () => { clearTimeout(infoTimer); infoTimer = setTimeout(() => { infoTimer = null; store('charinfo', charInfo); }, 2000); };
  window.addEventListener('pagehide', () => { if (infoTimer) { clearTimeout(infoTimer); store('charinfo', charInfo); } });
  (() => {
    let stripped = false;
    for (const v of Object.values(charInfo)) if (v && v.imgData) { delete v.imgData; stripped = true; }
    if (stripped) store('charinfo', charInfo);
  })();
  // 自己設定過封面的角色：用那張圖（背包、抽卡、清單都一樣）
  const infoOf = (name) => {
    const k = String(name).toLowerCase();
    const i = charInfo[k];
    const c = db.covers?.[k];
    return c ? { ...(i || {}), img: c, imgFull: c, found: true } : i;
  };
  // Discord 會把外部圖片包一層代理網址（而且會過期）；拆回原本的網址比較穩
  function realImg(src) {
    const m = /\/external\/[^/]+\/(https?)\/(.+?)(?:\?.*)?$/.exec(src || '');
    return m ? `${m[1]}://${decodeURIComponent(m[2])}` : (src || '');
  }
  function setCover(name, src) {
    if (!name || !src) return;
    db.covers = db.covers || {};
    // mudae.net 的圖拆回原網址（不會過期）；其他網站的圖就用 Discord 的代理網址，直接顯示
    const r = realImg(src);
    db.covers[String(name).toLowerCase()] = /^https:\/\/(www\.)?mudae\.net\//.test(r) ? r : src;
    save();
  }

  let toTW = (s) => s;
  try {
    if (typeof OpenCC !== 'undefined') toTW = OpenCC.Converter({ from: 'cn', to: 'tw' });
  } catch { /* 轉換器載入失敗就顯示簡體 */ }

  function gm(opts) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        timeout: 20000,
        ...opts,
        onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(r) : reject({ status: r.status, r })),
        onerror: () => reject({ status: 0 }),
        ontimeout: () => reject({ status: 0 }),
      });
    });
  }
  const gmJson = async (opts) => JSON.parse((await gm(opts)).responseText);

  // Mudae 官方網站 mudae.net 的搜尋 API：名稱、作品、圖片都跟 Mudae 一致
  async function mudaeNetRaw(keyword) {
    const j = await gmJson({
      method: 'GET',
      url: `https://mudae.net/api/search?type=character&name=${encodeURIComponent(keyword)}&mainSearch=true`,
      headers: { Accept: 'application/json' },
    });
    return j?.results || [];
  }
  // 作品名的縮寫：「VOCALOID」→ V、「Fire Emblem」→ FE
  const initials = (x) => String(x || '').split(/[\s:：\-–_/]+/).filter(Boolean).map((w) => w[0]).join('').toUpperCase();
  async function mudaeNet(keyword, exactName, rank) {
    const lc = String(exactName || keyword).toLowerCase();
    const pick = (res, tag) => {
      if (!res.length) return null;
      let cand = res.filter((x) => (x.name || '').toLowerCase() === lc);
      if (!cand.length && tag) {
        // 同名角色用括號裡的作品縮寫分辨：「Lily (V)」= VOCALOID 的 Lily
        const t = tag.toUpperCase().replace(/[^A-Z0-9]/g, '');
        const bySeries = res.filter((x) => { const i = initials(x.series); return i === t || i.startsWith(t); });
        if (bySeries.length) cand = bySeries;
      }
      if (!cand.length) cand = res;
      if (rank && cand.length > 1) {
        cand = [...cand].sort((a, b) => Math.abs((a.rank || 1e9) - rank) - Math.abs((b.rank || 1e9) - rank));
      }
      return cand[0];
    };
    const res = await mudaeNetRaw(keyword);
    const exact = res.find((x) => (x.name || '').toLowerCase() === lc);
    if (exact && !rank) return exact;
    // Mudae 在同名角色後面會加「(作品縮寫)」，mudae.net 上的名字沒有這段：拿掉再查一次
    const m = /^(.+?)\s*\(([^()]{1,12})\)\s*$/.exec(String(keyword));
    if (!exact && m) {
      const base = await mudaeNetRaw(m[1]).catch(() => []);
      const hit = pick(base.filter((x) => (x.name || '').toLowerCase() === m[1].toLowerCase()).length
        ? base.filter((x) => (x.name || '').toLowerCase() === m[1].toLowerCase()) : base, m[2]);
      if (hit) return hit;
    }
    return pick(res, m ? m[2] : '');
  }

  const BGM_HEADERS = { 'User-Agent': 'mudae-helper (tampermonkey)', 'Content-Type': 'application/json' };

  const bgmEnglish = (h) => {
    const al = (h.infobox || []).find((x) => x.key === '别名');
    return Array.isArray(al?.value) ? al.value.filter((v) => v.k === '英文名').map((v) => String(v.v)) : [];
  };


  // 先確定作品（Bangumi 條目），再從那部作品的角色表找角色，避免抓到客串或同名角色
  const norm = (x) => String(x || '').toLowerCase().replace(/[\s・·･=＝\-_.,，。:：;!！?？'"’「」『』【】\[\]()（）~〜]/g, '');
  const zhOfInfobox = (box) => {
    const item = (box || []).find((x) => x.key === '简体中文名');
    if (!item) return '';
    return typeof item.value === 'string' ? item.value : (item.value?.[0]?.v || '');
  };

  const seriesBgm = load('seriesbgm2', {});
  let sbTimer = null;
  const saveSeriesBgm = () => { clearTimeout(sbTimer); sbTimer = setTimeout(() => store('seriesbgm2', seriesBgm), 500); };
  const seriesBgmPending = new Map();
  const seriesZhOf = (series) => (series ? (localSeriesZh(series) || seriesBgm[series.toLowerCase()]?.zh || '') : '');

  async function seriesInfo(series) {
    if (!series) return null;
    const k = series.toLowerCase();
    if (seriesBgm[k]) return seriesBgm[k];
    if (seriesBgmPending.has(k)) return seriesBgmPending.get(k);
    const job = (async () => {
      const out = { name: series, jp: '', subjectId: null, zh: '', chars: [] };
      try {
        // 1. mudae.net 的作品別名裡通常有日文原名
        const j = await gmJson({ method: 'GET', url: `https://mudae.net/api/search?type=series&name=${encodeURIComponent(series)}&mainSearch=true` });
        const hit = (j?.results || []).find((x) => (x.name || '').toLowerCase() === k);
        const aliases = String(hit?.aliases || '').split('|').map((x) => x.trim()).filter(Boolean);
        out.jp = aliases.find((a) => /[\u3040-\u30ff]/.test(a)) || aliases.find((a) => /[\u4e00-\u9fff]/.test(a)) || '';
        // 2. 用日文名和原名各找一次 Bangumi 條目，挑「名稱完全對上、最多人收藏」的那個
        const pop = (x) => (x.rating?.total || 0) + Object.values(x.collection || {}).reduce((a, b) => a + (b || 0), 0);
        const typeRank = (x) => ({ 2: 0, 1: 1, 4: 2, 6: 3 }[x.type] ?? 4);   // 動畫 > 書 > 遊戲 > 三次元
        const kws = [...new Set([out.jp, series, ...aliases.filter((a) => /^[\x20-\x7e]+$/.test(a) && a.length > 3)].filter(Boolean))].slice(0, 3);
        const exact = [];
        let jpList = [];
        for (const kw of kws) {
          const sr = await gmJson({
            method: 'POST', url: 'https://api.bgm.tv/v0/search/subjects?limit=10',
            headers: BGM_HEADERS, data: JSON.stringify({ keyword: kw }),
          });
          const list = sr?.data || [];
          if (kw === out.jp) jpList = list;
          const nk = norm(kw);
          exact.push(...list.filter((x) => norm(x.name) === nk || norm(x.name_cn) === nk));
        }
        const pick = (arr) => [...arr].sort((a, b) => typeRank(a) - typeRank(b) || pop(b) - pop(a))[0];
        let best = exact.length ? pick(exact) : null;
        if (!best && jpList.length) {
          const nk = norm(out.jp);
          const near = jpList.filter((x) => norm(x.name).startsWith(nk));
          best = [...(near.length ? near : jpList)].sort((a, b) => pop(b) - pop(a))[0];
        }
        if (best) { out.subjectId = best.id; out.zh = toTW(best.name_cn || best.name); }
        // 3. 這部作品的角色表
        if (out.subjectId) {
          const cl = await gmJson({ method: 'GET', url: `https://api.bgm.tv/v0/subjects/${out.subjectId}/characters`, headers: BGM_HEADERS });
          out.chars = (cl || []).map((c) => ({ id: c.id, name: c.name, names: String(c.name || '').split(/\s*[\/／]\s*/) }));
        }
      } catch (e) { console.warn('[Mudae 小助手] 作品查詢失敗', series, e); }
      seriesBgm[k] = out;
      saveSeriesBgm();
      return out;
    })();
    seriesBgmPending.set(k, job);
    try { return await job; } finally { seriesBgmPending.delete(k); }
  }

  async function bgmChar(jpNames, englishName, sInfo) {
    let id = null;
    if (sInfo?.chars?.length) {
      const set = new Set(jpNames.map(norm).filter(Boolean));
      const c = sInfo.chars.find((x) => (x.names || [x.name]).some((n) => set.has(norm(n))) || set.has(norm(x.name)));
      if (c) id = c.id;
    }
    // 找不到作品時才全站搜尋，而且名字要完全對上
    if (!id && jpNames[0]) {
      const s = await gmJson({
        method: 'POST', url: 'https://api.bgm.tv/v0/search/characters?limit=5',
        headers: BGM_HEADERS, data: JSON.stringify({ keyword: jpNames[0] }),
      });
      const en = norm(englishName);
      const hits = (s?.data || []).filter((h) => h.name.split(/\s*[\/／]\s*/).some((p) => jpNames.some((n) => norm(p) === norm(n)))
        || (en && bgmEnglish(h).some((e) => norm(e) === en)));
      const hit = hits.length === 1 ? hits[0] : null;   // 同名角色不只一個就不猜
      if (hit) return { id: hit.id, zh: zhOfInfobox(hit.infobox), img: hit.images?.grid || '' };
    }
    if (!id) return null;
    const d = await gmJson({ method: 'GET', url: `https://api.bgm.tv/v0/characters/${id}`, headers: BGM_HEADERS });
    return { id, zh: zhOfInfobox(d.infobox), img: d.images?.grid || d.images?.small || '' };
  }

  // ---- 本機 Bangumi 索引（Documents\MudaeHelper\bgm_index.js）----
  // eslint-disable-next-line no-undef
  const BGM = (typeof MH_BGM !== 'undefined' && MH_BGM) || window.MH_BGM || null;
  const firstName = (z) => String(z || '').split(/\s*[／\/]\s*/)[0];

  function localSeriesIds(...names) {
    const set = new Set();
    for (const n of names) for (const id of (BGM?.sn?.[norm(n)] || [])) set.add(String(id));
    return set;
  }
  function bestSubject(ids) {
    let best = null;
    for (const id of ids) {
      const s = BGM.s[id];
      if (s && (!best || s[2] > best[2])) best = s;
    }
    return best;
  }
  function localSeriesZh(series, seriesJp) {
    if (!BGM || !series) return '';
    const b = bestSubject(localSeriesIds(series, seriesJp));
    return b ? toTW(b[0]) : '';
  }
  function localLookup(names, series) {
    if (!BGM) return null;
    const cand = new Set();
    for (const n of names) for (const id of (BGM.cn[norm(n)] || [])) cand.add(String(id));
    if (!cand.size) return null;
    const sids = localSeriesIds(series);
    let best = null;
    let bestScore = -1;
    for (const id of cand) {
      const c = BGM.c[id];
      if (!c) continue;
      const subs = (BGM.cs[id] || []).map((x) => String(x[0]));
      const inSeries = subs.some((x) => sids.has(x));
      const score = (inSeries ? 1e9 : 0) + (c[1] || 0);
      if (score > bestScore) { bestScore = score; best = { id, c, subs, inSeries }; }
    }
    if (!best) return null;
    // 作品：優先用跟 Mudae 作品名對得上的那部，再來是這個角色最熱門的主角／配角作品
    const match = best.subs.filter((x) => sids.has(x));
    const subj = bestSubject(match.length ? match : (sids.size ? [...sids] : best.subs));
    return { id: best.id, zh: toTW(firstName(best.c[0])), seriesZh: subj ? toTW(subj[0]) : '' };
  }


  async function lookupChar(name, keyword = name, rank = null, pre = null) {
    const r = { q: keyword, at: Date.now(), src: 'v2' };
    let m = pre;
    if (!m) try { m = await mudaeNet(keyword, keyword === name ? name : '', rank); }
    catch (e) {
      if (e.status === 429) { toast('查太快了，等 1 分鐘再繼續'); await sleep(61000); m = await mudaeNet(keyword, name, rank).catch(() => null); }
    }
    if (m) {
      r.mudaeName = m.name;
      r.series = m.series || '';
      r.idChar = m.idChar;
      if (m.rank) r.rank = m.rank;
      r.img = m.image ? m.image.replace('/uploads/', '/uploads/thumbnails/') : '';
      r.imgFull = m.image || '';
      const aliases = String(m.aliases || '').split('|').map((x) => x.trim());
      r.jpNames = aliases.filter((x) => /[\u3040-\u30ff\u4e00-\u9fff]/.test(x));
      r.native = r.jpNames.find((x) => /[\u3040-\u30ff]/.test(x)) || r.jpNames[0] || '';
    }
    if (BGM) {
      const loc = localLookup([...(r.jpNames || []), r.mudaeName || name], r.series);
      if (loc) { r.bgmId = loc.id; r.zh = loc.zh; r.seriesZh = loc.seriesZh; }
      else r.seriesZh = localSeriesZh(r.series);
      r.found = !!(m || r.zh);
      charInfo[String(name).toLowerCase()] = r;
      saveInfo();
      return r;
    }
    try {
      const sInfo = await seriesInfo(r.series);
      if (sInfo?.zh) r.seriesZh = sInfo.zh;
      const bg = await bgmChar(r.jpNames || [], r.mudaeName || name, sInfo);
      if (bg) {
        r.bgmId = bg.id;
        if (bg.zh) r.zh = toTW(bg.zh.split(/\s*[／\/]\s*/)[0]);   // 「亞絲娜／結城明日奈」只取第一個
        if (!r.img && bg.img) r.img = bg.img;
        // 作品沒找到時：用角色自己的作品清單，跳過客串
        if (!r.seriesZh) {
          try {
            const subs = await gmJson({ method: 'GET', url: `https://api.bgm.tv/v0/characters/${bg.id}/subjects`, headers: BGM_HEADERS });
            const typeRank = (x) => ({ 2: 0, 1: 1, 4: 2 }[x.type] ?? 3);
            const main = (subs || []).filter((x) => x.staff !== '客串' && (x.name_cn || x.name));
            const sub = main.find((x) => x.staff === '主角' && x.type === 2) || [...main].sort((a, b) => typeRank(a) - typeRank(b))[0];
            if (sub) {
              r.seriesZh = toTW(sub.name_cn || sub.name);
              const k = String(r.series || '').toLowerCase();
              if (k && seriesBgm[k] && !seriesBgm[k].zh) { seriesBgm[k].zh = r.seriesZh; saveSeriesBgm(); }
            }
          } catch { /* 沒有作品資料 */ }
        }
      }
    } catch (e) { console.warn('[Mudae 小助手] Bangumi 查詢失敗', name, e); }
    r.found = !!(m || r.zh);
    charInfo[String(name).toLowerCase()] = r;
    saveInfo();
    return r;
  }

  const enrich = { running: false, stop: false, done: 0, total: 0, phase: 0, p1: 0, sDone: 0, sTotal: 0, errors: 0, waiting: false };

  function enrichText() {
    if (!enrich.running) return '';
    if (BGM) return `背景補圖片與資料中… ${enrich.p1}/${enrich.total}${enrich.waiting ? '（被限速，稍等）' : ''}`;
    const e = enrich;
    const step = (n, label, done, total) =>
      `${e.phase === n ? '▶' : e.phase > n ? '✓' : '○'} ${label} ${done}/${total}`;
    return [
      step(1, '① Mudae 資料', e.p1, e.total),
      step(2, '② 作品', e.sDone, e.sTotal || '?'),
      step(3, '③ 中文名', e.done, e.total),
    ].join('　') + (e.errors ? `　· 失敗 ${e.errors}` : '') + (e.waiting ? '　· 被限速，等待中…' : '');
  }
  function showEnrich() {
    const el = document.getElementById('mh-enrich');
    if (el) el.textContent = enrichText();
  }

  let fgBusy = 0;   // 使用者自己點的查詢進行中
  async function fg(job) {
    fgBusy++;
    try { return await job(); } finally { fgBusy--; }
  }

  // 現在畫面上（含上下各一點）看得到的卡片名字；0.4 秒內重用
  // 由上到下排好：畫面裡的在前，畫面上下各 300px 的在後
  let visCache = { at: 0, list: [] };
  function visibleNames() {
    if (Date.now() - visCache.at < 400) return visCache.list;
    const inView = [];
    const near = [];
    const body = panel?.querySelector('.mh-body');
    if (body) {
      const h = window.innerHeight;
      body.querySelectorAll('[data-cname]').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.bottom > 0 && r.top < h) inView.push([r.top, r.left, el.dataset.cname]);
        else if (r.bottom > -300 && r.top < h + 300) near.push([r.top, r.left, el.dataset.cname]);
      });
    }
    const byPos = (a, b) => a[0] - b[0] || a[1] - b[1];
    const list = [...inView.sort(byPos), ...near.sort(byPos)].map((x) => x[2]);
    visCache = { at: Date.now(), list };
    return list;
  }
  async function pool(items, n, fn) {
    const left = items.slice();
    const next = () => {
      // 有名字的工作：畫面上看得到的先做
      for (const nm of visibleNames()) {
        const j = left.findIndex((x) => x?.name && x.name.toLowerCase() === nm);
        if (j >= 0) return left.splice(j, 1)[0];
      }
      return left.shift();
    };
    const worker = async () => {
      while (!enrich.stop && left.length) {
        while (fgBusy > 0) await sleep(150);   // 讓使用者的查詢先走
        const it = next();
        try { await fn(it); } catch (err) { enrich.errors++; console.warn('[Mudae 小助手]', err); }
      }
    };
    await Promise.all(Array.from({ length: n }, worker));
  }

  async function enrichAll(chars) {
    if (enrich.running) return;
    const seen = new Set();
    const todo = chars.filter((c) => {
      const k = c.name.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return infoOf(c.name)?.src !== 'v2';
    });
    if (!todo.length) return;
    Object.assign(enrich, { running: true, stop: false, done: 0, total: todo.length, phase: 1, p1: 0, sDone: 0, sTotal: 0, errors: 0, waiting: false });
    showEnrich();
    try {
      // ⓪ 有本機索引：先用英文名直接對一次，中文馬上出現（之後拿到日文名會再校正）
      if (BGM) {
        for (const c of todo) {
          const k = c.name.toLowerCase();
          if (charInfo[k]) continue;
          const loc = localLookup([c.name], '');
          if (loc) charInfo[k] = { src: 'p0', zh: loc.zh, seriesZh: loc.seriesZh, found: true };
        }
        refreshList();
      }
      // ① 先把每個角色的 mudae.net 資料查完（圖片、作品名先顯示）
      const mres = new Map();
      await pool(todo, 4, async (c) => {
        let m = c.pre || null;
        if (!m) {
          try { m = await mudaeNet(c.name, c.name, c.rank); }
          catch (e) {
            if (e.status !== 429) throw e;
            enrich.waiting = true; showEnrich();
            await sleep(30000);
            enrich.waiting = false;
            m = await mudaeNet(c.name, c.name, c.rank);
          }
        }
        mres.set(c.name, m);
        if (m) {
          const k = c.name.toLowerCase();
          const old = charInfo[k];
          if (!old || old.src !== 'v2') {
            charInfo[k] = Object.assign({}, old, {
              src: 'p1', mudaeName: m.name, series: m.series || '', idChar: m.idChar,
              img: m.image ? m.image.replace('/uploads/', '/uploads/thumbnails/') : '', imgFull: m.image || '', found: true,
            });
          }
        }
        enrich.p1++;
        showEnrich();
        refreshSoon();
      });
      saveInfo();
      if (enrich.stop) return;

      if (BGM) {
        enrich.phase = 3;
        enrich.sTotal = 0;
        for (const c of todo) {
          await lookupChar(c.name, c.name, c.rank, mres.get(c.name) || null);
          enrich.done++;
        }
        showEnrich();
        return;
      }
      // ② 不重複的作品，每部只查一次（沒有本機索引時才用）
      enrich.phase = 2;
      const seriesList = [...new Set([...mres.values()].filter(Boolean).map((m) => m.series).filter(Boolean))];
      enrich.sTotal = seriesList.length;
      showEnrich();
      await pool(seriesList, 10, async (sname) => {
        await seriesInfo(sname);
        enrich.sDone++;
        showEnrich();
      });
      if (enrich.stop) return;

      // ③ 每個角色：從作品角色表找到後，查一次中文名
      enrich.phase = 3;
      showEnrich();
      await pool(todo, 10, async (c) => {
        await lookupChar(c.name, c.name, c.rank, mres.get(c.name) || null);
        enrich.done++;
        showEnrich();
        refreshSoon();
      });
    } finally {
      enrich.running = false;
      saveInfo();
      showEnrich();
      refreshList();
      autoEnrich();   // 期間新增的（例如作品清單後面幾頁）接著補
    }
  }

  function acct(name) {
    if (!db.accounts[name]) db.accounts[name] = { name, kakera: null, badges: null, kakeraAt: 0, harem: null };
    return db.accounts[name];
  }

  function haremChars(a) {
    if (!a?.harem?.pages) return [];
    return Object.keys(a.harem.pages).sort((x, y) => x - y).flatMap((k) => a.harem.pages[k]);
  }
  // 送出／收到卡片後直接更新背包，不用重新讀取
  function bagRemove(accName, names) {
    const a = db.accounts[accName];
    if (!a?.harem?.pages || !names.length) return [];
    const del = new Set(names.map((x) => x.toLowerCase()));
    const removed = [];
    for (const k of Object.keys(a.harem.pages)) {
      a.harem.pages[k] = a.harem.pages[k].filter((c) => (del.has(c.name.toLowerCase()) ? (removed.push(c), false) : true));
    }
    save();
    return removed;
  }
  function bagAdd(accName, names, cards = []) {
    const a = acct(accName);
    if (!names.length) return;
    if (!a.harem?.pages) a.harem = { pages: { 1: [] }, total: 1, at: Date.now(), source: 'dm' };
    const have = new Set(haremChars(a).map((c) => c.name.toLowerCase()));
    const last = Object.keys(a.harem.pages).sort((x, y) => x - y).pop();
    for (const n of names) {
      if (have.has(n.toLowerCase())) continue;
      const old = cards.find((c) => c.name.toLowerCase() === n.toLowerCase());   // 放回去的卡保留原本的價值和排名
      a.harem.pages[last].push(old || { name: n, value: knownValue(n) || 0, rank: null, raw: n });
    }
    save();
  }

  // =====================================================================
  //  帳號偵測
  // =====================================================================
  function detectAccount() {
    const sels = [
      '[class*="panelTitleContainer"] > *:first-child',
      'section[class*="panels"] [class*="nameTag"] > *:first-child',
      '[class*="panelTitleContainer"]',
    ];
    for (const s of sels) {
      const t = document.querySelector(s)?.textContent?.trim();
      if (t) return t.slice(0, 40);
    }
    return '';
  }
  // 帳號名稱一律自動偵測；舊版手動填過的名字只在偵測不到時才用
  const currentAccount = () => detectAccount() || settings.accountOverride.trim() || '未命名帳號';

  // =====================================================================
  //  送出指令
  // =====================================================================
  let busy = false;
  let rolling = false;
  let stopFlag = false;
  let rollStatus = '';

  const getBox = () => document.querySelector('[role="textbox"][data-slate-editor="true"]');

  function pasteInto(box, text) {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }
  const pressKey = (box, key, code, keyCode) => box.dispatchEvent(new KeyboardEvent('keydown', {
    key, code, keyCode, which: keyCode, bubbles: true, cancelable: true,
  }));

  // 打「$me @名字」→ 等 Discord 跳出 @ 選單 → 選第一個符合的人（變成真正的 tag）→ 接著打角色 → 送出
  async function sendWithMention(prefix, name, rest) {
    if (rolling || busy) return false;
    const box = getBox();
    if (!box) { toast('找不到訊息輸入框，請先點進一個頻道'); return false; }
    busy = true;
    try {
      box.focus();
      pasteInto(box, `${prefix} @${name}`);
      let opt = null;
      for (let k = 0; k < 15 && !opt; k++) {
        await sleep(100);
        opt = document.querySelector('[class*="autocomplete"] [role="option"], [class*="autocompleteRow"]');
      }
      if (!opt) {
        toast(`Discord 沒有跳出「@${name}」的選單，請在輸入框自己選對方再按 Enter`);
        return false;
      }
      const optText = opt.textContent.toLowerCase();
      if (!optText.includes(name.toLowerCase())) {
        toast(`@ 選單第一個不是「${name}」，請在輸入框自己選對方，再補上角色按 Enter`);
        return false;
      }
      pressKey(box, 'Tab', 'Tab', 9);   // 選取第一個建議
      await sleep(250);
      pasteInto(box, ` ${rest}`);
      await sleep(120);
      pressKey(box, 'Enter', 'Enter', 13);
      return true;
    } finally {
      await sleep(400);
      busy = false;
    }
  }

  // 自己（面板）送出的指令：之後看到聊天室出現同樣的訊息，就知道那則是「我」打的
  const mySent = [];
  const myMsgIds = new Set();
  async function rawSend(text) {
    const box = getBox();
    if (!box) return false;
    mySent.push({ cmd: text.trim().toLowerCase(), at: Date.now(), li: null });
    if (mySent.length > 30) mySent.shift();
    box.focus();
    pasteInto(box, text);
    await sleep(80);
    box.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
    }));
    if (/^\$(w|h|m)[ag]?x?$/i.test(text.trim())) onRollSent();
    return true;
  }

  // ---- 跳轉：Mudae 私訊 / Mudae 頻道 ----
  function goPath(path) {
    if (!path || location.pathname === path) return;
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }
  const isDm = () => location.pathname.startsWith('/channels/@me/');
  function rememberPlaces() {
    const p = location.pathname;
    if (isDm() && /mudae/i.test(document.title)) {
      const a = acct(currentAccount());
      if (a.dmPath !== p) { a.dmPath = p; save(); updateNavBtns(); }
    }
  }
  function goDm() {
    const a = db.accounts[currentAccount()];
    if (a?.dmPath) { goPath(a.dmPath); return; }
    toast('還不知道這個帳號的 Mudae 私訊在哪，先自己打開一次 Mudae 私訊，之後就能一鍵跳轉');
  }
  const lobbyPath = () => settings.lobby || db.mudaeChannel || '';
  function goChannel() {
    const p = lobbyPath();
    if (p) goPath(p);
    else toast('還沒設定 Mudae 大廳，到「設定」按「把目前頻道設為大廳」');
  }
  // 送指令前先回到大廳（閉環）；沒設大廳又在私訊裡就提醒
  async function ensureLobby() {
    const p = settings.lobby;
    if (p) {
      if (location.pathname !== p) { goPath(p); await sleep(900); }
      return true;
    }
    if (isDm()) { toast('請先回到 Mudae 頻道，或到「設定」把 Mudae 頻道設為大廳'); return false; }
    return true;
  }
  // 不在 Mudae 頻道時，右上角顯示「✔ 回頻道」
  function updateNavBtns() {
    if (!panel) return;
    const chBtn = panel.querySelector('[data-act="goChannel"]');
    if (chBtn) chBtn.style.display = lobbyPath() && location.pathname !== lobbyPath() ? '' : 'none';
  }

  async function sendCmd(text) {
    if (rolling) { toast('連抽中，先按停止或 Esc'); return false; }
    if (busy) return false;
    if (!getBox()) { toast('找不到訊息輸入框，請先點進一個頻道'); return false; }
    busy = true;
    if (!isDm() && location.pathname.startsWith('/channels/')) {
      if (db.mudaeChannel !== location.pathname) { db.mudaeChannel = location.pathname; save(); }
    }
    try { return await rawSend(text); }
    finally { await sleep(400); busy = false; }
  }

  // 連抽次數 = $tu 顯示的剩餘次數；還沒有 $tu 資料就用設定裡的次數
  function rollsLeft() {
    const t = db.accounts[currentAccount()]?.tu;
    return t && t.rolls != null ? t.rolls : null;
  }

  async function multiRoll(cmd) {
    if (rolling || busy) return;
    if (!getBox()) { toast('找不到訊息輸入框，請先點進一個頻道'); return; }
    const left = rollsLeft();
    if (left === 0) { toast('抽卡次數用完了，等重置或用重置券'); return; }
    const channel = location.pathname;
    const total = left ?? settings.rollCount;
    rolling = true;
    stopFlag = false;
    let sent = 0;
    const setStatus = (s) => {
      rollStatus = s;
      const el = document.getElementById('mh-rollstatus');
      if (el) el.textContent = s;
      panel?.classList.toggle('mh-rolling', rolling);
    };
    setStatus(`${cmd} 0/${total}`);
    try {
      for (let i = 0; i < total; i++) {
        if (stopFlag) { toast(`已停止（送出 ${sent} 次）`); return; }
        if (location.pathname !== channel) { toast(`頻道已切換，自動停止（送出 ${sent} 次）`); return; }
        if (!(await rawSend(cmd))) { toast('輸入框不見了，停止'); return; }
        sent++;
        setStatus(`${cmd} ${sent}/${total}`);
        if (i < total - 1) {
          const end = Date.now() + rand(settings.rollDelayMin, settings.rollDelayMax);
          while (Date.now() < end) {
            if (stopFlag || location.pathname !== channel) break;
            await sleep(100);
          }
        }
      }
      toast(`連抽完成：${sent} 次`);
    } finally {
      rolling = false;
      setStatus('');
    }
  }

  // =====================================================================
  //  讀取 Mudae 訊息
  // =====================================================================
  // 只在按下「更新」後的一段時間內，才把背包 / 能力資料記到目前帳號
  const capture = {
    harem: { until: 0, account: '', msgId: null, startedAt: 0 },
    kakera: { until: 0, account: '', startedAt: 0 },
  };
  const windowOpen = (type, ts) => {
    const c = capture[type];
    return Date.now() < c.until && (!ts || ts >= c.startedAt - 5000);
  };

  const recentRaw = [];   // 除錯用：最近讀到的訊息原文

  function textOf(el) {
    if (!el) return '';
    let out = '';
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) out += c.nodeValue;
        else if (c.nodeType === 1) {
          const tag = c.tagName;
          if (tag === 'IMG') out += c.getAttribute('alt') || '';
          else if (tag === 'BR') out += '\n';
          else {
            const block = tag === 'DIV' || tag === 'P' || tag === 'LI';
            if (block && out && !out.endsWith('\n')) out += '\n';
            walk(c);
            if (block && !out.endsWith('\n')) out += '\n';
          }
        }
      }
    };
    walk(el);
    return out.replace(/​/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }

  // Discord 圖片還沒載完時，src 是一張很小的模糊預覽圖（data:/blob:），不能存
  function embedImgSrc(img) {
    if (!img) return '';
    const cands = [img.currentSrc, img.getAttribute('src'), img.getAttribute('data-safe-src'), img.closest('a')?.getAttribute('href')];
    return cands.find((u) => u && /^https:\/\//.test(u)) || '';
  }
  const goodImg = (u) => !!u && /^https:\/\//.test(u);
  function readEmbed(e) {
    const q = (s) => e.querySelector(s);
    return {
      author: textOf(q('[class*="embedAuthorName"]')),
      title: textOf(q('[class*="embedTitle"]')),
      desc: textOf(q('[class*="embedDescription"]')),
      footer: textOf(q('[class*="embedFooterText"]')),
      hasImage: !!q('[class*="embedImage"], [class*="embedThumbnail"], [class*="imageWrapper"] img'),
      img: embedImgSrc(q('[class*="embedImage"] img') || q('[class*="imageWrapper"] img') || q('[class*="embedThumbnail"] img')),
    };
  }

  const msgTime = (li) => {
    const t = li.querySelector('time[datetime]');
    return t ? Date.parse(t.getAttribute('datetime')) : 0;
  };

  // 找出訊息裡每個 embed 的外框（Discord 改版過好幾次，用多種方式找）
  function embedRoots(li) {
    const roots = new Set();
    li.querySelectorAll('[class*="embedDescription"],[class*="embedAuthorName"],[class*="embedTitle"],[class*="embedFooterText"]')
      .forEach((el) => {
        const r = el.closest('article')
          || el.parentElement?.closest('[class*="embedFull"],[class*="embedWrapper"],[class*="embed_"]')
          || el.parentElement?.parentElement;
        if (r && li.contains(r)) roots.add(r);
      });
    return [...roots];
  }

  function readLi(li) {
    const id = li.id.split('-').pop();
    const parts = [];
    const ct = textOf(li.querySelector('[id^="message-content-"]'));
    if (ct) parts.push({ text: ct });
    embedRoots(li).forEach((e) => parts.push(readEmbed(e)));
    return { id, parts, ts: msgTime(li) };
  }

  const seenSig = new Map();

  function parseMessage(li) {
    const { id, parts } = readLi(li);
    if (!parts.length) return;

    const sig = JSON.stringify(parts);
    if (seenSig.get(id) === sig) return;
    seenSig.set(id, sig);
    if (seenSig.size > 3000) seenSig.clear();

    const ts = msgTime(li);
    let recognized = false;
    for (const p of parts) {
      const full = [p.author, p.title, p.desc, p.text, p.footer].filter(Boolean).join('\n');
      if (tryKakera(full, ts)) { recognized = true; continue; }
      if (tryTu(full, ts)) { recognized = true; continue; }
      const mm = /(?:^|\n)\s*💖?\s*\**([^*\n]+?)\**\s+and\s+\**([^*\n]+?)\**\s+are now married/i.exec(full);
      if (mm && (!ts || Date.now() - ts < 5 * 60 * 1000)) {
        const acc = accByMudaeName(mm[1].trim());
        if (acc) markClaimed(acc);
      }
      if (p.desc && tryHarem(id, p, ts)) { recognized = true; continue; }
      if ((p.desc || p.text) && tryIma(id, p)) { recognized = true; continue; }
      if (p.desc && tryRoll(id, p, ts)) { recognized = true; continue; }
    }
    if (recognized || parts.some((p) => p.desc)) {
      recentRaw.unshift({ id, at: Date.now(), parts });
      recentRaw.length = Math.min(recentRaw.length, 8);
    }
  }

  // ---- $kakera ----
  function tryKakera(full, ts) {
    const re = /(Bronze|Silver|Gold|Sapphire|Ruby|Emerald|Diamond)\s+(IV|III|II|I|0)\s*·\s*(Max reached|Next level:?\s*([\d,]+))/g;
    const found = {};
    let m;
    while ((m = re.exec(full))) {
      found[m[1]] = { level: ROMAN[m[2]], max: /^Max/.test(m[3]), next: m[4] ? toNum(m[4]) : null };
    }
    if (Object.keys(found).length < 3) return false;
    if (!windowOpen('kakera', ts)) return true;

    const bal = /You have\s*([\d,]+)/i.exec(full);
    const a = acct(capture.kakera.account);
    if (bal) a.kakera = toNum(bal[1]);
    a.badges = found;
    a.kakeraAt = Date.now();
    capture.kakera.until = 0;
    save();
    toast(`已更新「${a.name}」的能力資料`);
    render();
    return true;
  }

  // ---- $tu（各種倒數）----
  const tuReq = { at: 0, acc: '' };
  function parseTu(text, base) {
    const t = String(text).replace(/\*\*|__|~~/g, '');
    if (!/claim|rolls? left|rolls? reset|react to kakera|\$daily|Power:/i.test(t)) return null;
    const D = '\\s*(?:(\\d+)\\s*h)?\\s*(\\d+)?\\s*min';
    const dur = (re) => {
      const m = new RegExp(re + D, 'i').exec(t);
      if (!m || (!m[1] && !m[2])) return null;
      return base + ((+m[1] || 0) * 60 + (+m[2] || 0)) * 60000;
    };
    const r = { at: base };
    let n = 0;
    const u = /^([^,\n]+),/.exec(t.trim());
    if (u) r.user = u[1].trim();
    if (/you can claim/i.test(t)) { r.claimNow = true; n++; }
    if (/you can'?t claim|you cannot claim/i.test(t)) { r.claimNow = false; n++; }
    r.claimReset = dur('claim reset is in') || dur('claim for another');
    const rl = /You have\s*(\d+)\s*rolls?\s*left/i.exec(t);
    if (rl) { r.rolls = +rl[1]; n++; }
    r.rollReset = dur('rolls? reset in');
    if (/\$daily is available|\$daily is ready/i.test(t)) { r.dailyNow = true; n++; }
    r.dailyAt = dur('\\$daily reset in') || dur('\\$daily[^\\n]*?in');
    if (/can react to kakera/i.test(t) && !/can'?t react|cannot react/i.test(t)) { r.kakNow = true; n++; }
    r.kakAt = dur('react to kakera for') || dur('react to kakera[^\\n]*?in');
    const pw = /Power:\s*(\d+)\s*%/i.exec(t);
    if (pw) { r.power = +pw[1]; n++; }
    const cs = /consumes\s*(\d+)\s*%/i.exec(t);
    if (cs) r.cost = +cs[1];
    const st = /Stock:\s*([\d,]+)/i.exec(t);
    if (st) { r.stock = toNum(st[1]); n++; }
    if (/\$rt is available|\$rt is ready/i.test(t)) r.rtNow = true;
    r.rtAt = dur('left for \\$rt:?') || dur('\\$rt[^\\n]*?(?:in|left|cooldown)[^\\d\\n]*?') || dur('\\$rt[^\\n]*?:');
    if (/\$dk is ready|\$dk is available/i.test(t)) r.dkNow = true;
    r.dkAt = dur('\\$dk[^\\n]*?in');
    const bl = t.split('\n').find((l) => /\$?bku\b|keys? bonus/i.test(l));
    if (bl) {
      const m = /([\d,]+)\s*\/\s*([\d,]+)/.exec(bl);
      r.bku = { line: bl.trim(), cur: m ? toNum(m[1]) : null, max: m ? toNum(m[2]) : null,
        ready: /available|ready|can (?:use|collect)/i.test(bl) && !/can'?t|cannot|not available/i.test(bl) };
      r.bkuAt = dur('\\$?bku[^\\n]*?(?:in|reset)') || dur('keys? bonus[^\\n]*?(?:in|reset)');
      n++;
    }
    const rs = /(\d+)\s*rolls? resets? in stock/i.exec(t);
    if (rs) r.rollStock = +rs[1];
    for (const k of ['claimReset', 'rollReset', 'dailyAt', 'kakAt', 'rtAt', 'dkAt']) if (r[k]) n++;
    return n >= 3 ? r : null;
  }
  function tryTu(full, ts) {
    const base = ts || Date.now();
    const r = parseTu(full, base);
    if (!r) return false;
    // 只更新「$tu 開頭的名字」對得上的帳號，對不上就不動
    if (!r.user) return true;
    const u = r.user.toLowerCase();
    let accName = null;
    for (const a of Object.values(db.accounts)) {
      if ((a.mudaeName || '').toLowerCase() === u || a.name.toLowerCase() === u) accName = a.name;
    }
    if (!accName) {
      // 還不認識的名字：只有剛按過 🔄、而且目前帳號還沒綁 Mudae 名字時，才問一次要不要綁定
      const cur = tuReq.acc;
      if (Date.now() - tuReq.at < 20000 && cur && !acct(cur).mudaeName) {
        tuReq.at = 0;
        askBox(`這份計時資料是「${r.user}」的。\n要把「${r.user}」綁定為目前帳號「${cur}」的 Mudae 名稱嗎？`, '綁定').then((ok) => {
          if (!ok) return;
          acct(cur).mudaeName = r.user;
          applyTu(cur, r);
        });
      }
      return true;
    }
    return applyTu(accName, r);
  }
  function applyTu(accName, r) {
    const a = acct(accName);
    if (a.tu && a.tu.at > r.at) return true;   // 比較舊的 $tu 訊息
    r.rollsMax = Math.max(r.rolls || 0, a.tu?.rollsMax || 0) || null;
    a.tu = r;   // 新的結果，不帶舊的「已送出」標記
    if (r.stock != null) a.kakera = r.stock;
    save();
    if (panel && !panel.classList.contains('mh-hidden')) render();
    return true;
  }

  // ---- 背包（$mmkr）----
  const KA_RE = /(\d[\d,]*)\**\s*(?::[\w~]*kakera[\w~]*:|ka\b)/gi;

  // 名字裡的括號要成對：「Lily (V)」的「)」不能被吃掉，多出來的單邊括號才拿掉
  function fixParens(n) {
    n = n.trim();
    while (n.startsWith(')') || (n.startsWith('(') && !n.includes(')'))) n = n.slice(1).trim();
    while (n.endsWith('(') || (n.endsWith(')') && (n.match(/\(/g) || []).length < (n.match(/\)/g) || []).length)) n = n.slice(0, -1).trim();
    const open = (n.match(/\(/g) || []).length, close = (n.match(/\)/g) || []).length;
    if (open > close) n += ')'.repeat(open - close);
    return n;
  }
  function parseHaremLine(line) {
    const vals = [...line.matchAll(KA_RE)];
    if (!vals.length) return null;
    const val = vals[vals.length - 1];
    const rank = /#\s?([\d,]+)/.exec(line);
    let s = line.replace(val[0], ' ');
    if (rank) s = s.replace(rank[0], ' ');
    // 鑰匙：Mudae 用 :bronzekey: :silverkey: :goldkey: :chaoskey: 之類的表情，後面接數量
    const km = /:([a-z]*?)_?key[\w~]*:\s*(?:x\s*)?\(?(\d+)\)?/i.exec(s) || /🔑\s*(?:x\s*)?\(?(\d+)\)?/.exec(s);
    let keys = null, keyTier = '';
    if (km) {
      keys = +(km[2] ?? km[1]);
      const tn = (km[2] != null ? km[1] : '').toLowerCase();
      keyTier = /chaos/.test(tn) ? 'chaos' : /gold/.test(tn) ? 'gold' : /silver/.test(tn) ? 'silver' : /bronze/.test(tn) ? 'bronze' : '';
      s = s.replace(km[0], ' ');
    }
    s = s.replace(/:[\w~]+:/g, ' ').replace(/[*_`]/g, '');
    const segs = s.split(/\s+[·|=>\-–]+\s+|=>|\|/)
      .map((x) => x.replace(/^[\s\-·|=>]+|[\s\-·|=>]+$/g, '').trim())
      .filter(Boolean);
    const name = fixParens(segs[0] || '');
    if (!name) return null;
    // 跳過 "Total value: 158,205" 這類統計行
    if (/:\s*$/.test(name) || /^(total|avg|top\s*\d*)\b/i.test(name)) return null;
    return { name, value: toNum(val[1]), rank: rank ? toNum(rank[1]) : null, raw: line, ...(keys != null ? { keys, keyTier } : {}) };
  }

  const haremOwner = (p) => (/^(.+?)['’]s harem/i.exec(p.author || p.title || '') || [])[1] || '';
  const haremCharsOf = (p) => (p.desc || p.text || '').split('\n').map((x) => x.trim()).filter(Boolean).map(parseHaremLine).filter(Boolean);
  const isHarem = (p, chars) => /harem/i.test((p.author || '') + (p.title || '')) || chars.length >= 3;

  function storeHaremPage(account, id, p, chars) {
    const pg = /Page\s*(\d+)\s*\/\s*(\d+)/i.exec(`${p.desc}\n${p.footer || ''}`)
      || /(\d+)\s*\/\s*(\d+)/.exec(p.footer || '');
    const page = pg ? +pg[1] : 1;
    const total = pg ? +pg[2] : 1;
    const a = acct(account);
    if (!a.harem || a.harem.msgId !== id) a.harem = { pages: {}, total: 0 };
    a.harem.pages[page] = chars;
    a.harem.total = total;
    a.harem.title = p.author || p.title || '';
    a.harem.at = Date.now();
    a.harem.msgId = id;
    const owner = haremOwner(p);
    if (owner) a.mudaeName = owner;
    save();
    toast(`背包：已讀取第 ${page}/${total} 頁`);
    render();
  }

  function tryHarem(id, p, ts) {
    const chars = haremCharsOf(p);
    const lines0 = String(p.desc || p.text || '').split('\n').filter((x) => x.trim());
    if (lines0.length && lines0.filter((x) => /^#\s?[\d,]+\s*[-–]/.test(x.trim())).length > lines0.length / 2) return false;
    const c = capture.harem;
    if (!isHarem(p, chars) && c.msgId !== id) return false;
    if (!windowOpen('harem', ts)) return true;
    if (c.msgId && c.msgId !== id) return true;   // 其他人的背包，略過
    const known = db.accounts[c.account]?.mudaeName;
    const owner = haremOwner(p);
    if (!c.msgId && known && owner && known !== owner) return true;

    c.msgId = id;
    c.until = Date.now() + 5 * 60 * 1000;
    storeHaremPage(c.account, id, p, chars);
    return true;
  }

  // 從畫面上最新的一則背包訊息讀取（自己手動打 $mmkr 也能用）
  // 私訊版：$mmkrs 會把整個背包分成幾則訊息私訊給你，一次讀完
  function scanHaremDm(acc, since = 0) {
    const lis = [...document.querySelectorAll('li[id^="chat-messages-"]')].reverse();
    const blocks = [];
    let newest = 0;
    for (const li of lis) {
      const { parts, ts } = readLi(li);
      if (since && ts && ts < since - 5000) break;
      const chars = parts.flatMap((p) => haremCharsOf(p));
      // 只有 1 張卡的背包也要讀：訊息裡有「某某's harem」就算數
      const isHaremMsg = parts.some((p) => /['’]s harem/i.test([p.author, p.title, p.text, p.desc].filter(Boolean).join('\n')));
      if (!chars.length || (chars.length < 2 && !isHaremMsg)) { if (blocks.length) break; continue; }
      if (!newest) newest = ts;
      if (ts && newest && newest - ts > 3 * 60 * 1000) break;   // 太舊的是上一次的結果
      blocks.unshift(chars);
    }
    if (!blocks.length) return 0;
    const all = blocks.flat();
    const a = acct(acc);
    a.harem = { pages: { 1: all }, total: 1, at: Date.now(), msgId: null, title: '私訊', source: 'dm' };
    save();
    return all.length;
  }

  // 好友的背包：一樣請 Mudae 私訊，存在 db.friendBags
  const friendKey = (f) => f.id || f.name.toLowerCase();
  const friendBag = (key) => (db.friendBags = db.friendBags || {})[key];
  function scanFriendHaremDm(key, name, since = 0) {
    const lis = [...document.querySelectorAll('li[id^="chat-messages-"]')].reverse();
    const blocks = [];
    let newest = 0;
    for (const li of lis) {
      const { parts, ts } = readLi(li);
      if (since && ts && ts < since - 5000) break;
      const chars = parts.flatMap((p) => haremCharsOf(p));
      // 只有 1 張卡的背包也要讀：訊息裡有「某某's harem」就算數
      const isHaremMsg = parts.some((p) => /['’]s harem/i.test([p.author, p.title, p.text, p.desc].filter(Boolean).join('\n')));
      if (!chars.length || (chars.length < 2 && !isHaremMsg)) { if (blocks.length) break; continue; }
      if (!newest) newest = ts;
      if (ts && newest && newest - ts > 3 * 60 * 1000) break;
      blocks.unshift(chars);
    }
    if (!blocks.length) return 0;
    const all = blocks.flat();
    const owner = (/^\s*(.+?)['’]s harem/im.exec(lis.map((li) => readLi(li).parts.map((p) => [p.author, p.title, p.text].filter(Boolean).join('\n')).join('\n')).find((t) => /['’]s harem/i.test(t)) || '') || [])[1] || '';
    (db.friendBags = db.friendBags || {})[key] = { name, chars: all, at: Date.now(), mudaeName: owner };
    save();
    return all.length;
  }
  function scanHaremOnScreen() {
    const acc = currentAccount();
    if (location.pathname.startsWith('/channels/@me')) { scanHaremDm(acc); return; }
    const lis = [...document.querySelectorAll('li[id^="chat-messages-"]')].reverse();
    for (const li of lis) {
      const { id, parts } = readLi(li);
      for (const p of parts) {
        if (!p.desc) continue;
        const chars = haremCharsOf(p);
        if (!isHarem(p, chars)) continue;
        const owner = haremOwner(p);
        const known = db.accounts[acc]?.mudaeName;
        const go = () => {
          capture.harem = { until: Date.now() + 5 * 60 * 1000, account: acc, msgId: id, startedAt: 0 };
          storeHaremPage(acc, id, p, chars);
        };
        if (owner && known && owner !== known) askBox(`這是「${owner}」的背包，要存到「${acc}」嗎？`, '存進去').then((ok) => ok && go());
        else go();
        return;
      }
    }
    toast('畫面上找不到背包訊息，先按「私訊讀取背包」');
  }

  // ---- $imaor（作品角色清單 + 伺服器擁有者）----
  const IMA_LINE = /^#\s?([\d,]+)\s*[-–]\s*(.+?)(?:\s*=>\s*(.+))?$/;
  function parseImaLines(text) {
    const out = [];
    for (const raw of String(text || '').split('\n')) {
      let line = raw.trim();
      if (!/^#\s?[\d,]+\s*[-–]/.test(line)) continue;   // 一定是「#排名 - 名字」開頭（背包格式不是）
      // k 旗標：每行帶 kakera 價值
      let value = null;
      const kv = /(\d[\d,]*)\**\s*(?::[\w~]*kakera[\w~]*:|ka\b)/i.exec(line.replace(/^#\s?[\d,]+/, ''));
      if (kv) { value = toNum(kv[1]); line = line.replace(kv[0], ' '); }
      const m = IMA_LINE.exec(line);
      if (!m) continue;
      const name = m[2].replace(/:[\w~]+:/g, ' ').replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F\u200d]/gu, ' ')
        .replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().replace(/[\s\-–·|:]+$/, '');
      const owner = (m[3] || '').replace(/[*_`]/g, '').trim();
      if (name) out.push({ rank: toNum(m[1]), name, owner, value });
    }
    return out;
  }

  function storeIma(series, lines, page, total, counts) {
    db.seriesData = db.seriesData || {};
    const k = series.toLowerCase();
    let d = db.seriesData[k];
    // 重新讀第 1 頁、而且舊資料超過 5 分鐘 → 視為重新整理
    if (!d || (page === 1 && Date.now() - (d.at || 0) > 5 * 60 * 1000)) d = { name: series, chars: {}, pages: {}, total: 1, at: 0 };
    for (const l of lines) d.chars[l.name.toLowerCase()] = { rank: l.rank, owner: l.owner, ...(l.value ? { value: l.value } : {}) };
    d.pages[page] = true;
    d.total = total;
    d.at = Date.now();
    if (counts) { d.claimed = counts[0]; d.rollable = counts[1]; }
    db.seriesData[k] = d;
    save();
    if (state.view === 'series' && seriesState.info?.name?.toLowerCase() === k) render();
  }

  function tryIma(id, p) {
    const body = p.desc || p.text || '';
    const lines = parseImaLines(body);
    if (lines.length < 3) return false;
    if (/harem/i.test((p.author || '') + (p.title || ''))) return false;
    const head = (p.title || p.author || '').trim();
    const cm = /(\d+)\s*\/\s*(\d+)\s*$/.exec(head);
    let series = head.replace(/\s+\d+\s*\/\s*\d+\s*$/, '').trim();
    if (!series) series = seriesState.info?.name || '';
    if (!series) return true;
    const pg = /Page\s*(\d+)\s*\/\s*(\d+)/i.exec(`${body}\n${p.footer || ''}`);
    storeIma(series, lines, pg ? +pg[1] : 1, pg ? +pg[2] : 1, cm ? [+cm[1], +cm[2]] : null);
    return true;
  }

  // 私訊版（$imakors）：一次讀完
  function scanSeriesDm(series, since = 0) {
    if (!series) return 0;
    const lis = [...document.querySelectorAll('li[id^="chat-messages-"]')].reverse();
    const blocks = [];
    let newest = 0;
    for (const li of lis) {
      const { parts, ts } = readLi(li);
      if (since && ts && ts < since - 5000) break;
      const lines = parts.flatMap((p) => parseImaLines(p.desc || p.text || ''));
      if (lines.length < 2) { if (blocks.length) break; continue; }
      if (!newest) newest = ts;
      if (ts && newest && newest - ts > 3 * 60 * 1000) break;
      blocks.unshift(lines);
    }
    if (!blocks.length) return 0;
    db.seriesData = db.seriesData || {};
    delete db.seriesData[series.toLowerCase()];
    storeIma(series, blocks.flat(), 1, 1, null);
    return blocks.flat().length;
  }

  // ---- 抽卡紀錄 ----
  function tryRoll(id, p, ts) {
    if (!p.author || !p.hasImage) return false;
    const v = /(\d[\d,]*)\**\s*(?::[\w~]*kakera[\w~]*:|ka\b)/i.exec(p.desc);
    if (!v) return false;
    const owner = (/Belongs to\s+(.+?)(?:\s*~~|\s*·|$)/im.exec(p.footer || '') || [])[1] || '';
    // 查詢（$im）的結果也長得像抽卡，但多了排名、圖片頁數：分開記，不給結婚按鈕
    const search = /claim rank|like rank/i.test(p.desc) || /\d+\s*\/\s*\d+/.test(p.footer || '');
    const old = db.rolls.find((r) => r.id === id);
    if (old) {
      if (search && !old.search) {
        const cr = /claim rank\s*:?\s*#?([\d,]+)/i.exec(p.desc), lr = /like rank\s*:?\s*#?([\d,]+)/i.exec(p.desc);
        Object.assign(old, { search: true, claimRank: cr ? toNum(cr[1]) : null, likeRank: lr ? toNum(lr[1]) : null });
        save(); if (isRollView()) renderRollList();
      }
      if (p.img && !goodImg(old.img)) { old.img = p.img; save(); if (isRollView()) renderRollList(); }
      if (old.search) return true;
      if (owner && old.owner !== owner) {
        old.owner = owner;
        save();
        const acc = accByMudaeName(owner);
        if (acc && Date.now() - (old.at || 0) < 5 * 60 * 1000) markClaimed(acc);
        if (isRollView()) renderRollList();
      }
      return true;
    }
    const series = p.desc.split('\n')[0].replace(/[*_]/g, '').trim();
    const cr = /claim rank\s*:?\s*#?([\d,]+)/i.exec(p.desc), lr = /like rank\s*:?\s*#?([\d,]+)/i.exec(p.desc);
    db.rolls.push({ id, name: p.author, series, value: toNum(v[1]), owner, at: ts || Date.now(), img: p.img || '',
      ...(search ? { search: true, claimRank: cr ? toNum(cr[1]) : null, likeRank: lr ? toNum(lr[1]) : null } : {}) });
    // 本機索引是同步的：不用等網路，中文名馬上出現（之後網路查到會再校正）
    const ck = p.author.toLowerCase();
    if (BGM && !charInfo[ck]) {
      try {
        const loc = localLookup([p.author], series);
        if (loc) { charInfo[ck] = { src: 'p0', zh: loc.zh, seriesZh: loc.seriesZh, found: true }; saveInfo(); }
      } catch { /* 查不到就等網路 */ }
    }
    db.rolls.sort((x, y) => y.at - x.at);
    db.rolls = db.rolls.slice(0, 100);
    save();
    if (isRollView()) { renderRollList(); autoEnrich(); }
    return true;
  }

  // ---- 交易（$me）通知 ----
  // Mudae 的格式：
  //   邀請：「@你, type the name(s) of the character(s) you want to trade against 角色」
  //   確認：「@發起人 A vs B. Do you confirm the exchange? (y/n/yes/no)」
  //   成交：「🤝 The exchange is over: A vs B」
  const tradeSeen = new Set();
  // 剛送出的禮物：對方沒回應（時間到）或拒絕時，要把卡放回背包
  let pendingGive = null;
  let pendingSelfConfirm = null;
  // Mudae 的確認訊息開頭是對方的名字：知道自己的 Mudae 名字時，就只接受問「你」的那則（大廳裡朋友也在送東西時不會搞混）
  function addressedToMe(plain) {
    const a = db.accounts[currentAccount()];
    if (!a?.mudaeName) return true;
    const t = String(plain).toLowerCase();
    return [a.mudaeName, currentAccount()].some((n) => t.includes(n.toLowerCase()));
  }
  const pc0Divorce = () => !!pendingSelfConfirm?.divorce;   // { at, amount, to }：剛按了送出，等 Mudae 問「do you really want to give」
  const GIVE_FAIL_RE = /time'?s up|timed? ?out|expired|declined|cancel(?:l?ed)?|時間到|已取消|已拒絕|逾時/i;
  // 「someone wants to give you A, B. Do you confirm? (y/n/yes/no) (Enhanced multitrade: this gift is free)」→ 中文
  function ynInfo(text) {
    const t = String(text || '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
    const free = /gift is free/i.test(t) ? '（免費贈送）' : '';
    const mk = /do you really want to give\s+(.+?)\s*\?/i.exec(t);
    if (mk) return { names: [], zh: `確定要送出 ${mk[1].replace(/:[\w~]+:/g, '').trim()} 嗎？` };
    const m = /^(.+?)\s+wants to give you\s+(.+?)\.?\s*Do you confirm/i.exec(t);
    if (m) {
      const who = m[1].replace(/^@/, '');
      const what = m[2].trim();
      let k;
      if ((k = /^([\d,]+)\s*characters?$/i.exec(what))) return { from: who, count: toNum(k[1]), names: [], zh: `${who} 想送你 ${k[1]} 張卡${free}` };
      if ((k = /^([\d,]+)\s*(?:kakera|ka)\b/i.exec(what))) return { from: who, kakera: toNum(k[1]), names: [], zh: `${who} 想送你 ${k[1]} kakera${free}` };
      const names = what.split(/\s*,\s*|\s+and\s+/).map((x) => x.trim()).filter(Boolean);
      const shown = names.slice(0, 8).join('、') + (names.length > 8 ? ` 等` : '');
      return { from: who, count: names.length, names, zh: `${who} 想送你 ${names.length} 張卡：${shown}${free}` };
    }
    return { names: [], zh: 'Mudae 需要你確認一個動作' };
  }
  const notifs = () => (db.notifs = db.notifs || []);
  const splitNames = (x) => String(x || '').replace(/[*_`]/g, '').split(/\s*\$\s*|\s*,\s*/).map((n) => n.trim()).filter(Boolean);
  function textNoMention(el) {
    if (!el) return '';
    const c = el.cloneNode(true);
    c.querySelectorAll('[class*="mention"],[class*="roleMention"]').forEach((m) => m.remove());
    return textOf(c).replace(/^[\s,，]+/, '').trim();
  }
  function authorOf(li) {
    let cur = li;
    for (let k = 0; cur && k < 30; k++, cur = cur.previousElementSibling) {
      const u = cur.querySelector?.('[id^="message-username-"], h3 [class*="username"]');
      if (u) return u.textContent.trim();
    }
    return '';
  }
  const idFromAvatar = (src) => (/\/avatars\/(\d{15,21})\//.exec(src || '') || [])[1] || '';
  // 發這則訊息的人的 Discord ID（看訊息開頭的頭像）
  function authorIdOf(li) {
    let cur = li;
    for (let k = 0; cur && k < 30; k++, cur = cur.previousElementSibling) {
      if (!cur.querySelector?.('[id^="message-username-"], h3 [class*="username"]')) continue;
      const img = [...cur.querySelectorAll('img[src*="/avatars/"]')].find((x) => !x.closest('[id^="message-accessories-"]'));
      return idFromAvatar(img?.src);
    }
    return '';
  }
  // 自己的 Discord ID（左下角自己的頭像）
  function myUserId() {
    for (const img of document.querySelectorAll('section[class*="panels"] img[src*="/avatars/"]')) {
      const id = idFromAvatar(img.src);
      if (id) return id;
    }
    return '';
  }
  // 是不是機器人發的（這個伺服器把 Mudae 改了名字，所以看「APP／BOT」標籤，不看名字）
  function isBotMsg(li) {
    let cur = li;
    for (let k = 0; cur && k < 30; k++, cur = cur.previousElementSibling) {
      const u = cur.querySelector?.('[id^="message-username-"], h3 [class*="username"]');
      if (u) return !!cur.querySelector('[class*="botTag"]') || /mudae/i.test(u.textContent);
    }
    return false;
  }
  function findInitiator(li) {
    let cur = li.previousElementSibling;
    for (let k = 0; cur && k < 15; k++, cur = cur.previousElementSibling) {
      const ct = textOf(cur.querySelector?.('[id^="message-content-"]'));
      if (/^\$(me|marryexchange)\b/i.test(ct)) return authorOf(cur);
    }
    return '';
  }
  function addNotif(n) {
    const list = notifs();
    if (list.some((x) => x.id === n.id)) return;
    list.unshift(n);
    db.notifs = list.slice(0, 50);
    save();
    updateBell();
    toast(n.type === 'req' ? `${n.from || '有人'} 想跟你交易：${n.offer.join('、')}`
      : n.type === 'yn' ? ynInfo(n.text).zh : '有一筆交易等你確認');
    if (state.view === 'notif') render();
  }
  function checkTrade(li) {
    const id = li.id.split('-').pop();
    if (tradeSeen.has(id)) return;
    const ts = msgTime(li);
    if (ts && Date.now() - ts > 10 * 60 * 1000) return;   // 太舊的訊息不處理
    const contentEl = li.querySelector('[id^="message-content-"]');
    const ct = textOf(contentEl);
    if (!ct) return;
    const mentionedMe = !!li.querySelector('[class*="mentioned"]') || /mentioned/.test(li.className);
    const plain = textNoMention(contentEl);
    let m;
    if (mentionedMe && (m = /type the name\(s\) of the character\(s\) you want to trade against\s+(.+)$/im.exec(plain))) {
      tradeSeen.add(id);
      addNotif({ id, type: 'req', acc: currentAccount(), from: findInitiator(li), offer: splitNames(m[1]),
        channel: location.pathname, at: ts || Date.now(), status: 'open' });
      return;
    }
    if (mentionedMe && (m = /^(.+?)\s+vs\s+(.+?)\.?\s*Do you confirm the exchange/im.exec(plain))) {
      tradeSeen.add(id);
      addNotif({ id, type: 'confirm', acc: currentAccount(), give: splitNames(m[1]), get: splitNames(m[2]),
        channel: location.pathname, at: ts || Date.now(), status: 'open' });
      return;
    }
    if ((m = /The exchange is over:\s*(.+?)\s+vs\s+(.+)$/im.exec(plain))) {
      tradeSeen.add(id);
      const a = splitNames(m[1]).map((x) => x.toLowerCase());
      const b = splitNames(m[2]).map((x) => x.toLowerCase());
      let mine = false;
      for (const n of notifs()) {
        if (n.status === 'done') continue;
        const names = [...(n.offer || []), ...(n.give || []), ...(n.get || []), ...(n.sent || [])].map((x) => x.toLowerCase());
        if (names.some((x) => a.includes(x) || b.includes(x))) { n.status = 'done'; mine = true; }
      }
      // 背包裡有的那一邊是我給出去的
      const acc = currentAccount();
      const have = new Set(haremChars(db.accounts[acc]).map((c) => c.name.toLowerCase()));
      const A = splitNames(m[1]), B = splitNames(m[2]);
      const aMine = A.some((x) => have.has(x.toLowerCase())), bMine = B.some((x) => have.has(x.toLowerCase()));
      if (pendingGive && [...A, ...B].some((x) => pendingGive.names.some((g) => g.toLowerCase() === x.toLowerCase()))) pendingGive = null;
      if (aMine !== bMine) {
        const give = (aMine ? A : B).filter((x) => !/^\d[\d,]*\s*(ka|kakera)$/i.test(x));
        const get = (aMine ? B : A).filter((x) => !/^\d[\d,]*\s*(ka|kakera)$/i.test(x));
        bagRemove(acc, give);
        bagAdd(acc, get);
        mine = true;
      }
      if (mine) { save(); updateBell(); toast(`交易完成：${m[1]} ⇄ ${m[2]}，背包已更新`); if (['notif', 'bag'].includes(state.view)) render(); }
      return;
    }
    if (pendingSelfConfirm && Date.now() - pendingSelfConfirm.at < 90 * 1000 && (!ts || ts >= pendingSelfConfirm.at - 3000)
        && (/do you really want to give/i.test(plain) || (pc0Divorce() && /divorce/i.test(plain) && /\(\s*y\s*\/\s*n/i.test(plain))) && isBotMsg(li)
        && addressedToMe(plain)) {
      const pc = pendingSelfConfirm;
      pendingSelfConfirm = null;
      tradeSeen.add(id);
      const channel = location.pathname;
      if (pc.divorce) {
        askBox(`確定要和這 ${pc.count} 張離婚嗎？\n${pc.divorce.slice(0, 8).join('、')}${pc.count > 8 ? ' 等' : ''}\n大約換回 ${fmt(pc.value)} kakera，離婚後就不是你的了。`, '離婚', true).then((ok) =>
          sendInChannel(channel, ok ? 'y' : 'n').then((sent) => {
            if (!sent) return;
            if (ok) { bagRemove(currentAccount(), pc.divorce); if (state.view === 'bag') render(); }
            toast(ok ? `已離婚 ${pc.count} 張` : '已取消離婚');
          }));
        return;
      }
      const what = pc.amount ? `${fmt(pc.amount)} kakera` : `${pc.count} 張卡`;
      askBox(`Mudae 要你再確認一次：\n確定要送出 ${what} 給 ${pc.to} 嗎？`, '送出').then((ok) =>
        sendInChannel(channel, ok ? 'y' : 'n').then((sent) => sent && toast(ok ? `已送出 ${what}` : '已取消')));
      return;
    }
    if (mentionedMe && /\(\s*y\s*\/\s*n/i.test(plain)) {
      tradeSeen.add(id);
      addNotif({ id, type: 'yn', acc: currentAccount(), text: plain, channel: location.pathname, at: ts || Date.now(), status: 'open' });
      return;
    }
    // 送出的禮物沒成功：卡片放回背包
    if (pendingGive && Date.now() - pendingGive.at < 15 * 60 * 1000 && (!ts || ts >= pendingGive.at - 2000)
        && GIVE_FAIL_RE.test(plain) && !/exchange is over/i.test(plain) && isBotMsg(li)) {
      tradeSeen.add(id);
      const g = pendingGive;
      pendingGive = null;
      bagAdd(g.acc, g.names, g.cards || []);
      toast(`送給 ${g.to} 的 ${g.names.length} 張卡沒送出去（時間到或被拒絕），已放回背包`);
      if (state.view === 'bag') render();
      return;
    }
    if (/exchange has been declined|exchange.*(cancel|timed out|expired)/i.test(plain)) {
      tradeSeen.add(id);
      for (const n of notifs()) if ((n.status === 'open' || n.status === 'answered') && Date.now() - n.at < 10 * 60 * 1000) n.status = 'declined';
      save(); updateBell();
    }
  }
  function expireNotifs() {
    let changed = false;
    for (const n of notifs()) {
      if ((n.status === 'open' || n.status === 'answered') && Date.now() - n.at > 10 * 60 * 1000) { n.status = 'expired'; changed = true; }
    }
    if (changed) { save(); updateBell(); }
  }
  setInterval(expireNotifs, 30000);
  function openNotifCount() {
    return notifs().filter((n) => n.status === 'open' && n.acc === currentAccount()).length;
  }
  function updateBell() {
    const c = openNotifCount();
    document.querySelectorAll('.mh-badge').forEach((b) => { b.textContent = c ? String(c) : ''; b.style.display = c ? '' : 'none'; });
  }

  // ---- 監看聊天室 ----
  const pending = new Set();
  let flushTimer = null;
  // 從頭像網址記下「ID → 頭像」：一般頭像 /avatars/ID/HASH、伺服器專屬頭像 /guilds/G/users/ID/avatars/HASH
  function noteAvatarUrl(src) {
    const m = /\/(?:users\/)?(\d{15,21})\/avatars\/([\w]+)\.|\/avatars\/(\d{15,21})\/([\w]+)\./.exec(src || '');
    if (!m) return false;
    const id = m[1] || m[3];
    const url = src.replace(/\?.*$/, '') + '?size=128';
    db.avatars = db.avatars || {};
    if (db.avatars[id] === url) return false;
    db.avatars[id] = url;
    return true;
  }
  function rememberAvatar(li) {
    if (noteAvatarUrl(li.querySelector('img[class*="avatar"]')?.src)) save();
  }
  // 整個畫面看得到的頭像都記：聊天訊息、右邊成員名單、私訊列表、語音頻道、個人資料小卡
  let lastAvScan = 0;
  function scanAvatars(force = false) {
    if (!force && Date.now() - lastAvScan < 4000) return 0;
    lastAvScan = Date.now();
    let n = 0;
    document.querySelectorAll('img[src*="/avatars/"]').forEach((img) => {
      if (img.closest('#mh-panel')) return;
      if (noteAvatarUrl(img.src)) n++;
    });
    if (n) save();
    return n;
  }
  setInterval(() => scanAvatars(), 10000);
  // 好友的大頭貼：聊天室裡看過他的訊息就有；沒看過就用 Discord 預設頭像
  function avatarOf(f) {
    if (!f.id) return '';
    if (db.avatars?.[f.id]) return db.avatars[f.id];
    try { return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(f.id) >> 22n) % 6n)}.png`; } catch { return ''; }
  }
  // 圓形頭像；沒有 ID 就顯示名字最後一個字
  // 頭像載入失敗（網路或被刪掉）：換成名字最後一個字
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('mh-av')) return;
    const sp = document.createElement('span');
    sp.className = 'mh-av mh-av-t';
    sp.style.cssText = img.style.cssText;
    sp.textContent = img.dataset.ch || '?';
    img.replaceWith(sp);
  }, true);
  // 從畫面上的成員名單抓人：右邊的伺服器成員、私訊列表、好友列表
  // 有自訂頭像的人，頭像網址裡就有 ID；用預設頭像的人抓不到 ID
  function scanMembers() {
    const roots = document.querySelectorAll('[class*="membersWrap"], [class*="members_"], [class*="peopleList"], [class*="privateChannels"], nav[aria-label*="私人"], nav[aria-label*="Private"]');
    const seen = new Map();
    const pick = (el) => {
      if (el.closest('#mh-panel')) return;
      if (el.querySelector('[class*="botTag"]')) return;   // 機器人不算
      const img = el.querySelector('img[src*="/avatars/"], img[class*="avatar"]');
      const nameEl = el.querySelector('[class*="username"]') || el.querySelector('[class*="displayName"]') || el.querySelector('[class*="name_"]') || el.querySelector('[class*="nameAndDecorators"]');
      const name = cleanFriendName((nameEl?.textContent || el.getAttribute('aria-label') || '').split(/[,，]/)[0]);
      if (!name || name.length > 40) return;
      const m = /\/(?:users\/)?(\d{15,21})\/avatars\/|\/avatars\/(\d{15,21})\//.exec(img?.src || '');
      const id = m ? (m[1] || m[2]) : '';
      if (img?.src) noteAvatarUrl(img.src);
      const k = id || name.toLowerCase();
      if (!seen.has(k)) seen.set(k, { name, id });
    };
    roots.forEach((r) => r.querySelectorAll('[class*="member_"], [class*="member__"], [class*="peopleListItem"], [class*="channel_"], li, a[href^="/channels/@me/"]').forEach(pick));
    save();
    const have = friendList();
    return [...seen.values()].filter((p) => !isMe(p.name, p.id)
      && !have.some((f) => (p.id && f.id === p.id) || f.name.toLowerCase() === p.name.toLowerCase()));
  }
  // 匯入的勾選畫面
  function importBoxHtml() {
    const r = state.importList;
    if (!r) return '';
    const withId = r.filter((p) => p.id), noId = r.filter((p) => !p.id);
    return `<div class="mh-card mh-import">
      <div class="mh-row" style="margin-bottom:8px">
        <b>從成員名單找到 ${r.length} 位還沒加入的人</b>
        <a data-act="importClose" style="cursor:pointer;color:#949ba4">${I('close')}</a>
      </div>
      ${r.length ? '' : '<div class="mh-muted">畫面上沒有找到新的人。先在大廳頻道打開右上角的「成員名單」，再按一次匯入。</div>'}
      ${withId.length ? `<div class="mh-igrid">${withId.map((p) => {
        const on = state.importPick.has(p.id);
        return `<div class="mh-iit ${on ? 'on' : ''}" data-act="importToggle" data-arg="${esc(p.id)}">
          <span class="box">${ICON.check}</span>${avatarHtml(p, 32)}<span class="nm">${esc(cleanFriendName(p.name))}</span></div>`;
      }).join('')}</div>
      <div class="mh-row" style="margin-top:10px;justify-content:flex-start">
        ${btn(`{{plus}}加入勾選的 ${state.importPick.size} 位`, 'importAdd', '', state.importPick.size ? 'green' : 'gray')}
        ${btn('全選', 'importAll', '', 'gray mh-sm')}${btn('全不選', 'importNone', '', 'gray mh-sm')}
      </div>` : ''}
      ${noId.length ? `<div class="mh-muted" style="margin-top:10px">這 ${noId.length} 位用的是 Discord 預設頭像，抓不到 ID，要到「設定」用名字和 ID 手動加入：${noId.map((p) => esc(p.name)).join('、')}</div>` : ''}
    </div>`;
  }
  // 送出一個指令，Mudae 的回覆用短訊提示（不再有常駐回覆框）
  async function cmdToast(cmd, label) {
    if (!(await ensureLobby())) return;
    if (!(await sendCmd(cmd))) return;
    if (label) toast(`${label}…`);
    watchReply(cmd, (text) => toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 90)}`));
  }
  function charBodyHtml() {
    const c = state.charQ;
    if (!c) return '<div class="mh-muted">到「查詢」輸入角色名字。</div>';
    if (c.error && !c.data) return `<div class="mh-muted">${esc(c.error)}</div>`;
    const d = c.data;
    if (!d) return `<div class="mh-muted">正在查詢「${esc(c.q)}」，等 Mudae 回覆…</div>`;
    const i = infoOf(d.name);
    const zh = i?.zh || '';
    const serZh = seriesZhOf(d.series) || i?.seriesZh || '';
    const mine = d.owner && myNames().has(d.owner.toLowerCase());
    const stats = [
      d.value != null ? `<span class="mh-ka">${fmt(d.value)} ka</span>` : '',
      d.claimRank != null ? `Claim 排名 #${fmt(d.claimRank)}` : '',
      d.likeRank != null ? `人氣排名 #${fmt(d.likeRank)}` : '',
      d.kind ? `${d.kind}角色` : '',
    ].filter(Boolean).join('<span class="dot">·</span>');
    return `<div class="mh-charpage">
      <div class="art">
        ${d.img ? `<img src="${esc(d.img)}" alt="" data-full="${esc(d.img)}">` : '<div class="ph">?</div>'}
        ${d.pages ? `<div class="nav">
          <button class="mh-navbtn" data-act="charGo" data-arg="1" ${d.page > 1 ? '' : 'disabled'} title="第一張">${ICON.first}</button>
          <button class="mh-navbtn" data-act="charPrev" ${d.hasNav ? '' : 'disabled'} title="上一張">${ICON.prev}</button>
          <span class="pg"><input type="text" inputmode="numeric" data-bind="charJump" value="${d.page}" title="輸入張數後按 Enter">/ ${d.pages}</span>
          <button class="mh-navbtn" data-act="charNext" ${d.hasNav ? '' : 'disabled'} title="下一張">${ICON.next}</button>
          <button class="mh-navbtn" data-act="charGo" data-arg="${d.pages}" ${d.page < d.pages ? '' : 'disabled'} title="最後一張">${ICON.last}</button></div>` : ''}
      </div>
      <div class="info">
        <div class="nm">${esc(zh || d.name)}</div>
        ${zh ? `<div class="sub">${esc(d.name)}</div>` : ''}
        ${d.series ? `<div class="ser"><a data-act="imaSeries" data-arg="${esc(d.series)}" class="mh-link">${esc(serZh || d.series)}</a></div>` : ''}
        <div class="stats">${stats}</div>
        <div class="own">${d.owner
          ? `<span class="${mine ? 'mh-ownby' : 'mh-owner'}">${mine ? I('check') + '你的角色' : I('heart') + esc(d.owner) + ' 的角色'}</span>`
          : '<span class="mh-free">還沒被 claim</span>'}</div>
        <div class="acts">
          ${mine && d.pages > 1 ? btn(`{{star}}設第 ${d.page} 張為封面`, 'charCover', '', 'mh-gold') : ''}
          ${mine ? btn('{{heart}}設為最愛角色', 'charFav', '', '') : ''}
          ${mine ? '' : wlButtons(d.name)}
        </div>
      </div>
    </div>`;
  }
  function renderCharBody() {
    const el = document.getElementById('mh-charbody');
    if (el) el.innerHTML = charBodyHtml();
  }
  // 去掉名字後面黏到的 Discord 標籤（@帳號、OW/APP 之類）
  function cleanFriendName(name) {
    let n = String(name || '').split('@')[0].split('\n')[0].trim();
    n = n.replace(/(?<=[^\sA-Z])(?:APP|BOT|OP|OW|OWNER|MOD|ADMIN)$/, '').trim();
    return n || String(name || '').trim();
  }
  function avatarHtml(f, size = 28) {
    const u = f && avatarOf(f);
    const st = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.45)}px`;
    return u ? `<img class="mh-av" src="${esc(u)}" alt="" style="${st}" data-ch="${esc([...(f?.name || '?')].slice(-1)[0])}">`
      : `<span class="mh-av mh-av-t" style="${st}">${esc([...(f?.name || '?')].slice(-1)[0])}</span>`;
  }
  // 用名字找人（好友名字、好友的 Mudae 名字都算）
  function personByName(name) {
    const n = String(name || '').replace(/^@/, '').trim().toLowerCase();
    if (!n) return null;
    const f = friendList().find((x) => x.name.toLowerCase() === n);
    if (f) return f;
    for (const [key, fb] of Object.entries(db.friendBags || {})) {
      if ((fb.mudaeName || '').toLowerCase() === n) return { id: /^\d+$/.test(key) ? key : '', name: fb.name };
    }
    return null;
  }
  // 訊息的「指紋」：文字＋按鈕／圖片數量。有人按反應、圖片載完這類不影響內容的變動就跳過，不用 8 個檢查全部重跑
  const liPrint = new WeakMap();
  function flush() {
    const items = [...pending];
    pending.clear();
    for (const li of items) {
      if (!li.isConnected) continue;
      const fp = `${li.id}|${li.textContent.length}|${li.textContent.slice(-200)}|${li.querySelectorAll('button,[role="button"],img').length}|${li.querySelectorAll('button[disabled],[aria-disabled="true"]').length}|${[...li.querySelectorAll('[class*="embed"] img,[class*="imageWrapper"] img')].map((x) => (x.getAttribute('src') || '').slice(0, 40)).join(',')}`;
      if (liPrint.get(li) === fp) continue;
      liPrint.set(li, fp);
      try { rememberAvatar(li); } catch { /* 頭像抓不到不影響其他功能 */ }
      try { noteMine(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkQuery(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkReplies(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkTuto(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkTowerAsk(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkBadgeAsk(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkSphere(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkTower(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkSmall(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkTrade(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      dmAutoScanSoon();
      try { parseMessage(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
    }
  }
  new MutationObserver((muts) => {
    for (const m of muts) {
      const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (!t || t.id === 'mh-toast' || t.closest?.('#mh-panel')) continue;
      // 文字變動只看訊息裡面的（「正在輸入」、時間這些跳過）
      if ((m.type === 'characterData' || m.type === 'attributes') && !t.closest?.('li[id^="chat-messages-"]')) continue;
      // 圖片換網址：只在意卡片大圖（模糊預覽圖載完會換成真的網址）
      if (m.type === 'attributes' && !t.closest?.('[class*="embed"],[class*="imageWrapper"]')) continue;
      const li = t.closest?.('li[id^="chat-messages-"]');
      if (li) pending.add(li);
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches?.('li[id^="chat-messages-"]')) pending.add(n);
        else n.querySelectorAll?.('li[id^="chat-messages-"]').forEach((x) => pending.add(x));
      }
    }
    // 最多等 0.35 秒就讀（以前每次畫面一動就重新計時，Discord 畫面一直在動時，訊息會被拖好幾秒才讀到）
    if (pending.size && !flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 100);
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['src'] });


  // =====================================================================
  //  查詢（$im / $imaor）：送出指令後，把 Mudae 的回覆顯示在彈出視窗
  // =====================================================================
  const query = { active: false, since: 0, cmd: '', msgId: null, timer: null };

  function queryModal() {
    let m = document.getElementById('mh-query');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'mh-query';
    m.innerHTML = `
      <div class="mh-qbox">
        <div class="mh-qhd">
          <span class="mh-qtitle"></span>
          <span>
            <a class="mh-qlink" data-q="jump">跳到訊息</a>
            <button class="mh-qx" data-q="close" title="關閉（Esc）">${ICON.close}</button>
          </span>
        </div>
        <div class="mh-qbody"></div>
      </div>`;
    m.addEventListener('click', (e) => {
      if (e.target === m) { closeQuery(); return; }
      const li = query.msgId && document.querySelector(`li[id$="-${query.msgId}"]`);
      const q = e.target.closest('[data-q]');
      if (q) {
        if (q.dataset.q === 'close') closeQuery();
        else if (q.dataset.q === 'jump') {
          if (li) { li.scrollIntoView({ block: 'center' }); closeQuery(); } else toast('找不到原本的訊息');
        }
        return;
      }
      // 點了複製出來的按鈕 → 去點原訊息上同一顆按鈕（翻頁等）
      const cb = e.target.closest('.mh-qacc button, .mh-qacc [role="button"]');
      if (cb) {
        e.preventDefault();
        e.stopPropagation();
        if (!li) { toast('找不到原本的訊息（可能被捲走了）'); return; }
        const idx = [...m.querySelectorAll('.mh-qacc button, .mh-qacc [role="button"]')].indexOf(cb);
        const orig = clickables(li)[idx];
        if (orig) orig.click(); else toast('這顆按鈕按不了');
        return;
      }
      // 連結、圖片等其他東西不要有反應
      if (e.target.closest('.mh-qbody a')) e.preventDefault();
    }, true);
    document.body.appendChild(m);
    return m;
  }

  // 訊息下方的區塊（embed + 按鈕 + 反應）
  const accessoriesOf = (li) => li.querySelector('[id^="message-accessories-"]');
  const clickables = (li) => {
    const acc = accessoriesOf(li);
    return acc ? [...acc.querySelectorAll('button, [role="button"]')] : [];
  };

  function setQueryBody(html) {
    const m = queryModal();
    m.querySelector('.mh-qbody').innerHTML = html;
  }

  function closeQuery() {
    query.active = false;
    clearTimeout(query.timer);
    document.getElementById('mh-query')?.remove();
  }

  async function runQuery(cmd) {
    if (!(await ensureLobby())) return;
    if (rolling) { toast('連抽中，先按停止或 Esc'); return; }
    Object.assign(query, { active: true, since: Date.now(), cmd, msgId: null });
    // $im：打開面板裡的角色頁（不再用彈出視窗）
    if (/^\$im\s/i.test(cmd)) {
      state.charQ = { q: cmd.replace(/^\$im\s+/i, ''), data: null, error: '' };
      if (state.view !== 'char') navTo('char');
      render();
      if (!(await sendCmd(cmd))) { query.active = false; state.charQ.error = '指令送不出去'; render(); return; }
      db.queries = [cmd, ...(db.queries || []).filter((x) => x !== cmd)].slice(0, 12);
      save();
      clearTimeout(query.timer);
      query.timer = setTimeout(() => {
        if (query.active && !query.msgId && state.charQ) { state.charQ.error = '15 秒內沒收到 Mudae 的回覆，可能名字打錯了。'; if (state.view === 'char') render(); }
      }, 15000);
      return;
    }
    const m = queryModal();
    m.querySelector('.mh-qtitle').textContent = cmd;
    setQueryBody('<div class="mh-muted">等待 Mudae 回覆…</div>');
    if (!(await sendCmd(cmd))) { closeQuery(); return; }
    db.queries = [cmd, ...(db.queries || []).filter((x) => x !== cmd)].slice(0, 12);
    save();
    clearTimeout(query.timer);
    query.timer = setTimeout(() => {
      if (query.active && !query.msgId) setQueryBody('<div class="mh-muted">15 秒內沒收到 Mudae 的回覆，可能名字打錯或頻道不對。</div>');
    }, 15000);
  }

  function renderQueryFrom(li) {
    const m = document.getElementById('mh-query');
    if (!m) return;
    const body = m.querySelector('.mh-qbody');
    const scroll = body.scrollTop;
    body.innerHTML = '';
    const ct = li.querySelector('[id^="message-content-"]');
    const acc = accessoriesOf(li);
    const ctText = textOf(ct);
    const realText = ctText.replace(/\((edited|已編輯|已编辑)\)/gi, '').trim();
    if (ct && realText && realText !== query.cmd) body.appendChild(ct.cloneNode(true));
    if (acc) { const c = acc.cloneNode(true); c.classList.add('mh-qacc'); body.appendChild(c); }
    else embedRoots(li).forEach((r) => body.appendChild(r.cloneNode(true)));
    body.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id'));
    // 反應的「新增反應」按鈕之類的不需要
    body.querySelectorAll('[class*="reactionBtn"],[class*="addReaction"]').forEach((e) => { e.style.display = 'none'; });
    body.scrollTop = scroll;
  }

  // 等某個指令的 Mudae 回覆
  const replyWatch = [];
  const replySeen = new Set();
  function watchReply(cmd, cb) {
    const w = { since: Date.now(), cmd, cb };
    replyWatch.push(w);
    setTimeout(() => { const i = replyWatch.indexOf(w); if (i >= 0) replyWatch.splice(i, 1); }, 15000);
    // Mudae 有時在送出流程跑完前就回了：看一下剛剛收到、還沒被認領的回覆
    const now = Date.now();
    for (const r of recentBot.filter((x) => now - x.at < 15000)) if (r.li.isConnected) checkReplies(r.li);
  }
  // 最近收到、還沒被認領的 Mudae 訊息（等回覆的人晚一步才開始等時用）
  const recentBot = [];
  function rememberBot(li) {
    if (recentBot.some((x) => x.li === li)) return;
    recentBot.push({ li, at: Date.now() });
    while (recentBot.length > 15) recentBot.shift();
  }
  function noteMine(li) {
    if (isBotMsg(li)) return;
    const t = textOf(li.querySelector('[id^="message-content-"]')).trim().toLowerCase();
    if (!t.startsWith('$')) return;
    const e = mySent.find((x) => x.cmd === t && Date.now() - x.at < 20000 && !(x.li && x.li !== li && x.li.isConnected));
    if (!e) return;
    e.li = li;   // Discord 送出中／送出後會換一次訊息，舊的不在畫面上了就讓新的接手
    myMsgIds.add(li.id);
    // 記住自己在聊天室裡顯示的名字（伺服器暱稱可能跟帳號名不同），之後自己手打的指令也認得出來
    const who = authorOf(li);
    const a = acct(currentAccount());
    if (who && !(a.chatNames || []).includes(who)) { a.chatNames = [...(a.chatNames || []), who].slice(-5); save(); }
  }
  function isMyMsg(li) {
    if (myMsgIds.has(li.id)) return true;
    const me = myUserId();
    if (me) { const aid = authorIdOf(li); if (aid) return aid === me; }
    const a = db.accounts[currentAccount()];
    const who = authorOf(li).toLowerCase();
    return !!who && [currentAccount(), a?.mudaeName, ...(a?.chatNames || [])].filter(Boolean).some((n) => n.toLowerCase() === who);
  }
  // 這則 Mudae 訊息上面最近的一個指令（Mudae 的回覆一定在它回的指令下面）
  function cmdAboveInfo(li) {
    let cur = li.previousElementSibling;
    for (let k = 0; cur && k < 20; k++, cur = cur.previousElementSibling) {
      const t = textOf(cur.querySelector?.('[id^="message-content-"]'));
      if (t && t.startsWith('$') && !isBotMsg(cur)) return { text: t.trim(), mine: isMyMsg(cur), li: cur };
    }
    return null;
  }
  const cmdAbove = (li) => cmdAboveInfo(li)?.text || null;
  function checkReplies(li) {
    if (replySeen.has(li.id)) return;
    if (!replyWatch.length) { if (isBotMsg(li)) rememberBot(li); return; }
    // 對到正確的指令：有些指令 Mudae 只按 ✅ 不回訊息，不能照順序配
    const info = cmdAboveInfo(li);
    if (info && !info.mine) return;   // 回的是別人的指令
    const above = info?.text;
    const lc = above?.toLowerCase();
    let wi = 0;
    if (above) {
      wi = replyWatch.findIndex((x) => x.cmd.toLowerCase() === lc);   // 先找一模一樣的指令
      if (wi < 0) wi = replyWatch.findIndex((x) => lc.startsWith(x.cmd.toLowerCase() + ' '));   // 只記指令名稱的（例如 $c）
    }
    if (wi < 0) { if (isBotMsg(li)) rememberBot(li); return; }   // 是在回別人的指令，或還沒開始等
    const w = replyWatch[wi];
    const ts = msgTime(li);
    if (ts && ts < w.since - 3000) return;
    const ct = textOf(li.querySelector('[id^="message-content-"]'));
    const emb = embedRoots(li).map(readEmbed);
    const text = [ct, ...emb.map((e) => [e.author, e.title, e.desc, e.footer].filter(Boolean).join('\n'))]
      .filter(Boolean).join('\n').trim();
    if (!text || text === w.cmd) return;
    if (!isBotMsg(li)) return;   // 只收 Mudae 的回覆，大廳裡別人講話不算
    replySeen.add(li.id);
    replyWatch.splice(wi, 1);
    try { w.cb(text); } catch (e) { console.warn('[Mudae 小助手]', e); }
  }

  function showWarn(title, text) {
    document.getElementById('mh-warn')?.remove();
    const m = document.createElement('div');
    m.id = 'mh-warn';
    m.innerHTML = `<div class="mh-wbox">
        <div class="mh-whd">${I('alert')}${esc(title)}可能滿了</div>
        <div class="mh-wbody">${esc(text).replace(/\n/g, '<br>')}</div>
        <div class="mh-wft"><button class="mh-btn" data-w="ok">知道了</button></div>
      </div>`;
    m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-w]')) m.remove(); });
    document.body.appendChild(m);
  }

  function checkQuery(li) {
    if (!query.active) return;
    const id = li.id.split('-').pop();
    const isChar = /^\$im\s/i.test(query.cmd || '');
    if (query.msgId) { if (id === query.msgId) (isChar ? readCharFrom(li) : renderQueryFrom(li)); return; }
    if (Date.now() - query.since > 20000) return;
    const ts = msgTime(li);
    if (ts && ts < query.since - 3000) return;
    const hasEmbed = embedRoots(li).length > 0;
    const ct = textOf(li.querySelector('[id^="message-content-"]'));
    const isBotText = !!li.querySelector('[class*="botTag"]') && ct && ct !== query.cmd;
    if (!hasEmbed && !isBotText) return;
    query.msgId = id;
    if (isChar) readCharFrom(li); else renderQueryFrom(li);
  }

  // ===== 角色頁：把 Mudae 的 $im 結果整理成中文 =====
  function readCharFrom(li) {
    if (!state.charQ) return;
    const e = embedRoots(li)[0];
    if (!e) {
      // 沒有 embed：通常是「找不到」之類的文字回覆
      const t = textOf(li.querySelector('[id^="message-content-"]'));
      state.charQ.error = /no result|not found|找不到|aucun/i.test(t) ? '找不到這個角色，換個名字試試。' : `Mudae：${t}`;
      if (state.view === 'char') render();
      return;
    }
    const em = readEmbed(e);
    const lines = (em.desc || '').split('\n').map((x) => x.trim()).filter(Boolean);
    const d = { msgId: li.id.split('-').pop(), name: em.author || em.title || state.charQ.q, series: '', kind: '', value: null,
      claimRank: null, likeRank: null, owner: '', page: null, pages: null, img: '', extra: [] };
    for (const ln of lines) {
      let m;
      if ((m = /(animanga|game)\s*roulette\s*[·・.]?\s*([\d,]+)?/i.exec(ln))) { d.kind = /game/i.test(m[1]) ? '遊戲' : '動漫'; if (m[2]) d.value = toNum(m[2]); continue; }
      if ((m = /claim rank\s*:?\s*#?([\d,]+)/i.exec(ln))) { d.claimRank = toNum(m[1]); continue; }
      if ((m = /like rank\s*:?\s*#?([\d,]+)/i.exec(ln))) { d.likeRank = toNum(m[1]); continue; }
      if ((m = /^([\d,]+)\s*(?:ka|:kakera)/i.exec(ln)) && d.value == null) { d.value = toNum(m[1]); continue; }
      if (!d.series && !/rank|roulette|wish|belongs|claimed|kakera|\$/i.test(ln)) { d.series = ln.replace(/:[\w~]+:/g, '').trim(); continue; }
      d.extra.push(ln);
    }
    const ft = em.footer || '';
    let m;
    if ((m = /belongs to\s+(.+?)(?:\s*~~|\s*[·|]|$)/i.exec(ft))) d.owner = m[1].trim();
    if ((m = /(\d+)\s*\/\s*(\d+)/.exec(ft))) { d.page = +m[1]; d.pages = +m[2]; }
    const img = e.querySelector('[class*="embedImage"] img, [class*="embedThumbnail"] img, [class*="imageWrapper"] img, img[class*="embedImage"]');
    d.img = img?.src || '';
    d.hasNav = navButtonsOf(li).length >= 2;
    const first = !state.charQ.data;
    if (first && d.img && d.owner && myNames().has(d.owner.toLowerCase())) setCover(d.name, d.img);
    state.charQ.data = d;
    state.charQ.error = '';
    if (state.view === 'char') renderCharBody();
  }
  // 訊息下方的翻頁按鈕（Mudae 的箭頭）：先找按鈕，沒有就找表情反應
  function navButtonsOf(li) {
    const acc = accessoriesOf(li);
    if (!acc) return [];
    const isLink = (b) => b.tagName === 'A' || !!b.closest('a[href]') || !!b.querySelector('a[href]')
      || /link|連結|launch/i.test(b.getAttribute('aria-label') || '') || !!b.querySelector('[class*="launch"], [class*="link"]');
    const btns = [...acc.querySelectorAll('button, a[role="button"]')]
      .filter((b) => !b.closest('article,[class*="embed"],[class*="reaction"]') && !isLink(b));
    if (btns.length) return btns.slice(0, 2);   // Mudae：第一顆上一張、第二顆下一張
    return [...acc.querySelectorAll('[class*="reaction_"]')].map((r) => r.querySelector('[role="button"]') || r);
  }
  function charFlip(dir) {
    const d = state.charQ?.data;
    const li = d && document.querySelector(`li[id$="-${d.msgId}"]`);
    if (!li) { toast('原本的訊息不在畫面上了，再查一次'); return; }
    const b = navButtonsOf(li);
    const t = dir < 0 ? b[0] : b[1];
    if (!t) { toast('這個角色只有一張圖'); return; }
    query.active = true;   // 繼續看這則訊息的更新
    t.click();
  }

  function clickHaremNext() {
    const a = acct(currentAccount());
    const id = a.harem?.msgId;
    const li = id && document.querySelector(`li[id$="-${id}"]`);
    if (!li) { toast('找不到背包訊息，請先按「更新背包」'); return; }
    // Mudae 的翻頁是訊息下方的按鈕（這個伺服器用角色頭像當圖示），最後一顆 = 下一頁
    const comps = [...li.querySelectorAll('button')].filter((b) =>
      !b.closest('[role="toolbar"],[class*="buttonContainer"],[class*="embed"],[class*="reaction"]'));
    let target = comps[comps.length - 1];
    if (!target) {
      const reacts = [...li.querySelectorAll('[class*="reaction_"]')];
      const r = reacts[reacts.length - 1];
      target = r && (r.querySelector('[role="button"]') || r);
    }
    if (!target) { toast('找不到翻頁按鈕，請直接點訊息下方右邊那顆'); return; }
    capture.harem = { until: Date.now() + 5 * 60 * 1000, account: currentAccount(), msgId: id, startedAt: 0 };
    target.click();
  }

  // 除錯：檢查頁面結構
  function diagnose() {
    const lis = [...document.querySelectorAll('li[id^="chat-messages-"]')];
    const cls = (li) => [...new Set([...li.querySelectorAll('*')].flatMap((e) => [...e.classList])
      .filter((c) => /embed|button|reaction|component|article/i.test(c)))].slice(0, 40);
    return {
      版本: '17.3',
      本機索引: BGM ? `已載入（${Object.keys(BGM.c).length} 個角色）` : '沒有載入',
      目前帳號: currentAccount(),
      偵測帳號: detectAccount(),
      訊息數: lis.length,
      embed描述數: document.querySelectorAll('[class*="embedDescription"]').length,
      article數: document.querySelectorAll('li[id^="chat-messages-"] article').length,
      最後兩則訊息的class: lis.slice(-2).map(cls),
    };
  }
  function scanAll() {
    seenSig.clear();
    document.querySelectorAll('li[id^="chat-messages-"]').forEach((li) => {
      try { parseMessage(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
    });
  }

  // =====================================================================
  //  介面
  // =====================================================================
  const state = { view: 'home', viewAcc: '', bagSearch: '', bagSort: 'value', hist: [] };
  // 每一頁各自記住捲到哪裡（用比例記，清單變長變短也會回到差不多的地方）
  const scrollKey = (v = state.view) => (v === 'fbag' || v === 'fwish' ? `${v}:${state.friendKey || ''}` : v);
  function rememberScroll() {
    const body = panel?.querySelector('.mh-body');
    if (!body) return;
    const max = body.scrollHeight - body.clientHeight;
    state.viewScroll = state.viewScroll || {};
    state.viewScroll[scrollKey()] = { top: body.scrollTop, ratio: max > 0 ? body.scrollTop / max : 0 };
  }
  function navTo(view) {
    if (state.view !== view) {
      const body = panel?.querySelector('.mh-body');
      rememberScroll();
      state.hist.push(state.view);
      state.histScroll = state.histScroll || [];
      state.histScroll.push(body ? body.scrollTop : 0);
      state.pendingScroll = { key: view };     // 回到這頁上次看到的位置（第一次來就從最上面）
    }
    if (state.hist.length > 20) { state.hist.shift(); state.histScroll.shift(); }
    state.view = view;
  }

  const CSS = `
  #mh-launch{position:fixed;z-index:99998;right:22px;bottom:90px;width:54px;height:54px;border-radius:50%;
    background:#5865f2;color:#fff;font-size:26px;border:0;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.45)}
  #mh-launch:hover{background:#4752c4}
  #mh-launch .mh-ico{width:32px;height:32px;display:block;margin:auto}
  #mh-panel{position:fixed;z-index:99999;inset:0;width:auto;height:auto;
    display:flex;flex-direction:column;background:#2b2d31;
    font-family:"Microsoft JhengHei UI","Noto Sans TC",sans-serif;color:#dbdee1;font-size:15px;line-height:1.45;
    animation:mh-in .16s ease-out;transform-origin:bottom right}
  #mh-panel.mh-win{inset:auto;top:60px;right:80px;width:620px;max-width:calc(100vw - 40px);height:calc(100vh - 80px);max-height:calc(100vh - 20px);
    border:1px solid #1e1f22;border-radius:14px;box-shadow:0 12px 36px rgba(0,0,0,.6);overflow:hidden}
  #mh-panel.mh-win .mh-hd{cursor:move;padding:10px 14px}
  #mh-panel.mh-win .mh-body{padding:14px}
  #mh-panel.mh-win .mh-nav{font-size:13px;padding:4px 8px}
  /* ===== 小視窗：排得緊一點 ===== */
  #mh-panel.mh-win .mh-chips{gap:6px}
  #mh-panel.mh-win .mh-chip{padding:6px 7px}
  #mh-panel.mh-win .mh-chip b,#mh-panel.mh-win .mh-chip .mh-cd{font-size:14px}
  #mh-panel.mh-win .mh-chip .mh-muted{font-size:11px}
  #mh-panel.mh-win .mh-list{grid-template-columns:1fr !important}
  #mh-panel.mh-win .mh-thumb{width:54px;height:74px}
  #mh-panel.mh-win .mh-item{padding:8px 10px}
  #mh-panel.mh-win .mh-tradebar{padding:10px 12px;bottom:-14px}
  #mh-panel.mh-win .mh-tradebar .mh-btn{padding:7px 8px;font-size:13px}
  #mh-panel.mh-win .mh-tradebar > div:first-child{margin-bottom:6px !important}
  #mh-panel.mh-win .mh-tradebar select{min-width:0 !important;width:130px}
  #mh-panel.mh-win .mh-tradebar input[data-bind="tradeToText"]{width:130px}
  #mh-panel.mh-win .mh-tradebar input[data-bind="bagTradeKa"]{width:132px !important}
  #mh-panel.mh-win .mh-picks{min-height:62px;padding:2px 0 2px}
  #mh-panel.mh-win .mh-pick{width:42px}
  #mh-panel.mh-win .mh-pick .t{width:42px;height:58px}
  #mh-panel.mh-win .mh-sortbar .mh-btn{padding:6px 8px;font-size:13px}
  #mh-panel.mh-win .mh-tile{padding:12px}
  #mh-panel.mh-win .mh-grid{gap:6px}
  #mh-panel .mh-nav{color:#dbdee1;background:#2b2d31}
  #mh-panel .mh-nav:hover{background:#5865f2}
  @keyframes mh-in{from{opacity:0;transform:scale(.97)}to{opacity:1;transform:none}}
  #mh-panel.mh-hidden{display:none}
  #mh-panel .mh-hd{display:flex;align-items:center;gap:10px;padding:12px 24px;border-bottom:1px solid #1e1f22;user-select:none;background:#232428}
  #mh-panel .mh-hd .mh-title{font-weight:700;font-size:18px;flex:1}
  #mh-panel .mh-hd .mh-acc{font-size:13px;background:#1e1f22;padding:3px 10px;border-radius:12px;color:#b5bac1;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #mh-panel .mh-ic{background:none;border:0;color:#b5bac1;cursor:pointer;width:34px;height:34px;padding:0;border-radius:6px;
    display:inline-flex;align-items:center;justify-content:center;flex:none;transition:background .12s,color .12s}
  #mh-panel .mh-ic svg{width:20px;height:20px;display:block}
  #mh-panel .mh-ic:hover{background:#35373c;color:#dbdee1}
  #mh-panel .mh-body{flex:1;overflow-y:auto;padding:20px 28px 40px}
  #mh-panel .mh-wrap{max-width:1400px;margin:0 auto;position:relative}
  /* 背包、祈願、排行榜、作品：一樣改成直式大圖卡片 */
  #mh-panel .mh-list.mh-gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px}
  #mh-panel .mh-gallery > .mh-item.mh-char{position:relative;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:0;padding:0;
    background:#2b2d31;border:2px solid #3f4147;border-radius:12px;overflow:hidden;transition:transform .15s,box-shadow .15s}
  #mh-panel .mh-gallery > .mh-item.mh-char:hover{transform:translateY(-3px);box-shadow:0 10px 24px rgba(0,0,0,.45);border-color:#5c5f66}
  #mh-panel .mh-gallery > .mh-item > .mh-thumb{width:100%;height:auto;aspect-ratio:2/3;border-radius:0;font-size:40px}
  #mh-panel .mh-gallery > .mh-item > .mh-thumb img{width:100%;height:100%;object-fit:cover}
  #mh-panel .mh-gallery > .mh-item > div:nth-child(2){padding:8px 10px 10px;min-width:0}
  #mh-panel .mh-gallery > .mh-item > div:nth-child(2) .n:first-child{font-size:15px}
  #mh-panel .mh-gallery > .mh-item > div:nth-child(2) .mh-muted{font-size:12px}
  #mh-panel .mh-gallery > .mh-item > div:last-child:not(:nth-child(2)){position:absolute;top:8px;right:8px;left:8px;display:flex;flex-direction:column;
    align-items:flex-end;gap:5px;text-align:right;pointer-events:none}
  #mh-panel .mh-gallery > .mh-item > div:last-child:not(:nth-child(2)) > *{pointer-events:auto;background:rgba(17,18,20,.85);border-radius:999px;padding:3px 9px;margin:0}
  #mh-panel .mh-gallery > .mh-item > div:last-child:not(:nth-child(2)) .mh-ka{font-size:13px;font-weight:800}
  #mh-panel .mh-gallery > .mh-item > div:last-child:not(:nth-child(2)) .mh-mini{font-size:12px}
  #mh-panel .mh-gallery > .mh-item > div:last-child:not(:nth-child(2)) > .mh-row{background:transparent;padding:0;gap:4px}
  #mh-panel .mh-gallery > .mh-item > div:last-child:not(:nth-child(2)) > .mh-row > *{background:rgba(17,18,20,.85)}
  #mh-panel .mh-gallery .mh-pinbtn{opacity:0;transition:opacity .15s;cursor:pointer;color:#dbdee1 !important;border:none}
  #mh-panel .mh-gallery > .mh-item:hover .mh-pinbtn{opacity:1}
  #mh-panel .mh-gallery .mh-pinbtn:hover{background:#3a2f17 !important}
  #mh-panel .mh-pinbtn{position:relative;padding:4px 6px !important}
  #mh-panel .mh-pinbtn[data-tip]:hover::after{content:attr(data-tip);position:absolute;right:calc(100% + 6px);top:50%;transform:translateY(-50%);
    white-space:nowrap;background:#111214;color:#dbdee1;font-size:12px;padding:4px 8px;border-radius:6px;box-shadow:0 4px 12px rgba(0,0,0,.4);z-index:20;pointer-events:none}
  #mh-panel .mh-gallery .mh-rk{display:inline-block;width:auto !important;min-width:0 !important;margin-right:6px}
  /* 價值等級：金、紫、彩色框 */
  #mh-panel .mh-gallery > .mh-item.mh-f1,#mh-panel .mh-rcard.mh-f1{border:3px solid transparent !important;background:linear-gradient(#2b2d31,#2b2d31) padding-box,linear-gradient(135deg,#ffffff 0%,#8e97a6 18%,#f2f5f9 38%,#5f6878 58%,#dfe4ec 78%,#9aa3b1 100%) border-box !important;box-shadow:0 0 0 1px rgba(255,255,255,.08),0 0 20px -6px #c9d1dc}
  #mh-panel .mh-gallery > .mh-item.mh-f2,#mh-panel .mh-rcard.mh-f2{border:3px solid transparent !important;background:linear-gradient(#2b2d31,#2b2d31) padding-box,linear-gradient(135deg,#fff6c2 0%,#d6a23a 24%,#ffeeb0 46%,#a8741c 70%,#f7d978 100%) border-box !important;box-shadow:0 0 0 1px rgba(255,220,120,.12),0 0 22px -6px #f0c14b}
  #mh-panel .mh-gallery > .mh-item.mh-f3,#mh-panel .mh-rcard.mh-f3{border:3px solid transparent !important;background:linear-gradient(#2b2d31,#2b2d31) padding-box,linear-gradient(135deg,#f1dcff 0%,#9b5de5 22%,#e7c6ff 42%,#5b2a9a 64%,#c99bff 84%,#7a3fc9 100%) border-box !important;box-shadow:0 0 0 1px rgba(200,160,255,.12),0 0 22px -6px #a06bff}
  #mh-panel .mh-gallery > .mh-item.mh-rainbow{border:3px solid transparent !important;background:linear-gradient(#2b2d31,#2b2d31) padding-box,conic-gradient(from var(--mh-rb-a),#ffc8ec,#d7b8ff,#a9dcff,#b6ffe0,#fff6a6,#ffcfa8,#ffc8ec,#d7b8ff,#a9dcff,#b6ffe0,#fff6a6,#ffcfa8,#ffc8ec) border-box !important;box-shadow:0 0 18px -8px #d7b8ff;animation:mh-rbspin 6s linear infinite !important}
  #mh-panel .mh-gallery > .mh-item.mh-own{background:#2b2d31 !important;border-color:#3ba55d}
  #mh-panel .mh-gallery > .mh-item.mh-picked{border-color:#9b7bd4 !important;box-shadow:0 0 0 2px #9b7bd4,0 0 18px -4px #9b7bd4}
  #mh-panel .mh-gallery > .mh-item.mh-picked > .mh-thumb::after{content:'✓';position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
    font-size:54px;font-weight:800;color:#fff;background:rgba(59,165,93,.35)}
  #mh-panel .mh-gallery > .mh-item > .mh-thumb{position:relative}
  #mh-panel.mh-win .mh-list.mh-gallery{grid-template-columns:repeat(auto-fill,minmax(120px,1fr)) !important;gap:10px}
  #mh-panel.mh-win .mh-wantbar > div:nth-child(2){display:flex}
  #mh-panel .mh-rtcd{font-size:13px;font-weight:600;color:#949ba4}
  #mh-panel .mh-wlrow{margin-top:6px}
  #mh-panel .mh-wlrow .mh-wl{display:flex;gap:6px;width:100%}
  #mh-panel .mh-wlrow .mh-wl > *{flex:1;display:inline-flex;align-items:center;justify-content:center;margin:0;padding:5px 4px}
  #mh-panel .mh-wantline{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:6px 0;font-size:13px}
  #mh-panel .mh-wantchip{display:inline-flex;align-items:center;gap:5px;background:#1e1f22;border:1px solid #8f7234;color:#f3dfa6;border-radius:999px;padding:2px 10px 2px 2px}
  #mh-panel .mh-wantchip img{width:22px;height:22px;border-radius:50%;object-fit:cover}
  #mh-panel .mh-wantline .mh-gamechk{font-size:13px;padding:2px 8px}
  #mh-panel .mh-wanttag{font-size:12px;font-weight:700;display:inline-flex;align-items:center}
  #mh-panel .mh-wanttag.wish{color:#f0b232}
  #mh-panel .mh-wanttag.like{color:#eb459e}
  /* 角色頁：圖片＋簡單的文字，不要一格一格的框 */
  #mh-panel .mh-charpage{display:flex;gap:28px;align-items:flex-start;flex-wrap:wrap;padding:6px 2px}
  #mh-panel .mh-charpage .art{width:min(300px,100%);flex:none}
  #mh-panel .mh-charpage .art img{width:100%;border-radius:12px;display:block;cursor:zoom-in;box-shadow:0 10px 30px rgba(0,0,0,.45)}
  #mh-panel .mh-charpage .art .ph{aspect-ratio:2/3;border-radius:12px;background:#1e1f22;display:flex;align-items:center;justify-content:center;font-size:48px;color:#4e5058}
  #mh-panel .mh-charpage .nav{display:flex;align-items:center;justify-content:center;gap:16px;margin-top:10px;color:#b5bac1;font-variant-numeric:tabular-nums}
  #mh-panel .mh-charpage .nav{gap:2px !important}
  #mh-panel .mh-charpage .nav .pg{display:inline-flex;align-items:center;gap:6px;margin:0 6px;color:#949ba4}
  #mh-panel .mh-charpage .nav .pg input{width:46px;padding:4px 0;text-align:center;background:#1e1f22;border:1px solid transparent;border-radius:6px;
    color:#f2f3f5;font-size:15px;font-variant-numeric:tabular-nums}
  #mh-panel .mh-charpage .nav .pg input:focus{border-color:#8f7234;outline:none}
  #mh-panel .mh-charpage .nav .mh-navbtn{width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;padding:0}
  #mh-panel .mh-charpage .nav .mh-navbtn svg{width:18px;height:18px}
  #mh-panel .mh-navbtn{border:0;background:transparent;color:#dbdee1;font-size:18px;width:36px;height:36px;border-radius:50%;cursor:pointer}
  #mh-panel .mh-navbtn:hover{background:#35373c}
  #mh-panel .mh-navbtn:disabled{opacity:.3;cursor:default}
  #mh-panel .mh-charpage .info{flex:1;min-width:240px;padding-top:4px}
  #mh-panel .mh-charpage .nm{font-size:30px;font-weight:800;color:#f2f3f5;line-height:1.15}
  #mh-panel .mh-charpage .sub{color:#949ba4;margin-top:2px}
  #mh-panel .mh-charpage .ser{margin-top:10px;font-size:16px}
  #mh-panel .mh-charpage .stats{margin-top:14px;color:#dbdee1;font-size:15px;display:flex;flex-wrap:wrap;align-items:center}
  #mh-panel .mh-charpage .stats .dot{margin:0 10px;color:#4e5058}
  #mh-panel .mh-charpage .stats .mh-ka{font-size:15px}
  #mh-panel .mh-charpage .own{margin-top:10px;font-size:15px}
  #mh-panel .mh-charpage .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:18px}
  #mh-panel .mh-charpage .acts .mh-btn{width:auto;padding:8px 16px}
  #mh-panel .mh-btn.mh-gold{background:linear-gradient(135deg,#e0bd6a,#a07c2e);color:#1d1a14;font-weight:800}
  #mh-panel .mh-charpage .acts .mh-wl{display:flex;gap:8px}
  #mh-panel .mh-charpage .acts .mh-wl > *{padding:8px 14px;font-size:14px}
  #mh-panel .mh-tbar{height:6px;border-radius:99px;background:#1e1f22;margin-top:10px;overflow:hidden}
  #mh-panel .mh-tbar i{display:block;height:100%;background:#5865f2}
  #mh-panel .mh-tlist{display:flex;flex-direction:column;gap:6px}
  #mh-panel .mh-tmore{display:flex;align-items:center;gap:6px;padding:7px 2px;font-size:13px;color:#949ba4;cursor:pointer}
  #mh-panel .mh-tmore:hover{color:#dbdee1}
  #mh-panel .mh-tmore svg{width:14px;height:14px;color:#c8a9ff}
  #mh-panel .mh-tmore.big{padding:10px 14px;background:#232428;border-radius:8px}
  #mh-panel .mh-tgroup{margin:14px 4px 2px;font-size:12px;color:#b5bac1;letter-spacing:.1em}
  #mh-panel .mh-tstep{display:flex;align-items:center;gap:12px;padding:11px 14px;border-radius:8px;background:#2b2d31;cursor:pointer}
  #mh-panel .mh-tstep:hover{background:#313338}
  #mh-panel .mh-tstep b{min-width:64px}
  #mh-panel .mh-tstep .mh-trw{flex:1;font-size:13px}
  #mh-panel .mh-tstep.cur{box-shadow:inset 3px 0 0 #f0b232}
  #mh-panel .mh-tstep.done b{color:#b5bac1}
  #mh-panel .mh-tcur{color:#dbdee1;font-size:13px;font-weight:700}
  #mh-panel .mh-tbody{margin:-4px 0 4px;padding:4px 14px 8px;background:#2b2d31;border-radius:0 0 8px 8px}
  #mh-panel .mh-tsub{display:flex;align-items:center;gap:12px;padding:9px 0;border-top:1px solid #35373c}
  #mh-panel .mh-tsub:first-child{border-top:0}
  #mh-panel .mh-tsub .mh-tt{flex:1;min-width:0}
  #mh-panel .mh-tsub .mh-tt .mh-muted{font-size:12px;margin-top:2px}
  #mh-panel .mh-tsub.done .mh-tt > div:first-child{color:#949ba4}
  #mh-panel .mh-tdot{flex:none;width:20px;height:20px;border-radius:50%;border:2px solid #4e5058;background:transparent;padding:0;cursor:pointer;
    display:flex;align-items:center;justify-content:center;color:#1e1f22}
  #mh-panel .mh-tsub.done .mh-tdot{background:#f0b232;border-color:#f0b232}
  #mh-panel .mh-tdot .mh-i svg{width:12px;height:12px}
  #mh-panel .mh-ta{display:flex;gap:6px;align-items:center;flex:none}
  #mh-panel .mh-ta input{width:190px;padding:5px 8px;font-size:13px}
  #mh-panel .mh-ta select{width:190px;padding:5px 8px;font-size:13px;background:#1e1f22;color:#dbdee1;border:1px solid #3f4147;border-radius:6px}
  #mh-panel .mh-ta .mh-btn{width:auto;padding:5px 12px;font-size:13px;white-space:nowrap;flex:none}
  #mh-panel.mh-win .mh-tsub{flex-wrap:wrap}
  #mh-panel.mh-win .mh-ta{width:100%;padding-left:32px}
  #mh-panel.mh-win .mh-ta input,#mh-panel.mh-win .mh-ta select{flex:1;width:auto}
  #mh-panel .mh-tperks{margin-top:8px}
  #mh-panel .mh-tperk{display:flex;align-items:center;gap:12px;padding:8px 0;border-top:1px solid #35373c}
  #mh-panel .mh-tperk .no{flex:none;width:24px;height:24px;border-radius:6px;background:#1e1f22;color:#b5bac1;font-size:12px;font-weight:700;
    display:flex;align-items:center;justify-content:center}
  #mh-panel .mh-tperk .tx{flex:1;min-width:0}
  #mh-panel .mh-tperk.done .no{background:#f0b232;color:#1e1f22}
  #mh-panel .mh-tperk.done .tx{color:#949ba4}
  #mh-panel .mh-tperk .mh-btn{width:auto;flex:none;padding:5px 12px;font-size:13px;white-space:nowrap}
  #mh-panel .mh-sw{font-size:12px;padding:3px 10px;border-radius:99px;background:#1e1f22;color:#949ba4;white-space:nowrap}
  #mh-panel .mh-sw.on{color:#c8a9ff}
  #mh-panel .mh-sw.off{color:#ed8a8e}
  #mh-panel .mh-dchips{display:flex;flex-wrap:wrap;gap:6px;width:100%}
  #mh-panel .mh-dchip{display:inline-flex;align-items:center;gap:4px;max-width:260px;padding:4px 6px 4px 12px;border-radius:99px;background:#1e1f22;font-size:13px}
  #mh-panel .mh-dchip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #mh-panel .mh-dchip button{flex:none;width:20px;height:20px;border:0;border-radius:50%;background:transparent;color:#949ba4;cursor:pointer;padding:0;
    display:flex;align-items:center;justify-content:center}
  #mh-panel .mh-dchip button:hover{background:#a12d31;color:#fff}
  #mh-panel .mh-dchip button svg{width:12px;height:12px}
  #mh-panel .mh-setrow{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid #35373c}
  #mh-panel .mh-setrow .mh-btn{width:auto;padding:6px 14px;font-size:13px;flex:none}
  /* 從成員名單匯入 */
  #mh-panel .mh-import{border:1px solid #3f4147;margin-bottom:12px}
  #mh-panel .mh-igrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:6px}
  #mh-panel .mh-iit{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;background:#2b2d31;cursor:pointer;min-width:0}
  #mh-panel .mh-iit:hover{background:#35373c}
  #mh-panel .mh-iit .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #mh-panel .mh-iit .box{width:18px;height:18px;flex:none;border-radius:5px;box-shadow:inset 0 0 0 1.5px #6d6f78;display:flex;align-items:center;justify-content:center}
  #mh-panel .mh-iit .box svg{width:13px;height:13px;opacity:0;color:#1d1a14;stroke-width:3}
  #mh-panel .mh-iit.on{background:#3a3122;box-shadow:inset 0 0 0 1px #8f7234}
  #mh-panel .mh-iit.on .box{background:linear-gradient(135deg,#e0bd6a,#a07c2e);box-shadow:none}
  #mh-panel .mh-iit.on .box svg{opacity:1}
  /* 好友列表 */
  #mh-panel .mh-fgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px}
  #mh-panel .mh-fcard{display:flex;align-items:center;gap:12px;padding:12px 14px;background:#2b2d31;border:1px solid #3f4147;border-radius:12px;cursor:pointer;
    transition:transform .15s,border-color .15s}
  #mh-panel .mh-fcard:hover{transform:translateY(-2px);border-color:#5c5f66}
  #mh-panel .mh-fcard .av{width:44px;height:44px;flex:none;border-radius:50%;display:flex;align-items:center;justify-content:center;
    font-size:20px;font-weight:800;color:#f3dfa6;background:linear-gradient(135deg,#3a3122,#2a2419);box-shadow:inset 0 0 0 1px #8f7234}
  #mh-panel .mh-av{display:inline-flex;align-items:center;justify-content:center;border-radius:50%;object-fit:cover;flex:none;vertical-align:middle;
    background:#1e1f22}
  #mh-panel .mh-av-t{color:#f3dfa6;font-weight:800;background:linear-gradient(135deg,#3a3122,#2a2419);box-shadow:inset 0 0 0 1px #8f7234}
  #mh-panel .mh-title .mh-av{margin-right:6px}
  /* 交易對象選單（有頭像） */
  #mh-panel .mh-tpick{position:relative}
  #mh-panel .mh-tpick > button{display:flex;align-items:center;gap:8px;min-width:200px;padding:5px 12px 5px 6px;background:#1e1f22;border:1px solid #3f4147;
    border-radius:8px;color:#dbdee1;font-size:14px;cursor:pointer}
  #mh-panel .mh-tpick > button:hover{border-color:#5c5f66}
  #mh-panel .mh-tpick > button .cv{margin-left:auto;color:#949ba4}
  #mh-panel .mh-tpop{position:absolute;left:0;bottom:calc(100% + 8px);z-index:30;width:min(560px,80vw);max-height:340px;overflow:auto;
    background:#2b2d31;border:1px solid #3f4147;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.55);padding:10px}
  #mh-panel .mh-tpop input{width:100%;box-sizing:border-box;margin-bottom:8px}
  #mh-panel .mh-tpop .it.typed{flex-direction:row;justify-content:flex-start;padding:8px 10px;margin-bottom:6px;background:#3a3122;color:#f3dfa6;box-shadow:inset 0 0 0 1px #8f7234}
  #mh-panel .mh-btn.mh-allon{width:auto;background:linear-gradient(135deg,#3a3122,#2a2419);color:#f3dfa6;box-shadow:inset 0 0 0 1px #a8863f}
  #mh-panel .mh-tpop .sec{font-size:12px;color:#949ba4;margin:4px 4px 6px}
  #mh-panel .mh-tpop .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:6px;margin-bottom:8px}
  #mh-panel .mh-tpop .it{display:flex;flex-direction:column;align-items:center;gap:5px;padding:8px 4px;border-radius:8px;cursor:pointer;font-size:13px;
    color:#dbdee1;text-align:center}
  #mh-panel .mh-tpop .it:hover{background:#35373c}
  #mh-panel .mh-tpop .it.on{background:#3a3122;box-shadow:inset 0 0 0 1px #8f7234;color:#f3dfa6}
  #mh-panel .mh-tpop .it span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #mh-panel .mh-fcard .av{overflow:hidden}
  #mh-panel .mh-fcard .av img{width:100%;height:100%;object-fit:cover}
  #mh-panel .mh-fcard .nm{font-size:16px;font-weight:700;color:#f2f3f5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  /* 最近抽到：像抽卡大廳一樣的大圖卡片 */
  #mh-panel .mh-gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px}
  #mh-panel .mh-gallery > .mh-muted{grid-column:1/-1}
  #mh-panel .mh-gallery.mh-gsmall{grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px}   /* 空清單的說明文字佔整排，不要擠在一格裡 */
  #mh-panel .mh-rcard{background:#2b2d31;border-radius:12px;overflow:hidden;border:2px solid #3f4147;display:flex;flex-direction:column;
    transition:transform .15s,box-shadow .15s}
  #mh-panel .mh-rcard:hover{transform:translateY(-3px);box-shadow:0 10px 24px rgba(0,0,0,.45)}
  #mh-panel .mh-rcard .art{position:relative;aspect-ratio:2/3;background:#1e1f22}
  #mh-panel .mh-rcard .art img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in}
  #mh-panel .mh-rcard .art .ph{height:100%;display:flex;align-items:center;justify-content:center;color:#4e5058;font-size:40px}
  #mh-panel .mh-rcard .val{position:absolute;top:8px;right:8px;background:rgba(17,18,20,.85);color:#f0b232;font-weight:800;
    font-size:13px;padding:3px 8px;border-radius:999px}
  #mh-panel .mh-rcard .ago{position:absolute;left:8px;bottom:8px;background:rgba(17,18,20,.75);color:#b5bac1;font-size:11px;padding:2px 7px;border-radius:999px}
  #mh-panel .mh-rcard .info{padding:8px 10px 10px;min-width:0}
  #mh-panel .mh-rcard .info .n{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #mh-panel .mh-rcard .rk{font-size:12px;margin-top:2px}
  #mh-panel .mh-rcard .st{margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;align-items:center;font-size:13px}
  #mh-panel .mh-rcard .st .mh-mini{margin:0}
  /* 彩框：紅橙黃綠藍靛紫繞卡片三輪，慢慢轉 */
  @property --mh-rb-a{syntax:'<angle>';inherits:false;initial-value:0deg}
  #mh-panel .mh-rcard.mh-rainbow{border:3px solid transparent !important;background:linear-gradient(#2b2d31,#2b2d31) padding-box,conic-gradient(from var(--mh-rb-a),#ffc8ec,#d7b8ff,#a9dcff,#b6ffe0,#fff6a6,#ffcfa8,#ffc8ec,#d7b8ff,#a9dcff,#b6ffe0,#fff6a6,#ffcfa8,#ffc8ec) border-box !important;box-shadow:0 0 18px -8px #d7b8ff;animation:mh-rbspin 6s linear infinite}
  /* 卡面光澤：金卡、閃卡的圖上有一道光掃過；閃卡再疊一層彩虹反光 */
  #mh-panel .mh-gallery > .mh-item.mh-f2 .mh-thumb,#mh-panel .mh-gallery > .mh-item.mh-f3 .mh-thumb,#mh-panel .mh-gallery > .mh-item.mh-rainbow .mh-thumb,
  #mh-panel .mh-rcard.mh-f2 .art,#mh-panel .mh-rcard.mh-f3 .art,#mh-panel .mh-rcard.mh-rainbow .art{position:relative;overflow:hidden}
  #mh-panel .mh-gallery > .mh-item.mh-f2 .mh-thumb::after,#mh-panel .mh-gallery > .mh-item.mh-f3 .mh-thumb::after,#mh-panel .mh-gallery > .mh-item.mh-rainbow .mh-thumb::after,
  #mh-panel .mh-rcard.mh-f2 .art::after,#mh-panel .mh-rcard.mh-f3 .art::after,#mh-panel .mh-rcard.mh-rainbow .art::after{content:'';position:absolute;inset:0;pointer-events:none;
    background:linear-gradient(115deg,transparent 35%,rgba(255,255,255,.28) 48%,transparent 60%) no-repeat;background-size:250% 100%;
    opacity:0;transition:opacity .2s}
  #mh-panel .mh-gallery > .mh-item:hover .mh-thumb::after,#mh-panel .mh-rcard:hover .art::after{opacity:1;animation:mh-sheen 1.6s ease-out 1}
  #mh-panel .mh-gallery > .mh-item.mh-rainbow .mh-thumb::before,#mh-panel .mh-rcard.mh-rainbow .art::before{content:'';position:absolute;inset:0;pointer-events:none;z-index:1;
    background:linear-gradient(125deg,rgba(255,170,230,.18),rgba(170,220,255,.18),rgba(190,255,220,.16),rgba(255,245,160,.18));mix-blend-mode:screen}
  @keyframes mh-sheen{0%{background-position:120% 0}100%{background-position:-120% 0}}
  @keyframes mh-rbspin{to{--mh-rb-a:360deg}}
  #mh-panel.mh-win .mh-gallery{grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px}
  /* 首頁：計時格 + 右邊直排的功能小圖示 */
  #mh-panel .mh-timerrow{display:flex;gap:8px;align-items:stretch}
  #mh-panel .mh-timerrow .mh-chips{flex:1;min-width:0}
  #mh-panel .mh-navcol{display:flex;flex-direction:column;gap:4px;flex:none}
  #mh-panel .mh-navic{position:relative;flex:1;width:34px;min-height:24px;padding:0;border:0;border-radius:6px;background:#2b2d31;
    display:flex;align-items:center;justify-content:center;cursor:pointer}
  #mh-panel .mh-navic:hover{background:#404249}
  #mh-panel .mh-navic .mh-ico{width:20px;height:20px}
  #mh-panel .mh-navic span{display:none}
  #mh-panel .mh-navic[data-tip]:hover::after{content:attr(data-tip);position:absolute;right:calc(100% + 8px);top:50%;transform:translateY(-50%);
    white-space:nowrap;background:#111214;color:#dbdee1;font-size:13px;padding:6px 10px;border-radius:6px;box-shadow:0 4px 12px rgba(0,0,0,.4);z-index:20;pointer-events:none}
  /* 全螢幕夠寬：小圖示浮到計時卡右邊外面 */
  #mh-panel.mh-wide .mh-timers{position:relative}
  /* 全螢幕：內容兩旁至少留出放小圖示的空間 */
  #mh-panel:not(.mh-win) .mh-wrap{max-width:min(1400px,calc(100% - 170px))}
  #mh-panel.mh-wide .mh-navcol{position:absolute;left:calc(100% + 16px);top:0;width:60px;gap:6px;
    background:#313338;border-radius:10px;padding:6px}
  #mh-panel.mh-wide .mh-navic{width:100%;min-height:46px;background:transparent}
  #mh-panel.mh-wide .mh-navic:hover{background:#404249}
  #mh-panel.mh-wide .mh-navic .mh-ico{width:34px;height:34px}
  /* 不夠寬（小視窗）：功能按鈕獨立一排，放在計時卡和抽卡之間，不跟計時卡擠在一起 */
  #mh-panel .mh-navbar{display:none}
  #mh-panel:not(.mh-wide) .mh-navcol{display:none}
  #mh-panel:not(.mh-wide) .mh-navbar{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:6px;margin:0 0 10px}
  #mh-panel .mh-navbar .mh-navic{width:auto;min-width:0;min-height:0;padding:8px 4px;gap:5px;font-size:13px;color:#dbdee1;background:#313338;border-radius:8px}
  #mh-panel .mh-navbar .mh-navic:hover{background:#404249}
  #mh-panel .mh-navbar .mh-navic span{display:inline;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
  #mh-panel .mh-navbar .mh-navic .mh-ico{flex:none}
  #mh-panel .mh-navic.on{opacity:.35;pointer-events:none}
  #mh-panel.mh-wide .mh-wrap > .mh-navfloat{top:0}
  /* 抽卡：上面選種類，下面單抽／連抽 */
  #mh-panel .mh-rollbox{background:#313338;border-radius:10px;padding:10px;margin:10px 0 8px}
  #mh-panel .mh-rolltype{display:grid;grid-template-columns:repeat(3,1fr) auto;background:#1e1f22;border-radius:8px;padding:4px;gap:4px}
  /* 動漫／遊戲 切換 */
  #mh-panel .mh-rolltype .mh-srcsw{display:flex;align-items:center;background:#111214;border-radius:7px;padding:3px;gap:2px;margin-left:6px}
  #mh-panel .mh-rolltype .mh-srcsw button{border:0;background:transparent;box-shadow:none;color:#949ba4;font-size:14px;font-weight:600;padding:6px 14px;border-radius:5px;cursor:pointer;white-space:nowrap}
  #mh-panel .mh-rolltype .mh-srcsw button:hover{color:#dbdee1;background:transparent}
  #mh-panel .mh-rolltype .mh-srcsw button.on{background:linear-gradient(135deg,#e0bd6a,#a07c2e);box-shadow:none;color:#1d1a14;font-weight:800}
  #mh-panel.mh-win .mh-rolltype .mh-srcsw button{font-size:12px;padding:5px 8px}
  #mh-panel .mh-gamechk{display:flex;align-items:center;gap:8px;padding:0 14px;color:#b5bac1;font-size:15px;cursor:pointer;border-radius:6px;user-select:none;white-space:nowrap}
  #mh-panel .mh-gamechk:hover{background:#2e3035;color:#dbdee1}
  #mh-panel .mh-gamechk .box{width:18px;height:18px;border-radius:5px;box-shadow:inset 0 0 0 1.5px #6d6f78;display:flex;align-items:center;justify-content:center}
  #mh-panel .mh-gamechk .box svg{width:13px;height:13px;opacity:0;color:#1d1a14;stroke-width:3}
  #mh-panel .mh-gamechk.on{color:#f3dfa6}
  #mh-panel .mh-gamechk.on .box{background:linear-gradient(135deg,#e0bd6a,#a07c2e);box-shadow:none}
  #mh-panel .mh-gamechk.on .box svg{opacity:1}
  #mh-panel .mh-rolltype button{border:0;background:transparent;color:#b5bac1;font-size:15px;padding:9px 4px;border-radius:6px;cursor:pointer;white-space:nowrap}
  #mh-panel .mh-rolltype button:hover{background:#2e3035;color:#dbdee1}
  #mh-panel .mh-rolltype button.on{background:linear-gradient(135deg,#3a3122,#2a2419);color:#f3dfa6;font-weight:700;box-shadow:inset 0 0 0 1px #8f7234}
  /* 單抽：深色底＋金邊；連抽：金色漸層 */
  #mh-panel .mh-rollbox .mh-btn{font-size:16px;padding:12px;display:flex;align-items:center;justify-content:center;gap:10px;letter-spacing:1px}
  #mh-panel .mh-rollbox .mh-btn .mh-ico{width:28px;height:28px}
  #mh-panel .mh-rollbox .mh-btn.mh-one{background:linear-gradient(135deg,#2f2a22,#1d1b17);color:#f3dfa6;box-shadow:inset 0 0 0 1px #a8863f}
  #mh-panel .mh-rollbox .mh-btn.mh-one:hover{background:linear-gradient(135deg,#3a3329,#25221c)}
  #mh-panel .mh-rollbox .mh-btn.mh-multi{background:linear-gradient(135deg,#e0bd6a,#a07c2e);color:#1d1a14;font-weight:800}
  #mh-panel .mh-rollbox .mh-btn.mh-multi:hover{background:linear-gradient(135deg,#ebc977,#b08a36)}
  #mh-panel.mh-win .mh-rolltype{grid-template-columns:repeat(3,1fr) auto}
  #mh-panel.mh-win .mh-gamechk{font-size:13px;padding:0 8px}
  #mh-panel.mh-win .mh-rolltype button{font-size:13px;padding:7px 2px}
  /* 抽卡：左半單抽、右半連續抽卡，合成一顆 */
  #mh-panel .mh-split{display:flex;gap:0}
  #mh-panel .mh-split .mh-btn{flex:1;margin:0}
  #mh-panel .mh-split .mh-btn:first-child{border-radius:8px 0 0 8px}
  #mh-panel .mh-split .mh-btn:last-child{border-radius:0 8px 8px 0;border-left:1px solid rgba(0,0,0,.25)}
  /* 單抽：Discord 藍；連續抽卡：深一階的藍，同色系 */
  #mh-panel .mh-split .mh-btn{background:#5865f2}
  #mh-panel .mh-split .mh-btn:hover{background:#4752c4}
  #mh-panel .mh-split .mh-btn.mh-multi{background:#3c45a5}
  #mh-panel .mh-split .mh-btn.mh-multi:hover{background:#323a8c}
  #mh-panel .mh-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
  #mh-panel .mh-tile{background:#313338;border:1px solid #3f4147;border-radius:12px;padding:18px 14px;cursor:pointer;text-align:left;color:#dbdee1}
  #mh-panel .mh-tile:hover{background:#3a3c42;border-color:#5865f2}
  #mh-panel .mh-tile .i{font-size:30px}
  #mh-panel .mh-tile .t{font-weight:700;margin-top:6px;font-size:17px}
  #mh-panel .mh-tile .d{font-size:13px;color:#949ba4;margin-top:3px}
  #mh-panel .mh-sec{font-size:13px;color:#949ba4;margin:14px 2px 7px;font-weight:600;letter-spacing:.3px}
  #mh-panel .mh-sec:first-child{margin-top:0}
  #mh-panel .mh-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
  #mh-panel .mh-grid.g2{grid-template-columns:1fr 1fr}
  #mh-panel .mh-grid.g3{grid-template-columns:1fr 1fr 1fr}
  /* 按鈕配色跟抽卡介面一樣：
     一般／選中的＝深底金字金邊；主要動作（讀取、送出…）＝金色漸層；未選中＝灰；危險＝紅 */
  #mh-panel .mh-btn{background:#34264a;color:#e4d6fb;border:0;box-shadow:inset 0 0 0 1px #4f3a72;
    border-radius:8px;padding:10px 6px;font-size:15px;cursor:pointer;font-family:inherit}
  #mh-panel .mh-btn:hover{background:#40305c}
  #mh-panel .mh-btn.gray{background:#35373c;color:#dbdee1;box-shadow:none}
  #mh-panel .mh-btn.gray:hover{background:#404249;filter:none}
  #mh-panel .mh-btn.green{background:#4a3470;color:#f1e8ff;font-weight:600;box-shadow:inset 0 0 0 1px #6b4f9a}
  #mh-panel .mh-btn.green:hover{background:#57407f}
  #mh-panel .mh-btn.red{background:#da373c;color:#fff;box-shadow:none}
  #mh-panel .mh-btn.red:hover{background:#a12828}
  #mh-panel .mh-btn.gold{background:#4a3470;color:#f1e8ff;box-shadow:inset 0 0 0 1px #6b4f9a}
  #mh-panel .mh-btn:disabled{opacity:.4;cursor:default;filter:none}
  #mh-panel .mh-stop{display:none;margin-top:8px;width:100%}
  #mh-panel.mh-rolling .mh-stop{display:block}
  #mh-panel.mh-rolling .mh-body .mh-btn:not(.mh-stop){opacity:.4;pointer-events:none}
  #mh-panel .mh-status{font-size:14px;color:#b5bac1;min-height:20px;margin-top:6px}
  #mh-panel .mh-card{background:#313338;border-radius:10px;padding:12px 14px;margin-bottom:8px}
  #mh-ask{position:absolute;inset:0;z-index:100;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;
    font-family:'gg sans','Noto Sans TC',sans-serif}
  body > #mh-ask{position:fixed;z-index:100000}
  #mh-ask .box{background:#2b2d31;color:#dbdee1;border-radius:12px;padding:20px 22px;max-width:460px;width:calc(100% - 40px);
    box-shadow:0 12px 40px rgba(0,0,0,.5)}
  #mh-ask .msg{white-space:pre-wrap;line-height:1.6;font-size:15px}
  #mh-ask .btns{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}
  #mh-ask button{border:0;border-radius:6px;padding:9px 18px;font-size:14px;font-weight:600;cursor:pointer;color:#fff;background:#4e5058}
  #mh-ask button.ok{background:#248046}
  #mh-ask button.ok.red{background:#da373c}
  #mh-panel .mh-row{display:flex;justify-content:space-between;align-items:center;gap:10px}
  #mh-panel .mh-muted{color:#949ba4;font-size:13px}
  #mh-panel .mh-big{font-size:26px;font-weight:700;color:#fff}
  #mh-panel .mh-ka{color:#f0b232;font-weight:700;white-space:nowrap;font-size:16px}
  #mh-panel .mh-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(380px,1fr));gap:10px;margin-top:6px}
  #mh-panel .mh-item{display:flex;justify-content:space-between;gap:12px;padding:10px;background:#313338;border-radius:10px;
    border:1px solid transparent;transition:border-color .12s}
  #mh-panel .mh-item:hover{border-color:#4e5058}
  #mh-panel .mh-list > .mh-muted{grid-column:1/-1}
  #mh-panel .mh-item .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #mh-panel .mh-char{align-items:center}
  #mh-panel .mh-char .n:first-child{font-size:16px;font-weight:600;color:#f2f3f5}
  #mh-panel .mh-thumb{width:72px;height:96px;flex:none;border-radius:8px;background:#1e1f22;overflow:hidden;
    display:flex;align-items:center;justify-content:center;color:#4e5058;font-size:20px}
  #mh-panel .mh-thumb img{width:100%;height:100%;object-fit:cover;cursor:zoom-in}
  #mh-panel .mh-thumb img:not([src]){visibility:hidden}
  #mh-panel .mh-sgrid{display:grid;grid-template-columns:repeat(5,56px);gap:6px}
  #mh-panel .mh-scell{width:56px;height:40px;border:0;border-radius:6px;background:#1e1f22;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
  #mh-panel .mh-scell:hover:not(:disabled){background:#404249}
  #mh-panel .mh-scell.picked{background:#4752c4}
  #mh-panel .mh-scell:disabled{cursor:default}
  #mh-panel .mh-scell img{width:24px;height:24px}
  #mh-panel .mh-ovlist{display:grid;grid-template-columns:auto 1fr;gap:5px 16px;font-size:13px;margin-top:8px;width:100%}
  #mh-panel .mh-ovlist .h{grid-column:1/-1;font-weight:700;margin-top:8px}
  #mh-panel .mh-ovlist .k{color:#949ba4}
  #mh-panel .mh-tbhint{font-size:12px;color:#b5bac1;margin:0 0 8px;line-height:1.5}
  #mh-panel .mh-tbclose{flex:none;width:34px;height:34px;border:0;border-radius:8px;background:transparent;color:#949ba4;cursor:pointer;display:flex;align-items:center;justify-content:center}
  #mh-panel .mh-tbclose:hover{background:#404249;color:#fff}
  #mh-panel .mh-noimg{display:flex;align-items:center;justify-content:center;width:100%;height:100%;color:#4e5058}
  #mh-panel .mh-noimg svg{width:36px;height:36px}
  #mh-panel .mh-cover{width:96px;height:128px}
  #mh-panel .mh-own{background:#2a3a30 !important;border-color:#2f5a3c}
  #mh-panel .mh-timers{margin-bottom:12px;background:linear-gradient(160deg,#2b2a33,#232428 60%)}
  #mh-panel .mh-chip{position:relative;border:1px solid #2f3136;transition:border-color .2s,box-shadow .2s}
  #mh-panel .mh-chip .mh-cic{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:7px;margin-right:7px;background:var(--tc-bg,#3a3c42);color:var(--tc,#b5bac1)}
  #mh-panel .mh-chip .mh-cic svg,#mh-panel .mh-sitem .mh-cic svg{width:13px;height:13px}
  #mh-panel .mh-chip.ready{border-color:color-mix(in srgb,var(--tc) 55%,transparent);box-shadow:0 0 0 1px color-mix(in srgb,var(--tc) 25%,transparent),0 6px 18px -8px var(--tc)}
  #mh-panel .mh-cbar{height:4px;border-radius:99px;background:#1e1f22;margin-top:8px;overflow:hidden}
  #mh-panel .mh-cbar i{display:block;height:100%;border-radius:99px;background:var(--tc,#5865f2);transition:width 1s linear}
  #mh-panel .pink{--tc:#eb459e;--tc-bg:rgba(235,69,158,.16)}
  #mh-panel .gold{--tc:#f0c14b;--tc-bg:rgba(240,193,75,.16)}
  #mh-panel .blue{--tc:#7c87ff;--tc-bg:rgba(88,101,242,.2)}
  #mh-panel .green{--tc:#3ba55d;--tc-bg:rgba(59,165,93,.18)}
  #mh-panel .purple{--tc:#b47cff;--tc-bg:rgba(169,112,255,.18)}
  #mh-panel .mh-readyn{margin-left:10px;font-size:12px;font-weight:700;color:#3ba55d;background:rgba(59,165,93,.14);border-radius:99px;padding:2px 9px}
  #mh-panel .mh-wcount{font-size:18px;font-weight:700;color:#f2f3f5;font-variant-numeric:tabular-nums}
  #mh-panel .mh-wcount span{font-size:15px;color:#949ba4;font-weight:600}
  #mh-panel .mh-wmeter{width:90px;height:6px;border-radius:99px;background:#1e1f22;overflow:hidden}
  #mh-panel .mh-wmeter i{display:block;height:100%;background:linear-gradient(90deg,#b9832f,#f0d68a)}
  #mh-panel .mh-wmeter.full i{background:linear-gradient(90deg,#c0392b,#eb459e)}
  #mh-panel .mh-tabn{display:inline-block;min-width:20px;padding:0 6px;margin-left:4px;border-radius:99px;background:rgba(0,0,0,.3);font-size:12px}
  #mh-panel .mh-banners{display:flex;flex-direction:column;gap:6px;margin-top:6px}
  #mh-panel .mh-banners > .mh-item{display:flex;align-items:center;gap:12px;padding:8px 14px 8px 10px;background:#2b2d31;border:1px solid #2f3136;border-radius:10px;min-height:76px}
  #mh-panel .mh-banners > .mh-item:hover{background:#313338}
  #mh-panel .mh-banners > .mh-item.mh-own{border-color:#23a55a55;background:#26312b}
  #mh-panel .mh-banners .mh-thumb{flex:none;width:46px;height:62px;border-radius:6px;overflow:hidden;background:#1e1f22;display:grid;place-items:center}
  #mh-panel .mh-banners .mh-thumb img{width:100%;height:100%;object-fit:cover}
  #mh-panel .mh-banners .n{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #mh-panel .mh-banners .n .mh-link{font-weight:600;font-size:15px}
  #mh-panel .mh-banners .mh-wlrow{margin-top:4px;display:flex;gap:6px}
  #mh-panel .mh-banners .mh-wlrow > *{width:auto !important;flex:none;padding:3px 10px !important;font-size:12px !important}
  #mh-panel .mh-banners .mh-muted.n{font-size:12.5px;font-weight:400}
  #mh-panel .mh-rkbig{flex:none;width:46px;text-align:center;font-size:18px;font-weight:800;color:#b5bac1;font-variant-numeric:tabular-nums}
  #mh-panel .mh-rkbig svg{width:34px;height:34px}
  #mh-panel .mh-banners > .mh-muted{text-align:center}
  #mh-panel .mh-lefttb{width:100%;border-collapse:collapse;margin-top:8px;font-size:13.5px;font-variant-numeric:tabular-nums}
  #mh-panel .mh-lefttb th{text-align:right;font-weight:600;color:#949ba4;font-size:12px;padding:4px 8px}
  #mh-panel .mh-lefttb td{text-align:right;padding:6px 8px;border-top:1px solid #35373c}
  #mh-panel .mh-lefttb td:first-child,#mh-panel .mh-lefttb th:first-child{text-align:left;padding-left:0}
  #mh-panel .mh-lefttb tr.tot td{font-weight:700}
  /* 有 kakera 可以領的卡：水晶色的框，會呼吸發光 */
  #mh-panel .mh-rcard.mh-kakroll{border:3px solid transparent !important;
    background:linear-gradient(#2b2d31,#2b2d31) padding-box,linear-gradient(135deg,#7ee8ff,#6c8cff 35%,#c27bff 65%,#7ee8ff) border-box !important;
    animation:mh-kakglow 1.8s ease-in-out infinite}
  @keyframes mh-kakglow{0%,100%{box-shadow:0 0 10px -4px #7ee8ff}50%{box-shadow:0 0 22px -2px #a98bff}}
  #mh-panel .mh-kaest{opacity:.85}
  #mh-panel .mh-banners .mh-ka{font-size:15px;font-weight:700}
  #mh-panel .mh-fcard{position:relative}
  #mh-panel .mh-fgo{order:9;margin-left:auto;display:flex;flex-direction:column;gap:5px;flex:none}
  #mh-panel .mh-fgo .mh-mini{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;font-size:12.5px;background:#1e1f22 !important;color:#dbdee1;border-radius:8px}
  #mh-panel .mh-fgo .mh-mini:hover{background:#404249 !important}
  #mh-panel .mh-fgo .mh-ico{width:18px;height:18px}
  #mh-panel .mh-banbtn{width:26px;height:26px;color:#949ba4}
  #mh-panel .mh-banbtn:hover{color:#f23f43}
  #mh-panel .mh-kbd{display:inline-block;padding:5px 12px;border-radius:6px;background:#1e1f22;border:1px solid #3f4147;font-weight:700;color:#dbdee1;font-size:13px}
  #mh-panel .mh-ovg{margin:12px 0 4px;font-size:12px;font-weight:700;color:#949ba4}
  #mh-panel .mh-ovrow{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:6px 2px;border-bottom:1px solid #2b2d31;font-size:13.5px}
  #mh-panel .mh-ovv{font-weight:700;color:#dbdee1}
  #mh-panel .mh-ovv.on{color:#c8a9ff}
  #mh-panel .mh-ovv.off{color:#949ba4}
  #mh-panel .mh-top{position:sticky;top:-20px;z-index:6;margin:-20px 0 12px;padding:12px 0 10px}
  #mh-panel .mh-top::before{content:'';position:absolute;inset:0 -28px;background:#2b2d31;box-shadow:0 8px 14px -10px rgba(0,0,0,.6);z-index:-1}
  #mh-panel.mh-win .mh-top{top:-14px;margin-top:-14px;padding-top:10px}
  #mh-panel.mh-win .mh-top::before{inset:0 -14px}
  #mh-panel.mh-wide .mh-top > .mh-navfloat{top:12px}
  /* 小視窗：導覽列也跟著狀態列固定在上面，壓扁一點 */
  #mh-panel:not(.mh-wide) .mh-top > .mh-navbar{margin:6px 0 0;max-height:60px;transition:max-height .2s,margin .2s,opacity .2s}
  #mh-panel.mh-navhide:not(.mh-wide) .mh-top > .mh-navbar{max-height:0;margin:0;opacity:0;overflow:hidden;pointer-events:none}
  #mh-panel:not(.mh-wide) .mh-top > .mh-navbar .mh-navic{padding:5px 4px;font-size:12.5px}
  #mh-panel:not(.mh-wide) .mh-top > .mh-navbar .mh-navic .mh-ico{width:20px;height:20px}
  #mh-panel .mh-sbar{display:flex;align-items:center;gap:6px}
  #mh-panel .mh-sitem{position:relative;flex:1 1 0;min-width:0;display:flex;align-items:center;gap:7px;height:34px;padding:0 9px 0 5px;
    background:#1e1f22;border-radius:8px;font-variant-numeric:tabular-nums}
  #mh-panel .mh-sitem .mh-cic{flex:none;display:grid;place-items:center;width:22px;height:24px;background:none;color:#949ba4}
  #mh-panel .mh-sitem .mh-cic svg{width:14px;height:14px}
  #mh-panel .mh-sitem.ready .mh-cic{color:#dbdee1}
  #mh-panel .mh-svv{font-size:13.5px;font-weight:600;color:#dbdee1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
  #mh-panel .mh-sitem .mh-ok{color:#f2f3f5}
  #mh-panel .mh-sitem svg{width:13px;height:13px}
  #mh-panel .mh-sitem .mh-mini{padding:2px 8px;font-size:12px;font-weight:700;background:#35373c !important;color:#f2f3f5;box-shadow:none}
  #mh-panel .mh-sitem .mh-mini:hover{background:#404249 !important}
  #mh-panel .mh-sitem[data-tip]:hover::after{content:attr(data-tip);position:absolute;left:0;top:calc(100% + 6px);z-index:30;white-space:nowrap;
    background:#111214;color:#dbdee1;font-size:12px;font-weight:500;padding:5px 9px;border-radius:6px;box-shadow:0 4px 12px rgba(0,0,0,.4);pointer-events:none}
  #mh-panel .mh-sref{flex:none;width:28px;height:28px}
  #mh-panel .mh-sitem:has(.mh-mini){flex-grow:1.6}
  #mh-panel .mh-sitem .mh-mini{white-space:nowrap;flex:none}
  #mh-panel.mh-win .mh-sbar{gap:4px}
  #mh-panel.mh-win .mh-sitem{padding:0 6px 0 3px;gap:3px}
  #mh-panel.mh-win .mh-svv{font-size:12.5px}
  #mh-panel.mh-win .mh-sitem .mh-mini{padding:2px 6px;font-size:11.5px}
  #mh-panel.mh-win .mh-sitem:has(.mh-mini) .mh-cic{display:none}
  #mh-panel.mh-win .mh-sitem:has(.mh-mini){flex-grow:1.2;padding-left:5px}
  #mh-panel.mh-win .mh-sitem{padding:0 7px 0 4px;gap:5px}
  #mh-panel .mh-chips{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
  #mh-panel .mh-chip{min-width:0;overflow:hidden}
  #mh-panel .mh-chip{background:#2b2d31;border-radius:8px;padding:8px 10px}
  #mh-panel .mh-chip-l{font-size:12.5px;color:#949ba4}
  #mh-panel .mh-chip-v{font-size:17px;font-weight:700;color:#f2f3f5;margin-top:2px;font-variant-numeric:tabular-nums}
  #mh-panel .mh-chip-s{font-size:12px;color:#949ba4;margin-top:1px;font-variant-numeric:tabular-nums}
  #mh-panel .mh-ok{color:#3ba55d}
  #mh-panel .mh-chip-v .mh-ok{display:inline-flex;align-items:center;gap:6px}
  #mh-panel .mh-chip-v .mh-ok svg{width:18px;height:18px}
  #mh-panel .mh-li{display:inline-flex;width:15px;height:15px;margin-right:6px;vertical-align:-2px;color:#949ba4}
  #mh-panel .mh-li svg{width:15px;height:15px}
  #mh-panel .mh-chip-l{display:flex;align-items:center}
  #mh-panel .mh-hint{margin-top:8px;display:flex;align-items:center;flex-wrap:wrap}
  #mh-panel .mh-hint .mh-li{margin:0 4px}
  #mh-panel .mh-stock{margin-left:12px;display:inline-flex;align-items:center}
  /* 背包：100 以上金色底（跟抽卡紀錄一樣）、500 以上紫色底、1000 以上彩色底（會流動） */
  #mh-panel .mh-btn.mh-sm{width:auto;padding:4px 12px;min-height:0;font-size:13px;border-radius:6px}
  #mh-panel .mh-sortbar{display:flex;gap:4px;flex:none}
  #mh-panel .mh-sortbar .mh-btn{width:auto;padding:8px 12px;font-size:14px}
  #mh-panel .mh-big.mh-ka{font-size:26px}
  /* 交易／贈送列：浮在面板下方 */
  #mh-panel .mh-tradebar{position:sticky;bottom:-40px;z-index:5;margin-top:12px;padding:12px 14px 14px;border-radius:12px;
    background:#232428;border:1px solid #3f4147;box-shadow:0 -8px 24px rgba(0,0,0,.45)}
  #mh-panel .mh-tradebar [data-act="bagPickAll"],#mh-panel .mh-tradebar [data-act="bagPickNone"],#mh-panel .mh-tradebar .mh-allon{width:auto;padding:7px 12px;font-size:14px}
  #mh-panel .mh-picks{display:flex;gap:8px;overflow-x:auto;padding:4px 0 6px;min-height:84px;align-items:flex-start}
  #mh-panel .mh-pick{position:relative;flex:none;width:58px;cursor:pointer;text-align:center}
  #mh-panel .mh-pick .t{width:58px;height:80px;border-radius:6px;background:#1e1f22;overflow:hidden;display:flex;align-items:center;justify-content:center;color:#80848e}
  #mh-panel .mh-pick img{width:100%;height:100%;object-fit:cover}
  #mh-panel .mh-pick .x{position:absolute;top:-5px;right:-5px;width:18px;height:18px;border-radius:50%;background:#da373c;color:#fff;
    font-size:12px;line-height:18px;display:none}
  #mh-panel .mh-pick:hover .x{display:block}
  #mh-panel .mh-pick .nm{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px;color:#b5bac1}
  #mh-panel .mh-picks .empty{color:#80848e;align-self:center;font-size:13px}
  #mh-panel .mh-item.mh-rainbow{border:none !important;
    background:linear-gradient(90deg,#5a2630,#5a4126,#4d4d22,#22503a,#22405e,#3e2a5e,#5a2630) !important;
    background-size:200% 100% !important;animation:mh-rb 6s linear infinite}
  @keyframes mh-rb{to{background-position:200% 0}}
  .mh-bell{position:relative}
  .mh-badge{position:absolute;top:-2px;right:-2px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#da373c;
    color:#fff;font-size:11.5px;font-weight:800;line-height:18px;text-align:center;box-sizing:border-box;font-family:sans-serif}
  #mh-panel .mh-notif-open{border-color:#f0b232 !important;background:#3a3320 !important}
  #mh-panel .mh-pickrow{cursor:pointer}
  #mh-panel .mh-picked{border-color:#3ba55d !important;background:#25362b !important}
  #mh-panel .mh-check{margin-top:6px;font-size:12.5px;padding:3px 10px;border-radius:6px;background:#4e5058;color:#fff;display:inline-block}
  #mh-panel .mh-check.on{background:#248046}
  #mh-panel code{background:#1e1f22;padding:2px 6px;border-radius:4px}
  #mh-panel .mh-back svg{width:24px;height:24px}
  #mh-panel .mh-tag{font-size:12px;color:#949ba4;background:#2b2d31;border-radius:6px;padding:4px 8px;white-space:nowrap}
  #mh-panel .mh-rk{display:inline-block;min-width:44px;color:#f0b232;font-weight:800;margin-right:6px;font-variant-numeric:tabular-nums}
  #mh-panel .mh-mini.mh-marry{background:#eb459e !important;color:#fff;font-weight:700;margin-top:3px}
  #mh-panel .mh-mini.mh-kak{background:#7b5cff !important;color:#fff;font-weight:700;margin:3px 6px 3px 0}
  #mh-panel .mh-kakdone{display:inline-flex;align-items:center;color:#9b8cff;font-weight:700;font-size:12px;margin-right:6px}
  #mh-panel .mh-mini.mh-kak:hover{background:#6343e8 !important}
  #mh-panel .mh-mini.mh-marry:hover{background:#c13584 !important}
  #mh-panel .mh-keytag{display:inline-flex;align-items:center;gap:3px;font-size:12px;font-weight:700;color:#dbdee1}
  #mh-panel .mh-keytag .mh-li svg,#mh-panel .mh-keytag svg{width:13px;height:13px}
  #mh-panel .mh-keytag.bronze{color:#d39a6a}
  #mh-panel .mh-keytag.silver{color:#c9d1d9}
  #mh-panel .mh-keytag.gold{color:#f0c14b}
  #mh-panel .mh-keytag.chaos{color:#c38bff}
  #mh-panel .mh-mini.mh-fcbtn{background:#eb459e !important}
  #mh-panel .mh-ico{width:1.15em;height:1.15em;vertical-align:-.2em;display:inline-block}
  #mh-panel .mh-i{display:inline-flex;width:1.05em;height:1.05em;vertical-align:-.17em;margin-right:.3em;flex:none}
  #mh-panel .mh-i svg{width:100%;height:100%}
  #mh-panel .mh-medal{display:inline-block;width:28px;height:28px;vertical-align:-7px}
  #mh-panel .mh-tile .i{height:42px;display:flex;align-items:center;font-size:34px;line-height:1}
  #mh-panel .mh-tile .i .mh-ico{width:42px;height:42px}

  #mh-panel .mh-refresh{font-size:16px;padding:4px 10px}
  #mh-panel .mh-chk{color:#3ba55d}
  #mh-panel .mh-chk:hover{color:#4fd17c}
  #mh-panel .mh-taken{opacity:.75}
  #mh-panel .mh-del:hover{background:#da373c !important}
  #mh-panel .mh-go{background:#4a3470;color:#f1e8ff;font-size:14px;font-weight:700;padding:5px 12px}
  #mh-panel .mh-go:hover{background:#1a6334 !important}
  #mh-panel .mh-wl{display:flex;gap:6px;justify-content:flex-end;margin-top:6px}
  #mh-panel .mh-mini{background:#4e5058;color:#fff;border:0;border-radius:6px;padding:4px 9px;font-size:12.5px;
    cursor:pointer;font-family:inherit;white-space:nowrap}
  #mh-panel .mh-mini:hover{background:#5865f2}
  #mh-panel .mh-mini[data-act="likeChar"]:hover{background:#eb459e}
  #mh-panel .mh-ownby{color:#3ba55d;font-size:13px;font-weight:600;margin-top:2px}
  #mh-panel .mh-owner{color:#eb459e;font-size:13px;font-weight:600;margin-top:2px}
  #mh-panel .mh-free{color:#00a8fc;font-size:13px;font-weight:600;margin-top:2px}
  #mh-panel select,#mh-panel input,#mh-panel textarea{background:#1e1f22;color:#dbdee1;border:1px solid #3f4147;border-radius:8px;padding:8px 10px;font-family:inherit;font-size:15px}
  #mh-panel input[type=text],#mh-panel input[type=number],#mh-panel textarea{width:100%;box-sizing:border-box}
  #mh-panel .mh-pips{display:flex;gap:4px}
  #mh-panel .mh-pip{width:22px;height:10px;border-radius:3px;background:#4e5058}
  #mh-panel .mh-pip.on{background:#5865f2}
  #mh-panel .mh-pip.max{background:#f0b232}
  #mh-panel table{width:100%;border-collapse:collapse;font-size:14px}
  #mh-panel th,#mh-panel td{padding:8px 6px;border-bottom:1px solid #383a40;text-align:left}
  #mh-panel th{color:#949ba4;font-weight:600}
  #mh-panel label{display:block;margin:12px 0 5px;color:#b5bac1;font-size:14px}
  #mh-panel .mh-link{cursor:pointer;color:inherit}
  #mh-panel .mh-link:hover{text-decoration:underline;color:#00a8fc}
  #mh-query{position:fixed;inset:0;z-index:100001;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center}
  #mh-query .mh-qbox{width:fit-content;min-width:260px;max-width:92vw;max-height:90vh;display:flex;flex-direction:column;
    background:#313338;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.55);overflow:hidden}
  #mh-query .mh-qhd{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:6px 8px 6px 14px;
    background:#2b2d31;font-family:"Microsoft JhengHei UI","Noto Sans TC",sans-serif;font-size:13px;color:#b5bac1}
  #mh-query .mh-qlink{cursor:pointer;color:#00a8fc;margin-right:6px}
  #mh-query .mh-qlink:hover{text-decoration:underline}
  #mh-query .mh-qx{background:none;border:0;color:#b5bac1;font-size:16px;cursor:pointer;padding:2px 6px;border-radius:4px}
  #mh-query .mh-qx:hover{background:#3f4147;color:#fff}
  #mh-query .mh-qbody{overflow-y:auto;overflow-x:hidden;padding:10px 14px 12px;color:#dbdee1}
  #mh-query .mh-qbody > *{max-width:100%}
  #mh-query .mh-qacc{display:block;width:fit-content;max-width:100%;overflow:hidden;grid-template-columns:auto !important}
  #mh-query [class*="edited"],#mh-query [class*="timestamp"]{display:none !important}
  #mh-panel ::-webkit-scrollbar,#mh-query ::-webkit-scrollbar{width:10px;height:10px}
  #mh-panel ::-webkit-scrollbar-track,#mh-query ::-webkit-scrollbar-track{background:transparent}
  #mh-panel ::-webkit-scrollbar-thumb,#mh-query ::-webkit-scrollbar-thumb{background:#1a1b1e;border-radius:10px;
    border:2px solid transparent;background-clip:padding-box;min-height:40px}
  #mh-panel ::-webkit-scrollbar-thumb:hover,#mh-query ::-webkit-scrollbar-thumb:hover{background:#5865f2;background-clip:padding-box}
  #mh-panel ::-webkit-scrollbar-corner,#mh-query ::-webkit-scrollbar-corner{background:transparent}
  #mh-panel ::-webkit-scrollbar-button,#mh-query ::-webkit-scrollbar-button{display:none;height:0;width:0}
  #mh-warn{position:fixed;inset:0;z-index:100003;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center}
  #mh-warn .mh-wbox{width:420px;max-width:90vw;background:#313338;border-radius:12px;overflow:hidden;
    box-shadow:0 10px 40px rgba(0,0,0,.6);font-family:"Microsoft JhengHei UI","Noto Sans TC",sans-serif;color:#dbdee1}
  #mh-warn .mh-whd{background:#da373c;color:#fff;font-weight:700;font-size:17px;padding:12px 16px}
  #mh-warn .mh-wbody{padding:16px;font-size:15px;line-height:1.5;max-height:50vh;overflow-y:auto}
  #mh-warn .mh-wft{padding:0 16px 14px;text-align:right}
  #mh-warn .mh-btn{background:#5865f2;color:#fff;border:0;border-radius:8px;padding:8px 18px;font-size:14px;cursor:pointer;font-family:inherit}
  #mh-zoom{position:fixed;inset:0;z-index:100001;background:rgba(0,0,0,.8);display:flex;align-items:center;justify-content:center;cursor:zoom-out}
  #mh-zoom img{max-width:80vw;max-height:88vh;border-radius:10px;box-shadow:0 10px 40px rgba(0,0,0,.6)}
  #mh-toast{position:fixed;z-index:100002;bottom:30px;left:50%;transform:translateX(-50%);background:#111214;color:#fff;
    padding:10px 18px;border-radius:8px;font-size:15px;opacity:0;transition:opacity .2s;pointer-events:none;
    font-family:"Microsoft JhengHei UI",sans-serif}
  `;

  // 面板內的確認框：回傳 Promise<boolean>
  function askBox(msg, okLabel = '確定', danger = false) {
    return new Promise((resolve) => {
      document.getElementById('mh-ask')?.remove();
      const host = (panel && !panel.classList.contains('mh-hidden')) ? panel : document.body;
      const d = document.createElement('div');
      d.id = 'mh-ask';
      d.innerHTML = `<div class="box"><div class="msg"></div>
        <div class="btns"><button class="no">取消</button><button class="ok ${danger ? 'red' : ''}"></button></div></div>`;
      d.querySelector('.msg').textContent = msg;
      d.querySelector('.ok').textContent = okLabel;
      const done = (v) => { d.remove(); resolve(v); };
      d.querySelector('.ok').onclick = () => done(true);
      d.querySelector('.no').onclick = () => done(false);
      d.onclick = (e) => { if (e.target === d) done(false); };
      host.appendChild(d);
      d.querySelector('.ok').focus();
    });
  }
  function toast(msg) {
    let t = document.getElementById('mh-toast');
    if (!t) { t = document.createElement('div'); t.id = 'mh-toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(t._h);
    t._h = setTimeout(() => (t.style.opacity = '0'), 2200);
  }

  let panel = null;

  const svgI = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}${extra}</svg>`;
  const ICON = {
    back: svgI('<path d="M15 18l-6-6 6-6"/>'),
    home: svgI('<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5"/>'),
    channel: svgI('<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>'),
    bell: svgI('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>'),
    search: svgI('<circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/>'),
    gear: svgI('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
    win: svgI('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>'),
    full: svgI('<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/>'),
    close: svgI('<path d="M18 6 6 18M6 6l12 12"/>'),
    heart: svgI('<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 0 0 0-7.78z"/>'),
    cards: svgI('<rect x="8" y="3" width="12" height="16" rx="2"/><path d="M5 7v12a2 2 0 0 0 2 2h9"/>'),
    calendar: svgI('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'),
    gem: svgI('<path d="M6 3h12l4 6-10 12L2 9z"/><path d="M2 9h20M12 21 8.5 9 12 3l3.5 6L12 21"/>'),
    zap: svgI('<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>'),
    ticket: svgI('<path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 6v2M14 11v2M14 16v2"/>'),
    check: svgI('<path d="M20 6 9 17l-5-5"/>'),
    refresh: svgI('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>'),
    mail: svgI('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>'),
    hands: svgI('<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/>'),
    gift: svgI('<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/>'),
    star: svgI('<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/>'),
    trash: svgI('<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>'),
    plus: svgI('<path d="M12 5v14M5 12h14"/>'),
    pin: svgI('<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>'),
    key: svgI('<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>'),
    minus: svgI('<path d="M5 12h14"/>'),
    pushpin: svgI('<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>'),
    wrench: svgI('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z"/>'),
    broom: svgI('<path d="m13 11 9-9"/><path d="M14.6 12.6c.8.8.9 2.1.2 3L10 22l-8-8 6.4-4.8c.9-.7 2.2-.6 3 .2z"/><path d="m6.8 10.4 6.8 6.8"/>'),
    alert: svgI('<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/>'),
    help: svgI('<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01"/>'),
    ring: svgI('<circle cx="12" cy="15" r="6"/><path d="m9 4 3 4 3-4-1.5-2h-3z"/>'),
    edit: svgI('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
    ban: svgI('<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>'),
    up: svgI('<path d="M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88"/>'),
    selall: svgI('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
    deselect: svgI('<rect x="3" y="3" width="7" height="7" rx="1.5" stroke-dasharray="2 2"/><rect x="14" y="3" width="7" height="7" rx="1.5" stroke-dasharray="2 2"/><rect x="3" y="14" width="7" height="7" rx="1.5" stroke-dasharray="2 2"/><rect x="14" y="14" width="7" height="7" rx="1.5" stroke-dasharray="2 2"/>'),
    first: svgI('<path d="M17 18l-6-6 6-6M7 6v12"/>'),
    prev: svgI('<path d="M15 18l-6-6 6-6"/>'),
    next: svgI('<path d="M9 18l6-6-6-6"/>'),
    last: svgI('<path d="M7 18l6-6-6-6M17 6v12"/>'),
    go: svgI('<path d="M5 12h14M13 6l6 6-6 6"/>'),
    chart: svgI('<path d="M3 3v18h18"/><path d="M18 17V9M13 17V5M8 17v-3"/>'),
    clock: svgI('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'),
  };
  // 文字旁的小圖示；字串裡的 {{key}} 也會換成圖示
  const I = (k) => `<span class="mh-i">${ICON[k] || ''}</span>`;
  const withIcons = (h) => h.replace(/\{\{(\w+)\}\}/g, (_, k) => I(k));
  const BAG_ICON = `<svg class="mh-ico" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M11 8a5 5 0 0 1 10 0v2h-2.2V8a2.8 2.8 0 0 0-5.6 0v2H11z" fill="#5c3a1c"/>
    <rect x="5" y="9" width="22" height="20" rx="5" fill="#8b5a2b"/>
    <path d="M5 14.5A5.5 5.5 0 0 1 10.5 9h11A5.5 5.5 0 0 1 27 14.5V18H5z" fill="#a8703a"/>
    <path d="M5 18h22" stroke="#5c3a1c" stroke-width="1.2"/>
    <rect x="9.5" y="20.5" width="13" height="6.5" rx="2" fill="#734a22" stroke="#5c3a1c" stroke-width="1"/>
    <rect x="14" y="15" width="4" height="6.5" rx="1" fill="#e3b04b" stroke="#8a6a20" stroke-width=".6"/>
    <rect x="15.2" y="17.3" width="1.6" height="1.6" fill="#734a22"/>
    <path d="M8.5 10v18M23.5 10v18" stroke="#5c3a1c" stroke-width="1.4"/>
  </svg>`;
  // 抽卡：展開的三張卡牌（中間那張有金星）
  const ROLL_ICON = `<svg class="mh-ico" viewBox="0 0 32 32" aria-hidden="true">
    <g transform="rotate(-20 16 28)"><rect x="9" y="6" width="13" height="19" rx="2.6" fill="#5865f2" stroke="#1e1f22" stroke-width="1.2"/>
      <rect x="11" y="8" width="9" height="15" rx="1.6" fill="none" stroke="#8ea1ff" stroke-width="1"/></g>
    <g transform="rotate(20 16 28)"><rect x="10" y="6" width="13" height="19" rx="2.6" fill="#eb459e" stroke="#1e1f22" stroke-width="1.2"/>
      <rect x="12" y="8" width="9" height="15" rx="1.6" fill="none" stroke="#ff9ccf" stroke-width="1"/></g>
    <rect x="9.5" y="4" width="13" height="19" rx="2.6" fill="#fff6dc" stroke="#1e1f22" stroke-width="1.2"/>
    <path d="M16 8.2l1.55 3.15 3.45.45-2.5 2.4.62 3.4L16 15.95l-3.12 1.65.62-3.4-2.5-2.4 3.45-.45z" fill="#f0b232" stroke="#c98a12" stroke-width=".6"/>
  </svg>`;
  // 能力提升：紫色 kakera 水晶＋綠色向上箭頭
  const UP_ICON = `<svg class="mh-ico" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M13 3l9 9-9 17L4 12z" fill="#9b6bff" stroke="#1e1f22" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="M13 3l9 9H4z" fill="#c7a6ff"/>
    <path d="M13 3 9.5 12 13 29M13 3l3.5 9L13 29" fill="none" stroke="#6d3fd6" stroke-width=".9"/>
    <circle cx="23.5" cy="22.5" r="6.6" fill="#23a55a" stroke="#1e1f22" stroke-width="1.2"/>
    <path d="M23.5 26.2v-7.2M20.6 21.8l2.9-2.9 2.9 2.9" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  // 祈願：拖著彩色尾巴的流星
  const WISH_ICON = `<svg class="mh-ico" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M3.5 27.5 14 17" stroke="#5865f2" stroke-width="2.6" stroke-linecap="round"/>
    <path d="M2.5 21.5 12 14.5" stroke="#eb459e" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M9 29.5l7.5-8" stroke="#9b6bff" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M21 3.5l2.45 4.95 5.45.8-3.95 3.85.93 5.43L21 16l-4.88 2.53.93-5.43-3.95-3.85 5.45-.8z" fill="#f0b232" stroke="#1e1f22" stroke-width="1.2" stroke-linejoin="round"/>
    <circle cx="27.5" cy="20" r="1" fill="#fff6dc"/><circle cx="12" cy="6" r=".9" fill="#fff6dc"/>
  </svg>`;
  // 排行榜：金色獎盃＋藍色底座
  const RANK_ICON = `<svg class="mh-ico" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M9 7H5.5v1.5A5 5 0 0 0 10.5 13.5M23 7h3.5v1.5a5 5 0 0 1-5 5" fill="none" stroke="#d99a1e" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M9 3.5h14V11a7 7 0 0 1-14 0z" fill="#f0b232" stroke="#1e1f22" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="M16 6.4l1.05 2.13 2.35.34-1.7 1.66.4 2.34L16 11.77l-2.1 1.1.4-2.34-1.7-1.66 2.35-.34z" fill="#fff6dc"/>
    <path d="M14 18h4v4.5h-4z" fill="#d99a1e" stroke="#1e1f22" stroke-width="1"/>
    <rect x="8.5" y="22.5" width="15" height="6" rx="1.6" fill="#5865f2" stroke="#1e1f22" stroke-width="1.2"/>
  </svg>`;
  const FRIEND_ICON = `<svg class="mh-ico" viewBox="0 0 32 32" aria-hidden="true">
    <circle cx="11.5" cy="10.5" r="5" fill="#eb459e" stroke="#1e1f22" stroke-width="1.2"/>
    <path d="M2.5 27c0-5.2 4-9 9-9s9 3.8 9 9z" fill="#eb459e" stroke="#1e1f22" stroke-width="1.2" stroke-linejoin="round"/>
    <circle cx="21.5" cy="12" r="4.5" fill="#5865f2" stroke="#1e1f22" stroke-width="1.2"/>
    <path d="M14 28c.4-4.8 3.6-8.3 7.5-8.3s7.6 3.5 8 8.3z" fill="#5865f2" stroke="#1e1f22" stroke-width="1.2" stroke-linejoin="round"/>
    <circle cx="10" cy="9.5" r="1.1" fill="#fff6dc"/>
  </svg>`;
  // 任務：卷軸＋金色勾
  const TASK_ICON = `<svg class="mh-ico" viewBox="0 0 32 32" aria-hidden="true">
    <rect x="6" y="3.5" width="17" height="24" rx="2.5" fill="#e8d6a8" stroke="#1e1f22" stroke-width="1.2"/>
    <path d="M10 10h9M10 14.5h9M10 19h5.5" stroke="#8a6d2f" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="23" cy="23" r="6.4" fill="#f0b232" stroke="#1e1f22" stroke-width="1.2"/>
    <path d="M20.2 23.1l2 2 3.8-4" fill="none" stroke="#1e1f22" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  // 頁面標題：純文字
  const TITLES = { char: '角色資料', friends: '好友', fbag: '好友背包', home: 'mudaeeeee', roll: '抽卡', bag: '背包', up: '能力提升', daily: '每日 / 計時', overview: '帳號總覽', settings: '設定', query: '查詢', wish: '祈願', notif: '通知', tradeReq: '交易邀請', tradeConfirm: '確認交易', rank: '排行榜', series: '作品', tasks: '任務', disable: '停用作品', debug: '除錯' };

  // ===== 教學任務（Mudae $tuto）：資料來自 Mudae Wiki 的 Tutorials 頁 =====
  // 每個小任務：[英文標題（拿來對 Mudae 的回覆）, 中文標題, 說明, 動作]
  // 動作：c＝要送的指令（{x} 會換成輸入框的內容，p 是輸入框提示），go＝打開面板裡的頁面，warn＝送出前先確認
  const TUTO = [
    { r: '200 kakera', s: [
      ['COLLECT YOUR FIRST CHARACTER', '領取第一個角色', '抽卡後按愛心領取，3 小時可以領一次', { go: 'home' }],
      ['CHECK YOUR COLLECTED CHARACTERS', '查看你的後宮', '後宮只算這個伺服器', { c: '$mm' }]] },
    { r: '1 次免費 claim', s: [
      ['SEARCH A SERIES IN THE DATABASE', '查詢一部作品', '', { c: '$ima {x}', p: '作品名稱，例如 attack on titan' }],
      ['SEARCH A CHARACTER IN THE DATABASE', '查詢一個角色', '', { c: '$im {x}', p: '角色名稱，例如 asuna' }],
      ['WISH A CHARACTER', 'Wish 一個角色', 'Wish 的角色被抽出來時會 tag 你', { c: '$wish {x}', p: '角色名稱' }]] },
    { r: '200 kakera', s: [
      ['CHECK WHEN YOUR NEXT CLAIM RESET IS', '查看下次 claim 重置時間', '', { c: '$mu' }],
      ['HAVE VOTED AT LEAST ONE TIME FOR THE BOT AND TYPE $VOTE', '幫 Mudae 投票一次', '按了會給你投票連結，投完再按一次；每投一次送一張重置券', { c: '$vote' }],
      ['RESET YOUR ROLLS WITH $ROLLS', '用重置券重置抽卡', '抽完變 0 次後，抽卡格的「重置抽卡」也算', { c: '$rolls' }],
      ['COLLECT A SECOND CHARACTER', '領取第二個角色', '等 claim 重置，或用上一步拿到的免費 claim', { c: '$fc', label: '用免費 claim' }]] },
    { r: 'Wish 清單預設 +2', s: [
      ['SEE A PREVIOUS $TUTO PAGE', '看前面的教學頁', '', { c: '$tuto 1' }],
      ['TYPE $WISH WITHOUT AN ARGUMENT', '查看 Wish 指令的說明', '', { c: '$wish' }],
      ['SEE THE LIST OF COMMANDS RELATED TO WISHES', '搜尋 Wish 相關指令', '', { c: '$search wish' }],
      ['CHECK YOUR LIST OF WISHED CHARACTERS', '查看 Wish 清單', '', { c: '$wl' }],
      ['REMOVE A WISHED CHARACTER (SPECIFIED)', '從 Wish 清單刪掉一個角色', '祈願頁的「刪除」也算', { c: '$wishremove {x}', p: '角色名稱' }]] },
    { r: '200 kakera', s: [
      ['CHECK YOUR KAKERA', '查看 kakera', '', { c: '$kakera' }],
      ['GET KAKERA WITH $DK', '領每日 kakera', '', { c: '$dk' }],
      ['SUCCESSFULLY REACT TO A KAKERA', '成功領到一次 kakera', '抽到已經被領走的角色時，按下面的 kakera', { go: 'home' }],
      ['SEE YOUR LIST OF COMMANDS COOLDOWNS', '查看所有倒數', '', { c: '$tu' }],
      ['USE YOUR FIRST FLAG: $MMK', '後宮顯示價值', '', { c: '$mmk' }]] },
    { r: '200 kakera', s: [
      ['USE THE SEARCH COMMAND TO GET MORE INFOS ABOUT FLAGS', '搜尋旗標的說明', '', { c: '$search flags' }],
      ['USE ANOTHER FLAG: $MMI', '後宮顯示圖片', '', { c: '$mmi' }],
      ['COMBINE TWO FLAGS: $MMIS', '用私訊看後宮圖片', 'Mudae 會私訊你一長串', { c: '$mmis' }],
      ['DIRECTLY JUMP TO A SPECIFIC $IM PAGE', '直接跳到角色的第 2 張圖', '角色頁的頁碼輸入框也算', { c: '$im {x} $ 2', p: '角色名稱' }],
      ['CHANGE THE IMAGE OF A CHARACTER YOU OWN', '換自己角色的封面', '角色頁的「設第 N 張為封面」也算', { c: '$c {x} $ 2', p: '你的角色名稱' }]] },
    { r: '沒有獎勵', s: [
      ['DISCOVER THE FATE YOU HAVE WITH ANOTHER PLAYER', '看你和另一個玩家的緣分', '', { c: '$fate <@{x}>', p: '對方的 Discord ID' }],
      ['ASK A YES/NO QUESTION TO MUDAE', '問 Mudae 一個是非題', '', { c: '$42ball 今天會抽到老婆嗎' }],
      ['GET A RANDOM QUOTE', '隨機名言＋圖片', '', { c: '$quotimage' }],
      ['BLOW UP SOMETHING', '炸掉一個東西', '', { c: '$beam 作業' }],
      ['TRY TO BEGIN A BLACK TEA GAME', '開一局紅茶文字遊戲', '會在頻道開一場多人遊戲', { c: '$blacktea' }]] },
    { r: '200 kakera', s: [
      ['ADD A TEXT NOTE TO A CHARACTER YOU OWN', '幫自己的角色加備註', '', { c: '$note {x} $ 測試', p: '你的角色名稱' }],
      ['SEARCH NOTED CHARACTERS WITH $FN', '用備註找角色', '', { c: '$fn 測試' }],
      ['REMOVE A NOTE', '刪掉備註', '', { c: '$note {x}$', p: '剛剛加備註的角色' }],
      ['SORT YOUR CHARACTERS', '把角色排到第一個', '背包卡片上的「置頂」也算', { c: '$sm {x}', p: '你的角色名稱' }],
      ['USE THE SEARCH COMMAND TO SEE MORE SORT OPTIONS', '搜尋排序的說明', '', { c: '$search sm' }]] },
    { r: '200 kakera', s: [
      ['SEE A LIST OF ALIASES FOR A CHARACTER', '查角色的其他名字', '', { c: '$al {x}', p: '角色名稱' }],
      ['ADD A CUSTOM SECONDARY ALIAS', '幫角色加自訂副名', '', { c: '$a2 {x} $ 測試', p: '角色名稱' }],
      ['TYPE $SELFRESET', '查看重置自己資料的方法', '只會顯示說明，不會重置', { c: '$selfreset' }],
      ['LIKE A CHARACTER', 'Like 一個角色', '', { c: '$like {x}', p: '角色名稱' }],
      ['CHECK YOUR LIST OF LIKED CHARACTERS', '查看 Like 清單', '', { c: '$likelist' }]] },
    { r: '星號 Wish 出現率 +50%', s: [
      ['USE $TOP', '最多人領的角色排行', '', { c: '$top' }],
      ['USE $TOPL', '最多人 Like 的角色排行', '', { c: '$topl' }],
      ['USE $TOPSERV', '伺服器排行', '', { c: '$topserv' }],
      ['USE $LEFT', '伺服器還剩多少角色', '', { c: '$left' }],
      ['CHECK YOUR BONUSES', '查看你的加成', '', { c: '$bonus' }]] },
    { r: '200 kakera', s: [
      ['HAVE A KAKERA BADGE AND TYPE $K', '有一個 kakera 徽章後查看 kakera', '徽章在「能力提升」升級', { c: '$k', go: 'up' }],
      ['CHECK YOUR SERVER PROFILE', '查看個人資料', '', { c: '$profile' }],
      ['CHECK YOUR LIST OF BADGES', '查看徽章', '', { c: '$badges' }],
      ['USE THE SEARCH COMMAND TO SEE MORE COMMANDS RELATED TO BADGES', '搜尋徽章相關指令', '', { c: '$search badges' }],
      ['GIVE KAKERA TO SOMEONE', '送 kakera 給別人', '用背包的「送 kakera」', { go: 'bag' }]] },
    { r: '完成徽章 I', s: [
      ['TRY TO BEGIN A GREEN TEA GAME', '開一局綠茶文字遊戲', '', { c: '$greentea' }],
      ['USE $MYID', '查看自己的 ID', '', { c: '$myid' }],
      ['DISPLAY THE AVATAR OF SOMEONE ELSE WITH THEIR ID', '用 ID 看別人的頭像', '', { c: '$avatar {x}', p: '對方的 Discord ID' }],
      ['DISPLAY THE CHARACTERS OF SOMEONE ELSE WITH THEIR ID', '用 ID 看別人的後宮', '好友頁的「讀取背包」也算', { c: '$mm {x}', p: '對方的 Discord ID' }]] },
    { r: '停用清單預設 +2', s: [
      ['(MODE 1 ONLY) DISABLE A SERIES TO GET BETTER ROLLS', '停用一部作品（模式 1）', '要是作品，不能是合集', { c: '$disable {x}', p: '作品名稱，例如 Re:Zero' }],
      ["(MODE 2 ONLY) DISABLE A SERIES YOU DON'T LIKE", '停用一部作品（模式 2）', '', { c: '$disable {x}', p: '作品名稱' }],
      ['CHECK YOUR DISABLELIST', '查看停用清單', '', { c: '$disablelist' }],
      ['SEARCH A BUNDLE WITH THE B FLAG', '查一個合集有哪些作品', '', { c: '$imab mobile games' }],
      ['DISABLE A BUNDLE OF SERIES', '停用一整個合集', '', { c: '$disable {x}', p: '合集名稱，例如 mobile games' }],
      ['REMOVE 2 ENTRIES FROM YOUR DISABLELIST', '一次恢復兩個停用的', '兩個名字中間用 $ 隔開', { c: '$enable {x}', p: '作品A $ 作品B' }]] },
    { r: '反停用清單預設 +2', s: [
      ['(MODE 1 ONLY) ANTIDISABLE A SERIES', '反停用一部作品（模式 1）', '', { c: '$ad {x}', p: '作品名稱' }],
      ['(MODE 1 ONLY) REMOVE A SERIES FROM YOUR ANTIDISABLELIST', '移除反停用（模式 1）', '', { c: '$ae {x}', p: '作品名稱' }],
      ['(MODE 1 ONLY) DISABLE OCCIDENTAL SERIES', '關掉西洋作品（模式 1）', '設定頁的「西洋作品」也算', { c: '$togglewestern' }],
      ['(MODE 1 ONLY) ENABLE OCCIDENTAL SERIES', '再打開西洋作品（模式 1）', '', { c: '$togglewestern' }],
      ['(MODE 2 ONLY) ANTIDISABLE A SERIES OR A CHARACTER', '反停用作品或角色（模式 2）', '', { c: '$ad {x}', p: '作品或角色名稱' }],
      ['(MODE 2 ONLY) REMOVE A SERIES OR CHARACTER FROM YOUR ANTIDISABLELIST', '移除反停用（模式 2）', '', { c: '$ae {x}', p: '作品或角色名稱' }],
      ['(MODE 2 ONLY) LOWER YOUR $LIMROUL LIMITS AT THE MAXIMUM', '把抽卡範圍縮到最小（模式 2）', '', { c: '$limroul 1 1 1 1' }],
      ['(MODE 2 ONLY) SEE THE WORST RANK THAT CAN BE ROLLED FOR THE $HA ROULETTE', '看男角最低能抽到第幾名（模式 2）', '', { c: '$topha #7000' }],
      ['RENAME YOUR CLAIM MESSAGE', '改領取角色時的訊息', '', { c: '$rc' }]] },
    { r: '200 kakera', s: [
      ['DISPLAY INFORMATIONS AT THE BOTTOM OF EACH ROLL', '抽卡下方顯示資訊', '', { c: '$setfooter' }],
      ['REVERT A $SETFOOTER', '再切換回來', '', { c: '$setfooter' }],
      ['CHANGE OR CONFIRM YOUR WISHLIST PRIVACY SETTINGS', 'Wish 清單隱私設定', '', { c: '$wishdm' }],
      ['USE $RDMIMG FOR ANY VALUE BETWEEN 0 AND 5', '設定隨機圖片', '', { c: '$rdmimg 0' }],
      ['SEE THE SUMMARY OF YOUR PLAYER SETTINGS', '查看個人設定總覽', '設定頁的「全部設定」也算', { c: '$overview' }]] },
    { r: '星號 Wish 出現率 +50%', s: [
      ['DEFINE YOUR FIRSTWISH', '設定星號 Wish', '祈願頁卡片上的「星號」也算', { c: '$sw {x}', p: 'Wish 清單裡的角色' }],
      ['INITIATE AND COMPLETE A CHARACTER TRADE WITH SOMEONE', '和別人完成一次角色交易', '用背包的「交易」；贈送不算', { go: 'bag' }],
      ['TYPE $SEARCH GIVE PAGE', '搜尋送整頁的方法', '', { c: '$search give page' }],
      ['DECLINE AN ATTEMPT TO DIVORCE TWO SPECIFIED CHARACTERS', '對兩個角色發起離婚再取消', '背包選兩張按「離婚」，確認框按「取消」', { go: 'bag' }],
      ['DEFINE THE PERSONALITY OF A CHARACTER YOU OWN', '設定角色的個性', '照 Mudae 的說明做', { c: '$skills' }]] },
    { r: '400 kakera', s: [
      ['CHECK YOUR KAKERA TOWER', '查看 kakera 塔', '「能力提升」的 kakera 塔按「讀取」也算', { c: '$kt' }],
      ['UPGRADE A TOWER LEVEL', '蓋一層塔', '到「能力提升」的 kakera 塔挑一個能力蓋', { go: 'up' }],
      ['TRY TO DESTROY YOUR TOWER', '試著拆塔', 'Mudae 問你確認時拒絕就好，不用真的拆', { c: '$destroy', warn: 'Mudae 會問你要不要拆塔，記得拒絕（回 n）。要送出嗎？' }],
      ['[FINAL EXAM] FIND ALL THE FEMALE CHARACTERS FROM THE SERIES "AOT" WHO HAVE "ANN" IN THEIR NAME', '期末考：找進擊的巨人裡名字有 ann 的女角', '', { c: '$imawp aot= ann' }],
      ['TYPE $HELP', '查看完整指令說明', 'Mudae 會私訊你', { c: '$help' }]] },
    { r: '2000 kakera', ch: true, s: [
      ['UPGRADE A KAKERA BADGE TO THE MAXIMUM THEN TYPE $K', '把一個徽章升到 IV 再查看 kakera', '', { c: '$k', go: 'up' }],
      ['TYPE $INFOKEYS', '查看鑰匙說明', '', { c: '$infokeys' }],
      ['GET A KEY', '拿到一把鑰匙', '抽到自己已經有的角色', { go: 'home' }],
      ['CHANGE THE EMBEDCOLOR OF A CHARACTER', '改角色的框線顏色', '照 Mudae 的說明做', { c: '$embedcolor' }]] },
    { r: '200 球體、收成 +1、寶箱 +1', ch: true, s: [
      ['LIKE A SERIES', 'Like 一整部作品', '', { c: '$lm {x}', p: '作品名稱' }],
      ['SEE HOW TO CUSTOMIZE THE $IM CATEGORIES', '查看角色資訊的排列設定', '', { c: '$arrangeim' }],
      ['SEE THE FULL LIST OF CHARACTER TAGS', '角色標籤清單', '', { c: '$alltags' }],
      ['FIND CHARACTERS HAVING A SPECIFIED TAG', '用標籤找角色', '', { c: '$tag {x}', p: '標籤名稱' }],
      ['TYPE $WEBSITE', 'Mudae 網站', '', { c: '$website' }]] },
    { r: '寶箱 +2', ch: true, s: [
      ['TYPE $INFOSPHERE', '查看球體說明', '', { c: '$infosphere' }],
      ['USE $OH', '收成球體', '能力提升頁的「收成」也算', { c: '$oh' }],
      ['UPGRADE A SPHERE PERK', '升級一個球體能力', '先看清單，再照 Mudae 的說明升級', { c: '$op' }],
      ['USE $OHU', '查看球體倒數', '', { c: '$ohu' }],
      ['USE $OC AND FIND THE RED SPHERE', '開寶箱找到紅球', '要鑽石徽章 IV', { c: '$oc' }]] },
    { r: '任務 +2', ch: true, s: [
      ['SEE THE LIST OF ALL PICTAGS', '圖片標籤清單', '', { c: '$apt' }],
      ['FIND ALL THE PICS HAVING A SPECIFIED PICTAG', '用圖片標籤找圖', '', { c: '$pti {x}', p: '圖片標籤' }],
      ['FIND ALL THE MATCHING PICS FOR A CHARACTER', '找角色的配對圖', '', { c: '$matchp {x}', p: '角色名稱' }],
      ['SEE HOW TO PRIORITIZE OR DISABLE IMAGES FOR YOURSELF', '圖片優先／停用說明', '', { c: '$di' }],
      ['SEE HOW TO MAKE NUMBERS CLEARER', '數字分隔設定', '', { c: '$numberseparator' }]] },
    { r: '1 次免費 claim', ch: true, s: [
      ['HAVE AT LEAST 20 CHARACTERS IN YOUR COLLECTION AND TYPE $MM', '收集 20 個角色後查看後宮', '', { c: '$mm' }],
      ['HAVE AT LEAST 15 CHARACTERS IN YOUR WISHLIST AND TYPE $WL', 'Wish 滿 15 個角色後查看', '沒有 Premium 要先開滿徽章和塔的 Wish 格', { c: '$wl' }],
      ['HAVE AT LEAST 10 CHARACTERS IN YOUR LIKELIST WHO ARE NOT IN THE $TOP 100, AND TYPE $LL', 'Like 10 個不在前 100 名的角色後查看', '', { c: '$ll' }],
      ['VOTE AT LEAST 10 TIMES FOR THE BOT AND TYPE $VOTE', '投票滿 10 次', '', { c: '$vote' }],
      ['HAVE AT LEAST 50,000 UNUSED KAKERA AND TYPE $K', '存到 50,000 kakera 後查看', '', { c: '$k' }]] },
    { r: '5000 kakera', ch: true, s: [
      ['UPGRADE ALL YOUR KAKERA BADGES TO THE MAXIMUM THEN TYPE $K', '所有徽章升到 IV 再查看', '', { c: '$k', go: 'up' }],
      ['RESET YOUR CLAIM TIMER WITH $RT', '用 rt 重置 claim', '結婚後在 Claim 格按 rt', { go: 'home' }],
      ['TYPE $INFOKL', 'kakera 抽獎說明', '', { c: '$infokl' }],
      ['USE A STACKED ROLL', '用一次累積的抽卡', '在 Discord 自己做', null],
      ['HAVE AT LEAST A LVL 5 OF QUANTITY OR QUALITY AND TYPE $LK', '數量或品質到 5 級後查看', '', { c: '$lk' }]] },
    { r: '10000 kakera', ch: true, s: [
      ['TYPE $INFOPIN', '別針說明', '', { c: '$infopin' }],
      ['HAVE AT LEAST 30 DIFFERENT MUDAPINS AND TYPE $MP', '收集 30 種別針後查看', '', { c: '$mp' }],
      ['INITIATE AND COMPLETE A PIN TRADE WITH SOMEONE', '和別人交換一次別針', '在 Discord 自己做', null],
      ['GIVE A PIN TO SOMEONE', '送別針給別人', '在 Discord 自己做', null],
      ['OBTAIN AT LEAST A GOLD KEY', '拿到金鑰匙', '抽到已經有 5 把鑰匙以上的角色', null]] },
    { r: '完成徽章 II', ch: true, s: [
      ['EXHAUST YOUR $BKU', '領完鑰匙 kakera', '', { c: '$bku' }],
      ['ROLL A PROTECTED WISH', '抽到受保護的 Wish', '在 Discord 自己做', null],
      ['COMPLETE 12 FLOORS OF A TOWER AND TYPE $KT', '蓋完 12 層塔後查看', '', { c: '$kt' }],
      ['HAVE A SOULMATE AND TYPE $SL', '有一個靈魂伴侶後查看', '同一個角色累積 10 把鑰匙', { c: '$sl' }]] },
    { r: '完成徽章 Perfect', ch: true, bonus: true, s: [
      ['GET 15 SOULMATES AND TYPE $SL', '15 個靈魂伴侶', '', { c: '$sl' }],
      ['HAVE QUANTITY LVL 100 THEN TYPE $LK', '數量 100 級', '', { c: '$lk' }],
      ['HAVE QUALITY LVL 100 THEN TYPE $LK', '品質 100 級', '', { c: '$lk' }],
      ['COMPLETE 48 FLOORS OF A TOWER AND TYPE $KT', '蓋完 48 層塔', '', { c: '$kt' }],
      ['HAVE AT LEAST 2347 DIFFERENT MUDAPINS AND TYPE $MP', '2347 種別針', '', { c: '$mp' }]] },
  ];
  const TUTO_TOTAL = TUTO.reduce((a, st) => a + st.s.length, 0);
  const tutoKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const tutoState = { open: null, wait: 0 };
  function tutoOf(acc = currentAccount()) {
    db.tuto = db.tuto || {};
    return db.tuto[acc] || (db.tuto[acc] = { step: null, done: {}, at: 0 });
  }
  const tutoDone = (p, si, i) => (p.step != null && si + 1 < p.step) || !!p.done[`${si + 1}:${i}`];
  function tutoCount(p) {
    let n = 0;
    TUTO.forEach((st, si) => st.s.forEach((_, i) => { if (tutoDone(p, si, i)) n++; }));
    return n;
  }
  // 從一段文字裡找出提到哪些小任務：回傳 [{si, i, done}]
  function tutoFind(text) {
    const out = [];
    const lines = String(text || '').split('\n');
    TUTO.forEach((st, si) => st.s.forEach((sub, i) => {
      const k = tutoKey(sub[0]).slice(0, 34);
      for (const ln of lines) {
        if (!tutoKey(ln).includes(k)) continue;
        const done = /:did:|✅|☑|✔/i.test(ln) ? true : /:do:|❌|⬜|◻/i.test(ln) ? false : null;
        out.push({ si, i, done });
        break;
      }
    }));
    return out;
  }
  // Mudae 的 $tuto 回覆、或「完成小任務」的訊息 → 更新進度
  function checkTuto(li) {
    if (!isBotMsg(li)) return;
    const ct = textOf(li.querySelector('[id^="message-content-"]'));
    const emb = embedRoots(li).map(readEmbed);
    const text = [ct, ...emb.map((e) => [e.author, e.title, e.desc, e.footer].filter(Boolean).join('\n'))].join('\n');
    if (!/tuto|step|substep/i.test(text) && !/:did:|:do:/.test(text)) return;
    const hits = tutoFind(text);
    if (!hits.length) return;
    const mine = [...myNames()].some((n) => n && text.toLowerCase().includes(n));
    const ab = cmdAboveInfo(li);
    const waiting = Date.now() - tutoState.wait < 20000 && (!ab || ab.mine);
    if (!waiting && !mine) return;   // 大廳裡別人的教學不算
    const p = tutoOf();
    if (waiting && hits.some((h) => h.done !== null)) {
      // 整頁的教學：出現最多的那一步就是目前這一步
      const cnt = {};
      hits.forEach((h) => { cnt[h.si] = (cnt[h.si] || 0) + 1; });
      const si = +Object.entries(cnt).sort((a, b) => b[1] - a[1])[0][0];
      const m = /step\s*(\d+)/i.exec(text);
      const step = m ? +m[1] : si + 1;
      const viewingOld = /\$tuto\s+\d/.test(cmdAbove(li) || '');
      if (!viewingOld) p.step = step;
      hits.filter((h) => h.si === step - 1 && h.done !== null).forEach((h) => { p.done[`${step}:${h.i}`] = h.done; });
      tutoState.wait = 0;
      tutoState.open = p.step;
    } else if (/substep|completed|complété/i.test(text)) {
      hits.forEach((h) => { p.done[`${h.si + 1}:${h.i}`] = true; });
      if (p.step == null) p.step = hits[0].si + 1;
    } else return;
    p.at = Date.now();
    save();
    if (state.view === 'tasks') render();
  }
  async function tutoReadSend() {
    if (!(await ensureLobby())) return;
    const t0 = Date.now();
    tutoState.wait = t0;
    if (!(await sendCmd('$tuto'))) return;
    toast('讀取中…');
    watchReply('$tuto', (text) => {
      setTimeout(() => {
        if (tutoOf().at >= t0) { toast('教學進度更新了'); if (state.view === 'tasks') render(); return; }
        toast(`讀不到進度，Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`);
      }, 300);
    });
  }

  // ===== 抽卡範圍：西洋／真人開關、停用作品清單 =====
  function msetOf(acc = currentAccount()) {
    db.mset = db.mset || {};
    return db.mset[acc] || (db.mset[acc] = { western: null, irl: null, dl: [], slots: null, dlAt: 0 });
  }
  const cleanName = (x) => String(x || '').replace(/:[\w~]+:|[*_`~]/g, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  // $tw／$toggleirl 的回覆：「…now disabled…」＝不會抽到，「…now enabled…」＝會抽到
  function readToggleReply(text) {
    if (/disabled|désactiv|no longer/i.test(text)) return false;
    if (/enabled|activ/i.test(text)) return true;
    return null;
  }
  // $dl 的回覆：一行一部作品，旁邊可能有角色數；「已用／上限」在標題或頁尾
  function readDlReply(text) {
    const m = /(\d+)\s*\/\s*(\d+)/.exec(text);
    const names = [];
    for (const ln of String(text).split('\n')) {
      const t = cleanName(ln);
      if (!t || t.length > 80) continue;
      if (/disable ?list|disabled|slot|page|\$|^\d+\s*\/\s*\d+$|empty|no series|antidisable|bundle:|total/i.test(t)) continue;
      names.push(t);
    }
    return { names, slots: m ? [+m[1], +m[2]] : null, empty: /empty|no series|nothing/i.test(text) };
  }
  async function msetSend(cmd, onReply) {
    if (!(await ensureLobby())) return false;
    if (!(await sendCmd(cmd))) return false;
    watchReply(cmd, (text) => { try { onReply(text); } finally { save(); if (state.view === 'settings' || state.view === 'disable') render(); } });
    return true;
  }
  function disableSeries(name, img) {
    const st = msetOf();
    return msetSend(`$d ${name}`, (text) => {
      if (/added|disabled|ajout/i.test(text) && !/already|not found|no result|cannot|can't|limit/i.test(text)) {
        const shown = /^\s*(.+?)\s+(?:has been|is now|was)\s/im.exec(cleanName(text.split('\n')[0]))?.[1] || name;
        if (!st.dl.some((x) => x.toLowerCase() === shown.toLowerCase())) st.dl.push(shown);
        if (img) { st.dlImg = st.dlImg || {}; st.dlImg[shown.toLowerCase()] = img; }
        const m = /\((\d+)\s*\/\s*(\d+)\)/.exec(text);
        if (m) st.slots = [+m[1], +m[2]];
        toast(`已停用：${shown}`);
      } else toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 90)}`);
    });
  }
  function enableSeries(name) {
    const st = msetOf();
    return msetSend(`$e ${name}`, (text) => {
      if (/removed|enabled|retir/i.test(text) && !/not found|isn't|is not|no result/i.test(text)) {
        const lc = name.toLowerCase();
        st.dl = st.dl.filter((x) => { const k = x.toLowerCase(); return k !== lc && !k.startsWith(lc) && !lc.startsWith(k); });
        if (st.slots && st.slots[0] > 0) st.slots[0]--;
        toast(`已恢復：${name}`);
      } else toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 90)}`);
    });
  }
  function msetCardHtml(rangeOnly = false) {
    const st = msetOf();
    const sw = (key, label, desc) => {
      const v = st[key];
      const state = v === true ? '<span class="mh-sw on">會抽到</span>' : v === false ? '<span class="mh-sw off">不會抽到</span>' : '<span class="mh-sw">還不知道</span>';
      return `<div class="mh-setrow"><div><div>${label}</div><div class="mh-muted">${desc}</div></div>
        <div class="mh-row" style="gap:10px">${state}${btn(v == null ? '切換' : v ? '關掉' : '打開', 'msetToggle', key, 'mh-sm')}</div></div>`;
    };
    if (rangeOnly) return `
      <div class="mh-card">
        <b>抽卡範圍</b>
        <div class="mh-muted" style="font-size:12px;margin:2px 0 6px">只影響你自己抽到什麼，Wish 的角色不受影響。</div>
        ${sw('western', '西洋作品', '西洋卡通、美漫之類的角色')}
        ${sw('irl', '真人', '演員、歌手、網紅等真實人物')}
      </div>`;
    return `
      <div class="mh-card">
        <div class="mh-setrow" style="flex-direction:column;align-items:stretch;border:0">
          <div class="mh-row"><div><div>Mudae 個人設定總覽</div><div class="mh-muted">${st.ov ? `${timeAgo(st.ov.at)}讀取` : 'Mudae 記錄的所有個人設定'}</div></div>
            ${btn(st.ov ? '{{refresh}}重新讀取' : '{{refresh}}讀取', 'ovRead', '', 'gray mh-sm')}</div>
          ${ovHtml(st.ov)}
        </div>
      </div>`;
  }
  // $ov 個人設定：用括號裡的指令對到中文；能直接切換的給「切換」按鈕
  const OV_ITEMS = {
    togglewestern: ['抽卡範圍', '西洋作品', true], toggleirl: ['抽卡範圍', '真人', true], persrare: ['抽卡範圍', '已被領走角色的出現率', false],
    wishdm: ['通知', 'Wish 私訊通知', false], kakeradm: ['通知', '徽章升級通知', true], spheredm: ['通知', '結婚時顯示球', true],
    hideinfodisable: ['通知', '停用角色的提示表情', true], togglemovepage: ['其他', '允許別人翻我的頁面', true],
    toggleletters: ['抽卡畫面', 'kakera／球按鈕旁的字母', true], disablepins: ['其他', '從 kakera 寶箱拿徽章碎片', true],
    setfooter: ['抽卡畫面', '卡片底部資訊', false], rdmimg: ['抽卡畫面', '隨機圖片', false], imglink: ['抽卡畫面', '圖片連結', true],
    perstogglebutton: ['抽卡畫面', '卡片下的按鈕', false], rollsleft: ['抽卡畫面', '剩餘次數提示的位置', false],
    displaykeys: ['抽卡畫面', '抽到別人角色時顯示鑰匙', true], togglelinkbutton: ['其他', '查詢時的網站按鈕', true],
  };
  const OV_LABEL = [[/gifs? and webp/i, '抽卡畫面', '動圖（GIF／WebP）'], [/custom images/i, '抽卡畫面', '自訂圖片'], [/random images/i, '抽卡畫面', '隨機圖片']];
  const OV_GROUPS = ['抽卡範圍', '抽卡畫面', '通知', '其他'];
  function ovValZh(v) {
    const x = v.trim();
    if (/^enabled$/i.test(x)) return ['開', 'on'];
    if (/^disabled$/i.test(x)) return ['關', 'off'];
    if (/below the image/i.test(x)) return ['圖片下方', ''];
    if (/above the image/i.test(x)) return ['圖片上方', ''];
    if (/depend on/i.test(x)) return ['依伺服器設定', ''];
    if (/^n(\s+n)*$/i.test(x)) return ['都沒開', 'off'];
    return [x, ''];
  }
  function ovHtml(ov) {
    if (!ov?.text) return '';
    if (/player settings/i.test(ov.text)) {
      const groups = {};
      let premium = '';
      for (const raw of ov.text.split('\n')) {
        const l = raw.replace(/[*_`]/g, '').replace(/^[\s·•-]+/, '').trim();
        if (/^\(?player (not )?premium/i.test(l)) { premium = /not/i.test(l) ? '一般玩家' : 'Premium 玩家'; continue; }
        const m = /^(.+?):\s*(.+?)\s*\(\$(\w+)\)\s*$/.exec(l);
        if (!m) continue;
        const [, en, val, cmd] = m;
        let def = OV_ITEMS[cmd.toLowerCase()];
        const lab = OV_LABEL.find(([re]) => re.test(en));
        if (lab) def = [lab[1], lab[2], false];
        const [g, zh, tog] = def || ['其他', en, false];
        const [vz, cls] = ovValZh(val);
        (groups[g] = groups[g] || []).push({ zh, vz, cls, cmd: tog ? cmd : '', en });
      }
      return `${premium ? `<div class="mh-muted" style="font-size:12px;margin:6px 0 2px">${premium}</div>` : ''}${OV_GROUPS.filter((g) => groups[g]).map((g) => `
        <div class="mh-ovg">${g}</div>
        ${groups[g].map((r) => `<div class="mh-ovrow" title="${esc(r.en)}"><span>${esc(r.zh)}</span>
          <span class="mh-row" style="gap:8px;justify-content:flex-end"><span class="mh-ovv ${r.cls}">${esc(r.vz)}</span>
          ${r.cmd ? `<button class="mh-mini" data-act="ovToggle" data-arg="${esc(r.cmd)}">切換</button>` : ''}</span></div>`).join('')}`).join('')}`;
    }
    const lines = ov.text.split('\n')
      .map((l) => l.replace(/:white_check_mark:|:ballot_box_with_check:|:heavy_check_mark:|✅|☑️?/g, '✓').replace(/:x:|:no_entry_sign:|❌|🚫/g, '✗')
        .replace(/:[\w~]+:/g, '').replace(/[*_`]/g, '').trim())
      .filter(Boolean);
    return `<div class="mh-ovlist">${lines.map((l) => {
      const m = /^(.{1,48}?)\s*[:：]\s+(.+)$/.exec(l);
      return m ? `<div class="k">${esc(m[1])}</div><div class="v">${esc(m[2])}</div>` : `<div class="h">${esc(l)}</div>`;
    }).join('')}</div>`;
  }

  // ===== Kakera 塔（$kt）=====
  // 能力說明：用英文關鍵字對到中文，對不到就顯示原文
  const TOWER_ZH = [
    [/wishlist slots/i, (m) => `Wish 清單 +${m[1] || 2} 格`, /\+(\d+) wishlist/i],
    [/spawn chance for your \$?starwish/i, (m) => `星號 Wish 出現率 +${m[1] || 50}%`, /\+(\d+)%/],
    [/disablelist/i, () => '停用清單 +1 格，抽卡範圍再縮小'],
    [/second key/i, (m) => `Wish 的角色有 ${m[1] || 10}% 機率多拿一把鑰匙`, /(\d+)% chance/i],
    [/random buttons for the \$?oh/i, (m) => `收成時多揭開 ${m[1] || 2} 個隨機按鈕`, /unveil (\d+)/i],
    [/spheres when you claim/i, (m) => `每次領取角色多 ${m[1] || 30} 顆球體`, /\+(\d+) spheres/i],
    [/max kakera power/i, (m) => `kakera 能量上限提高到 ${m[1] || 110}%`, /to (\d+)%/i],
    [/kakera buttons cost/i, (m) => `領 kakera 少耗 ${m[1] || 4}% 能量`, /-(\d+)%/],
    [/gold keys max bonus/i, (m) => `金鑰匙每 3 小時多領 ${m[1] || 500} kakera`, /\+([\d,]+) kakera/i],
    [/light kakera/i, () => '淺色 kakera 多給 1 個隨機 kakera'],
    [/roll per hour|rolls per hour/i, (m) => `每小時多 ${m[1] || 1} 次抽卡`, /\+(\d+) roll/i],
    [/\$?colormm|\$?colorpr/i, () => '解鎖背包和個人資料的顏色設定'],
  ];
  function towerZh(en) {
    for (const [re, f, num] of TOWER_ZH) if (re.test(en)) return f(num ? (num.exec(en) || []) : []);
    return en;
  }
  const towerState = { wait: 0 };
  function readTower() {
    towerState.wait = Date.now();
    return sendCmd('$kt');
  }
  // ===== 球體小遊戲（$oh 收成、$oc 寶箱）：Mudae 給一盤按鈕，只能點幾下，在面板裡照樣點 =====
  let sphereLi = null;
  const sphereText = (li) => [textOf(li.querySelector('[id^="message-content-"]')), textOf(li.querySelector('[id^="message-accessories-"]'))].join('\n');
  const isSphereMsg = (li) => isBotMsg(li) && /you can click\s*\**\s*\d+\s*\**\s*times?/i.test(sphereText(li));
  const sphereButtons = (li) => [...(li.querySelector('[id^="message-accessories-"]')?.querySelectorAll('button') || [])]
    .filter((b) => b.querySelector('img') && !b.closest('article'));
  function findSphereLi() {
    if (sphereLi && sphereLi.isConnected) return sphereLi;
    const lis = [...document.querySelectorAll('li[id^="chat-messages-"]')].reverse().slice(0, 40);
    for (const li of lis) {
      if (!isSphereMsg(li)) continue;
      const ab = cmdAboveInfo(li);
      const ts = msgTime(li);
      if ((!ab || ab.mine) && (!ts || Date.now() - ts < 3 * 60000)) return (sphereLi = li);
    }
    return null;
  }
  function checkSphere(li) {
    if (!isSphereMsg(li)) return;
    const ab = cmdAboveInfo(li);
    if (ab && !ab.mine) return;
    sphereLi = li;
    renderSphere();
  }
  function sphereHtml() {
    const li = findSphereLi();
    if (!li) return '<div class="mh-muted" style="font-size:12px;margin-top:10px">按「收成」或「開寶箱」後，Mudae 的按鈕盤會出現在這裡，可以直接在這裡點。</div>';
    const t = sphereText(li);
    const total = +((/click\s*\**\s*(\d+)/i.exec(t) || [])[1] || 0);
    const gains = t.split('\n').map((l) => (/\+\s*([\d,]+)/.exec(l) || [])[1]).filter(Boolean).map(toNum);
    const stock = (/stock\s*:?\s*\**\s*([\d,]+)/i.exec(t) || [])[1];
    const left = Math.max(0, total - gains.length);
    const ts = msgTime(li);
    const over = left <= 0 || (ts && Date.now() - ts > 2 * 60000);
    const cells = sphereButtons(li).map((b, i) => {
      const img = b.querySelector('img');
      const picked = /colorBrand|brand|primary/i.test(b.className);
      const off = over || b.disabled || b.getAttribute('aria-disabled') === 'true';
      return `<button class="mh-scell ${picked ? 'picked' : ''}" data-act="sphereClick" data-arg="${i}" ${off ? 'disabled' : ''}>${img ? `<img src="${esc(img.src)}" alt="">` : '?'}</button>`;
    }).join('');
    const sum = gains.reduce((a, b) => a + b, 0);
    return `<div class="mh-row" style="margin:14px 0 8px;justify-content:flex-start;gap:12px">
        <b>${over ? (left <= 0 ? '點完了' : '時間到了') : `還可以點 ${left} 下`}</b>
        <span class="mh-muted" style="font-size:12px">藍色球多揭開 3 格、青色球多揭開 1 格</span></div>
      <div class="mh-sgrid">${cells}</div>
      ${gains.length ? `<div style="margin-top:10px">這次拿到 <b class="mh-ka">${fmt(sum)}</b> 顆球體${stock ? `<span class="mh-muted"> · 庫存 ${esc(stock)}</span>` : ''}</div>` : ''}`;
  }
  function renderSphere() {
    const el = document.getElementById('mh-sphere');
    if (el) el.innerHTML = sphereHtml();
  }
  // 徽章升級：Mudae 問「Do you really want to melt those kakera into a power badge?」
  let pendingBadge = null;
  function checkBadgeAsk(li) {
    if (!pendingBadge || Date.now() - pendingBadge.at > 90000 || !isBotMsg(li)) return;
    const plain = textOf(li.querySelector('[id^="message-content-"]'));
    if (!/really want to melt|into a power badge/i.test(plain)) return;
    const ab = cmdAboveInfo(li);
    if (ab && !ab.mine) return;
    const { b, d } = pendingBadge;
    pendingBadge = null;
    const channel = location.pathname;
    askBox(`花 ${fmt(d.next)} kakera，把 ${b.zh}（${b.key}）升到 ${ROMAN_S[d.level + 1] || ''}？`, '升級').then((ok) =>
      sendInChannel(channel, ok ? 'y' : 'n').then((sent) => {
        if (!sent) return;
        toast(ok ? `${b.zh} 升級了，更新資料中…` : '已取消升級');
        if (ok) setTimeout(() => onAction('upRefresh', ''), 2000);
      }));
  }
  // Mudae 問「真的要花 X kakera 蓋這層嗎」：跳確認框，按了才送 y
  let pendingTower = null;
  function checkTowerAsk(li) {
    if (!pendingTower || Date.now() - pendingTower.at > 90000 || !isBotMsg(li)) return;
    const plain = textOf(li.querySelector('[id^="message-content-"]'));
    if (!/do you really want to spend/i.test(plain) || !/reach the floor/i.test(plain)) return;
    const ab = cmdAboveInfo(li);
    if (ab && !(ab.mine && /^\$build\b/i.test(ab.text))) return;   // 是別人的 $build
    const pt = pendingTower;
    pendingTower = null;
    const channel = location.pathname;
    askBox(`花 ${fmt(pt.cost)} kakera 蓋第 ${pt.floor} 層？\n能力：${towerZh(pt.perk)}\n\n每個能力只能選一次，蓋完下一層會再貴 5,000。`, '蓋這層').then((ok) =>
      sendInChannel(channel, ok ? 'y' : 'n').then((sent) => {
        if (!sent) return;
        if (ok) {
          const a = acct(currentAccount());
          if (a.tower) { a.tower.built = [...new Set([...(a.tower.built || []), pt.n])]; save(); }
          toast(`蓋好了：${towerZh(pt.perk)}`);
          setTimeout(() => readTower(), 1500);
        } else toast('已取消');
      }));
  }
  // 數字表情 → 數字：2️⃣ / :two: / :2_: / :keycap_ten: / 一般數字
  const NUM_WORD = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, keycap_ten: 10, eleven: 11, twelve: 12 };
  function emojiNum(tok) {
    const t = String(tok || '').toLowerCase();
    const d = /(\d[\d,]*)/.exec(t);
    if (d) return toNum(d[1]);
    const w = /:?([a-z_]+):?/.exec(t);
    return w && NUM_WORD[w[1]] != null ? NUM_WORD[w[1]] : null;
  }
  // 自己打的 $fcu／$bku 也順便記下來（不用一定按面板的按鈕）
  function checkSmall(li) {
    if (!isBotMsg(li)) return;
    const ab = cmdAboveInfo(li);
    if (!ab || !ab.mine) return;
    const c = ab.text.toLowerCase();
    const text = [textOf(li.querySelector('[id^="message-content-"]')), ...embedRoots(li).map(readEmbed).map((e) => [e.author, e.title, e.desc, e.footer].filter(Boolean).join('\n'))].filter(Boolean).join('\n');
    if (!text) return;
    const ts = msgTime(li) || Date.now();
    if (Date.now() - ts > 30 * 60000) return;
    const a = acct(currentAccount());
    if (/^\$(fcu|freeclaimsup)\b/.test(c)) {
      const n = readFcu(text);
      if (n != null && !(a.fc && a.fc.at > ts)) { a.fc = { n, text, at: ts }; save(); if (state.view === 'up') render(); refreshTimers(); }
    } else if (/^\$bku\b/.test(c)) {
      const b = readBku(text, ts);
      if (b && !(a.bkuInfo && a.bkuInfo.at > ts)) { a.bkuInfo = b; save(); if (state.view === 'up') render(); refreshTimers(); }
    } else if (/^\$bonus\b/.test(c)) {
      const full = ab.li ? replyTextAfter(ab.li) : text;
      if (full.length > 30 && !(a.bonus && a.bonus.at > ts && a.bonus.text.length >= full.length)) { a.bonus = { text: full, at: ts }; save(); if (state.view === 'up') render(); }
    } else if (/^\$(oh|oc)\b/.test(c)) {
      const k = c.startsWith('$oh') ? 'oh' : 'oc';
      const at = readRefill(text, ts);
      a.harvest = a.harvest || {};
      if (at) a.harvest[k] = { refill: at, at: ts };
      else if (/don'?t have any \$?oc available|need the kakera diamond badge/i.test(text)) a.harvest[k] = { need: true, at: ts };
      else return;
      save(); if (state.view === 'up') render();
    }
  }
  function replyTextAfter(cmdLi) {
    const out = [];
    for (let cur = cmdLi.nextElementSibling, k = 0; cur && k < 6; cur = cur.nextElementSibling, k++) {
      if (!cur.matches?.('li[id^="chat-messages-"]')) continue;
      if (!isBotMsg(cur)) {
        // Discord 把同一個人連續的訊息畫成沒有名字的一則：沒有自己的內容就看下一則
        if (textOf(cur.querySelector('[id^="message-content-"]'))) break;
        if (!embedRoots(cur).length) break;
      }
      out.push([textOf(cur.querySelector('[id^="message-content-"]')), ...embedRoots(cur).map(readEmbed).map((e) => [e.author, e.title, e.desc, e.footer].filter(Boolean).join('\n'))].filter(Boolean).join('\n'));
    }
    return out.join('\n');
  }
  // $oh／$oc 用完時：「Time to wait before the refill: 12h 11 min.」
  function readRefill(text, ts) {
    const m = /before the refill:?\s*\**\s*(?:(\d+)\s*h)?\s*(\d+)?\s*min/i.exec(String(text).replace(/[*_`]/g, ''));
    return m ? ts + ((+m[1] || 0) * 60 + (+m[2] || 0)) * 60000 : null;
  }
  // $bku：「(Keys LVL 6+) 4,500 to collect before the next reset (1h 21 min.)」
  function readBku(text, ts) {
    const t = String(text).replace(/[*_`]/g, '');
    const amt = /([\d,]+)\s*(?::[\w~]*:|[^\d\n]{0,3})?\s*to collect/i.exec(t);
    const rs = /next reset\s*\(?\s*(?:(\d+)\s*h)?\s*(\d+)?\s*min/i.exec(t);
    const pr = /(\d+)\s*%/.exec(t);
    if (!amt && !rs) return null;
    return { left: amt ? toNum(amt[1]) : null, resetAt: rs ? ts + ((+rs[1] || 0) * 60 + (+rs[2] || 0)) * 60000 : null, prob: pr ? +pr[1] : null, at: ts };
  }
  function checkTower(li) {
    if (!isBotMsg(li)) return;
    const e = embedRoots(li)[0];
    if (!e) return;
    const em = readEmbed(e);
    const d = em.desc || '';
    const lvm = /current level is\s*\**\s*([^\s*]+)/i.exec(d);
    if (!lvm) return;
    const lv = [0, String(emojiNum(lvm[1]) ?? '')];
    if (lv[1] === '') return;
    const ab = cmdAboveInfo(li);
    const fromMe = ab ? ab.mine && /^\$(kt|kakeratower)\b/i.test(ab.text) : Date.now() - towerState.wait < 20000;
    if (!fromMe) return;   // 大廳裡別人的塔不算
    towerState.wait = 0;
    const a = acct(currentAccount());
    const old = a.tower || {};
    // 已經蓋過的能力：Mudae 可能用刪除線或勾勾標，兩種都認；再加上自己記的
    const struck = [...e.querySelectorAll('s, del')].map((x) => x.textContent.trim()).filter(Boolean);
    const perks = [];
    for (const ln of d.split('\n')) {
      const m = /\[(\d+)\]\s*(.+)$/.exec(ln);
      if (!m) continue;
      const n = +m[1];
      const en = m[2].trim();
      const pre = ln.slice(0, ln.indexOf('['));
      const built = /✅|☑|✔|:white_check_mark:|:ballot_box_with_check:|:heavy_check_mark:|:did:/.test(pre) || struck.some((x) => en.includes(x) || x.includes(en))
        || (old.built || []).includes(n);
      perks.push({ n, en: en.replace(/✅|☑|✔|:\w+:/g, '').trim(), built });
    }
    const cost = /next level costs\s*\**\s*([\d,]+)/i.exec(d);
    const have = /you have\s*\**\s*([\d,]+)/i.exec(d);
    const level = toNum(lv[1]);
    a.tower = { level, cost: cost ? toNum(cost[1]) : null, perks, built: level ? (old.built || []).filter((n) => perks.some((p) => p.n === n)) : [], at: Date.now() };
    perks.forEach((p) => { if (p.built && !a.tower.built.includes(p.n)) a.tower.built.push(p.n); });
    if (have) a.kakera = toNum(have[1]);
    save();
    if (state.view === 'up') render();
  }
  function towerCardHtml(a, isCur) {
    const t = a?.tower;
    const bal = a?.kakera;
    const head = `<div class="mh-row"><div><b>Kakera 塔</b>
        <span class="mh-muted" style="margin-left:8px">${t ? `已蓋 ${t.level} 層${t.cost ? ` · 下一層 ${fmt(t.cost)} kakera` : ''} · ${timeAgo(t.at)}讀取` : '還沒讀取'}</span></div>
        ${isCur ? btn('{{refresh}}讀取', 'towerRead', '', 'gray mh-sm') : ''}</div>`;
    if (!t) return `<div class="mh-card">${head}<div class="mh-muted" style="font-size:12px;margin-top:6px">每蓋一層選一個能力（每層不同），下一層會再貴 5,000 kakera。蓋滿 12 層可以再蓋第二座，加成比較少。</div></div>`;
    const rows = t.perks.map((p) => {
      const can = isCur && !p.built && t.cost != null && (bal == null || bal >= t.cost);
      const right = p.built ? `<span class="mh-ka">${I('check')}已蓋</span>`
        : isCur ? `<button class="mh-btn ${can ? '' : 'gray'} mh-sm" data-act="towerBuild" data-arg="${p.n}" ${can ? '' : 'disabled'}>蓋這層</button>` : '';
      return `<div class="mh-tperk ${p.built ? 'done' : ''}"><span class="no">${p.n}</span><span class="tx" title="${esc(p.en)}">${esc(towerZh(p.en))}</span>${right}</div>`;
    }).join('');
    const short = t.cost != null && bal != null && bal < t.cost ? `<div class="mh-muted" style="font-size:12px;margin-top:6px">kakera 不夠，還差 ${fmt(t.cost - bal)}。</div>` : '';
    return `<div class="mh-card">${head}${short}<div class="mh-tperks">${rows}</div>
      ${isCur && t.level ? `<div class="mh-row" style="justify-content:flex-end;margin-top:8px">${btn('拆掉重蓋（退回 kakera）', 'towerDestroy', '', 'gray mh-sm')}</div>` : ''}</div>`;
  }

  // ---------- 各畫面 ----------
  const btn = (label, act, arg = '', cls = '') =>
    `<button class="mh-btn ${cls}" data-act="${act}" data-arg="${esc(arg)}">${withIcons(esc(label))}</button>`;

  const fmtLeft = (ms) => {
    const sec = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
  };
  // 有倒數就顯示倒數，時間到或現在就可以 → 顯示「可以」
  const CHIP_LABEL = { daily: '領取', dk: '領取', rt: '重置結婚', rolls: '重置抽卡', fc: '免費 claim' };
  const chipBtn = (cmd, field) => `<button class="mh-mini mh-go" data-act="chipCmd" data-arg="${esc(cmd)}|${field}" title="${esc(CHIP_LABEL[field] || '')}">▶ ${CHIP_LABEL[field] || '送出'}</button>`;
  const cd = (deadline, nowOk, okText = '可以', cmd = '', field = '') => {
    const ok = cmd ? chipBtn(cmd, field) : `<span class="mh-ok">${ICON.check}${okText}</span>`;
    if (nowOk || (deadline && deadline <= Date.now())) return ok;
    if (!deadline) return '<span class="mh-muted">—</span>';
    return `<span class="mh-cd" data-t="${deadline}" data-done="${esc(okText)}"${cmd ? ` data-btn="${esc(cmd)}|${field}"` : ''}>${fmtLeft(deadline - Date.now())}</span>`;
  };
  // 金鑰匙 kakera（$bku）：有「已拿/上限」就顯示數字，不然顯示倒數或可以領
  function bkuShort(t) {
    const b = t?.bku;
    if (!b) return '';
    if (b.cur != null && b.max) return `鑰匙 ${fmt(b.cur)}/${fmt(b.max)}`;
    if (b.ready) return '鑰匙可領';
    if (t.bkuAt && t.bkuAt > Date.now()) return `鑰匙 <span class="mh-cd" data-t="${t.bkuAt}" data-done="可領">${fmtLeft(t.bkuAt - Date.now())}</span>`;
    return '';
  }
  const ROLL_TYPES = [['女角', 'w'], ['男角', 'h'], ['我全都要', 'm']];
  // 目前選的抽卡指令：女／男／全部 ＋ 有沒有勾「遊戲」
  const rollCmd = () => {
    const m = /^\$([whm])([ag]?)$/.exec(settings.rollType || '$wa') || [0, 'w', 'a'];
    const src = m[2];   // a＝動漫、g＝遊戲、空的＝兩個都要
    return { base: m[1], src, game: src === 'g', anime: src !== 'g', gameOn: src !== 'a', cmd: `$${m[1]}${src}` };
  };
  const isRollView = () => state.view === 'home' || state.view === 'roll';   // 抽卡頁就是首頁
  // 首頁計時卡右邊的小圖示：其他功能的入口，滑鼠移上去才顯示說明
  const HOME_ICON = `<svg class="mh-ico" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M4.5 15.5 16 5l11.5 10.5" fill="none" stroke="#1e1f22" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M4.5 15.5 16 5l11.5 10.5" fill="none" stroke="#f0b232" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M8 14.5V27h16V14.5L16 7.5z" fill="#e8d6a8" stroke="#1e1f22" stroke-width="1.2" stroke-linejoin="round"/>
    <rect x="13.2" y="18.5" width="5.6" height="8.5" rx="1" fill="#b9832f" stroke="#1e1f22" stroke-width="1.1"/></svg>`;
  const NAV_ITEMS = () => [
    ['home', HOME_ICON, '主頁', '抽卡、最近抽到'],
    ['bag', BAG_ICON, '背包', '後宮角色、價值統計'],
    ['wish', WISH_ICON, '祈願', 'Wish／Like 清單、刪除'],
    ['rank', RANK_ICON, '排行榜', '全 Mudae 角色人氣排名'],
    ['up', UP_ICON, '能力提升', '徽章等級、升級花費'],
    ['friends', FRIEND_ICON, '好友', '看好友的背包'],
    ['tasks', TASK_ICON, '任務', 'Mudae 教學任務、獎勵'],
  ];
  // 每一頁都有導覽列：寬的時候浮在右邊，窄的時候一排在上面；目前這頁變灰
  const NAV_OF = { fbag: 'friends', fwish: 'friends', tradeReq: 'bag', tradeConfirm: 'bag', roll: 'home' };
  function navHtml() {
    return navFloatHtml() + navBarHtml();
  }
  function navFloatHtml() {
    const cur = NAV_OF[state.view] || state.view;
    return `<div class="mh-navcol mh-navfloat">${NAV_ITEMS().map(([v, ic, t2, d]) => `<button class="mh-navic ${cur === v ? 'on' : ''}" data-act="go" data-arg="${v}" data-tip="${esc(t2)}｜${esc(d)}">${ic}<span>${t2}</span></button>`).join('')}</div>`;
  }
  function navBarHtml() {
    const cur = NAV_OF[state.view] || state.view;
    return `<div class="mh-navbar">${NAV_ITEMS().map(([v, ic, t2, d]) => `<button class="mh-navic ${cur === v ? 'on' : ''}" data-act="go" data-arg="${v}" title="${esc(d)}">${ic}<span>${t2}</span></button>`).join('')}</div>`;
  }
  function timersCard(withNav = false) {
    const acc = currentAccount();
    const a = db.accounts[acc];
    const t = a?.tu;
    // o.tone：顏色；o.ready：現在可以用（亮起來）；o.pct：進度條；o.end/o.span：倒數進度條（每秒更新）
    const chip = (icon, label, val, sub = '', o = {}) => {
      const now = Date.now();
      const pct = o.end && o.span ? Math.max(0, Math.min(100, 100 - ((o.end - now) / o.span) * 100)) : o.pct;
      const bar = pct != null ? `<div class="mh-cbar"><i style="width:${pct.toFixed(1)}%"${o.end && o.span ? ` data-end="${o.end}" data-span="${o.span}"` : ''}></i></div>` : '';
      return `<div class="mh-chip ${o.tone || ''} ${o.ready ? 'ready' : ''}"><div class="mh-chip-l"><span class="mh-cic">${ICON[icon] || icon}</span>${label}</div><div class="mh-chip-v">${val}</div>${sub ? `<div class="mh-chip-s">${sub}</div>` : ''}${bar}</div>`;
    };
    const H = 3600000;
    const span = (end, guess) => (end ? Math.max(guess, end - (t?.at || Date.now())) : 0);
    const claimReady = !!t?.claimNow;
    const rtReady = !!(t && !t.claimNow && (t.rtNow || (t.rtAt && t.rtAt <= Date.now())));
    const dailyReady = !!(t && !t.dailySent && (t.dailyNow || (t.dailyAt && t.dailyAt <= Date.now())));
    const dkReady = !!(t && !t.dkSent && (t.dkNow || (t.dkAt && t.dkAt <= Date.now())));
    const chips = t ? [
      // 大字：可領取，或結婚後的 rt 冷卻；小字：claim 重置倒數
      chip('heart', 'Claim', t.claimNow ? `<span class="mh-ok">${ICON.check}可領取</span>`
          : (t.rtNow || (t.rtAt && t.rtAt <= Date.now())) ? chipBtn('$rt', 'rt')
          : t.rtAt ? `<span class="mh-rtcd">rt冷卻</span> <span class="mh-cd" data-t="${t.rtAt}" data-btn="$rt|rt">${fmtLeft(t.rtAt - Date.now())}</span>`
          : '<span class="mh-muted">rt冷卻中</span>',
        [t.claimReset ? `重置 <span class="mh-cd" data-t="${t.claimReset}" data-done="${t.claimNow ? '已重置' : '可領取'}">${fmtLeft(t.claimReset - Date.now())}</span>` : '',
          a?.fc?.n ? `免費 ${a.fc.n} 次` : ''].filter(Boolean).join(' · '),
        { tone: 'pink', ready: claimReady || rtReady, ...(t.claimReset ? { end: t.claimReset, span: span(t.claimReset, 3 * H) } : {}) }),
      chip('zap', 'Kakera', t.power != null ? `${t.power}%` : cd(t.kakNow ? null : t.kakAt, t.kakNow, '可領取'),
        [t.cost ? `每次 ${t.cost}%` : '', bkuShort(t)].filter(Boolean).join(' · '),
        { tone: 'gold', ready: (t.power ?? 0) >= (t.cost || 100) || !!t.kakNow, ...(t.power != null ? { pct: Math.min(100, t.power) } : {}) }),
      chip('cards', '抽卡', t.rolls != null ? `剩 <b>${t.rolls}</b> 次${t.rolls === 0 && t.rollStock && !t.rollsSent ? ' ' + chipBtn('$rolls', 'rolls') : ''}` : '—',
        t.rollReset ? `重置 <span class="mh-cd" data-t="${t.rollReset}" data-done="已重置">${fmtLeft(t.rollReset - Date.now())}</span>` : '',
        { tone: 'blue', ready: (t.rolls || 0) > 0, ...(t.rolls != null && t.rollsMax ? { pct: (t.rolls / t.rollsMax) * 100 } : {}) }),
      chip('calendar', '每日獎勵', t.dailySent ? '<span class="mh-muted">已送出</span>' : cd(t.dailyNow ? null : t.dailyAt, t.dailyNow, '可領取', '$daily', 'daily'),
        dailyReady ? '送出一次抽卡重置' : '每 20 小時一次',
        { tone: 'green', ready: dailyReady, ...(t.dailyAt && !dailyReady ? { end: t.dailyAt, span: 20 * H } : dailyReady ? { pct: 100 } : {}) }),
      chip('gem', '每日 Kakera', t.dkSent ? '<span class="mh-muted">已送出</span>' : cd(t.dkNow ? null : t.dkAt, t.dkNow, '可領取', '$dky', 'dk'),
        dkReady ? '可以領 kakera' : '每 20 小時一次',
        { tone: 'purple', ready: dkReady, ...(t.dkAt && !dkReady ? { end: t.dkAt, span: 20 * H } : dkReady ? { pct: 100 } : {}) }),
    ].join('') : [['heart', 'Claim', 'pink'], ['zap', 'Kakera', 'gold'], ['cards', '抽卡', 'blue'], ['calendar', '每日獎勵', 'green'], ['gem', '每日 Kakera', 'purple']]
      .map(([ic, lb, tone]) => chip(ic, lb, '<span class="mh-muted">—</span>', '', { tone })).join('');
    const readyN = [claimReady || rtReady, dailyReady, dkReady, (t?.rolls || 0) > 0].filter(Boolean).length;
    return `
      <div class="mh-card mh-timers">
        <div class="mh-row" style="margin-bottom:8px">
          <div><b style="font-size:16px">${esc(acc)}</b>
            <span class="mh-ka" style="margin-left:10px">${fmt(a?.kakera)} ka</span>
            ${t?.rollStock ? `<span class="mh-muted mh-stock"><span class="mh-li">${ICON.ticket}</span>重置券 ${t.rollStock}</span>` : ''}
            ${t && readyN ? `<span class="mh-readyn">${readyN} 件可以做</span>` : ''}</div>
          <div class="mh-row" style="gap:8px">
            <span class="mh-muted">${t ? `上次更新：${timeAgo(t.at)}` : ''}</span>
            <button class="mh-ic" data-act="tuRefresh" title="重新整理">${ICON.refresh}</button>
          </div>
        </div>
        ${withNav ? `<div class="mh-timerrow"><div class="mh-chips">${chips}</div>
          <div class="mh-navcol">${NAV_ITEMS().map(([v, ic, t2, d]) =>
            `<button class="mh-navic" data-act="go" data-arg="${v}" data-tip="${esc(t2)}｜${esc(d)}">${ic}<span>${t2}</span></button>`).join('')}</div></div>`
          : `<div class="mh-chips">${chips}</div>`}
        ${t ? '' : `<div class="mh-muted mh-hint">還沒有這個帳號的倒數資料，按右上角的 <span class="mh-li">${ICON.refresh}</span>就會更新。</div>`}
      </div>`;
  }
  // 狀態列：每格只顯示一個東西——能按的就顯示按鈕，沒得按才顯示倒數；文字說明放在滑鼠提示
  function statusBar(full = true) {
    const a = db.accounts[currentAccount()];
    const t = a?.tu;
    const now = Date.now();
    const left = (end) => (end && end > now ? fmtLeft(end - now) : '');
    const cdSpan = (end, done, btnSpec = '') => `<span class="mh-cd" data-t="${end}" data-done="${done}"${btnSpec ? ` data-btn="${btnSpec}"` : ''}>${fmtLeft(end - now)}</span>`;
    const it = (icon, tip, val, ready) => `<div class="mh-sitem ${ready ? 'ready' : ''}" data-tip="${esc(tip)}"><span class="mh-cic">${ICON[icon]}</span><span class="mh-svv">${val}</span></div>`;
    const refresh = `<button class="mh-ic mh-sref" data-act="tuRefresh" title="${t ? `更新計時（上次 ${timeAgo(t.at)}）` : '更新計時'}">${ICON.refresh}</button>`;
    if (!t) {
      return `<div class="mh-sbar">${[['heart', 'Claim'], ['zap', 'Kakera'], ['cards', '抽卡'], ...(full ? [['calendar', '每日獎勵'], ['gem', '每日 kakera']] : [])]
        .map(([ic, lb]) => it(ic, lb, '<span class="mh-muted">—</span>', false)).join('')}${refresh}</div>`;
    }
    // Claim：可領取 > $rt > 重置倒數
    const claimReady = !!t.claimNow;
    const rtReady = !t.claimNow && (t.rtNow || (t.rtAt && t.rtAt <= now));
    const fcReady = !claimReady && !rtReady && a?.fc?.n > 0;
    const claim = claimReady ? '<span class="mh-ok">可領取</span>'
      : rtReady ? chipBtn('$rt', 'rt')
      : fcReady ? chipBtn('$fc', 'fc')
      : t.claimReset ? cdSpan(t.claimReset, '可領取') : '—';
    const claimTip = ['Claim', t.claimReset && left(t.claimReset) ? `重置 ${left(t.claimReset)}` : '', !claimReady && t.rtAt && t.rtAt > now ? `rt 冷卻 ${left(t.rtAt)}` : '', a?.fc?.n ? `免費 claim 剩 ${a.fc.n} 次` : ''].filter(Boolean).join('｜');
    // 抽卡：還有次數 > 重置券 > 重置倒數
    const rolls = t.rolls ? `剩 ${t.rolls}`
      : t.rolls === 0 && t.rollStock && !t.rollsSent ? chipBtn('$rolls', 'rolls')
      : t.rollReset ? cdSpan(t.rollReset, '已重置') : '—';
    const rollTip = ['抽卡', t.rolls != null ? `剩 ${t.rolls} 次` : '', left(t.rollReset) ? `重置 ${left(t.rollReset)}` : '', t.rollStock ? `重置券 ${t.rollStock}` : ''].filter(Boolean).join('｜');
    const kakReady = (t.power ?? 0) >= (t.cost || 100) || !!t.kakNow;
    const kak = t.power != null ? `${t.power}%` : t.kakNow || (t.kakAt && t.kakAt <= now) ? '<span class="mh-ok">可領取</span>' : t.kakAt ? cdSpan(t.kakAt, '可領取') : '—';
    const kakTip = ['Kakera 體力', t.cost ? `每次 ${t.cost}%` : '', bkuShort(t).replace(/<[^>]+>/g, '')].filter(Boolean).join('｜');
    // 每日：能領就顯示按鈕，不然倒數
    const dayVal = (sent, nowOk, end, cmd, field) => sent ? '<span class="mh-muted">已送出</span>'
      : nowOk || (end && end <= now) ? chipBtn(cmd, field) : end ? cdSpan(end, '', `${cmd}|${field}`) : '—';
    const dailyReady = !t.dailySent && (t.dailyNow || (t.dailyAt && t.dailyAt <= now));
    const dkReady = !t.dkSent && (t.dkNow || (t.dkAt && t.dkAt <= now));
    const items = [
      it('heart', claimTip, claim, claimReady || rtReady || fcReady),
      it('zap', kakTip, kak, kakReady),
      it('cards', rollTip, rolls, (t.rolls || 0) > 0),
      ...(full ? [
        it('calendar', '每日獎勵（每 20 小時）', dayVal(t.dailySent, t.dailyNow, t.dailyAt, '$daily', 'daily'), dailyReady),
        it('gem', '每日 kakera（每 20 小時）', dayVal(t.dkSent, t.dkNow, t.dkAt, '$dky', 'dk'), dkReady),
      ] : []),
    ];
    return `<div class="mh-sbar">${items.join('')}${refresh}</div>`;
  }
  setInterval(() => {
    document.querySelectorAll('#mh-panel .mh-cbar i[data-end]').forEach((el) => {
      const pct = Math.max(0, Math.min(100, 100 - ((+el.dataset.end - Date.now()) / +el.dataset.span) * 100));
      el.style.width = `${pct.toFixed(1)}%`;
    });
    document.querySelectorAll('#mh-panel .mh-cd[data-t]').forEach((el) => {
      const left = +el.dataset.t - Date.now();
      if (left > 0) el.textContent = fmtLeft(left);
      else if (el.dataset.btn) {
        const [cmd, field] = el.dataset.btn.split('|');
        el.outerHTML = chipBtn(cmd, field);
      } else { el.innerHTML = ICON.check + esc(el.dataset.done || ''); el.classList.add('mh-ok'); el.removeAttribute('data-t'); }
    });
  }, 1000);

  // ===== 不用按 $tu 也會自己更新的狀態 =====
  function refreshTimers() {
    const el = document.querySelector('#mh-panel .mh-timers');
    if (el) el.outerHTML = timersCard(state.view === 'home');
    const sb = document.querySelector('#mh-panel .mh-sbar');
    if (sb) sb.outerHTML = statusBar();
    const rb = document.querySelector('#mh-panel .mh-rollbox [data-act="multi"] .lb');
    if (rb) rb.textContent = `連抽 ×${rollsLeft() ?? settings.rollCount}`;
    const m = document.querySelector('#mh-panel .mh-rollbox [data-act="multi"] .lb');
    if (m) m.textContent = `連抽 ×${rollsLeft() ?? settings.rollCount}`;
  }
  const accByMudaeName = (u) => {
    const x = String(u || '').toLowerCase();
    return Object.values(db.accounts).find((a) => (a.mudaeName || '').toLowerCase() === x || a.name.toLowerCase() === x)?.name || null;
  };
  // Emerald 等級決定 $rt 冷卻：I = 50 小時，之後每級 -10 小時
  function rtCooldownMs(accName) {
    const lv = db.accounts[accName]?.badges?.Emerald?.level;
    return lv ? (50 - 10 * (lv - 1)) * 3600000 : null;
  }
  // 抽一張 → 次數 -1
  function onRollSent() {
    const t = db.accounts[currentAccount()]?.tu;
    if (!t || t.rolls == null) return;
    if (t.rolls > 0) t.rolls--;
    save();
    refreshTimers();
  }
  // 結婚成功 → Claim 進入冷卻（顯示 $rt）
  function markClaimed(accName) {
    const t = db.accounts[accName]?.tu;
    if (!t || t.claimNow === false) return;
    t.claimNow = false;
    t.claimedAt = Date.now();
    save();
    if (accName === currentAccount()) { refreshTimers(); toast('結婚成功！Claim 進入冷卻'); }
  }
  // 用了 $rt → 可以再 claim，$rt 進入冷卻
  function markRtUsed(accName) {
    const t = db.accounts[accName]?.tu;
    if (!t) return;
    t.claimNow = true;
    t.rtNow = false;
    const cdMs = rtCooldownMs(accName);
    t.rtAt = cdMs ? Date.now() + cdMs : null;
    t.rtUsedAt = Date.now();
    save();
    refreshTimers();
  }
  // 時間到了自動切換：抽卡次數補滿、可以 claim
  function tickTu() {
    const t = db.accounts[currentAccount()]?.tu;
    if (!t) return;
    const now = Date.now();
    let changed = false;
    if (t.rollReset && now >= t.rollReset) {
      while (t.rollReset <= now) t.rollReset += 3600000;   // 抽卡每小時重置
      if (t.rollsMax) t.rolls = t.rollsMax;
      t.rollsSent = false;
      changed = true;
    }
    if (t.claimReset && now >= t.claimReset && !t.claimNow) {
      t.claimNow = true;
      t.claimReset = null;   // 下一次重置時間要等下次 $tu
      changed = true;
    }
    if (t.rtAt && now >= t.rtAt && !t.rtNow) { t.rtNow = true; changed = true; }
    if (changed) { save(); refreshTimers(); }
  }
  setInterval(tickTu, 1000);


  const views = {
    home() { return views.roll(true); },

    roll(withNav = true) {
      return `
        <div class="mh-rollbox">
          <div class="mh-rolltype">${ROLL_TYPES.map(([t, b]) =>
            `<button class="${rollCmd().base === b ? 'on' : ''}" data-act="rollBase" data-arg="${b}">${t}</button>`).join('')}
            <div class="mh-srcsw">${[['a', '動漫'], ['g', '遊戲']].map(([k, t]) =>
              `<button class="${(k === 'a' ? rollCmd().anime : rollCmd().gameOn) ? 'on' : ''}" data-act="rollSrc" data-arg="${k}" title="可以兩個都選">${t}</button>`).join('')}</div></div>
          <div class="mh-grid g2" style="margin-top:8px">
            <button class="mh-btn mh-one" data-act="send" data-arg="${rollCmd().cmd}">${ROLL_ICON}<span class="lb">單抽</span></button>
            <button class="mh-btn mh-multi" data-act="multi" data-arg="${rollCmd().cmd}">${ROLL_ICON}<span class="lb">連抽 ×${rollsLeft() ?? settings.rollCount}</span></button>
          </div>
          ${rollsLeft() == null ? `<div class="mh-muted" style="margin-top:6px;font-size:12px">按右上角 ${I('refresh')} 更新後，連抽會照剩餘次數抽完</div>` : ''}
        </div>
        <button class="mh-btn red mh-stop" data-act="stop">■ 停止連抽（Esc）</button>
        <div class="mh-status" id="mh-rollstatus">${esc(rollStatus)}</div>
        <div class="mh-sec mh-row"><span>最近抽到</span><span class="mh-row" style="gap:12px">
          <button class="mh-ic mh-banbtn" data-act="go" data-arg="disable" title="停用作品、抽卡範圍">${I('ban')}</button>
          <a data-act="clearRolls" style="cursor:pointer;color:#949ba4">清除</a></span></div>
        <div class="mh-gallery" id="mh-rolllist"></div>
        </div>`;
    },

    char() {
      return `<div id="mh-charbody">${charBodyHtml()}</div>`;
    },

    friends() {
      scanAvatars(true);
      const list = friendList().filter((f) => !isMe(f.name, f.id));
      return `
        <div class="mh-row" style="justify-content:flex-start;margin:2px 2px 10px">
          <span class="mh-muted">點好友就能看他的背包。</span>
          ${btn('{{plus}}從成員名單匯入', 'importScan', '', 'green mh-sm')}
          ${btn(state.friendEdit ? '完成' : '{{gear}}管理好友', 'friendEdit', '', 'gray mh-sm')}
        </div>
        ${state.friendEdit ? `<div class="mh-card">
          <b>好友名單</b><div class="mh-muted" style="font-size:12px;margin:2px 0 8px">存好 Discord ID，交易時一定 @ 得到人。</div>
        <div class="mh-list" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr))">
          ${friendList().map((f, i) => `<div class="mh-item" style="align-items:center;justify-content:flex-start">
            ${avatarHtml(f, 36)}
            <div style="min-width:0;flex:1"><b>${esc(f.name)}</b><div class="mh-muted">${esc(f.id)}</div></div>
            <button class="mh-mini mh-del" data-act="friendDel" data-arg="${i}" title="移除">${I('trash')}</button></div>`).join('') || '<div class="mh-muted">還沒有好友。</div>'}
        </div>
        <textarea id="mh-friendadd" rows="3" placeholder="一行一個：名字 ID&#10;例如：小明 123456789012345678" style="margin-top:6px"></textarea>
        <div class="mh-row" style="gap:8px;margin-top:4px">
          ${btn('{{plus}}加入好友名單', 'friendAdd', '', 'green')}
          <span class="mh-muted">ID 取得方式：Discord 設定 → 進階 → 打開「開發者模式」，再對朋友按右鍵 →「複製使用者 ID」</span>
        </div>
        </div>` : ''}
        ${importBoxHtml()}
        <div class="mh-fgrid">${list.map((f) => {
          const fb = friendBag(friendKey(f));
          const total = (fb?.chars || []).reduce((a, c) => a + (c.value || 0), 0);
          const fwN = friendWishOf(friendKey(f), 'wish')?.chars?.length;
          return `<div class="mh-fcard" data-act="openFriend" data-arg="${esc(friendKey(f))}|${esc(f.name)}">
            <div class="mh-fgo"><button class="mh-mini" data-act="openFriend" data-arg="${esc(friendKey(f))}|${esc(f.name)}|bag" title="看他的背包">${BAG_ICON}背包</button>
              <button class="mh-mini" data-act="openFriend" data-arg="${esc(friendKey(f))}|${esc(f.name)}|wish" title="看他的 Wish 清單">${WISH_ICON}祈願${fwN != null ? ` ${fwN}` : ''}</button></div>
            <div class="av">${avatarOf(f) ? `<img src="${esc(avatarOf(f))}" alt="">` : esc([...f.name].slice(-1)[0] || '?')}</div>
            <div style="min-width:0">
              <div class="nm">${esc(cleanFriendName(f.name))}</div>
              <div class="mh-muted" style="font-size:12px">${fb ? `${fmt(fb.chars.length)} 張 · <span class="mh-ka" style="font-size:12px">${fmt(total)} ka</span> · ${timeAgo(fb.at)}` : '還沒讀過背包'}</div>
              ${(() => { const w = wantedMap(); const n = (fb?.chars || []).filter((c) => w.has(c.name.toLowerCase())).length;
                return n ? `<div class="mh-wanttag wish" style="margin-top:2px">${I('star')}有 ${n} 張你 Wish／Like 的</div>` : ''; })()}
            </div></div>`;
        }).join('') || '<div class="mh-muted">還沒有好友，按「管理好友」加入。</div>'}</div>`;
    },

    fwish() {
      const tabs = `<div class="mh-grid g2" style="margin-bottom:10px">${[['wish', 'Wish 清單'], ['like', 'Like 清單']].map(([k, t]) =>
        `<button class="mh-btn ${(state.fbTab === 'like' ? 'like' : 'wish') === k ? '' : 'gray'}" data-act="fbTab" data-arg="${k}">${t}</button>`).join('')}</div>`;
      return tabs + friendWishHtml();
    },
    fbag() {
      const fb = friendBag(state.friendKey);
      const chars = fb?.chars || [];
      const total = chars.reduce((a, c) => a + (c.value || 0), 0);
      const cmd = /^\d{15,21}$/.test(state.friendKey) ? `$mmkrs <@${state.friendKey}>` : `$mmkrs ${state.friendName}`;
      return `
        <div class="mh-row" style="justify-content:flex-start;margin:2px 2px 8px">
          <span class="mh-muted">${esc(state.friendName)} 的背包更新：${fb ? timeAgo(fb.at) : '還沒讀過'}</span>
          ${dmBtn('fharem', cmd, '{{refresh}}讀取').replace('class="mh-btn ', 'class="mh-btn mh-sm ')}
        </div>
        <div class="mh-grid g2">
          <div class="mh-card"><div class="mh-muted">角色數</div><div class="mh-big">${fb ? fmt(chars.length) : '—'}</div></div>
          <div class="mh-card"><div class="mh-muted">總價值</div><div class="mh-big mh-ka">${fb ? fmt(total) : '—'}</div></div>
        </div>
        <div class="mh-row" style="margin:8px 0 4px">
          <input type="text" data-bind="bagSearch" placeholder="搜尋角色…" value="${esc(state.bagSearch)}" style="flex:1">
          <div class="mh-sortbar">${(() => {
            const w = wantedMap();
            const nW = chars.filter((c) => w.has(c.name.toLowerCase())).length;
            return [['', '全部'], ['wanted', `我 Wish／Like 的（${nW}）`]].map(([k, t]) =>
              `<button class="mh-btn ${(state.fbagFilter || '') === k ? '' : 'gray'}" data-act="fbFilter" data-arg="${k}">${t}</button>`).join('');
          })()}</div>
          <div class="mh-sortbar">${[['value', '價值'], ['rank', '排名'], ['keys', '鑰匙'], ['name', '名稱'], ['orig', '編號']].map(([k, t]) => {
            const on = state.bagSort === k;
            return `<button class="mh-btn ${on ? '' : 'gray'}" data-act="bagSortBy" data-arg="${k}" title="再點一下反過來排">${t}${on ? (state.bagRev ? ' ↑' : ' ↓') : ''}</button>`;
          }).join('')}</div>
        </div>
        <div class="mh-list mh-gallery" id="mh-baglist"></div>
        <div class="mh-tradebar mh-wantbar" id="mh-wantbar">${wantBarHtml()}</div>`;
    },

    bag() {
      const isCur = state.viewAcc === currentAccount();
      const a = db.accounts[state.viewAcc];
      const chars = haremChars(a);
      const total = chars.reduce((s, c) => s + (c.value || 0), 0);
      return `
        <div class="mh-row" style="justify-content:flex-start;margin:-2px 2px 8px">
          <span class="mh-muted">背包更新：${timeAgo(a?.harem?.at)}</span>
          ${dmBtn('harem', '$mmkrs', '{{refresh}}讀取').replace('class="mh-btn ', 'class="mh-btn mh-sm ')}
        </div>
        <div class="mh-grid g2">
          <div class="mh-card"><div class="mh-muted">角色數</div><div class="mh-big">${fmt(chars.length)}</div></div>
          <div class="mh-card"><div class="mh-muted">總價值</div><div class="mh-big mh-ka">${fmt(total)}</div></div>
        </div>
        <div class="mh-muted" id="mh-enrich">${enrichText()}</div>
        ${isCur ? '' : '<div class="mh-muted" style="margin-top:4px">讀取只能用在「目前」帳號。</div>'}
        <div style="margin-top:8px">${bagTrade.on
          ? btn('{{close}}關閉交易／贈送', 'bagTradeToggle', '', 'gray')
          : btn('{{hands}}交易／贈送／整理', 'bagTradeToggle', '', 'green')}</div>
        <div class="mh-row" style="margin:8px 0 4px">
          <input type="text" data-bind="bagSearch" placeholder="搜尋角色…" value="${esc(state.bagSearch)}" style="flex:1">
          <div class="mh-sortbar">${[['value', '價值'], ['rank', '排名'], ['keys', '鑰匙'], ['name', '名稱'], ['orig', '編號']].map(([k, t]) => {
            const on = state.bagSort === k;
            const arrow = on ? (state.bagRev ? ' ↑' : ' ↓') : '';
            return `<button class="mh-btn ${on ? '' : 'gray'}" data-act="bagSortBy" data-arg="${k}" title="再點一下反過來排">${t}${arrow}</button>`;
          }).join('')}</div>
        </div>
        <div class="mh-list mh-gallery" id="mh-baglist"></div>
        ${bagTrade.on ? `<div class="mh-tradebar" id="mh-tradebar">${tradeBarHtml()}</div>` : ''}`;
    },

    tasks() {
      const p = tutoOf();
      tutoListsHtml.cache = null;
      const n = tutoCount(p);
      const stepDone = (no) => TUTO[no - 1].s.every((_, i) => tutoDone(p, no - 1, i));
      const firstOpen = (() => { for (let k = 1; k <= TUTO.length; k++) if (!stepDone(k)) return k; return 0; })();
      let open = tutoState.open ?? firstOpen;
      // 打開中的步驟剛剛做完：收起來、打開下一個還沒做完的
      if (open && stepDone(open) && tutoState.openWasDone === false) { open = firstOpen; tutoState.open = open; }
      tutoState.openWasDone = open ? stepDone(open) : true;
      const doneN = TUTO.filter((_, si) => stepDone(si + 1)).length;
      const steps = TUTO.map((st, si) => {
        const no = si + 1;
        const allDone = st.s.every((_, i) => tutoDone(p, si, i));
        const cur = p.step === no;
        const left = st.s.filter((_, i) => tutoDone(p, si, i)).length;
        const status = allDone ? `<span class="mh-ok">${I('check')}完成</span>`
          : cur ? `<span class="mh-tcur">進行中 ${left}/${st.s.length}</span>`
          : `<span class="mh-muted">${left ? `${left}/${st.s.length}` : ''}</span>`;
        const head = `<div class="mh-tstep ${cur ? 'cur' : ''} ${allDone ? 'done' : ''}" data-act="tutoOpen" data-arg="${no}">
            <b>${st.bonus ? '額外挑戰' : `第 ${no} 步`}</b><span class="mh-muted mh-trw">${esc(st.r)}</span>${status}</div>`;
        const group = no === 18 ? '<div class="mh-tgroup">挑戰</div>' : '';
        // 已完成的步驟：平常收成一行，按「顯示已完成」才列出來
        if (allDone && open !== no && !tutoState.showDone) return group ? '' : '';
        if (open !== no) return group + head;
        let doneSubs = 0;
        const subs = st.s.map((sub, i) => {
          const [, zh, desc, a] = sub;
          const done = tutoDone(p, si, i);
          if (done && !allDone && !tutoState.showDoneSub) { doneSubs++; return ''; }
          let acts = '';
          if (a?.p) acts += tutoInput(`${no}:${i}`, a.p);
          if (a?.c) acts += btn(a.label || '執行', 'tutoDo', `${no}:${i}`, a.p ? 'green mh-sm' : 'mh-sm');
          if (a?.go) acts += btn('前往', 'tutoGo', a.go, 'gray mh-sm');
          return `<div class="mh-tsub ${done ? 'done' : ''}">
              <button class="mh-tdot" data-act="tutoMark" data-arg="${no}:${i}" title="${done ? '標成還沒完成' : '標成已完成'}">${done ? I('check') : ''}</button>
              <div class="mh-tt"><div>${esc(zh)}</div>${desc ? `<div class="mh-muted">${esc(desc)}</div>` : ''}</div>
              <div class="mh-ta">${acts}</div></div>`;
        }).join('');
        const more = doneSubs ? `<div class="mh-tmore" data-act="tutoDoneSub">${I('check')}已完成 ${doneSubs} 項（點開）</div>` : '';
        return group + head + `<div class="mh-tbody">${more}${subs}</div>`;
      }).join('');
      const doneRow = doneN ? `<div class="mh-tmore big" data-act="tutoShowDone">${I('check')}${tutoState.showDone ? `收起已完成的 ${doneN} 步` : `已完成 ${doneN} 步（點開）`}</div>` : '';
      return `
        <div class="mh-card">
          <div class="mh-row"><div><b>Mudae 教學</b>
            <span class="mh-muted" style="margin-left:8px">${p.step ? `目前第 ${p.step} 步` : '還沒讀取進度'} · 完成 ${n}/${TUTO_TOTAL}${p.at ? ` · ${timeAgo(p.at)}更新` : ''}</span></div>
            ${btn('{{refresh}}讀取進度', 'tutoRead', '', 'green mh-sm')}</div>
          <div class="mh-tbar"><i style="width:${Math.round((n / TUTO_TOTAL) * 100)}%"></i></div>
          ${tutoListsHtml()}
          <div class="mh-muted" style="font-size:12px;margin-top:8px">每一步的小任務都做完，Mudae 就會給獎勵並開下一步。按「執行」會直接送出並打勾；Mudae 之後通知完成時也會再確認一次。</div>
        </div>
        <div class="mh-tlist">${doneRow}${steps}</div>`;
    },
    up() {
      const isCur = state.viewAcc === currentAccount();
      const a = db.accounts[state.viewAcc];
      const bal = a?.kakera;
      const tab = state.upTab || 'badge';
      const rows = BADGES.map((b) => {
        const d = a?.badges?.[b.key];
        const lv = d ? d.level : null;
        const pips = [1, 2, 3, 4].map((i) =>
          `<div class="mh-pip ${lv != null && i <= lv ? (lv === 4 ? 'max' : 'on') : ''}"></div>`).join('');
        let right;
        if (!d) right = '<span class="mh-muted">未讀取</span>';
        else if (d.max) right = '<span class="mh-ka">已滿級</span>';
        else {
          const ok = bal != null && bal >= d.next;
          right = `<span class="mh-ka" style="${ok ? '' : 'color:#949ba4'}">${fmt(d.next)}</span>
            ${isCur ? `<button class="mh-btn ${ok ? 'gold' : 'gray'}" data-act="buy" data-arg="${b.key}" ${ok ? '' : 'disabled'} style="padding:4px 8px">升級</button>` : ''}`;
        }
        return `<div class="mh-card">
          <div class="mh-row"><div><b>${b.zh}</b> <span class="mh-muted">${b.key} ${lv != null ? ROMAN_S[lv] : ''}</span></div>
            <div class="mh-row" style="gap:6px">${right}</div></div>
          <div class="mh-row" style="margin-top:5px"><div class="mh-pips">${pips}</div>
            <div class="mh-muted" style="text-align:right;max-width:240px">${esc(b.effect)}</div></div>
        </div>`;
      }).join('');
      const badgePage = `
        <div class="mh-card mh-row">
          <div><div class="mh-muted">kakera 餘額</div><div class="mh-big mh-ka">${fmt(bal)}</div></div>
          ${btn('{{refresh}}更新', 'upRefresh', '', isCur ? '' : 'gray')}
        </div>
        ${rows}
        <div class="mh-muted" style="margin:6px 0 12px">升級要花 kakera，按下去會先問你確認。升完記得再按一次「更新」。</div>`;
      const harvestPage = `
        <div class="mh-card">
          <div class="mh-row"><b>鑽石徽章的每日獎勵</b>
            <span class="mh-muted" style="font-size:12px">${(() => { const lv = a?.badges?.Diamond?.level; return lv ? `鑽石 ${ROMAN_S[lv]}：每天收成 ${lv} 次${lv >= 4 ? '、寶箱 1 次' : ''}` : '要有鑽石徽章才能用'; })()}</span></div>
          <div class="mh-row" style="gap:8px;margin-top:8px;justify-content:flex-start">
            ${btn('{{gem}}收成', 'upDaily', '$oh|收成', '')}${btn('{{gift}}開寶箱', 'upDaily', '$oc|開寶箱', 'gray')}
          </div>
          ${(() => {
            const h = a?.harvest || {};
            const one = (k, label) => {
              const x = h[k];
              if (!x) return '';
              if (x.need) return `<div class="mh-muted" style="font-size:12px">${label}：要鑽石徽章 IV 才能用</div>`;
              return x.refill > Date.now() ? `<div style="font-size:13px">${label}：今天用完了，<span class="mh-cd" data-t="${x.refill}" data-done="可以了">${fmtLeft(x.refill - Date.now())}</span> 後補充</div>` : '';
            };
            const s2 = one('oh', '收成') + one('oc', '寶箱');
            return s2 ? `<div style="margin-top:8px;display:flex;flex-direction:column;gap:4px">${s2}</div>` : '';
          })()}
          <div class="mh-muted" style="font-size:12px;margin-top:8px">收成每天的次數＝鑽石徽章等級；第 IV 級每天多開 1 次寶箱。</div>
          <div id="mh-sphere">${sphereHtml()}</div>
        </div>`;
      const bonusPage = bonusPageHtml(a, isCur);
      const tb = (k, label) => `<button class="mh-btn ${tab === k ? '' : 'gray'}" data-act="upTab" data-arg="${k}">${label}</button>`;
      return `
        <div class="mh-muted" style="margin:-2px 2px 8px">能力資料更新：${timeAgo(a?.kakeraAt)}</div>
        <div class="mh-grid" style="grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:10px">${tb('badge', '徽章')}${tb('tower', 'kakera 塔')}${tb('harvest', '每日收成')}${tb('bonus', '加成')}</div>
        ${tab === 'badge' ? badgePage : tab === 'tower' ? towerCardHtml(a, isCur) : tab === 'bonus' ? bonusPage : harvestPage}`;
    },

    disable() {
      const st = msetOf();
      const range = msetCardHtml(true);
      const slots = st.slots ? `${st.slots[0]}/${st.slots[1]}` : st.dl.length ? `${st.dl.length} 部` : '';
      return `
        ${range}
        <div class="mh-card">
          <div class="mh-row"><div><b>停用的作品</b> <span class="mh-muted" style="margin-left:6px">${slots}${st.dlAt ? ` · ${timeAgo(st.dlAt)}讀取` : ''}</span></div>
            ${btn('{{refresh}}讀取', 'dlRead', '', 'gray mh-sm')}</div>
          <div class="mh-muted" style="font-size:12px;margin:2px 0 8px">停用的作品不會再抽到，Wish 的角色不受影響。要停用新的作品：搜尋作品名稱，在作品頁按「不要再抽到這部」。</div>
          <div class="mh-row" style="gap:6px">
            <input type="text" data-bind="dlSearch" placeholder="搜尋停用的作品，或輸入作品名稱查詢" value="${esc(state.dlSearch || '')}" style="flex:1">
            ${btn('{{search}}查詢作品', 'dlFind', '', 'mh-sm')}
          </div>
        </div>
        <div class="mh-banners" id="mh-dllist"></div>`;
    },

    daily() {
      return `${timersCard()}`;
    },

    overview() {
      const list = Object.values(db.accounts);
      if (!list.length) return '<div class="mh-muted">還沒有資料。切到每個帳號，在「能力提升」和「背包」各按一次更新。</div>';
      const sumKa = list.reduce((s, a) => s + (a.kakera || 0), 0);
      const short = { Bronze: 'B', Silver: 'S', Gold: 'G', Sapphire: 'Sa', Ruby: 'R', Emerald: 'E', Diamond: 'D' };
      return `
        <div class="mh-card mh-row"><div><div class="mh-muted">全部帳號 kakera 合計</div><div class="mh-big mh-ka">${fmt(sumKa)}</div></div>
          <div class="mh-muted">${list.length} 個帳號</div></div>
        <table>
          <tr><th>帳號</th><th>kakera</th><th>角色</th><th>背包價值</th><th></th></tr>
          ${list.map((a) => {
            const ch = haremChars(a);
            const val = ch.reduce((s, c) => s + (c.value || 0), 0);
            const bd = a.badges ? BADGES.map((b) => `${short[b.key]}${a.badges[b.key]?.level ?? '?'}`).join(' ') : '徽章未讀取';
            return `<tr>
              <td><b>${esc(a.name)}</b><div class="mh-muted">${esc(bd)}</div></td>
              <td class="mh-ka">${fmt(a.kakera)}</td>
              <td>${ch.length || '—'}</td>
              <td class="mh-ka">${ch.length ? fmt(val) : '—'}</td>
              <td><a data-act="delAcc" data-arg="${esc(a.name)}" style="cursor:pointer;color:#949ba4">刪除</a></td>
            </tr>`;
          }).join('')}
        </table>`;
    },

    series() {
      const st = seriesState;
      if (st.loading && !st.info) {
        return `<div class="mh-muted">正在查詢「${esc(st.q)}」…<span id="mh-sload"></span>
          <button class="mh-mini" id="mh-sretry" data-act="seriesRetry" style="display:none;margin-left:8px">重新查詢</button></div>`;
      }
      if (st.error) return `<div class="mh-muted">${esc(st.error)}</div>`;
      if (!st.info) return '<div class="mh-muted">到「查詢」輸入作品名稱。</div>';
      const inf = st.info;
      const owned = ownedMap();
      const sd = serverDataOf();
      const mine = myNames();
      const ownCount = st.chars.filter((c) => owned.has(c.name.toLowerCase())
        || mine.has(String(sd?.chars?.[c.name.toLowerCase()]?.owner || '').toLowerCase())).length;
      const readPages = sd ? Object.keys(sd.pages).length : 0;
      const sdLine = sd
        ? `伺服器資料更新：${timeAgo(sd.at)}${sd.total > 1 ? ` · 已讀 ${readPages}/${sd.total} 頁` : ''}${sd.rollable ? ` · ${sd.claimed}/${sd.rollable} 個已被 claim` : ''}`
        : '伺服器資料更新：還沒有資料';
      const zhName = seriesZhOf(inf.name);
      const cover = inf.image && !inf.image.includes('none.png') ? `<img data-src="${esc(absUrl(inf.image))}" data-full="${esc(absUrl(inf.image))}">` : '';
      return `
        <div class="mh-card mh-row" style="align-items:flex-start;gap:14px">
          <div class="mh-thumb mh-cover">${cover}</div>
          <div style="flex:1;min-width:0">
            <div style="font-size:19px;font-weight:700;color:#fff">${esc(zhName || inf.name)}</div>
            ${zhName ? `<div class="mh-muted">${esc(inf.name)}</div>` : ''}
            <div class="mh-muted" style="margin-top:6px">共 ${fmt(inf.characters)} 個角色 · 作品排名 #${fmt(inf.rank)}</div>
            <div style="margin-top:4px">${st.loading ? `載入中 ${st.chars.length}/${fmt(inf.characters)}…` : `已載入 ${st.chars.length} 個`}，<span style="color:#3ba55d;font-weight:700">你擁有 ${ownCount} 個</span>
              ${btn('{{ban}}不要再抽到這部', 'seriesDisable', inf.name, 'gray mh-sm').replace('class="mh-btn ', 'style="margin-left:10px;vertical-align:middle" class="mh-btn ')}</div>
          </div>
        </div>
        <div class="mh-row" style="justify-content:flex-start;margin:2px 2px 8px">
          <span class="mh-muted">${esc(sdLine)}</span>
          ${dmBtn('series', `$imakors ${inf.name}`, '{{refresh}}讀取').replace('class="mh-btn ', 'class="mh-btn mh-sm ')}
        </div>
        <div class="mh-muted" id="mh-enrich">${enrichText()}</div>
        <div class="mh-row" style="margin:8px 0 4px">
          <input type="text" data-bind="seriesSearch" placeholder="在這部作品裡搜尋…" value="${esc(st.search)}" style="flex:1">
          <div class="mh-sortbar">${[['all', '全部'], ['mine', '我擁有的'], ['claimed', '被抽走'], ['free', '還沒被 claim']].map(([v, t]) =>
            `<button class="mh-btn ${st.filter === v ? '' : 'gray'}" data-act="seriesFilter" data-arg="${v}">${t}</button>`).join('')}</div>
        </div>
        <div class="mh-list mh-gallery" id="mh-serieslist"></div>`;
    },

    wish() {
      const acc = currentAccount();
      const Ls = listsOf(acc);
      const L = Ls[wishState.tab];
      const mine = myNames();
      const owned = ownedMap();
      const taken = (L?.chars || []).filter((c) => c.claimed && !(owned.has(c.name.toLowerCase()) || (c.owner && mine.has(c.owner.toLowerCase()))));
      const tabBtn = (k, label) => {
        const n = Ls[k]?.chars?.length;
        return `<button class="mh-btn ${wishState.tab === k ? '' : 'gray'}" data-act="wishTab" data-arg="${k}">${label}${n != null ? ` <span class="mh-tabn">${n}</span>` : ''}</button>`;
      };
      return `
        <div class="mh-grid g2">${tabBtn('wish', I('star') + 'Wish 清單')}${tabBtn('like', I('heart') + 'Like 清單')}</div>
        <div class="mh-row" style="justify-content:flex-start;margin:10px 2px 8px;gap:10px">
          ${L ? (() => {
            const n = L.chars.length, cap = L.cap?.[1];
            return `<span class="mh-wcount">${fmt(n)}${cap ? ` / ${fmt(cap)}` : ''}</span>`;
          })() : ''}
          ${dmBtn(wishState.tab, LIST_CMD[wishState.tab], '{{refresh}}讀取').replace('class="mh-btn ', 'class="mh-btn mh-sm ')}
          <span class="mh-muted" style="font-size:12px">${L ? `${timeAgo(L.at)}更新` : '還沒有資料'}</span>
          ${taken.length ? `<span style="margin-left:auto">${btn(`{{broom}}刪除已被抽走的（${taken.length}）`, 'listPurge', '', 'red mh-sm')}</span>` : ''}
        </div>
        <div class="mh-row" style="margin:8px 0 4px">
          <input type="text" data-bind="wishSearch" placeholder="搜尋角色…" value="${esc(wishState.search)}" style="flex:1">
          <div class="mh-sortbar">${[['all', '全部'], ['free', '還沒被 claim'], ['taken', `被抽走${taken.length ? ` ${taken.length}` : ''}`], ['mine', '我擁有的']].map(([v, t]) =>
            `<button class="mh-btn ${wishState.filter === v ? '' : 'gray'}" data-act="wishFilter" data-arg="${v}">${t}</button>`).join('')}</div>
        </div>
        <div class="mh-row" style="justify-content:flex-end;gap:4px;margin:0 0 6px"><span class="mh-muted" style="font-size:12px;margin-right:4px">排序</span>
          ${[['orig', '清單順序'], ['value', '價值'], ['rank', '排名'], ['name', '名稱']].map(([k, t]) => {
            const on = (wishState.sort || 'orig') === k;
            return `<button class="mh-btn ${on ? '' : 'gray'} mh-sm" data-act="wishSort" data-arg="${k}">${t}${on && k !== 'orig' ? (wishState.rev ? ' ↑' : ' ↓') : ''}</button>`;
          }).join('')}</div>
        <div class="mh-list mh-gallery" id="mh-wishlist"></div>`;
    },

    rank() {
      const g = rankState.gender;
      return `
        <div class="mh-row" style="gap:6px;flex-wrap:wrap">
          ${[['', '全部'], ['female', '女角'], ['male', '男角'], ['series', '作品']].map(([v, t]) =>
            `<button class="mh-btn ${g === v ? '' : 'gray'}" data-act="rankGender" data-arg="${v}" style="flex:1">${t}</button>`).join('')}
        </div>
        ${g === 'series' ? '<div style="height:10px"></div>' : (() => {
          const sd = serverTopOf(g) || serverTopOf('');
          const me = myNames();
          const rows = Object.values(sd?.chars || {});
          const mineN = rows.filter((r) => r.owner && me.has(r.owner.toLowerCase())).length;
          return `
        <div class="mh-row" style="justify-content:flex-start;margin:10px 2px 8px;gap:10px;flex-wrap:wrap">
          <span>${sd ? `已讀到 <b>${fmt(sd.count)}</b> 名 · 我擁有 <b style="color:#23a55a">${fmt(mineN)}</b>` : '<span class="mh-muted">還沒有伺服器資料</span>'}</span>
          <span class="mh-muted" style="font-size:12px">${sd ? `${timeAgo(sd.at)}更新` : ''}</span>
          ${dmBtn('top', TOP_CMD[g], '{{refresh}}讀取').replace('class="mh-btn ', 'class="mh-btn mh-sm gray ')}
        </div>
        ${leftCardHtml()}`;
        })()}
        <div class="mh-row" style="margin:8px 0 4px">
          <input type="text" data-bind="rankSearch" placeholder="${g === 'series' ? '在已載入的作品裡搜尋…' : '在已載入的排名裡搜尋…'}" value="${esc(rankState.search)}" style="flex:1">
          ${g === 'series' ? '' : `<div class="mh-sortbar">${[['all', '全部'], ['free', '還沒被 claim'], ['taken', '被抽走'], ['mine', '我擁有的']].map(([v, t]) =>
            `<button class="mh-btn ${rankState.filter === v ? '' : 'gray'}" data-act="rankFilter" data-arg="${v}">${t}</button>`).join('')}</div>`}
        </div>
        <div class="mh-banners" id="mh-ranklist"></div>
        <div class="mh-muted" style="margin-top:6px">${g === 'series' ? '作品排名和圖片來自 mudae.net，點作品名稱可以看它的所有角色。'
          : '圖片和名次來自 mudae.net；「誰擁有」和「遊戲 #名次」來自這個伺服器的排行資料。篩選只算已讀到伺服器資料的角色。'}</div>`;
    },

    notif() {
      const list = notifs().filter((n) => n.acc === currentAccount());
      const label = { open: '待處理', answered: '已回覆', done: '已成交', declined: '已取消', expired: '已過期', dismissed: '已忽略' };
      return `
        <div class="mh-row" style="margin-bottom:8px"><span class="mh-muted">${list.length ? '' : '目前沒有通知。有人找你交易、或需要你確認時會出現在這裡。'}</span>
          ${list.some((n) => n.status !== 'open') ? `<a data-act="notifClear" style="cursor:pointer;color:#949ba4">清除已處理的</a>` : ''}</div>
        <div class="mh-list" style="grid-template-columns:1fr">
          ${list.map((n) => {
            const title = n.type === 'req'
              ? `${n.from && personByName(n.from) ? avatarHtml(personByName(n.from), 24) + ' ' : I('hands')}<b>${esc(n.from || '有人')}</b> 想用 <b>${esc(n.offer.join('、'))}</b> 跟你交易`
              : n.type === 'yn' ? `${ynInfo(n.text).from && personByName(ynInfo(n.text).from) ? avatarHtml(personByName(ynInfo(n.text).from), 24) + ' ' : I(ynInfo(n.text).from ? 'gift' : 'help')}<b>${esc(ynInfo(n.text).zh)}</b>`
              : `${I('clock')}交易等你確認：<b>${esc(n.give.join('、'))}</b> ⇄ <b>${esc(n.get.join('、'))}</b>`;
            const act = n.status !== 'open' ? ''
              : n.type === 'yn' ? `<div class="mh-row" style="gap:6px">${btn('{{check}}確認', 'ynAnswer', n.id + '|y', 'green')}${btn('{{close}}拒絕', 'ynAnswer', n.id + '|n', 'red')}</div>`
              : btn(n.type === 'req' ? '查看並回覆' : '查看並確認', n.type === 'req' ? 'tradeOpen' : 'confirmOpen', n.id, 'green');
            return `<div class="mh-item ${n.status === 'open' ? 'mh-notif-open' : ''}" style="align-items:center">
              <div style="min-width:0;flex:1"><div>${title}</div>
                <div class="mh-muted">${timeAgo(n.at)} · ${label[n.status] || n.status}${n.status === 'open' ? ' · ' + timeLeftText(n) : ''}</div></div>
              <div style="flex:none">${act}</div></div>`;
          }).join('')}
        </div>`;
    },

    tradeReq() {
      const n = findNotif(tradeState.id);
      if (!n) return '<div class="mh-muted">找不到這筆交易。</div>';
      return `
        <div class="mh-card">
          <div style="font-size:17px">${n.from && personByName(n.from) ? avatarHtml(personByName(n.from), 30) + ' ' : I('hands')}<b>${esc(n.from || '有人')}</b> 想跟你交易 <span class="mh-muted">· ${timeAgo(n.at)} · ${timeLeftText(n)}</span></div>
        </div>
        <div class="mh-sec">對方給你</div>
        <div class="mh-list">${n.offer.map((x) => charRow(x)).join('')}</div>
        <div class="mh-sec">你要給（從背包點選，可以選多張）</div>
        <div class="mh-row" style="gap:8px">
          <input type="text" data-bind="tradeSearch" placeholder="搜尋背包…" value="${esc(tradeState.search)}" style="flex:1">
          <input type="text" inputmode="numeric" autocomplete="off" data-bind="tradeKa" placeholder="kakera（選填）" value="${esc(tradeState.ka)}" style="width:150px">
        </div>
        <div class="mh-card" id="mh-tradesum" style="margin-top:8px">${tradeSummary()}</div>
        <div class="mh-grid g2" style="margin:8px 0">
          ${btn('{{check}}送出我的選擇', 'tradeSend', '', 'green')}
          ${btn('{{close}}不理它（讓它過期）', 'tradeIgnore', '', 'gray')}
        </div>
        <div class="mh-list mh-gallery" id="mh-tradepick"></div>`;
    },

    tradeConfirm() {
      const n = findNotif(tradeState.id);
      if (!n) return '<div class="mh-muted">找不到這筆交易。</div>';
      const giveV = sumValue(n.give), getV = sumValue(n.get);
      return `
        <div class="mh-card">
          <div style="font-size:17px">${I('clock')}Mudae 在等你確認這筆交易 <span class="mh-muted">· ${timeAgo(n.at)} · ${timeLeftText(n)}</span></div>
          <div class="mh-muted" style="margin-top:4px">左邊是你要給出去的、右邊是你會拿到的。內容不對就按取消。</div>
        </div>
        ${(() => {
          if (!lastOutTrade || Date.now() - lastOutTrade.at > 10 * 60 * 1000) return '';
          const a = lastOutTrade.give.map((x) => x.toLowerCase()).sort().join('|');
          const b = n.give.map((x) => x.toLowerCase()).sort().join('|');
          return a === b ? `<div class="mh-card" style="border:1px solid #3ba55d;color:#3ba55d">${I('check')}給出的角色跟你發起時選的一樣</div>`
            : `<div class="mh-card" style="border:1px solid #da373c;color:#ff6b6b">${I('alert')}跟你發起時選的不一樣！你選的是：${esc(lastOutTrade.give.join('、'))}，可能有人插單，請小心</div>`;
        })()}
        <div class="mh-grid g2" style="align-items:start">
          <div><div class="mh-sec">你給出（${fmt(giveV)} ka）</div><div class="mh-list" style="grid-template-columns:1fr">${n.give.map((x) => charRow(x)).join('')}</div></div>
          <div><div class="mh-sec">你拿到（${unknownCount(n.get) ? '價值部分未知' : fmt(getV) + ' ka'}）</div><div class="mh-list" style="grid-template-columns:1fr">${n.get.map((x) => charRow(x)).join('')}</div></div>
        </div>
        <div class="mh-grid g2" style="margin-top:10px">
          ${btn('{{check}}確認交易（y）', 'confirmYes', '', 'green')}
          ${btn('{{close}}取消（n）', 'confirmNo', '', 'red')}
        </div>`;
    },

    query() {
      const hist = db.queries || [];
      return `
        <label>查角色</label>
        <div class="mh-row"><input type="text" data-q="im" placeholder="例如：Kana Arima"
          style="flex:1">${btn('查詢', 'qIm')}</div>
        <label>查作品（顯示成跟背包一樣的清單）</label>
        <div class="mh-row"><input type="text" data-q="ser" placeholder="例如：Oshi no Ko、推しの子"
          style="flex:1">${btn('查詢', 'qSer')}</div>
        <div class="mh-muted" style="margin-top:6px">要在有 Mudae 的頻道裡查。結果會跳出視窗顯示，有好幾頁的話可以在視窗裡翻頁。</div>
        ${hist.length ? `<div class="mh-sec">最近查過</div>
          <div class="mh-grid g2">${hist.map((h) => btn(h, 'qRaw', h, 'gray')).join('')}</div>` : ''}
        <div class="mh-muted" style="margin-top:8px">小技巧：在「背包」裡點角色名稱可以直接查詢，點作品名稱可以直接打開那部作品的角色清單。</div>`;
    },

    settings() {
      return `
        <label>Mudae 大廳（固定頻道）</label>
        <div class="mh-row" style="gap:8px;flex-wrap:wrap">
          <code style="flex:1">${esc(settings.lobby || '還沒設定')}</code>
          ${btn('{{pin}}把目前頻道設為大廳', 'setLobby', '', 'green')}
          ${settings.lobby ? btn('清除', 'clearLobby', '', 'gray') : ''}
        </div>
        <div class="mh-muted">設好之後：面板送出的指令一律會先跳回大廳再送，私訊讀取完也會回到大廳。</div>
        ${msetCardHtml()}
        <div class="mh-grid g2">
          <div><label>連抽間隔下限（毫秒）</label><input type="number" min="1000" data-set="rollDelayMin" value="${settings.rollDelayMin}"></div>
          <div><label>連抽間隔上限（毫秒）</label><input type="number" min="1000" data-set="rollDelayMax" value="${settings.rollDelayMax}"></div>
        </div>
        <label>開關面板的快捷鍵</label>
        <div class="mh-row" style="gap:8px;justify-content:flex-start">
          <span class="mh-kbd">${hkCapture ? '請按下新的組合鍵…（Esc 取消）' : esc(hkLabel(settings.hotkey))}</span>
          ${hkCapture ? '' : btn('變更', 'hkSet', '', 'gray mh-sm')}
          ${settings.hotkey && settings.hotkey !== 'Alt+KeyM' && !hkCapture ? btn('恢復預設', 'hkReset', '', 'gray mh-sm') : ''}
        </div>
        <label>介面大小</label>
        <select data-set="uiZoom">${[80, 90, 100, 115, 130, 150].map((z) =>
          `<option value="${z}" ${Number(settings.uiZoom) === z ? 'selected' : ''}>${z}%</option>`).join('')}</select>
        <div class="mh-sec">伺服器管理</div>
        <div class="mh-setrow"><div><div>顯示管理員指令</div><div class="mh-muted">你是這個伺服器的 Mudae 管理員才需要打開</div></div>
          ${btn(settings.adminCmds ? '關掉' : '打開', 'admToggle', '', 'mh-sm')}</div>
        ${settings.adminCmds ? adminCardHtml() : ''}
        <div class="mh-sec">疑難排解</div>
        <div class="mh-row" style="gap:8px;justify-content:flex-start">${btn('{{wrench}}查看最近讀到的訊息原文', 'go', 'debug', 'gray mh-sm')}${btn('清除全部資料', 'clearAll', '', 'red mh-sm')}</div>`;
    },

    debug() {
      return `
        <div class="mh-muted" style="margin-bottom:6px">背包或能力資料讀不到時，先按「重新掃描」，再把下面的內容全選複製給 Claude。</div>
        ${btn('{{search}}重新掃描畫面', 'rescan', '', 'gray')}
        <textarea rows="18" readonly style="margin-top:6px">${esc(JSON.stringify({ 診斷: diagnose(), 最近訊息: recentRaw.slice(0, 4) }, null, 1))}</textarea>`;
    },
  };

  // =====================================================================
  //  作品：用 mudae.net 查整部作品的角色，呈現方式跟背包一樣
  // =====================================================================
  const seriesState = { q: '', info: null, chars: [], page: 0, more: false, loading: false, error: '', filter: 'all', search: '' };
  const serverDataOf = () => (seriesState.info ? db.seriesData?.[seriesState.info.name.toLowerCase()] : null);
  function myNames() {
    const set = new Set();
    for (const a of Object.values(db.accounts)) {
      set.add(a.name.toLowerCase());
      if (a.mudaeName) set.add(a.mudaeName.toLowerCase());
    }
    return set;
  }
  const MUDAE = 'https://mudae.net';
  const absUrl = (u) => (!u ? '' : u.startsWith('http') ? u : MUDAE + u);
  const thumbUrl = (u) => absUrl(u).replace('/uploads/', '/uploads/thumbnails/');

  function ownedMap() {
    const m = new Map();
    for (const a of Object.values(db.accounts)) {
      for (const c of haremChars(a)) {
        const k = c.name.toLowerCase();
        if (!m.has(k)) m.set(k, []);
        if (!m.get(k).includes(a.name)) m.get(k).push(a.name);
      }
    }
    return m;
  }

  async function openSeries(q) {
    navTo('series');
    Object.assign(seriesState, { q, info: null, chars: [], page: 0, more: false, loading: true, error: '', filter: 'all', search: '' });
    db.queries = [`作品：${q}`, ...(db.queries || []).filter((x) => x !== `作品：${q}`)].slice(0, 12);
    save();
    render();
    seriesState.startedAt = Date.now();
    const myRun = (seriesState.run = (seriesState.run || 0) + 1);
    const tick = setInterval(() => {
      const el = document.getElementById('mh-sload');
      if (!el || seriesState.run !== myRun || !seriesState.loading || seriesState.info) { clearInterval(tick); return; }
      const sec = Math.round((Date.now() - seriesState.startedAt) / 1000);
      el.textContent = `（${sec} 秒）`;
      if (sec >= 6) document.getElementById('mh-sretry')?.style.setProperty('display', 'inline-block');
    }, 1000);
    try {
      const searchUrl = `${MUDAE}/api/search?type=series&name=${encodeURIComponent(q)}&mainSearch=true`;
      let j = null;
      for (let attempt = 0; attempt < 3 && !j; attempt++) {
        j = await fg(() => gmJson({ method: 'GET', url: searchUrl, timeout: 8000 })).catch(() => null);
        if (seriesState.run !== myRun) return;
        if (!j) await sleep(800);
      }
      if (!j) throw new Error('series search failed');
      const res = j?.results || [];
      const lc = q.toLowerCase();
      const hit = res.find((x) => (x.name || '').toLowerCase() === lc)
        || res.find((x) => String(x.aliases || '').toLowerCase().split('|').map((a) => a.trim()).includes(lc))
        || res[0];
      if (!hit) { seriesState.error = `找不到「${q}」這部作品`; return; }
      seriesState.info = hit;
      seriesInfo(hit.name).then(() => { if (seriesState.info === hit) render(); }).catch(() => {});
      await fg(loadSeriesPage);
      render();
      let n = 1;
      while (seriesState.more && n < 30 && state.view === 'series' && seriesState.info === hit) {   // 最多 600 個角色
        await sleep(300);
        await fg(loadSeriesPage);
        n++;
        render();
      }
    } catch (e) {
      seriesState.error = '查詢失敗，可能是網路問題或查太快了，等一下再試';
      console.warn('[Mudae 小助手]', e);
    } finally {
      seriesState.loading = false;
      render();
    }
  }

  async function loadSeriesPage() {
    const p = seriesState.page + 1;
    const j = await gmJson({
      method: 'GET',
      url: `${MUDAE}/api/search?type=character&series[]=${encodeURIComponent(seriesState.info.name)}&page=${p}`,
    });
    const have = new Set(seriesState.chars.map((c) => c.idChar));
    seriesState.chars.push(...(j.results || []).filter((c) => !have.has(c.idChar)));
    seriesState.page = p;
    seriesState.more = !!j.more;
  }

  async function loadSeriesAll() {
    if (seriesState.loading) return;
    seriesState.loading = true;
    render();
    try {
      let n = 0;
      while (seriesState.more && n < 30) {   // 最多一次載入 30 頁（600 個角色）
        await loadSeriesPage();
        n++;
        refreshList();
        if (seriesState.more) await sleep(500);
      }
    } catch { toast('載入中斷，可以再按一次'); }
    finally { seriesState.loading = false; render(); }
  }

  // 縮圖：捲到畫面附近才載入，只放在記憶體
  const thumbCache = new Map();     // 網址 → blob 網址
  const thumbPending = new Map();   // 網址 → 下載中的 Promise
  const thumbQueue = [];
  let thumbActive = 0;
  const thumbIO = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbIO.unobserve(e.target);
      thumbQueue.push(e.target);
    }
    pumpThumbs();
  }, { rootMargin: '600px' });

  function loadThumbs(root) {
    root.querySelectorAll('img[data-src]').forEach((img) => {
      // 大圖卡片：縮圖放大會糊，改用原圖
      if (img.dataset.full && img.closest('.mh-gallery') && img.dataset.src !== img.dataset.full) img.dataset.src = img.dataset.full;
      const u = img.dataset.src;
      img.decoding = 'async';
      if (thumbCache.has(u)) { img.src = thumbCache.get(u); img.removeAttribute('data-src'); }
      else if (/^https:\/\/[^/]*discord(app)?\.(net|com)\//.test(u)) { img.loading = 'lazy'; img.src = u; img.removeAttribute('data-src'); }
      else thumbIO.observe(img);
    });
  }
  // 圖片存在瀏覽器的快取（重新整理後也還在），下次不用再下載
  const THUMB_STORE = 'mudae-helper-img-v1';
  let thumbStore = null;
  const openStore = () => (thumbStore ||= (typeof window.caches !== 'undefined' ? window.caches.open(THUMB_STORE).catch(() => null) : Promise.resolve(null)));
  function fetchThumb(u) {
    if (thumbCache.has(u)) return Promise.resolve(thumbCache.get(u));
    if (thumbPending.has(u)) return thumbPending.get(u);
    const job = (async () => {
      const store = await openStore();
      const hit = store ? await store.match(u).catch(() => null) : null;
      let blob = hit ? await hit.blob().catch(() => null) : null;
      if (!blob || !blob.size) {
        blob = (await gm({ method: 'GET', url: u, responseType: 'blob' })).response;
        if (store && blob?.size) store.put(u, new window.Response(blob, { headers: { 'content-type': blob.type || 'image/jpeg' } })).catch(() => {});
      }
      const b = URL.createObjectURL(blob);
      thumbCache.set(u, b);
      return b;
    })().finally(() => thumbPending.delete(u));
    thumbPending.set(u, job);
    return job;
  }
  function pumpThumbs() {
    // 使用者正在查詢時少開幾條，平常一次下載 10 張；畫面裡看得到的先下載
    const max = fgBusy > 0 ? 3 : 10;
    if (thumbQueue.length > 1) {
      const vh = window.innerHeight;
      const score = (img) => { const r = img.getBoundingClientRect(); return r.bottom >= 0 && r.top <= vh ? r.top : 1e6 + Math.abs(r.top); };
      thumbQueue.sort((a, b) => score(a) - score(b));
    }
    while (thumbActive < max && thumbQueue.length) {
      const img = thumbQueue.shift();
      const u = img.dataset.src;
      if (!u || !img.isConnected) continue;
      // Discord 自己的圖片網址：瀏覽器可以直接載，不用另外下載
      if (/^https:\/\/[^/]*discord(app)?\.(net|com)\//.test(u)) { img.src = u; img.removeAttribute('data-src'); continue; }
      thumbActive++;
      fetchThumb(u).catch(() => null).then((d) => {
        if (d && img.isConnected) img.src = d;
        img.removeAttribute('data-src');
        thumbActive--;
        pumpThumbs();
      });
    }
  }

  // 查詢中最多每秒重畫一次清單
  let refreshTimer = null;
  function refreshSoon() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => { refreshTimer = null; refreshList(); }, 1000);
  }

  function renderSeriesList() {
    const el = document.getElementById('mh-serieslist');
    if (!el) return;
    const owned = ownedMap();
    const sd = serverDataOf();
    const mine = myNames();
    const sdOf = (c) => sd?.chars?.[c.name.toLowerCase()];
    const isMine = (c) => owned.has(c.name.toLowerCase()) || mine.has(String(sdOf(c)?.owner || '').toLowerCase());
    let chars = seriesState.chars;
    const f = seriesState.filter;
    if (f === 'mine') chars = chars.filter(isMine);
    else if (f === 'claimed') chars = chars.filter((c) => sdOf(c)?.owner);
    else if (f === 'free') chars = chars.filter((c) => sdOf(c) && !sdOf(c).owner && !isMine(c));
    if (sd) {   // 有伺服器資料就照遊戲排名排
      chars = [...chars].sort((a, b) => (sdOf(a)?.rank ?? 1e9) - (sdOf(b)?.rank ?? 1e9) || a.rank - b.rank);
    }
    const q = seriesState.search.trim().toLowerCase();
    if (q) {
      chars = chars.filter((c) => {
        const i = infoOf(c.name) || {};
        return [c.name, c.aliases, i.zh].some((x) => x && x.toLowerCase().includes(q));
      });
    }
    el.innerHTML = chars.length ? chars.map((c) => {
      const i = infoOf(c.name);
      const own = owned.get(c.name.toLowerCase());
      const sc = sdOf(c);
      const mineByServer = sc?.owner && mine.has(sc.owner.toLowerCase());
      const ownerHtml = own ? `<div class="mh-ownby">${I('check')}${esc(own.join('、'))}</div>`
        : mineByServer ? `<div class="mh-ownby">${I('check')}${esc(sc.owner)}</div>`
        : sc?.owner ? `<div class="mh-owner">${I('heart')}${esc(sc.owner)}</div>`
        : sc ? '<div class="mh-free">還沒被 claim</div>' : '';
      const title = i?.zh || c.name;
      const orig = i?.zh ? c.name : (i?.native || (String(c.aliases || '').split('|').map((x) => x.trim())
        .find((x) => /[\u3040-\u30ff]/.test(x)) || ''));
      const thumb = c.image && !c.image.includes('none.png')
        ? `<img data-src="${esc(thumbUrl(c.image))}" data-full="${esc(absUrl(c.image))}">` : '';
      const kk = kaOf(knownValue(c.name), sc?.rank || c.rank);
      return `<div class="mh-item mh-char ${tierOf(kk.v)} ${own || mineByServer ? 'mh-own' : ''}" data-cname="${esc(c.name.toLowerCase())}">
        <div class="mh-thumb">${thumb}</div>
        <div style="min-width:0;flex:1">
          <div class="n"><a data-act="imChar" data-arg="${esc(c.name)}" class="mh-link" title="查詢 ${esc(c.name)}">${esc(title)}</a>
            ${sc ? `<span class="mh-muted" title="遊戲內排名（mudae.net 上是 #${fmt(c.rank)}）">#${fmt(sc.rank)}</span>`
              : `<span class="mh-muted" title="mudae.net 排名">#${fmt(c.rank)}</span>`}</div>
          <div class="mh-muted n">${esc(orig)}${orig && c.gender ? ' · ' : ''}${esc({ Female: '女', Male: '男' }[c.gender] || c.gender || '')}</div>
          ${ownerHtml}
          ${own || mineByServer ? '' : `<div class="mh-wlrow">${wlButtons(c.name)}</div>`}
        </div>${kk.html ? `<div style="text-align:right;flex:none">${kk.html}</div>` : ''}</div>`;
    }).join('') : `<div class="mh-muted">${{ mine: '你的帳號裡還沒有這部作品的角色。', claimed: '還沒讀到伺服器資料，或沒有人 claim。', free: '還沒讀到伺服器資料，或全部都被 claim 了。' }[f] || '沒有符合的角色。'}</div>`;
    loadThumbs(el);
  }

  function refreshList() {
    if (isFbList()) renderFriendWish();
    else if (state.view === 'bag' || state.view === 'fbag') renderBagList();
    else if (state.view === 'series') renderSeriesList();
    else if (state.view === 'wish') renderWishList();
    else if (isRollView()) renderRollList();
    else if (state.view === 'rank') renderRankList();
  }

  // =====================================================================
  //  祈願：Wish / Like 清單
  // =====================================================================
  const wishState = { tab: 'wish', filter: 'all', search: '' };
  const LIST_CMD = { wish: '$wlkos', like: '$llkos' };          // k = kakera 價值、o = 顯示擁有者、s = 私訊
  const LIST_RM = { wish: '$wishremove', like: '$likeremove' };
  const listsOf = (acc) => {
    db.lists = db.lists || {};
    db.lists[acc] = db.lists[acc] || { wish: null, like: null };
    // 舊資料修正：名字裡混進「($togglewestern)」的，拆成「已關閉」標記
    for (const k of ['wish', 'like']) for (const c of db.lists[acc][k]?.chars || []) {
      const m = /\s*\(\s*(\$toggle\w+)\s*\)\s*/i.exec(c.name);
      if (m) { c.name = (c.name.slice(0, m.index) + ' ' + c.name.slice(m.index + m[0].length)).trim(); c.off = m[1]; }
    }
    return db.lists[acc];
  };

  // 實際格式：
  //   Wish：「player1's Wishlist - 13/13 $wl, 1/1 $sw」、「Fujii Kaze ❌ => player2」、「Bambietta ✅ => player1 ⭐」
  //   Like：「player1 · Liked Characters」、「1 - Tiki 💞 => player1 ~ Fire Emblem: …」、「10 - Grimmjow ~ BLEACH」
  function parseListLines(text) {
    const out = [];
    let cap = null;
    const clean = (x) => String(x || '').replace(/:[\w~]+:/g, ' ')
      .replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F\u200d⭐❌✅]/gu, ' ')
      .replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
    for (const raw of String(text || '').split('\n')) {
      let line = raw.trim();
      if (!line) continue;
      if (/wish\s*list|liked characters|like\s*list/i.test(line)) {
        const cm = /(\d+)\s*\/\s*(\d+)/.exec(line);
        if (cm) cap = [+cm[1], +cm[2]];
        continue;
      }
      if (/^page\s*\d|^avg|^total|^top\s*\d/i.test(line)) continue;
      // kakera 價值（$wlk 會加在每一行）
      let value = null;
      const kv = /(\d[\d,]*)\**\s*(?::[\w~]*kakera[\w~]*:|ka\b)/i.exec(line);
      if (kv) { value = toNum(kv[1]); line = line.replace(kv[0], ' ').replace(/[\s\-–·|:]+$/, ''); }
      else if (/\bka\b|:kakera/i.test(line)) continue;
      // 作品：「 ~ 作品名」
      let series = '';
      const sm = /\s~\s(.+)$/.exec(line);
      if (sm) { series = clean(sm[1]); line = line.slice(0, sm.index); }
      // 擁有者：「=> 名字」
      let owner = '';
      const om = /\s*=>\s*(.+)$/.exec(line);
      if (om) { owner = clean(om[1]); line = line.slice(0, om.index); }
      const claimedMark = /💞|💍|✅|❌/.test(line);
      // 被關掉的抽卡池：「Marceline 🚫 ($togglewestern)」
      let off = '';
      const tm = /\(\s*(\$toggle\w+)\s*\)/i.exec(line);
      if (tm) { off = tm[1]; line = line.slice(0, tm.index) + line.slice(tm.index + tm[0].length); }
      if (/🚫|:no_entry_sign:/.test(line)) off = off || 'disabled';
      // 開頭的順序編號「1 - 」或排名「#433 - 」
      const rm = /^#\s?([\d,]+)\s*[-–.]\s*/.exec(line);
      line = line.replace(/^#?\s?[\d,]+\s*[-–.]\s+/, '');
      const name = clean(line).replace(/[\s\-–·|:]+$/, '');
      if (!name || name.length > 80 || /[:：]$/.test(name)) continue;
      out.push({ name, series, owner, claimed: !!owner || claimedMark, off, rank: rm ? toNum(rm[1]) : null, value, raw: raw.trim() });
    }
    return { chars: out, cap };
  }

  function scanListDm(kind, since = 0) {
    const acc = currentAccount();
    const lis = [...document.querySelectorAll('li[id^="chat-messages-"]')].reverse();
    const blocks = [];
    let cap = null;
    let newest = 0;
    for (const li of lis) {
      const { parts, ts } = readLi(li);
      if (since && ts && ts < since - 5000) break;
      const res = parts.map((p) => parseListLines([p.author, p.title, p.desc || p.text, p.footer].filter(Boolean).join('\n')));
      const chars = res.flatMap((r) => r.chars);
      if (chars.length < 1) { if (blocks.length) break; continue; }
      if (!newest) newest = ts;
      if (ts && newest && newest - ts > 3 * 60 * 1000) break;
      blocks.unshift(chars);
      for (const r of res) if (r.cap) cap = r.cap;
    }
    if (!blocks.length) return 0;
    const all = blocks.flat();
    if (kind === 'fwish' || kind === 'flike') {
      const fk = dmFlow.friendKey;
      db.friendLists = db.friendLists || {};
      (db.friendLists[fk] = db.friendLists[fk] || {})[kind.slice(1)] = { chars: all, cap, at: Date.now() };
      save();
      return all.length;
    }
    const L = listsOf(acc);
    L[kind] = { chars: all, cap, at: Date.now() };
    save();
    return all.length;
  }

  // =====================================================================
  //  私訊流程：私訊讀取 → 前往私訊（自動讀取）→ 回到頻道
  // =====================================================================
  const dmFlow = { active: false, kind: '', since: 0, acc: '', series: '', done: false, count: 0, lastN: 0, changedAt: 0 };
  // Mudae 有時會分好幾則、隔幾秒才傳完：讀到的數量要停住這麼久沒變，才算傳完（保險用）
  const DM_SETTLE_MS = 3000;
  // Discord 一則最多 2000 字，清單太長時 Mudae 會塞滿一則再接下一則；
  // 最新那則明顯沒塞滿，就是最後一則了
  function dmNoResults(since) {
    for (const li of document.querySelectorAll('li[id^="chat-messages-"]')) {
      const { parts, ts } = readLi(li);
      if (since && ts && ts < since - 5000) continue;
      if (parts.some((p) => /\(\s*no results\s*\)/i.test([p.author, p.title, p.desc, p.text].filter(Boolean).join('\n')))) return true;
    }
    return false;
  }
  function dmLastChunk(since) {
    const lens = [];
    for (const li of document.querySelectorAll('li[id^="chat-messages-"]')) {
      const { parts, ts } = readLi(li);
      if (since && ts && ts < since - 5000) continue;
      const len = parts.reduce((a, p) => a + (p.desc || p.text || '').length, 0);
      if (len) lens.push(len);
    }
    if (!lens.length) return 'unknown';
    const last = lens[lens.length - 1];
    const ref = lens.length > 1 ? Math.max(...lens.slice(0, -1)) : 0;
    if (lens.length === 1 ? last < 1200 : last < ref * 0.75) return 'short';   // 沒塞滿：最後一則
    if (lens.length === 1 ? last >= 1500 : last >= ref * 0.9) return 'full';   // 塞滿了：後面應該還有
    return 'unknown';
  }
  const DM_LABEL = { fwish: '好友 Wish 清單', flike: '好友 Like 清單', fharem: '好友背包', harem: '背包', series: '伺服器資料', wish: 'Wish 清單', like: 'Like 清單', top: '排行榜伺服器資料' };

  // 一鍵流程：送出指令 → 自動跳到私訊 → 自動讀取 → 自動回到頻道
  function dmBtn(kind, cmd, idleLabel) {
    const f = dmFlow;
    const mine = f.active && f.kind === kind;
    if (mine && !f.done) {
      const knowDm = !!db.accounts[f.acc]?.dmPath;
      if (!isDm() && !knowDm) return btn('{{mail}}第一次：請手動打開 Mudae 私訊（打開後會自動讀取）', 'noop', '', 'gray');
      return `<button class="mh-btn gray" disabled>${I('clock')}${!isDm() ? '等待 Mudae 私訊…'
        : f.lastN ? `已讀到 ${f.lastN} 個，等 Mudae 傳完…` : '正在讀取私訊…'}</button>`;
    }
    if (f.active && !f.done) return `<button class="mh-btn gray" disabled>${I('clock')}正在讀取${DM_LABEL[f.kind]}…</button>`;
    return btn(idleLabel, 'dmStart', `${kind}|${cmd}`, 'green');
  }

  let dmTimeout = null;
  function finishDmFlow(msg) {
    const f = dmFlow;
    clearTimeout(dmTimeout);
    const back = settings.lobby || f.channel || db.mudaeChannel;
    f.active = false;
    if (isDm() && back) goPath(back);
    if (msg) toast(msg);
    setTimeout(() => { render(); updateNavBtns(); }, 600);
  }

  let dmScanTimer = null;
  function dmAutoScanSoon() {
    if (!dmFlow.active || dmFlow.done || !isDm()) return;
    clearTimeout(dmScanTimer);
    dmScanTimer = setTimeout(dmAutoScan, 1200);   // 等分好幾則的私訊都到齊
  }
  function dmAutoScan() {
    const f = dmFlow;
    if (!f.active || f.done || !isDm()) return;
    let n = 0;
    if (f.kind === 'harem') n = scanHaremDm(f.acc, f.since);
    else if (f.kind === 'fharem') n = scanFriendHaremDm(f.friendKey, f.friendName, f.since);
    else if (f.kind === 'series') n = scanSeriesDm(f.series, f.since);
    else if (f.kind === 'top') n = scanTopDm(f.gender || '', f.since);
    else n = scanListDm(f.kind, f.since);
    const now = Date.now();
    // Mudae 回「(No results)」：背包或清單是空的（例如卡片都移到別的帳號了）
    if (!n && dmNoResults(f.since)) {
      f.done = true;
      f.count = 0;
      if (f.kind === 'harem') acct(f.acc).harem = { pages: { 1: [] }, total: 1, at: now, msgId: null, title: '私訊', source: 'dm' };
      else if (f.kind === 'fharem') (db.friendBags = db.friendBags || {})[f.friendKey] = { name: f.friendName, chars: [], at: now };
      else if (f.kind === 'wish' || f.kind === 'like') listsOf(f.acc)[f.kind] = { chars: [], cap: null, at: now };
      else if (f.kind === 'fwish' || f.kind === 'flike') { db.friendLists = db.friendLists || {}; (db.friendLists[f.friendKey] = db.friendLists[f.friendKey] || {})[f.kind.slice(1)] = { chars: [], cap: null, at: now }; }
      acct(f.acc).dmPath = location.pathname;
      save();
      finishDmFlow(`${DM_LABEL[f.kind]}是空的（Mudae 回覆沒有結果），已回到頻道`);
      return;
    }
    if (n !== f.lastN) {                       // 還有新的進來：重新計時
      f.lastN = n;
      f.changedAt = now;
      if (state.view !== 'home') render();
    }
    // Wish／Like 標題有「13/13」：數量對上就代表傳完了，不用再等
    const cap = (f.kind === 'wish' || f.kind === 'like') ? listsOf(f.acc)[f.kind]?.cap
      : (f.kind === 'fwish' || f.kind === 'flike') ? db.friendLists?.[f.friendKey]?.[f.kind.slice(1)]?.cap : null;
    const chunk = n > 0 ? dmLastChunk(f.since) : 'unknown';
    const complete = n > 0 && ((cap && n >= cap[0]) || (now - f.changedAt >= 1000 && chunk === 'short'));
    // 最新一則看起來塞滿了，代表後面還有：多等一點（10 秒）；其他情況等 3 秒
    const settle = chunk === 'full' ? 10000 : DM_SETTLE_MS;
    if (!n || (!complete && now - f.changedAt < settle)) {
      clearTimeout(dmScanTimer);
      dmScanTimer = setTimeout(dmAutoScan, 1000);   // 繼續等，每秒再看一次
      return;
    }
    f.done = true;
    f.count = n;
    acct(f.acc).dmPath = location.pathname;
    save();
    finishDmFlow(`已讀取${DM_LABEL[f.kind]}：${n} 個，已回到頻道`);
  }

  // ===== kakera 估算 =====
  // Mudae 的價值主要由 claim 排名決定（伺服器被領走越多會越高）；
  // 用自己背包裡實際的「排名 → 價值」當樣本，找排名最接近的 9 張取中位數；樣本不夠時用 wiki 的參考值
  const KA_ANCHOR = [[1, 1042], [100, 551], [1000, 154], [10000, 45], [128125, 24]];
  let kaModel = { at: 0, pts: [] };
  function kaPoints() {
    if (Date.now() - kaModel.at < 60000) return kaModel.pts;
    const pts = [];
    for (const a of Object.values(db.accounts)) for (const c of haremChars(a)) if (c.rank && c.value && !c.keys) pts.push([Math.log(c.rank), c.value]);
    for (const r of db.rolls || []) if (r.search && r.claimRank && r.value) pts.push([Math.log(r.claimRank), r.value]);
    pts.sort((x, y) => x[0] - y[0]);
    kaModel = { at: Date.now(), pts };
    return pts;
  }
  function estKa(rank) {
    if (!rank || rank < 1) return null;
    const lr = Math.log(rank);
    const pts = kaPoints();
    if (pts.length >= 20) {
      let lo = 0, hi = pts.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (pts[m][0] < lr) lo = m + 1; else hi = m; }
      const near = [];
      let i = lo - 1, j = lo;
      while (near.length < 9 && (i >= 0 || j < pts.length)) {
        if (j >= pts.length || (i >= 0 && lr - pts[i][0] <= pts[j][0] - lr)) near.push(pts[i--]); else near.push(pts[j++]);
      }
      // 太遠的樣本（排名差 3 倍以上）不算
      const ok = near.filter((x) => Math.abs(x[0] - lr) < Math.log(3)).map((x) => x[1]).sort((x, y) => x - y);
      if (ok.length >= 3) return ok[ok.length >> 1];
    }
    const A = KA_ANCHOR;
    if (rank <= A[0][0]) return A[0][1];
    for (let k = 1; k < A.length; k++) {
      if (rank <= A[k][0]) {
        const [r0, v0] = A[k - 1], [r1, v1] = A[k];
        const t = (lr - Math.log(r0)) / (Math.log(r1) - Math.log(r0));
        return Math.round(Math.exp(Math.log(v0) + t * (Math.log(v1) - Math.log(v0))));
      }
    }
    return A[A.length - 1][1];
  }
  // 顯示用：有實際數字就顯示，沒有就顯示估算（前面加 ≈）
  function kaOf(exact, rank) {
    if (exact) return { v: exact, html: `<div class="mh-ka">${fmt(exact)} ka</div>` };
    const e = estKa(rank);
    return e ? { v: e, html: `<div class="mh-ka mh-kaest" title="估算值：依你背包裡排名相近的角色">≈${fmt(e)} ka</div>` } : { v: 0, html: '' };
  }
  const rankOf = (name, r) => r || serverTopOf('')?.chars?.[String(name).toLowerCase()]?.rank || infoOf(name)?.rank || null;
  // 框：銀 100、金 200、紫 400、彩 1000
  const tierOf = (v) => (v >= 1000 ? 'mh-rainbow' : v >= 400 ? 'mh-f3' : v >= 200 ? 'mh-f2' : v >= 100 ? 'mh-f1' : '');
  // ===== 好友的祈願清單（$wl @好友，在大廳讀）=====
  const isFbList = () => state.view === 'fwish';
  // 好友的 Wish／Like 清單：db.friendLists[好友][wish|like]（舊版只有 db.friendWish）
  const friendWishOf = (key, tab = state.fbTab === 'like' ? 'like' : 'wish') => db.friendLists?.[key]?.[tab] || (tab === 'wish' ? db.friendWish?.[key] : null) || null;
  function friendWishHtml() {
    const fw = friendWishOf(state.friendKey);
    const n = fw?.chars?.length;
    const mineN = fw ? fw.chars.filter((c) => ownedMap().has(c.name.toLowerCase())).length : 0;
    return `
      <div class="mh-row" style="justify-content:flex-start;margin:2px 2px 8px;gap:10px;flex-wrap:wrap">
        ${fw ? `<span class="mh-wcount">${fmt(n)}${fw.cap ? ` / ${fmt(fw.cap[1])}` : ''}</span>` : ''}
        ${(() => {
          const tab = state.fbTab === 'like' ? 'like' : 'wish';
          const who = /^\d{15,21}$/.test(state.friendKey) ? `<@${state.friendKey}>` : state.friendName;
          return dmBtn(`f${tab}`, `$${tab === 'like' ? 'll' : 'wl'}kos ${who}`, '{{refresh}}讀取').replace('class="mh-btn ', 'class="mh-btn mh-sm ');
        })()}
        <span class="mh-muted" style="font-size:12px">${fw ? `${timeAgo(fw.at)}更新` : `還沒讀過 ${esc(state.friendName)} 的${state.fbTab === 'like' ? ' Like' : ' Wish'} 清單`}</span>
        ${mineN ? `<span class="mh-wanttag wish">${I('check')}其中 ${mineN} 張在你的背包，可以拿去跟他換</span>` : ''}
      </div>
      <div class="mh-row" style="justify-content:flex-end;gap:4px;margin:0 0 6px">
        ${[['all', '全部'], ['mine', '我有的'], ['free', '還沒被 claim']].map(([k, t]) =>
          `<button class="mh-btn ${(state.fwFilter || 'all') === k ? '' : 'gray'} mh-sm" data-act="fwFilter" data-arg="${k}">${t}</button>`).join('')}
      </div>
      <div class="mh-list mh-gallery" id="mh-fwish"></div>`;
  }
  function renderFriendWish() {
    const el = document.getElementById('mh-fwish');
    if (!el) return;
    const fw = friendWishOf(state.friendKey);
    const owned = ownedMap();
    let chars = fw?.chars || [];
    if (state.fwFilter === 'mine') chars = chars.filter((c) => owned.has(c.name.toLowerCase()));
    else if (state.fwFilter === 'free') chars = chars.filter((c) => !c.claimed);
    el.innerHTML = chars.length ? chars.map((c) => {
      const i = infoOf(c.name);
      const kk = kaOf(c.value ?? knownValue(c.name), rankOf(c.name, c.rank));
      const v = kk.v;
      const mine = owned.get(c.name.toLowerCase());
      const thumb = i?.img ? `<img data-src="${esc(i.img)}" data-full="${esc(i.imgFull || i.img)}">` : '';
      const mSeries = i?.series || c.series || '';
      const sub = [i?.zh ? esc(c.name) : '', mSeries ? `<a data-act="imaSeries" data-arg="${esc(mSeries)}" class="mh-link">${esc(i?.seriesZh || mSeries)}</a>` : ''].filter(Boolean).join(' · ');
      const st = mine ? `<div class="mh-ownby">${I('check')}你有（${esc(mine.join('、'))}）</div>`
        : c.owner ? `<div class="mh-owner">${I('heart')}${esc(c.owner)}</div>`
        : c.claimed ? `<div class="mh-owner">${I('heart')}已被抽走</div>`
        : '<div class="mh-free">還沒被 claim</div>';
      return `<div class="mh-item mh-char ${tierOf(v)}" data-cname="${esc(c.name.toLowerCase())}">
        <div class="mh-thumb">${thumb}</div>
        <div style="min-width:0;flex:1">
          <div class="n"><a data-act="imChar" data-arg="${esc(c.name)}" class="mh-link">${esc(i?.zh || c.name)}</a></div>
          <div class="mh-muted n">${sub}</div>${st}
        </div>
        <div style="text-align:right;flex:none">${kk.html}</div></div>`;
    }).join('') : `<div class="mh-muted">${fw ? '沒有符合的角色。' : '按「讀取」，Mudae 會把他的清單私訊給你，讀完會自動回到頻道。'}</div>`;
    loadThumbs(el);
    autoEnrich();
  }
  function renderWishList() {
    const el = document.getElementById('mh-wishlist');
    if (!el) return;
    const L = listsOf(currentAccount())[wishState.tab];
    const mine = myNames();
    const owned = ownedMap();
    const isMine = (c) => owned.has(c.name.toLowerCase()) || (c.owner && mine.has(c.owner.toLowerCase()));
    let chars = L?.chars || [];
    if (wishState.filter === 'taken') chars = chars.filter((c) => c.claimed && !isMine(c));
    else if (wishState.filter === 'free') chars = chars.filter((c) => !c.claimed && !isMine(c));
    else if (wishState.filter === 'mine') chars = chars.filter(isMine);
    const q = wishState.search.trim().toLowerCase();
    if (q) chars = chars.filter((c) => [c.name, c.series, infoOf(c.name)?.zh].some((x) => x && x.toLowerCase().includes(q)));
    const val = (c) => c.value ?? knownValue(c.name) ?? estKa(rankOf(c.name, c.rank)) ?? 0;
    const srt = wishState.sort || 'orig';
    if (srt === 'value') chars = [...chars].sort((a, b) => val(b) - val(a));
    else if (srt === 'rank') chars = [...chars].sort((a, b) => (a.rank ?? infoOf(a.name)?.rank ?? 1e9) - (b.rank ?? infoOf(b.name)?.rank ?? 1e9));
    else if (srt === 'name') chars = [...chars].sort((a, b) => a.name.localeCompare(b.name));
    if (wishState.rev) chars = [...chars].reverse();
    el.innerHTML = chars.length ? chars.map((c) => {
      const i = infoOf(c.name);
      const title = i?.zh || c.name;
      const mSeries = i?.series || c.series || '';
      const serShow = i?.seriesZh || mSeries;
      const serLink = serShow
        ? (mSeries ? `<a data-act="imaSeries" data-arg="${esc(mSeries)}" class="mh-link" title="查看《${esc(mSeries)}》的所有角色">${esc(serShow)}</a>` : esc(serShow)) : '';
      const sub = [i?.zh ? esc(c.name) : esc(i?.native || ''), serLink].filter(Boolean).join(' · ');
      const thumb = i?.img ? `<img data-src="${esc(i.img)}" data-full="${esc(i.imgFull || i.img)}">` : '';
      const st = isMine(c) ? `<div class="mh-ownby">${I('check')}你擁有${c.owner ? `（${esc(c.owner)}）` : ''}</div>`
        : c.owner ? `<div class="mh-owner">${I('heart')}被 ${esc(c.owner)} 抽走了</div>`
        : c.claimed ? `<div class="mh-owner">${I('heart')}已被抽走</div>`
        : c.off ? `<div class="mh-muted">${I('ban')}已關閉，抽不到</div>`
        : '<div class="mh-free">還沒被 claim</div>';
      const v = val(c);
      return `<div class="mh-item mh-char ${tierOf(v)} ${c.claimed && !isMine(c) ? 'mh-taken' : ''}" data-cname="${esc(c.name.toLowerCase())}">
        <div class="mh-thumb">${thumb}</div>
        <div style="min-width:0;flex:1">
          <div class="n"><a data-act="imChar" data-arg="${esc(c.name)}" class="mh-link">${esc(title)}</a>
            ${c.rank ? `<span class="mh-muted">#${fmt(c.rank)}</span>` : ''}</div>
          <div class="mh-muted n">${sub}</div>
          ${st}
        </div>
        <div style="text-align:right;flex:none">
          ${kaOf(c.value ?? knownValue(c.name), rankOf(c.name, c.rank)).html}
          <button class="mh-mini mh-del" data-act="listRemove" data-arg="${esc(c.name)}" title="${LIST_RM[wishState.tab]} ${esc(c.name)}">${I('trash')}刪除</button>
              ${wishState.tab === 'wish' && !c.claimed ? `<button class="mh-mini" data-act="starWish" data-arg="${esc(c.name)}" title="星號 Wish：只能設一個，教學和 kakera 塔的獎勵會加它的出現機率">${I('star')}星號</button>` : ''}
        </div></div>`;
    }).join('') : `<div class="mh-muted">${L ? '沒有符合的角色。' : '還沒有資料：在伺服器按「私訊讀取」，再到 Mudae 私訊按「從私訊讀取」。'}</div>`;
    loadThumbs(el);
  }

  // =====================================================================
  //  排行榜：mudae.net 的角色人氣排名，呈現方式跟背包一樣
  // =====================================================================
  const rankState = { gender: '', chars: [], page: 0, more: true, loading: false, search: '', error: '', filter: 'all' };

  async function loadRankPage() {
    if (rankState.loading || !rankState.more) return;
    rankState.loading = true;
    const myRun = rankState.gender;
    try {
      const p = rankState.page + 1;
      const isSeries = rankState.gender === 'series';
      const g = rankState.gender && !isSeries ? `&genders[]=${rankState.gender}` : '';
      const url = isSeries ? `${MUDAE}/api/search?type=series&page=${p}` : `${MUDAE}/api/search?type=character${g}&page=${p}`;
      const j = await fg(() => gmJson({ method: 'GET', url, timeout: 10000 }));
      if (rankState.gender !== myRun) return;
      const key = (c) => (isSeries ? String(c.name || '').toLowerCase() : c.idChar);
      const have = new Set(rankState.chars.map(key));
      rankState.chars.push(...(j.results || []).filter((c) => !have.has(key(c))));
      rankState.page = p;
      rankState.more = !!j.more && rankState.chars.length < 1000;
      rankState.error = '';
    } catch {
      rankState.error = '載入失敗，捲到最下面會再試一次';
    } finally {
      rankState.loading = false;
    }
    if (state.view === 'rank') { renderRankList(); autoEnrich(); }
  }
  async function openRank(gender) {
    Object.assign(rankState, { gender, chars: [], page: 0, more: true, loading: false, error: '' });
    render();
    for (let k = 0; k < 3 && rankState.more; k++) await loadRankPage();   // 先載 60 名
  }

  const TOP_CMD = { '': '$topkos', female: '$topwkos', male: '$tophkos' };   // k = kakera、o = 擁有者、s = 私訊
  const serverTopOf = (gender) => db.serverTop?.[gender || 'all'] || null;
  function scanTopDm(gender, since = 0) {
    const lis = [...document.querySelectorAll('li[id^="chat-messages-"]')].reverse();
    const blocks = [];
    for (const li of lis) {
      const { parts, ts } = readLi(li);
      if (since && ts && ts < since - 5000) break;
      const lines = parts.flatMap((p) => parseImaLines(p.desc || p.text || ''));
      if (lines.length < 2) { if (blocks.length) break; continue; }
      blocks.unshift(lines);
    }
    if (!blocks.length) return 0;
    const chars = {};
    for (const l of blocks.flat()) {
      const name = l.name.split(/\s+[-–]\s+/)[0].trim();   // 有些格式後面會接作品名
      chars[name.toLowerCase()] = { rank: l.rank, owner: l.owner, ...(l.value ? { value: l.value } : {}) };
    }
    db.serverTop = db.serverTop || {};
    db.serverTop[gender || 'all'] = { at: Date.now(), chars, count: Object.keys(chars).length };
    save();
    return Object.keys(chars).length;
  }

  const medal = (fill, edge, n) => `<svg class="mh-medal" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M7 2h4l2 6H9zM13 2h4l-2 6h-4z" fill="#5865f2"/>
    <circle cx="12" cy="15" r="7" fill="${fill}" stroke="${edge}" stroke-width="1.5"/>
    <text x="12" y="18.6" text-anchor="middle" font-size="9" font-weight="700" fill="${edge}">${n}</text></svg>`;
  const MEDAL = { 1: medal('#f0b232', '#8a5a00', 1), 2: medal('#d4d7dc', '#5c626b', 2), 3: medal('#d9895b', '#7a3b16', 3) };
  // 抽卡訊息下面的 kakera 按鈕（Mudae 的水晶表情，名字裡有 kakera）；被領走後會消失或變灰
  function kakeraBtnOf(id) {
    const li = document.querySelector(`li[id$="-${id}"]`);
    const acc = li?.querySelector('[id^="message-accessories-"]');
    if (!acc) return null;
    // 卡片內文的「187 💎」也是 kakera 表情，所以只看卡片外面、真正的按鈕
    return [...acc.querySelectorAll('button')].find((b) =>
      !b.closest('article,[class*="embed"]') && !b.disabled && b.getAttribute('aria-disabled') !== 'true'
      && !/reactionBtn|addReaction/.test(b.className)
      && [...b.querySelectorAll('img')].some((img) => /^:?kakera\w*:?$/i.test((img.alt || img.getAttribute('data-name') || '').trim()))) || null;
  }
  let rankIO = null;
  function renderRankList() {
    const el = document.getElementById('mh-ranklist');
    if (!el) return;
    if (rankState.gender === 'series') {   // 作品排行
      const q = rankState.search.trim().toLowerCase();
      let list = rankState.chars.map((x, i) => ({ ...x, rank: x.rank || i + 1 }));
      if (q) list = list.filter((x) => [x.name, localSeriesZh(x.name), x.aliases].some((v) => v && String(v).toLowerCase().includes(q)));
      el.innerHTML = list.map((x) => {
        const zh = localSeriesZh(x.name);
        const n = x.characters ?? x.nbChar ?? x.nbCharacters ?? x.charCount;
        const thumb = x.image && !x.image.includes('none.png') ? `<img data-src="${esc(thumbUrl(x.image))}" data-full="${esc(absUrl(x.image))}">` : '';
        return `<div class="mh-item mh-char" data-cname="${esc(String(x.name).toLowerCase())}">
          <div class="mh-rkbig">${MEDAL[x.rank] || fmt(x.rank)}</div>
          <div class="mh-thumb">${thumb}</div>
          <div style="min-width:0;flex:1">
            <div class="n">
              <a data-act="imaSeries" data-arg="${esc(x.name)}" class="mh-link" title="查看《${esc(x.name)}》的所有角色">${esc(zh || x.name)}</a></div>
            <div class="mh-muted n">${[zh ? esc(x.name) : '', n != null ? `${fmt(n)} 個角色` : ''].filter(Boolean).join(' · ')}</div>
          </div></div>`;
      }).join('') + (q ? '' : `<div class="mh-muted mh-rank-more" id="mh-rankmore" style="grid-column:1/-1;text-align:center;padding:14px">${
        rankState.error ? esc(rankState.error) : rankState.loading ? '載入中…' : rankState.more ? '往下捲會載入更多' : `已顯示前 ${rankState.chars.length} 部`}</div>`);
      loadThumbs(el);
      return;
    }
    const owned = ownedMap();
    const mine = myNames();
    const sd = serverTopOf(rankState.gender) || serverTopOf('');
    const scOf = (c) => sd?.chars?.[c.name.toLowerCase()];
    const isMine = (c) => owned.has(c.name.toLowerCase()) || (scOf(c)?.owner && mine.has(scOf(c).owner.toLowerCase()));
    let chars = rankState.chars;
    const f = rankState.filter;
    if (f === 'mine') chars = chars.filter(isMine);
    else if (f === 'taken') chars = chars.filter((c) => scOf(c)?.owner && !isMine(c));
    else if (f === 'free') chars = chars.filter((c) => scOf(c) && !scOf(c).owner && !isMine(c));
    const q = rankState.search.trim().toLowerCase();
    if (q) chars = chars.filter((c) => [c.name, c.series, infoOf(c.name)?.zh, infoOf(c.name)?.seriesZh].some((x) => x && x.toLowerCase().includes(q)));
    el.innerHTML = chars.map((c) => {
      const i = infoOf(c.name);
      const sc = scOf(c);
      const ownList = owned.get(c.name.toLowerCase()) || (sc?.owner && mine.has(sc.owner.toLowerCase()) ? [sc.owner] : null);
      const own = ownList;
      const title = i?.zh || c.name;
      const orig = i?.zh ? c.name : '';
      const serShow = i?.seriesZh || c.series || '';
      const thumb = c.image && !c.image.includes('none.png')
        ? `<img data-src="${esc(thumbUrl(c.image))}" data-full="${esc(absUrl(c.image))}">` : '';
      return `<div class="mh-item mh-char ${own ? 'mh-own' : ''}" data-cname="${esc(c.name.toLowerCase())}">
        <div class="mh-rkbig">${MEDAL[c.rank] || fmt(c.rank)}</div>
        <div class="mh-thumb">${thumb}</div>
        <div style="min-width:0;flex:1">
          <div class="n">
            <a data-act="imChar" data-arg="${esc(c.name)}" class="mh-link" title="查詢 ${esc(c.name)}">${esc(title)}</a></div>
          <div class="mh-muted n">${[orig ? esc(orig) : '', serShow ? `<a data-act="imaSeries" data-arg="${esc(c.series)}" class="mh-link" title="查看《${esc(c.series)}》的所有角色">${esc(serShow)}</a>` : '',
            esc({ Female: '女', Male: '男' }[c.gender] || '')].filter(Boolean).join(' · ')}</div>
          ${own ? `<div class="mh-ownby">${I('check')}${esc(own.join('、'))}</div>`
            : sc?.owner ? `<div class="mh-owner">${I('heart')}${esc(sc.owner)}</div>`
            : sc ? '<div class="mh-free">還沒被 claim</div>' : ''}
          ${own ? '' : `<div class="mh-wlrow">${wlButtons(c.name)}</div>`}
        </div>
        <div style="text-align:right;flex:none">${kaOf(knownValue(c.name), sc?.rank || c.rank).html}${sc?.rank ? `<div class="mh-muted" style="font-size:12px">伺服器 #${fmt(sc.rank)}</div>` : ''}</div></div>`;
    }).join('') + (q ? '' : `<div class="mh-muted mh-rank-more" id="mh-rankmore" style="grid-column:1/-1;text-align:center;padding:14px">${
      rankState.error ? esc(rankState.error) : rankState.loading ? '載入中…' : rankState.more ? '往下捲會載入更多' : `已顯示前 ${rankState.chars.length} 名`}</div>`);
    loadThumbs(el);
    // 捲到底自動載入下一頁
    const more = document.getElementById('mh-rankmore');
    if (more && rankState.more) {
      rankIO?.disconnect();
      rankIO = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { rankIO.disconnect(); loadRankPage(); } }, { rootMargin: '300px' });
      rankIO.observe(more);
    }
  }

  // Wish / Like 按鈕：已經在清單裡的就不顯示
  function inMyList(kind, name) {
    const L = listsOf(currentAccount())[kind];
    const k = String(name).toLowerCase();
    return !!L?.chars?.some((c) => c.name.toLowerCase() === k);
  }
  function wlButtons(name) {
    const w = inMyList('wish', name);
    const l = inMyList('like', name);
    return `<div class="mh-wl">
      ${w ? `<span class="mh-tag">${I('star')}已 Wish</span>` : `<button class="mh-mini" data-act="wishChar" data-arg="${esc(name)}" title="加入 Wish">${I('star')}Wish</button>`}
      ${l ? `<span class="mh-tag">${I('heart')}已 Like</span>` : `<button class="mh-mini" data-act="likeChar" data-arg="${esc(name)}" title="加入 Like">${I('heart')}Like</button>`}
    </div>`;
  }

  // ===== 從背包發起交易 =====
  const bagTrade = { on: false, mode: 'trade', pick: [], toId: '', toName: '', toText: '', ka: '' };
  const GIVE_MODES = {
    trade: { cmd: '$me', label: '{{hands}}交易', send: '{{hands}}發起交易', hint: '點背包裡的卡片選要拿去交易的角色（可以選很多張），也可以加上 kakera' },
    give: { cmd: '$give', label: '{{gift}}贈送角色', send: '{{gift}}送出', hint: '點背包裡的卡片選要送的角色（可以選很多張，直接送，對方不用回覆）' },
    ka: { cmd: '$givekakera', label: '{{gem}}送 kakera', send: '{{gem}}送出 kakera', hint: '輸入要送的 kakera 數量' },
    divorce: { cmd: '$divorce', label: '{{ban}}離婚', send: '{{ban}}離婚', hint: '點背包裡的卡片選要離婚的角色，會換回它們的 kakera', self: true },
  };
  let lastOutTrade = null;   // 我發起的交易，確認時拿來比對
  // 從頻道裡最近的訊息收集「可能的交易對象」（名字＋Discord ID，ID 從頭像網址取得）
  // 自己的 Discord ID：左下角帳號面板的頭像網址裡有
  function myDiscordId() {
    const img = document.querySelector('section[class*="panels"] img[class*="avatar"], [class*="panels"] [class*="avatar"] img');
    return (/avatars\/(\d{15,21})\//.exec(img?.src || '') || [])[1] || '';
  }
  function isMe(name, id) {
    const me = [currentAccount(), db.accounts[currentAccount()]?.mudaeName].filter(Boolean).map((x) => x.toLowerCase());
    const myId = myDiscordId();
    return (id && myId && id === myId) || (name && me.includes(String(name).replace(/^@/, '').trim().toLowerCase()));
  }
  function recentPeople() {
    const map = new Map();
    document.querySelectorAll('li[id^="chat-messages-"]').forEach((li) => {
      if (li.querySelector('[class*="botTag"]')) return;
      const nameEl = li.querySelector('[id^="message-username-"], h3 [class*="username"]');
      if (!nameEl) return;
      const name = nameEl.textContent.trim();
      const img = li.querySelector('img[class*="avatar"]');
      const id = (/avatars\/(\d{15,21})\//.exec(img?.src || '') || [])[1] || '';
      if (name && !map.has(name)) map.set(name, id);
    });
    return [...map.entries()].filter(([n, id]) => !isMe(n, id)).map(([name, id]) => ({ name, id }));
  }
  function tradeTarget() {
    const typed = bagTrade.toText.trim().replace(/^@/, '');
    if (typed) return { id: '', name: typed, label: typed };
    if (bagTrade.toId) return { id: bagTrade.toId, name: bagTrade.toName, label: bagTrade.toName };
    if (bagTrade.toName) return { id: '', name: bagTrade.toName, label: bagTrade.toName };
    return null;
  }
  const tradeParts = () => {
    const parts = [...bagTrade.pick];
    const ka = toNum(bagTrade.ka);
    if (ka) parts.push(`${ka} ka`);
    return parts.join(' $ ');
  };
  function modeRest() {
    if (bagTrade.mode === 'ka') return toNum(bagTrade.ka) ? String(toNum(bagTrade.ka)) : '';
    if (bagTrade.mode === 'give') return bagTrade.pick.join(' $ ');
    return tradeParts();
  }
  // Discord 一則最多 2000 字，超過會被轉成 message.txt，Mudae 就讀不到：選卡時要算字數
  const MSG_LIMIT = 2000;
  function tradeMsgLen(pick = bagTrade.pick) {
    const t = tradeTarget();
    const mention = t?.id ? `<@${t.id}>` : `@${t?.name || 'x'.repeat(32)}`;
    const ka = toNum(bagTrade.ka);
    if (GIVE_MODES[bagTrade.mode].self) return `${GIVE_MODES[bagTrade.mode].cmd} ${pick.join(' $ ')}`.length;
    const rest = bagTrade.mode === 'give' ? pick.join(' $ ')
      : [...pick, ...(ka ? [`${ka} ka`] : [])].join(' $ ');
    return `${GIVE_MODES[bagTrade.mode].cmd} ${mention} ${rest}`.length;
  }
  function outTradeText() {
    const t = tradeTarget();
    const rest = modeRest();
    return t && rest ? `${GIVE_MODES[bagTrade.mode].cmd} @${t.name} ${rest}` : '';
  }
  function friendList() { return Array.isArray(settings.friends) ? settings.friends : []; }
  // 好友背包下方：選好「想要的卡」→ 帶著去自己的背包挑要換的卡
  function wantBarHtml() {
    const w = state.want && state.want.key === state.friendKey ? state.want.names : [];
    return `<div class="mh-row" style="flex-wrap:wrap;gap:10px">
        <div>點 <b>${esc(state.friendName || '')}</b> 的卡，選你想要的 · 已選 <b>${w.length}</b> 張</div>
        <div class="mh-row" style="gap:8px">
          ${w.length ? btn('{{close}}清除', 'fbWantClear', '', 'gray') : ''}
          ${btn('{{hands}}用我的卡去換', 'fbWantTrade', '', w.length ? 'green' : 'gray')}
        </div>
      </div>
      ${w.length ? `<div class="mh-picks">${w.map((n) => {
        const i = infoOf(n);
        return `<div class="mh-pick" data-act="fbWant" data-arg="${esc(n)}" title="${esc(i?.zh || n)}（點一下取消）">
          <div class="t">${i?.img ? `<img data-src="${esc(i.img)}">` : '?'}</div><span class="x">×</span><div class="nm">${esc(i?.zh || n)}</div></div>`;
      }).join('')}</div>` : ''}`;
  }
  // 「已選幾張・價值」那一行：打字時單獨更新，不重畫整列（輸入框才不會跳掉）
  function tradeSumHtml() {
    if (bagTrade.mode === 'ka') return `送出 <b class="mh-ka">${fmt(toNum(bagTrade.ka))} ka</b>`;
    const v = bagTrade.pick.reduce((a, n) => a + (knownValue(n) || 0), 0) + (bagTrade.mode === 'trade' ? toNum(bagTrade.ka) : 0);
    return `已選 <b>${bagTrade.pick.length}</b> 張${bagTrade.mode === 'trade' && toNum(bagTrade.ka) ? ` + <b class="mh-ka">${fmt(toNum(bagTrade.ka))} ka</b>` : ''} · 價值 <b class="mh-ka">${fmt(v)} ka</b>
      <span class="mh-muted" title="Discord 一則訊息最多 2000 字，超過 Mudae 會讀不到">· 容量 ${Math.min(100, Math.round(tradeMsgLen() / MSG_LIMIT * 100))}%</span>`;
  }
  function tradeBarHtml() {
    const friends = friendList().filter((f) => !isMe(f.name, f.id));
    const fNames = new Set(friends.map((f) => f.name.toLowerCase()));
    const people = recentPeople().filter((p) => !fNames.has(p.name.toLowerCase()));
    const M = GIVE_MODES[bagTrade.mode];
    return `
      <div class="mh-row" style="gap:6px;margin-bottom:8px;flex-wrap:nowrap;align-items:center">
        ${Object.entries(GIVE_MODES).map(([k, m]) =>
          `<button class="mh-btn ${bagTrade.mode === k ? '' : 'gray'}" data-act="bagMode" data-arg="${k}" style="flex:1;min-width:0">${withIcons(m.label)}</button>`).join('')}
        <button class="mh-tbclose" data-act="bagTradeToggle" title="關閉交易">${I('close')}</button>
      </div>
      <div class="mh-tbhint">${esc(M.hint)}</div>
      <div class="mh-row" style="gap:8px;flex-wrap:wrap;justify-content:flex-start">
        ${M.self ? '' : `<div class="mh-tpick">
          <button data-act="tpickToggle">${bagTrade.toText.trim()
            ? `${avatarHtml(personByName(bagTrade.toText) || { name: bagTrade.toText }, 26)}<b>${esc(bagTrade.toText.trim())}</b>`
            : bagTrade.toName
            ? `${avatarHtml({ id: bagTrade.toId, name: bagTrade.toName }, 26)}<b>${esc(bagTrade.toName)}</b>`
            : `<span class="mh-av mh-av-t" style="width:26px;height:26px;font-size:13px">?</span>選對象`}<span class="cv">▾</span></button>
          ${bagTrade.pickOpen ? `<div class="mh-tpop">
            <input type="text" data-bind="tpickSearch" placeholder="搜尋好友，或直接輸入對方名字後按 Enter" value="${esc(bagTrade.pickQuery || '')}">
            <div class="it typed" data-act="pickTyped" style="display:none"></div>
            ${friends.length ? `<div class="sec">好友名單</div><div class="grid">${friends.map((f) =>
              `<div class="it ${bagTrade.toName === f.name ? 'on' : ''}" data-act="pickTarget" data-arg="${esc(f.id)}|${esc(f.name)}" data-name="${esc(f.name.toLowerCase())}">${avatarHtml(f, 40)}<span>${esc(cleanFriendName(f.name))}</span></div>`).join('')}</div>` : ''}
            ${people.length ? `<div class="sec">頻道裡最近說話的人</div><div class="grid">${people.map((p) =>
              `<div class="it ${bagTrade.toName === p.name ? 'on' : ''}" data-act="pickTarget" data-arg="${esc(p.id)}|${esc(p.name)}" data-name="${esc(p.name.toLowerCase())}">${avatarHtml(p, 40)}<span>${esc(cleanFriendName(p.name))}</span></div>`).join('')}</div>` : ''}
          </div>` : ''}
        </div>`}
        ${bagTrade.mode === 'ka' ? '' : (bagTrade.allMode && bagTrade.pick.length
          ? btn('{{deselect}}取消全選', 'bagPickNone', '', 'mh-allon')
          : btn(state.bagSearch.trim() ? '{{selall}}全選搜到的' : '{{selall}}全選', 'bagPickAll', '', 'gray'))}
        ${bagTrade.mode === 'give' || M.self ? '' : `<input type="text" inputmode="numeric" autocomplete="off" data-bind="bagTradeKa" placeholder="${bagTrade.mode === 'ka' ? '要送多少 kakera' : 'kakera（選填）'}" value="${esc(bagTrade.ka)}" style="width:150px">`}
      </div>
      <div class="mh-row" style="margin-top:8px;flex-wrap:wrap;gap:10px">
        <div id="mh-tradesum">${tradeSumHtml()}</div>
        <div class="mh-row" style="gap:8px">
          ${btn(M.send, 'bagTradeSend', '', 'green')}
        </div>
      </div>
      ${bagTrade.mode === 'trade' && bagTrade.want?.length ? `<div class="mh-wantline">
        <span>你想要 ${esc(bagTrade.toName)} 的：</span>
        ${bagTrade.want.map((n) => { const i = infoOf(n); return `<span class="mh-wantchip">${i?.img ? `<img data-src="${esc(i.img)}">` : ''}${esc(i?.zh || n)}</span>`; }).join('')}
        <label class="mh-gamechk ${bagTrade.tellWant !== false ? 'on' : ''}" data-act="tellWant"><span class="box">${ICON.check}</span>送出時告訴對方</label>
      </div>` : ''}
      ${bagTrade.mode === 'ka' ? '' : `<div class="mh-picks">${bagTrade.pick.length ? bagTrade.pick.map((n) => {
        const i = infoOf(n);
        return `<div class="mh-pick" data-act="bagPick" data-arg="${esc(n)}" title="${esc(i?.zh || n)}（點一下取消）">
          <div class="t">${i?.img ? `<img data-src="${esc(i.img)}">` : '?'}</div><span class="x">×</span>
          <div class="nm">${esc(i?.zh || n)}</div></div>`;
      }).join('') : '<div class="empty">點背包裡的卡片加進來</div>'}</div>`}
`;
  }
  function refreshTradeBar() {
    const el = document.getElementById('mh-tradebar');
    if (el) { el.innerHTML = tradeBarHtml(); loadThumbs(el); }
  }

  // ===== 交易畫面用的小工具 =====
  const tradeState = { id: '', pick: [], ka: '', search: '' };
  const findNotif = (id) => notifs().find((n) => n.id === id);
  function knownValue(name) {
    const k = String(name).toLowerCase();
    for (const a of Object.values(db.accounts)) {
      const c = haremChars(a).find((x) => x.name.toLowerCase() === k);
      if (c?.value) return c.value;
    }
    const r = db.rolls.find((x) => x.name.toLowerCase() === k);
    if (r?.value) return r.value;
    for (const g of ['all', 'female', 'male']) { const v = db.serverTop?.[g]?.chars?.[k]?.value; if (v) return v; }
    for (const sd of Object.values(db.seriesData || {})) { const v = sd.chars?.[k]?.value; if (v) return v; }
    return null;
  }
  function charRow(name, extra = '', cls = '') {
    const i = infoOf(name);
    const v = knownValue(name);
    const thumb = i?.img ? `<img data-src="${esc(i.img)}" data-full="${esc(i.imgFull || i.img)}">` : '';
    const sub = [i?.zh ? name : (i?.native || ''), i?.seriesZh || i?.series || ''].filter(Boolean).map(esc).join(' · ');
    return `<div class="mh-item mh-char ${cls}" data-cname="${esc(String(name).toLowerCase())}">
      <div class="mh-thumb">${thumb}</div>
      <div style="min-width:0;flex:1">
        <div class="n"><a data-act="imChar" data-arg="${esc(i?.mudaeName || name)}" class="mh-link">${esc(i?.zh || name)}</a></div>
        <div class="mh-muted n">${sub}</div>
      </div>
      <div style="text-align:right;flex:none">
        <div class="mh-ka">${v != null ? fmt(v) + ' ka' : '<span class="mh-muted">價值未知</span>'}</div>${extra}
      </div></div>`;
  }
  const sumValue = (names) => names.reduce((s, n) => s + (knownValue(n) || 0), 0);
  const unknownCount = (names) => names.filter((n) => knownValue(n) == null).length;
  const timeLeftText = (n) => {
    const left = 10 * 60 * 1000 - (Date.now() - n.at);
    return left > 0 ? `約 ${Math.ceil(left / 60000)} 分鐘內有效` : '可能已過期';
  };
  // 幫你按某張抽到的卡下面的 claim 按鈕
  function clickClaim(id) {
    const li = document.querySelector(`li[id$="-${id}"]`);
    if (!li) { toast('這張卡的訊息不在畫面上了，按「縮小」回頻道找一下'); return false; }
    // 這個伺服器的 Mudae 用按鈕 claim；沒有按鈕的話就點訊息下方第一個表情
    const acc = li.querySelector('[id^="message-accessories-"]');
    const all = acc ? [...acc.querySelectorAll('button, [role="button"]')] : [];
    const isKak = (b) => [...b.querySelectorAll('img')].some((img) => /kakera/i.test(`${img.alt} ${img.getAttribute('aria-label') || ''}`));
    const comps = all.filter((b) => !b.closest('article,[class*="embed"]') && !/reactionBtn|addReaction/.test(b.className) && !isKak(b));
    const target = comps[0] || all.find((b) => !/reactionBtn|addReaction/.test(b.className));
    if (!target) { toast('這張卡下面沒有可以按的 claim 按鈕'); return false; }
    target.click();
    toast('已送出結婚，等 Mudae 回覆');
    return true;
  }
  async function sendInChannel(path, text) {
    if (path && location.pathname !== path) { goPath(path); await sleep(900); }
    return sendCmd(text);
  }
  function renderTradePick() {
    const el = document.getElementById('mh-tradepick');
    if (!el) return;
    const q = tradeState.search.trim().toLowerCase();
    let chars = haremChars(db.accounts[currentAccount()]).slice().sort((a, b) => (b.value || 0) - (a.value || 0));
    if (q) chars = chars.filter((c) => [c.name, infoOf(c.name)?.zh, infoOf(c.name)?.seriesZh].some((x) => x && x.toLowerCase().includes(q)));
    el.innerHTML = chars.length ? chars.slice(0, 200).map((c) => {
      const on = tradeState.pick.includes(c.name);
      return `<div class="mh-pickrow" data-act="tradeToggle" data-arg="${esc(c.name)}">${charRow(c.name, `<div class="mh-check ${on ? 'on' : ''}">${on ? I('check') + '已選' : '選擇'}</div>`, on ? 'mh-picked' : '')}</div>`;
    }).join('') : '<div class="mh-muted">背包沒有資料，先到背包按「私訊讀取背包」。</div>';
    loadThumbs(el);
    const sum = document.getElementById('mh-tradesum');
    if (sum) sum.innerHTML = tradeSummary();
  }
  function tradeAnswerText() {
    const parts = [...tradeState.pick];
    const ka = toNum(tradeState.ka);
    if (ka) parts.push(`${ka} ka`);
    return parts.join(' $ ');
  }
  function tradeSummary() {
    const n = findNotif(tradeState.id);
    if (!n) return '';
    const getV = sumValue(n.offer), getU = unknownCount(n.offer);
    const giveV = sumValue(tradeState.pick) + toNum(tradeState.ka);
    const verdict = getU ? '對方角色的價值不完全知道，可以點名字查詢' : giveV > getV ? I('alert') + '你給的比較多' : giveV < getV ? I('up') + '你拿的比較多' : '價值差不多';
    return `<div class="mh-row" style="flex-wrap:wrap;gap:12px">
      <div>你拿：<b class="mh-ka">${fmt(getV)} ka</b>${getU ? `<span class="mh-muted">（${getU} 張未知）</span>` : ''}</div>
      <div>⇄</div>
      <div>你給：<b class="mh-ka">${fmt(giveV)} ka</b></div>
      <div class="mh-muted">${verdict}</div>
    </div>
    <div class="mh-muted" style="margin-top:6px">會送出：<code>${esc(tradeAnswerText() || '（還沒選）')}</code></div>`;
  }

  // 抽到的卡片：跟背包一樣的呈現
  function renderRollList() {
    const el = document.getElementById('mh-rolllist');
    if (!el) return;
    // 抽到的和查詢的放在一起，照時間排；查詢的卡沒有按鈕，改顯示排名
    const rolls = db.rolls.slice(0, 30);
    el.innerHTML = rolls.length ? rolls.map((r) => rollCardHtml(r, !!r.search)).join('')
      : '<div class="mh-muted">還沒有紀錄。頻道裡有人抽卡就會自動出現在這裡。</div>';
    loadThumbs(el);
  }
  function rollCardHtml(r, isSearch = false) {
    const mine = myNames();
    {
      const i = infoOf(r.name);
      const title = i?.zh || r.name;
      const orig = i?.zh ? r.name : (i?.native || '');
      const mudaeSeries = i?.series || r.series;
      const serShow = i?.seriesZh || mudaeSeries || '';
      const serLink = serShow
        ? `<a data-act="imaSeries" data-arg="${esc(mudaeSeries)}" class="mh-link" title="查看《${esc(mudaeSeries)}》的所有角色">${esc(serShow)}</a>` : '';
      const sub = [orig ? esc(orig) : '', serLink].filter(Boolean).join(' · ');
      // 抽到的卡下面有 kakera 水晶按鈕：加一顆「領取 kakera」
      // 只有「Belongs to 某人」的卡（已經有主人）下面才會出現 kakera 水晶
      const kb = !isSearch && r.owner && !r.kakTaken && Date.now() - (r.at || 0) < 10 * 60 * 1000 ? kakeraBtnOf(r.id) : null;
      const kak = r.kakTaken ? `<span class="mh-kakdone">${I('check')}已領取 kakera</span>` : kb ? `<button class="mh-mini mh-kak" data-act="takeKakera" data-arg="${esc(r.id)}" title="幫你按這張卡下面的 kakera 按鈕">${I('gem')}領取 kakera</button>` : '';
      const st = kak + (r.owner
        ? (mine.has(r.owner.toLowerCase()) ? `<div class="mh-ownby">${I('check')}${esc(r.owner)}</div>` : `<div class="mh-owner">${I('heart')}${esc(r.owner)}</div>`)
        : (!isSearch && Date.now() - (r.at || 0) < 3 * 60 * 1000
          ? `<button class="mh-mini mh-marry" data-act="marry" data-arg="${esc(r.id)}" title="點了會幫你按這張卡下面的 claim 按鈕">${I('ring')}結婚</button>`
          : '<div class="mh-muted" style="font-size:13px">沒人 claim</div>'));
      const v = r.value || 0;
      const tier = tierOf(v);
      const art = (goodImg(r.img) && r.img) || i?.imgFull || i?.img;
      return `<div class="mh-rcard ${kb ? 'mh-kakroll' : tier}" data-cname="${esc(r.name.toLowerCase())}">
        <div class="art">${art ? `<img data-src="${esc(art)}" data-full="${esc(art)}">` : '<div class="ph">?</div>'}
          <span class="val">${fmt(v)} ka</span><span class="ago">${isSearch ? '查詢 · ' : ''}${timeAgo(r.at)}</span></div>
        <div class="info">
          <div class="n"><a data-act="imChar" data-arg="${esc(i?.mudaeName || r.name)}" class="mh-link" title="查詢 ${esc(i?.mudaeName || r.name)}">${esc(title)}</a></div>
          <div class="mh-muted n" style="font-size:12px">${sub}</div>
          ${isSearch && (r.claimRank || r.likeRank) ? `<div class="mh-muted rk">${[r.claimRank ? `Claim #${fmt(r.claimRank)}` : '', r.likeRank ? `人氣 #${fmt(r.likeRank)}` : ''].filter(Boolean).join(' · ')}</div>` : ''}
          <div class="st">${isSearch && !r.owner ? '<div class="mh-free" style="font-size:13px">還沒被 claim</div>' : st}</div>
        </div></div>`;
    }
  }

  let bagShown = [];   // 背包目前顯示的角色（有搜尋時只算搜到的）
  // 我的 Wish／Like 清單：名字（小寫）→ 'wish' 或 'like'
  function wantedMap() {
    const m = new Map();
    const L = listsOf(currentAccount());
    for (const c of L.like?.chars || []) m.set(c.name.toLowerCase(), 'like');
    for (const c of L.wish?.chars || []) m.set(c.name.toLowerCase(), 'wish');
    return m;
  }
  const KEY_ZH = { bronze: '銅鑰匙', silver: '銀鑰匙', gold: '金鑰匙', chaos: '混沌鑰匙' };
  function renderBagList() {
    const el = document.getElementById('mh-baglist');
    if (!el) return;
    const isFriend = state.view === 'fbag';
    let chars = (isFriend ? (friendBag(state.friendKey)?.chars || []) : haremChars(db.accounts[state.viewAcc])).map((c, i) => ({ ...c, i }));
    const wanted = wantedMap();
    if (isFriend && state.fbagFilter === 'wanted') chars = chars.filter((c) => wanted.has(c.name.toLowerCase()));
    if (isFriend && state.fbagFilter === 'picked') chars = chars.filter((c) => (state.want?.names || []).includes(c.name));
    const q = state.bagSearch.trim().toLowerCase();
    if (q) {
      chars = chars.filter((c) => {
        const i = infoOf(c.name) || {};
        return [c.name, i.zh, i.native, i.series, i.seriesZh, i.seriesJp]
          .some((x) => x && x.toLowerCase().includes(q));
      });
    }
    const s = state.bagSort;
    if (s === 'value') chars.sort((a, b) => (b.value || 0) - (a.value || 0));
    else if (s === 'rank') chars.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
    else if (s === 'name') chars.sort((a, b) => a.name.localeCompare(b.name));
    else if (s === 'keys') chars.sort((a, b) => (b.keys || 0) - (a.keys || 0) || (b.value || 0) - (a.value || 0));
    if (state.bagRev) chars.reverse();
    bagShown = chars.map((c) => c.name);
    el.innerHTML = chars.length
      ? chars.map((c) => {
          const i = infoOf(c.name);
          const title = i?.zh || c.name;
          const orig = i?.zh ? c.name : (i?.native || '');
          const serShow = i?.seriesZh || i?.series || '';
          const serLink = serShow
            ? (i?.series ? `<a data-act="imaSeries" data-arg="${esc(i.series)}" class="mh-link" title="查看《${esc(i.series)}》的所有角色">${esc(serShow)}</a>` : esc(serShow))
            : '';
          const sub = [orig ? esc(orig) : '', serLink].filter(Boolean).join(' · ');
          const thumb = i?.img ? `<img data-src="${esc(i.img)}" data-full="${esc(i.imgFull || i.img)}">` : (i && !i.found ? '?' : '');
          const tradeOn = bagTrade.on && !isFriend;
          // 好友背包：點卡片＝「想要這張」
          const want = isFriend && !!state.want && state.want.key === state.friendKey && state.want.names.includes(c.name);
          const picked = (tradeOn && bagTrade.pick.includes(c.name)) || want;
          const v = c.value || 0;
          const frame = tierOf(v);
          const wk = isFriend ? wanted.get(c.name.toLowerCase()) : null;
          const act = tradeOn ? `data-act="bagPick" data-arg="${esc(c.name)}"` : isFriend ? `data-act="fbWant" data-arg="${esc(c.name)}"` : '';
          return `<div class="mh-item mh-char ${frame} ${tradeOn || isFriend ? 'mh-pickrow' : ''} ${picked ? 'mh-picked' : ''}" data-cname="${esc(c.name.toLowerCase())}" title="${esc(c.raw)}" ${act}>
            <div class="mh-thumb">${thumb}</div>
            <div style="min-width:0;flex:1">
              <div class="n"><a data-act="imChar" data-arg="${esc(i?.mudaeName || c.name)}" class="mh-link" title="查詢 ${esc(i?.mudaeName || c.name)}">${esc(title)}</a>${c.rank ? ` <span class="mh-muted">#${fmt(c.rank)}</span>` : ''}</div>
              <div class="mh-muted n">${sub || (i ? '查無資料' : '')}</div>
            </div>
            <div style="text-align:right;flex:none">
              <div class="mh-ka">${fmt(c.value)} ka</div>
              ${c.keys ? `<div class="mh-keytag ${c.keyTier || ''}" title="${esc(KEY_ZH[c.keyTier] || '鑰匙')} ${c.keys} 把">${I('key')}${c.keys}</div>` : ''}
              ${wk ? `<div class="mh-wanttag ${wk}">${I(wk === 'wish' ? 'star' : 'heart')}你的 ${wk === 'wish' ? 'Wish' : 'Like'}</div>` : ''}
              ${tradeOn ? `<div class="mh-check ${picked ? 'on' : ''}">${picked ? I('check') + (bagTrade.mode === 'divorce' ? '離婚' : '要給') : '選擇'}</div>` : ''}
              ${isFriend && want ? `<div class="mh-check on">${I('check')}想要</div>` : ''}
              ${!isFriend && !tradeOn && state.viewAcc === currentAccount() ? `<button class="mh-mini mh-pinbtn" data-act="pinChar" data-arg="${esc(c.name)}" data-tip="置頂" aria-label="置頂">${I('pushpin')}</button>` : ''}
            </div></div>`;
        }).join('')
      : `<div class="mh-muted">${(isFriend ? friendBag(state.friendKey) : db.accounts[state.viewAcc]?.harem) ? '沒有符合的角色。' : '還沒有資料，按上面的「讀取」。'}</div>`;
    loadThumbs(el);
  }

  // 打開背包／作品時自動補資料
  let autoTimer = null;
  const autoTried = new Set();   // 這次開網頁已經自動查過的（查不到的就不重複查）
  const rankTried = new Set();
  let rankBusy = false;
  async function fillRanks(names) {
    if (rankBusy) return;
    const todo = names.filter((n) => { const i = infoOf(n); return i && i.found !== false && !i.rank && !rankTried.has(n.toLowerCase()); }).slice(0, 30);
    if (!todo.length) return;
    rankBusy = true;
    try {
      for (const n of todo) {
        rankTried.add(n.toLowerCase());
        const m = await mudaeNet(n, n).catch(() => null);
        const i = charInfo[n.toLowerCase()];
        if (m?.rank && i) { i.rank = m.rank; saveInfo(); refreshSoon(); }
        await sleep(350);
      }
    } finally { rankBusy = false; }
  }
  function autoEnrich() {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => {
      if (enrich.running) return;
      let list = [];
      if (state.view === 'bag') {
        list = haremChars(db.accounts[state.viewAcc]);
      } else if (state.view === 'fbag') {
        list = friendBag(state.friendKey)?.chars || [];
      } else if (state.view === 'tradeReq' || state.view === 'tradeConfirm') {
        const n = findNotif(tradeState.id);
        list = n ? [...(n.offer || []), ...(n.give || []), ...(n.get || [])].map((x) => ({ name: x })) : [];
      } else if (state.view === 'rank' && BGM && rankState.gender !== 'series') {
        list = rankState.chars.map((c) => ({ name: c.name, rank: c.rank, pre: c }));
      } else if (isRollView()) {
        list = db.rolls.slice(0, 30).map((r) => ({ name: r.name }));
      } else if (state.view === 'wish') {
        list = (listsOf(currentAccount())[wishState.tab]?.chars || []).map((c) => ({ name: c.name, rank: c.rank }));
      } else if (state.view === 'series' && seriesState.chars.length && BGM) {
        list = seriesState.chars.map((c) => ({ name: c.name, rank: c.rank, pre: c }));
      }
      if (isFbList()) list = (friendWishOf(state.friendKey)?.chars || []).map((c) => ({ name: c.name }));
      // 祈願清單：舊的角色資料沒有排名（估 kakera 要用），背景補查一次
      if (state.view === 'wish' || (isFbList())) fillRanks(list.map((c) => c.name));
      list = list.filter((c) => infoOf(c.name)?.src !== 'v2' && !autoTried.has(c.name.toLowerCase()));
      if (!list.length) return;
      list.forEach((c) => autoTried.add(c.name.toLowerCase()));
      enrichAll(list);
    }, 300);
  }

  function renderDlList() {
    const el = document.getElementById('mh-dllist');
    if (!el) return;
    const st = msetOf();
    const q = (state.dlSearch || '').trim().toLowerCase();
    const seriesZh = (n) => localSeriesZh(n) || '';
    const shown = st.dl.filter((n) => !q || n.toLowerCase().includes(q) || seriesZh(n).toLowerCase().includes(q));
    el.innerHTML = shown.length ? shown.map((n) => {
      const img = st.dlImg?.[n.toLowerCase()];
      const zh = seriesZh(n);
      return `<div class="mh-item mh-char" data-cname="${esc(n.toLowerCase())}">
        <div class="mh-thumb">${img ? `<img data-src="${esc(img)}">` : `<span class="mh-noimg">${I('ban')}</span>`}</div>
        <div style="min-width:0;flex:1"><div class="n"><a data-act="imaSeries" data-arg="${esc(n)}" class="mh-link" title="查看《${esc(n)}》的所有角色">${esc(zh || n)}</a></div>${zh ? `<div class="mh-muted n" style="font-size:12px">${esc(n)}</div>` : ''}</div>
        <div style="text-align:right;flex:none">${btn('{{check}}恢復', 'dlRemove', n, 'gray mh-sm')}</div></div>`;
    }).join('') : `<div class="mh-muted">${q ? '沒有符合的作品。' : (st.dlAt ? '沒有停用的作品。' : '按「讀取」載入你目前停用的作品。')}</div>`;
    loadThumbs(el);
  }

  // ===== 管理員指令（改的是整個伺服器）=====
  const ADMIN_SETS = [
    ['setrare', '已被領走的角色出現率', '1–10。數字越大，抽到別人已領走角色的機率越低（預設 2）', 1, 10],
    ['settimer', '抽到後可以 claim 的秒數', '卡片出現後，多少秒內還能結婚或領 kakera', 5, 600],
    ['setrolls', '每小時抽卡次數', '一般伺服器最多 10，Server Premium 可以更多', 1, 18],
    ['setclaim', 'claim 間隔（分鐘）', '需要 Server Premium，最短 60 分鐘', 60, 600],
    ['haremlimit', '每人背包上限', '15–8100，到上限就不能再結婚', 15, 8100],
  ];
  function adminCardHtml() {
    const ss = db.serverSettings;
    return `
      <div class="mh-card">
        <div class="mh-row"><div><b>伺服器設定</b><span class="mh-muted" style="margin-left:8px">${ss ? `${timeAgo(ss.at)}讀取` : '還沒讀取'}</span></div>
          ${btn('{{refresh}}讀取', 'admRead', '', 'gray mh-sm')}</div>
        ${ss ? ovHtml(ss) : ''}
      </div>
      <div class="mh-card">
        <b>修改設定</b>
        <div class="mh-muted" style="font-size:12px;margin:2px 0 6px">改的是整個伺服器，每次送出前都會先問你。Mudae 會檢查你有沒有管理員權限。</div>
        ${ADMIN_SETS.map(([k, label, desc, min, max]) => `<div class="mh-setrow"><div><div>${label}</div><div class="mh-muted">${desc}</div></div>
          <div class="mh-row" style="gap:6px"><input type="text" inputmode="numeric" id="mh-adm-${k}" placeholder="${min}–${max}" style="width:84px">
          ${btn('套用', 'admSet', k, 'mh-sm')}</div></div>`).join('')}
      </div>`;
  }

  // ===== 任務的輸入欄：角色從背包選、作品從背包的作品選、Discord ID 從好友選 =====
  function tutoKind(ph) {
    if (/Discord ID/.test(ph)) return 'friend';
    if (/Wish/.test(ph)) return 'wish';
    if (/^作品/.test(ph) && !/角色/.test(ph)) return 'series';
    if (/角色/.test(ph)) return 'char';
    return '';
  }
  function tutoInput(key, ph) {
    const k = tutoKind(ph);
    if (k === 'friend') {
      const fl = friendList().filter((f) => /^\d{15,21}$/.test(f.id || '') && !isMe(f.name, f.id));
      if (fl.length) {
        return `<select data-tuto="${key}"><option value="">選擇好友…</option>${fl.map((f) => `<option value="${esc(f.id)}">${esc(cleanFriendName(f.name))}</option>`).join('')}</select>`;
      }
    }
    const list = { char: 'mh-dl-chars', wish: 'mh-dl-wish', series: 'mh-dl-series' }[k];
    const hint = { char: '（可以從背包選）', wish: '（從 Wish 清單選）', series: '（從背包的作品選）' }[k] || '';
    return `<input type="text" data-tuto="${key}" placeholder="${esc(ph.split('，')[0] + hint)}"${list ? ` list="${list}"` : ''} autocomplete="off">`;
  }
  // 下拉建議清單（一頁只放一份）：背包角色照價值排、作品照角色數排
  function tutoListsHtml() {
    if (tutoListsHtml.cache) return tutoListsHtml.cache;
    const chars = haremChars(db.accounts[currentAccount()]).slice().sort((a, b) => (b.value || 0) - (a.value || 0));
    const opt = (v, label) => `<option value="${esc(v)}"${label ? ` label="${esc(label)}"` : ''}></option>`;
    const charOpts = chars.slice(0, 1500).map((c) => opt(c.name, [infoOf(c.name)?.zh, c.value ? `${fmt(c.value)} ka` : ''].filter(Boolean).join(' · '))).join('');
    const wish = (listsOf(currentAccount()).wish?.chars || []).map((c) => opt(c.name, infoOf(c.name)?.zh || '')).join('');
    const cnt = new Map();
    for (const c of chars) { const sr = infoOf(c.name)?.series; if (sr) cnt.set(sr, (cnt.get(sr) || 0) + 1); }
    const seriesOpts = [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([sr, n]) => opt(sr, `${localSeriesZh(sr) || ''} ${n} 張`.trim())).join('');
    tutoListsHtml.cache = `<datalist id="mh-dl-chars">${charOpts}</datalist><datalist id="mh-dl-wish">${wish}</datalist><datalist id="mh-dl-series">${seriesOpts}</datalist>`;
    return tutoListsHtml.cache;
  }

  // ===== 加成：$bonus、免費 claim（$fcu）、金鑰匙 kakera（$bku）=====
  function bonusPageHtml(a, isCur) {
    const t = a?.tu;
    const b = t?.bku;
    const bonusList = a?.bonus?.text ? bonusListHtml(a.bonus.text) : '<div class="mh-muted" style="font-size:12px;margin-top:6px">讀取後會列出你所有的加成：Wish 出現率、額外抽卡次數、kakera 體力等等。</div>';
    return `
      <div class="mh-card">
        <div class="mh-row"><div><b>免費 claim</b><span class="mh-muted" style="margin-left:8px">${a?.fc ? `${timeAgo(a.fc.at)}讀取` : '還沒讀取'}</span></div>
          ${isCur ? btn('{{refresh}}讀取', 'fcuRead', '', 'gray mh-sm') : ''}</div>
        <div class="mh-row" style="justify-content:flex-start;gap:14px;margin-top:6px">
          <div class="mh-big" style="color:#eb459e">${a?.fc?.n != null ? `${a.fc.n} 次` : '—'}</div>
          <div class="mh-muted" style="font-size:12px">claim 冷卻中抽到想要的卡時，卡片上會出現「用免費 claim 結婚」。<br>用了之後要在下次 claim 重置前結婚，不然會浪費。</div>
        </div>
      </div>
      <div class="mh-card">
        <div class="mh-row"><b>金鑰匙 kakera</b>
          ${isCur ? btn('{{gem}}領取', 'bkuSend', '', 'mh-sm') : ''}</div>
        <div class="mh-muted" style="font-size:12px;margin-top:6px">抽到自己有金鑰匙的角色時，可以拿到那張卡的 kakera 值，每 3 小時有上限。數字來自 $tu 的計時。</div>
        ${bkuInfoHtml(a, b, t)}
      </div>
      <div class="mh-card">
        <div class="mh-row"><div><b>我的加成</b><span class="mh-muted" style="margin-left:8px">${a?.bonus ? `${timeAgo(a.bonus.at)}讀取` : '還沒讀取'}</span></div>
          ${isCur ? btn('{{refresh}}讀取', 'bonusRead', '', 'gray mh-sm') : ''}</div>
        ${bonusList}
      </div>`;
  }
  const BONUS_ROWS = [
    [/rolls per hour/i, '抽卡', '每小時抽卡次數'], [/^wishlist slots/i, 'Wish', 'Wish 格數'], [/spawn bonus for wishes/i, 'Wish', 'Wish 出現率'],
    [/additional % spawn bonus for \$?starwish/i, 'Wish', '星號 Wish 額外出現率'], [/starwish slots/i, 'Wish', '星號 Wish 格數'],
    [/wishprotect/i, 'Wish', 'Wish 保護出現機率'], [/chance to get an additional key/i, 'Wish', 'Wish 多拿一把鑰匙的機率'],
    [/cooldown for \$?rt/i, '抽卡', '結婚重置冷卻'], [/disablelist slots/i, '抽卡', '停用清單格數'],
    [/disable animanga limits/i, '抽卡', '動漫停用上限'], [/disable game limits/i, '抽卡', '遊戲停用上限'],
    [/bonus for kakera earned/i, 'Kakera', 'kakera 收入加成'], [/gold keys bonus/i, 'Kakera', '金鑰匙 kakera 上限（每 3 小時）'],
    [/kakera max power/i, 'Kakera', '體力上限'], [/power cost per kakera/i, 'Kakera', '每次領 kakera 消耗體力'],
    [/additional bonus for kakera buttons on starwish/i, 'Kakera', '星號 Wish 的 kakera 額外加成'], [/additional bonus for kakera buttons/i, 'Kakera', 'kakera 額外加成'],
    [/random kakera per light/i, 'Kakera', '淺色 kakera 隨機加給'], [/complete \+ reset \$?bku/i, 'Kakera', '星號 Wish 補滿金鑰匙 kakera 的機率'],
    [/^additional spheres/i, '收成', '額外的球'], [/\$?oh daily bonus/i, '收成', '每日收成加成'], [/megaspheres/i, '收成', '超級球'],
  ];
  function bonusListHtml(text) {
    const groups = {};
    for (const raw of String(text).split('\n')) {
      const l = raw.replace(/:[\w~]+:/g, '').replace(/[*_`]/g, '').replace(/^[^A-Za-z$]*·?\s*/, '').trim();
      const m = /^(.+?):\s*(.+)$/.exec(l);
      if (!m) continue;
      const def = BONUS_ROWS.find(([re]) => re.test(m[1].trim()));
      if (!def) continue;
      // 數值：去掉「(6 $k + 0 $kl …)」這種來源說明
      const v = m[2].replace(/\s*\((?:[^()]|\([^()]*\))*\)/g, '').replace(/\$\w+/g, '').replace(/\bspheres\b/i, '顆').replace(/\brewards\b/i, '個獎勵').replace(/chance to be free/i, '機率免費').replace(/to get 1\s*/i, '機率多拿一次').replace(/\band\b/i, '、').replace(/\s+/g, ' ').trim();
      (groups[def[1]] = groups[def[1]] || []).push([def[2], v, raw.trim()]);
    }
    const order = ['抽卡', 'Wish', 'Kakera', '收成'];
    if (!order.some((g) => groups[g])) return ovHtml({ text });
    return order.filter((g) => groups[g]).map((g) => `<div class="mh-ovg">${g}</div>${groups[g].map(([k, v, raw]) =>
      `<div class="mh-ovrow" title="${esc(raw.replace(/:[\w~]+:|[*_`]/g, ''))}"><span>${esc(k)}</span><span class="mh-ovv">${esc(v)}</span></div>`).join('')}`).join('');
  }
  function bkuInfoHtml(a, b, t) {
    const k = a?.bkuInfo;
    if (k) {
      const live = k.resetAt && k.resetAt > Date.now();
      return `<div class="mh-row" style="justify-content:flex-start;gap:18px;margin-top:8px">
        <div><div class="mh-muted" style="font-size:12px">這輪還能拿</div><div class="mh-big mh-ka">${k.left != null ? fmt(k.left) : '—'}</div></div>
        <div><div class="mh-muted" style="font-size:12px">重置倒數</div><div class="mh-big">${live ? `<span class="mh-cd" data-t="${k.resetAt}" data-done="已重置">${fmtLeft(k.resetAt - Date.now())}</span>` : '<span class="mh-ok">已重置</span>'}</div></div>
        ${k.prob != null ? `<div><div class="mh-muted" style="font-size:12px">下次星號 Wish 補滿機率</div><div class="mh-big">${k.prob}%</div></div>` : ''}
      </div><div class="mh-muted" style="font-size:12px;margin-top:4px">${timeAgo(k.at)}讀取</div>`;
    }
    return b ? `<div style="margin-top:6px">${bkuShort(t) || esc(b.line)}</div>` : '<div class="mh-muted" style="margin-top:6px">按「領取」看這輪還能拿多少、多久後重置。</div>';
  }
  function readFcu(text) {
    const t = String(text).replace(/[*_`]/g, '');
    const m = /(?:^|\n)\s*(\d+)\s*\$?free ?claims?/i.exec(t) || /(\d+)\s*\$?free ?claims?/i.exec(t) || /free ?claims? left[^\d\n]{0,10}(\d+)/i.exec(t);
    if (m) return +m[1];
    if (/no \$?free ?claim|don'?t have any \$?free|0 \$?free/i.test(t)) return 0;
    return null;
  }

  // ===== 伺服器還剩多少角色（$left）=====
  // $left：「Waifus left: 43,919/50,910 animanga + 34,910/39,042 games」→ 表格
  function parseLeft(text) {
    const rows = [];
    let claimed = null;
    for (const raw of String(text).split('\n')) {
      const l = raw.replace(/:[\w~]+:|[*_`]/g, '').trim();
      const pairs = [...l.matchAll(/([\d,]+)\s*\/\s*([\d,]+)\s*(animanga|games?)?/gi)];
      if (!pairs.length) continue;
      const lab = /waifu/i.test(l) ? '女角' : /husbando/i.test(l) ? '男角' : /including|both/i.test(l) ? '兩種都有的' : /claimed/i.test(l) ? '已被領走' : /total/i.test(l) ? '總共' : '';
      if (!lab) continue;
      if (lab === '已被領走') { claimed = [toNum(pairs[0][1]), toNum(pairs[0][2])]; continue; }
      const an = pairs.find((p) => /anim/i.test(p[3] || '')) || pairs[0];
      const ga = pairs.find((p) => /game/i.test(p[3] || '')) || (pairs.length > 1 ? pairs[1] : null);
      rows.push({ lab, an: [toNum(an[1]), toNum(an[2])], ga: ga ? [toNum(ga[1]), toNum(ga[2])] : null });
    }
    return { rows, claimed };
  }
  function leftCardHtml() {
    const L = db.serverLeft;
    const head = `<div class="mh-row"><div><b>伺服器還剩多少角色</b><span class="mh-muted" style="margin-left:8px;font-size:12px">${L ? `${timeAgo(L.at)}讀取` : '還沒讀取'}</span></div>
        ${btn('{{refresh}}讀取', 'leftRead', '', 'gray mh-sm')}</div>`;
    if (!L?.text) return `<div class="mh-card" style="margin-bottom:10px">${head}<div class="mh-muted" style="font-size:12px;margin-top:6px">讀取後會顯示每種抽卡還剩多少角色沒人領。</div></div>`;
    const { rows, claimed } = parseLeft(L.text);
    if (!rows.length) return `<div class="mh-card" style="margin-bottom:10px">${head}${ovHtml({ text: L.text })}</div>`;
    const cell = (p) => p ? `<b>${fmt(p[0])}</b><span class="mh-muted"> / ${fmt(p[1])}</span>` : '—';
    return `<div class="mh-card" style="margin-bottom:10px">${head}
      <table class="mh-lefttb"><thead><tr><th></th><th>動漫</th><th>遊戲</th></tr></thead><tbody>
      ${rows.map((r) => `<tr class="${r.lab === '總共' ? 'tot' : ''}"><td>${r.lab}${r.lab === '兩種都有的' ? '<span class="mh-muted">（已算在上面）</span>' : ''}</td><td>${cell(r.an)}</td><td>${cell(r.ga)}</td></tr>`).join('')}
      </tbody></table>
      <div class="mh-muted" style="font-size:12px;margin-top:6px">數字是「還沒人領 / 總數」${claimed ? `。整個伺服器已經領走 <b style="color:#dbdee1">${fmt(claimed[0])}</b> / ${fmt(claimed[1])} 個角色` : ''}。</div>
    </div>`;
  }


  // 停用作品的代表圖：用 mudae.net 作品搜尋的圖，查一次存起來
  const dlImgTried = new Set();
  let dlImgRunning = false;
  async function fillDlImages() {
    if (dlImgRunning) return;
    const st = msetOf();
    const todo = st.dl.filter((n) => !st.dlImg?.[n.toLowerCase()] && !dlImgTried.has(n.toLowerCase()));
    if (!todo.length) return;
    dlImgRunning = true;
    try {
      for (const n of todo) {
        dlImgTried.add(n.toLowerCase());
        try {
          const j = await gmJson({ method: 'GET', url: `${MUDAE}/api/search?type=series&name=${encodeURIComponent(n)}&mainSearch=true`, timeout: 8000 });
          const res = j?.results || [];
          const hit = res.find((x) => (x.name || '').toLowerCase() === n.toLowerCase()) || res[0];
          if (hit?.image && !hit.image.includes('none.png')) {
            st.dlImg = st.dlImg || {};
            st.dlImg[n.toLowerCase()] = thumbUrl(hit.image);
            save();
            if (state.view === 'disable') renderDlList();
          }
        } catch { /* 查不到就留預設圖 */ }
      }
    } finally { dlImgRunning = false; }
  }

  function render() {
    if (!panel) return;
    if (state.view === 'bag' || state.view === 'up') state.viewAcc = currentAccount();
    panel.querySelector('.mh-title').innerHTML = state.view === 'fbag' || state.view === 'fwish'
      ? `${esc(state.friendName || '')} 的${state.view === 'fwish' ? '祈願' : '背包'}`
      : (TITLES[state.view] || '');
    panel.querySelector('.mh-back').style.visibility = state.view === 'home' ? 'hidden' : 'visible';
    panel.querySelector('.mh-homebtn').style.display = 'none';
    panel.querySelector('.mh-acc').textContent = currentAccount();
    const body = panel.querySelector('.mh-body');
    if (!body.dataset.navsc) {
      body.dataset.navsc = '1';
      let lastY = body.scrollTop, lockUntil = 0;
      const setHide = (on) => {
        if (panel.classList.contains('mh-navhide') === on) return;
        panel.classList.toggle('mh-navhide', on);
        lockUntil = Date.now() + 400;   // 導覽列收起／展開時畫面會位移，這段時間的捲動不算
      };
      body.addEventListener('scroll', () => {
        const y = body.scrollTop;
        if (Date.now() < lockUntil) { lastY = y; return; }
        if (y < 40) setHide(false);
        else if (y > lastY + 12) setHide(true);
        else if (y < lastY - 12) setHide(false);
        if (Math.abs(y - lastY) > 12) lastY = y;
      }, { passive: true });
    }
    if (body.dataset.lastView !== state.view) { body.dataset.lastView = state.view; panel.classList.remove('mh-navhide'); }
    const st = body.scrollTop;
    const focused = document.activeElement?.dataset?.bind;
    // 沒有綁在 state 上的輸入框（停用作品、任務、好友名單…）：重畫前記下打到一半的字
    const keyOf = (el) => (el.dataset.q ? `q:${el.dataset.q}` : el.dataset.tuto ? `t:${el.dataset.tuto}` : el.id ? `id:${el.id}` : '');
    const typed = new Map();
    let typedFocus = '';
    body.querySelectorAll('input[data-q], input[data-tuto], textarea[id]').forEach((el) => {
      const k = keyOf(el);
      if (k && el.value) typed.set(k, el.value);
      if (k && el === document.activeElement) typedFocus = k;
    });
    const noBar = ['settings', 'debug', 'daily'].includes(state.view);
    // 最上面：狀態列＋（寬的時候）右邊的導覽，捲動時一起固定在頂端
    body.innerHTML = `<div class="mh-wrap">${noBar ? navHtml() : `<div class="mh-top">${statusBar()}${navFloatHtml()}${navBarHtml()}</div>`}${views[state.view]()}</div>`;
    if (typed.size || typedFocus) body.querySelectorAll('input[data-q], input[data-tuto], textarea[id]').forEach((el) => {
      const k = keyOf(el);
      if (typed.has(k) && !el.value) el.value = typed.get(k);
      if (k === typedFocus) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch { /* 不支援游標位置 */ } }
    });
    updateWide();   // 包一層：所有內容一起置中、同寬
    body.scrollTop = st;
    if (state.view === 'bag' || state.view === 'fbag') renderBagList();
    if (isFbList()) renderFriendWish();
    if (state.view === 'series') renderSeriesList();
    if (state.view === 'wish') renderWishList();
    if (isRollView()) renderRollList();
    if (state.view === 'rank') renderRankList();
    if (state.view === 'disable') { renderDlList(); fillDlImages(); }
    if (state.view === 'tradeReq') renderTradePick();
    if (state.pendingScroll == null && st) body.scrollTop = st;   // 清單長出來後再放回原本的位置
    if (state.pendingScroll != null) {
      const ps = state.pendingScroll;
      state.pendingScroll = null;
      if (typeof ps === 'object') {
        // 用導覽換頁：照比例回到這頁上次的位置；清單晚一點才長出來，再補幾次，使用者自己捲了就不動
        const saved = state.viewScroll?.[scrollKey(ps.key)];
        const target = () => (saved ? Math.round(saved.ratio * Math.max(0, body.scrollHeight - body.clientHeight)) || saved.top : 0);
        body.scrollTop = target();
        let last = body.scrollTop;
        if (saved && saved.top) [80, 300, 800, 1500].forEach((ms) => setTimeout(() => {
          if (state.view !== ps.key && scrollKey() !== ps.key) return;
          if (Math.abs(body.scrollTop - last) > 4) return;   // 使用者已經自己捲了
          body.scrollTop = target(); last = body.scrollTop;
        }, ms));
      } else {
        const want = ps;
        body.scrollTop = want;
        // 清單有時晚一點才長出來：再補幾次
        [80, 300, 800].forEach((ms) => setTimeout(() => { if (want && body.scrollTop < want - 5) body.scrollTop = want; }, ms));
      }
    }
    loadThumbs(body);
    autoEnrich();
    updateBell();
    if (focused === 'bagSearch' || focused === 'seriesSearch' || focused === 'wishSearch' || focused === 'rankSearch' || focused === 'tradeSearch' || focused === 'tradeToText' || focused === 'bagTradeKa' || focused === 'dlSearch') {
      const inp = body.querySelector(`[data-bind="${focused}"]`);
      if (inp) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch { /* 數字欄位不支援游標位置 */ } }
    }
    panel.classList.toggle('mh-rolling', rolling);
  }

  function download(name, text, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------- 動作 ----------
  // 開始交易／贈送前，先把背包重新讀一次（1 分鐘內讀過就不用）
  function refreshBagForTrade(force = false) {
    const a = db.accounts[currentAccount()];
    if (!force && a?.harem?.at && Date.now() - a.harem.at < 60 * 1000) return;
    if (dmFlow.active) return;
    toast('交易前先更新背包…');
    onAction('dmStart', 'harem|$mmkrs');
  }
  async function onAction(act, arg) {
    switch (act) {
      case 'fbTab': state.fbTab = arg; render(); break;
      case 'fwFilter': state.fwFilter = arg; renderFriendWish(); render(); break;
      case 'friendEdit': state.friendEdit = !state.friendEdit; render(); break;
      case 'wishSort':
        if ((wishState.sort || 'orig') === arg) wishState.rev = !wishState.rev; else { wishState.sort = arg; wishState.rev = false; }
        render(); break;
      case 'go':
        if (arg === 'home') { rememberScroll(); state.view = 'home'; state.hist = []; state.histScroll = []; state.pendingScroll = { key: 'home' }; render(); break; }
        navTo(arg);
        state.viewAcc = currentAccount();
        render();
        if (arg === 'rank' && !rankState.chars.length) openRank(rankState.gender);
        break;
      case 'rankGender': rankState.search = ''; openRank(arg); break;
      case 'hkSet': hkCapture = true; render(); break;
      case 'hkReset': settings.hotkey = 'Alt+KeyM'; saveSettings(); render(); break;
      case 'admToggle': settings.adminCmds = !settings.adminCmds; saveSettings(); render(); break;
      case 'admRead':
        if (!(await ensureLobby())) break;
        if (!(await sendCmd('$settings'))) break;
        toast('讀取中…');
        watchReply('$settings', (text) => { db.serverSettings = { text, at: Date.now() }; save(); toast('伺服器設定更新了'); if (state.view === 'settings') render(); });
        break;
      case 'admSet': {
        const def = ADMIN_SETS.find((x) => x[0] === arg);
        if (!def) break;
        const raw = (document.getElementById(`mh-adm-${arg}`)?.value || '').trim();
        const v = Number(raw);
        if (!raw || !Number.isInteger(v) || v < def[3] || v > def[4]) { toast(`請輸入 ${def[3]}–${def[4]} 的整數`); break; }
        const cmd = `$${arg} ${v}`;
        if (!(await askBox(`要把整個伺服器的「${def[1]}」改成 ${v} 嗎？\n會送出 ${cmd}`, '送出'))) break;
        if (!(await ensureLobby())) break;
        const channel = location.pathname;
        if (!(await sendCmd(cmd))) break;
        watchReply(`$${arg}`, async (text) => {
          if (/\(?y\/n|yes\/no|confirm|really want/i.test(text)) {
            const ok = await askBox(`Mudae 問：\n${text.replace(/[*_`]/g, '').slice(0, 300)}`, '確定');
            if (await sendInChannel(channel, ok ? 'y' : 'n')) toast(ok ? '已確認' : '已取消');
            return;
          }
          toast(`Mudae：${text.replace(/[*_`]/g, '').replace(/\s+/g, ' ').slice(0, 100)}`);
        });
        break;
      }
      case 'fcuRead':
        if (!(await ensureLobby())) break;
        if (!(await sendCmd('$fcu'))) break;
        toast('讀取中…');
        watchReply('$fcu', (text) => {
          const a = acct(currentAccount());
          const n = readFcu(text);
          a.fc = { n, text, at: Date.now() };
          save(); toast(n != null ? `免費 claim：${n} 次` : '讀到了，但看不出次數，截圖給 Claude 調整'); render();
        });
        break;
      case 'bonusRead':
        if (!(await ensureLobby())) break;
        if (!(await sendCmd('$bonus'))) break;
        toast('讀取中…');
        setTimeout(() => { if (state.view === 'up') render(); }, 4000);
        break;
      case 'bkuSend':
        if (!(await ensureLobby())) break;
        if (!(await sendCmd('$bku'))) break;
        watchReply('$bku', (text) => {
          const b = readBku(text, Date.now());
          if (b) { acct(currentAccount()).bkuInfo = b; save(); render(); toast(b.left != null ? `鑰匙 kakera 還能拿 ${fmt(b.left)}` : '已更新鑰匙 kakera'); }
          else toast(`Mudae：${text.replace(/[*_`]/g, '').replace(/\s+/g, ' ').slice(0, 100)}`);
        });
        break;
      case 'leftRead':
        if (!(await ensureLobby())) break;
        if (!(await sendCmd('$left'))) break;
        toast('讀取中…');
        watchReply('$left', (text) => { db.serverLeft = { text, at: Date.now() }; save(); toast('伺服器角色統計更新了'); if (state.view === 'rank') render(); });
        break;
      case 'rankFilter': rankState.filter = arg; render(); break;
      case 'home': rememberScroll(); state.view = 'home'; state.hist = []; state.histScroll = []; state.pendingScroll = { key: 'home' }; render(); break;
      case 'back':
        rememberScroll();
        state.view = state.hist.pop() || 'home';
        (state.histScroll || []).pop();
        state.pendingScroll = { key: scrollKey() };   // 回到這頁之前看到的位置
        render();
        break;
      case 'send': if (await ensureLobby()) sendCmd(arg); break;
      case 'multi': if (await ensureLobby()) { multiRoll(arg); render(); } break;
      case 'stop': stopFlag = true; break;
      case 'ask': {
        const [cmd, q] = arg.split('|');
        const name = (prompt(q) || '').trim();
        if (name) sendCmd(`${cmd} ${name}`);
        break;
      }
      case 'clearRolls': db.rolls = []; save(); render(); break;

      case 'bagRefresh': {
        if (state.viewAcc !== currentAccount()) { toast('請先切到這個帳號'); break; }
        const acc = currentAccount();
        acct(acc).harem = { pages: {}, total: 0, at: Date.now() };
        capture.harem = { until: Date.now() + 3 * 60 * 1000, account: acc, msgId: null, startedAt: Date.now() };
        save();
        render();
        if (!(await sendCmd('$mmkr'))) capture.harem.until = 0;
        break;
      }
      case 'qIm': case 'qSer': {
        const inp = panel.querySelector(`[data-q="${act === 'qIm' ? 'im' : 'ser'}"]`);
        const v = (inp?.value || '').trim();
        if (!v) { toast('先輸入名稱'); break; }
        if (act === 'qIm') runQuery(`$im ${v}`); else openSeries(v);
        break;
      }
      case 'qRaw':
        if (arg.startsWith('作品：')) openSeries(arg.slice(3));
        else runQuery(arg);
        break;
      case 'noop': break;
      case 'seriesAll': loadSeriesAll(); break;
      case 'seriesRetry': openSeries(seriesState.q); break;
      case 'chipCmd': {
        if (!(await ensureLobby())) break;
        const [cmd, field] = arg.split('|');
        if (await sendCmd(cmd)) {
          const t = db.accounts[currentAccount()]?.tu;
          if (field === 'rt') { markRtUsed(currentAccount()); toast('已重置，可以再結婚一次'); break; }
          if (field === 'fc') {
            const a = acct(currentAccount());
            if (a.fc?.n > 0) a.fc.n--;
            if (t) t.claimNow = true;
            save(); refreshTimers();
            toast('已用免費 claim，下次 claim 重置前記得結婚');
            break;
          }
          if (t && (field === 'daily' || field === 'dk')) {
            // 每日獎勵、每日 kakera 都是 20 小時一次：直接開始下一輪倒數（下次讀取狀態會再校正）
            t[`${field}Now`] = false;
            t[`${field}At`] = Date.now() + 20 * 3600000;
            t[`${field}Sent`] = false;
            toast(field === 'daily' ? '已領取每日獎勵' : '已領取每日 kakera');
          } else if (t && field === 'rolls') {
            if (t.rollsMax) t.rolls = t.rollsMax;
            if (t.rollStock) t.rollStock--;
            toast(`抽卡次數重置了，可以再抽 ${t.rolls} 次（重置券剩 ${t.rollStock ?? '?'} 張）`);
          } else toast('已送出');
          save();
          render();
        }
        break;
      }
      case 'wishTab': wishState.tab = arg; render(); break;
      case 'wishFilter': wishState.filter = arg; render(); break;
      case 'listScan': scanListDm(wishState.tab); render(); break;
      case 'listDm':
        if (!(await ensureLobby())) break;
        if (await sendCmd(LIST_CMD[wishState.tab])) toast('已請 Mudae 私訊你，按上面的「Mudae 私訊」過去，再按「從私訊讀取」');
        break;
      case 'listRemove': {
        if (!(await ensureLobby())) break;
        const tab = wishState.tab;
        const cmd = `${LIST_RM[tab]} ${arg}`;
        if (await sendCmd(cmd)) {
          const L = listsOf(currentAccount())[tab];
          if (L) L.chars = L.chars.filter((c) => c.name !== arg);
          save();
          toast(`已送出：${cmd}`);
          watchReply(cmd, (text) => toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`));
          render();
        }
        break;
      }
      case 'listPurge': {
        if (!(await ensureLobby())) break;
        const tab = wishState.tab;
        const L = listsOf(currentAccount())[tab];
        const mine = myNames();
        const owned = ownedMap();
        const taken = (L?.chars || []).filter((c) => c.claimed && !(owned.has(c.name.toLowerCase()) || (c.owner && mine.has(c.owner.toLowerCase()))));
        if (!taken.length) { toast('沒有被抽走的角色'); break; }
        if (tab === 'wish') {
          // Mudae 內建：$wishpurge 會刪掉重複的和已被 claim 的願望
          if (!(await askBox(`要刪除 Wish 清單裡已被 claim 的角色（目前讀到 ${taken.length} 個）？\n注意：你自己 claim 的願望也會一起刪掉。`, '刪除', true))) break;
          if (await sendCmd('$wishpurge')) {
            L.chars = L.chars.filter((c) => !c.claimed);
            save();
            watchReply('$wishpurge', (text) => toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`));
            render();
          }
        } else {
          // Like 清單沒有一鍵指令，逐一 $likeremove
          if (!(await askBox(`要從 Like 清單刪除 ${taken.length} 個已被別人抽走的角色嗎？\n會一個一個刪（每個間隔約 1.5 秒）。`, '刪除', true))) break;
          let n = 0;
          for (const c of taken) {
            if (!(await sendCmd(`$likeremove ${c.name}`))) break;
            L.chars = L.chars.filter((x) => x.name !== c.name);
            n++;
            toast(`刪除中 ${n}/${taken.length}：${c.name}`);
            await sleep(1500);
          }
          save();
          toast(`已從 Like 清單刪除 ${n} 個`);
          render();
        }
        break;
      }
      case 'dmStart': {
        if (!(await ensureLobby())) break;
        const i = arg.indexOf('|');
        const kind = arg.slice(0, i), cmd = arg.slice(i + 1);
        if (dmFlow.active) { toast('上一個私訊讀取還在進行中'); break; }
        const channel = location.pathname;
        if (await sendCmd(cmd)) {
          Object.assign(dmFlow, { active: true, kind, since: Date.now(), acc: currentAccount(), channel,
            series: seriesState.info?.name || '', gender: rankState.gender, done: false, count: 0, lastN: 0, changedAt: 0,
            friendKey: state.friendKey || '', friendName: state.friendName || '' });
          render();
          const dmPath = db.accounts[currentAccount()]?.dmPath;
          if (dmPath) {
            toast('已送出，等一下會自動跳到私訊讀取');
            setTimeout(() => { if (dmFlow.active && !dmFlow.done) { goPath(dmPath); setTimeout(() => { render(); dmAutoScanSoon(); }, 600); } }, 1500);
          } else {
            toast('第一次使用：請手動點開跟 Mudae 的私訊，打開後會自動讀取並回到頻道，之後就全自動了');
          }
          // 太久沒讀到就放棄並回到頻道
          clearTimeout(dmTimeout);
          dmTimeout = setTimeout(() => {
            if (!dmFlow.active || dmFlow.done) return;
            if (dmFlow.lastN) { dmFlow.done = true; finishDmFlow(`Mudae 傳太久了，先存下讀到的 ${dmFlow.lastN} 個；不完整的話再讀一次`); }
            else finishDmFlow('等了 60 秒沒讀到私訊，已回到頻道，可以再試一次');
          }, 60000);
        }
        break;
      }
      case 'dmGo': {
        const a = db.accounts[currentAccount()];
        if (a?.dmPath) { goPath(a.dmPath); setTimeout(() => { render(); dmAutoScanSoon(); }, 600); }
        else toast('第一次要請你自己點開跟 Mudae 的私訊，打開後會自動讀取，之後就能一鍵前往');
        break;
      }
      case 'dmBack':
        goChannel();
        dmFlow.active = false;
        setTimeout(render, 600);
        break;
      case 'takeKakera': {
        const b = kakeraBtnOf(arg);
        if (!b) { toast('這張卡的 kakera 已經被領走，或訊息不在畫面上了'); renderRollList(); break; }
        b.click();
        const r = db.rolls.find((x) => x.id === arg);
        if (r) { r.kakTaken = true; save(); }   // 只能按一次
        toast('已領取 kakera');
        renderRollList();
        break;
      }
      case 'marry': clickClaim(arg); break;
      case 'fcMarry': {
        const a = acct(currentAccount());
        const left = a.fc?.n != null ? `（剩 ${a.fc.n} 次）` : '';
        if (!(await askBox(`claim 還在冷卻。\n要用一次免費 claim${left}來結婚嗎？\n\n用了之後如果沒在下次 claim 重置前結婚，這次會浪費掉。`, '用免費 claim'))) break;
        if (!(await ensureLobby())) break;
        const channel = location.pathname;
        if (!(await sendCmd('$fc'))) break;
        toast('已送出 $fc，等 Mudae 回覆…');
        watchReply('$fc', async (text) => {
          const after = () => { if (a.fc?.n > 0) a.fc.n--; if (a.tu) a.tu.claimNow = true; save(); setTimeout(() => clickClaim(arg), 600); };
          if (/\(?y\/n|yes\/no|confirm|really want/i.test(text)) {
            const ok = await askBox(`Mudae 問：\n${text.replace(/[*_`]/g, '').slice(0, 300)}`, '確定');
            if (await sendInChannel(channel, ok ? 'y' : 'n') && ok) setTimeout(after, 900);
            return;
          }
          if (/no free ?claim|don'?t have|0 free|cannot|can'?t/i.test(text)) { a.fc = { ...(a.fc || {}), n: 0, at: Date.now() }; save(); toast('沒有免費 claim 可以用了'); render(); return; }
          after();
        });
        break;
      }
      case 'bagTradeToggle':
        bagTrade.on = !bagTrade.on;
        if (!bagTrade.on) Object.assign(bagTrade, { pick: [], ka: '' });
        render();
        break;
      case 'bagPick': {
        if (bagTrade.mode === 'ka') { toast('送 kakera 不用選角色，直接輸入數量'); break; }
        const i = bagTrade.pick.indexOf(arg);
        if (i >= 0) bagTrade.pick.splice(i, 1);
        else if (tradeMsgLen([...bagTrade.pick, arg]) > MSG_LIMIT) { toast('已經到一則訊息能放的上限了，先送出這批再選下一批'); break; }
        else bagTrade.pick.push(arg);
        renderBagList();
        refreshTradeBar();
        break;
      }
      case 'rollBase':
      case 'rollSrc': {
        const r = rollCmd();
        const base = act === 'rollBase' ? arg : r.base;
        let an = r.anime, ga = r.gameOn;
        if (act === 'rollSrc') {
          if (arg === 'a') an = !an; else ga = !ga;
          if (!an && !ga) { toast('動漫和遊戲至少要選一個'); break; }
        }
        settings.rollType = `$${base}${an && ga ? '' : ga ? 'g' : 'a'}`;
        saveSettings();
        // 只換按鈕，不重畫整頁（畫面不會跳回最上面）
        document.querySelectorAll('#mh-panel .mh-rolltype button').forEach((b) => b.classList.toggle('on', b.dataset.arg === base));
        document.querySelectorAll('#mh-panel .mh-srcsw button').forEach((b) => b.classList.toggle('on', b.dataset.arg === 'a' ? an : ga));
        document.querySelectorAll('#mh-panel .mh-rollbox [data-act="send"], #mh-panel .mh-rollbox [data-act="multi"]').forEach((b) => (b.dataset.arg = settings.rollType));
        break;
      }
      case 'tpickToggle':
        bagTrade.pickOpen = !bagTrade.pickOpen;
        bagTrade.pickQuery = '';
        refreshTradeBar();
        if (bagTrade.pickOpen) document.querySelector('#mh-tradebar [data-bind="tpickSearch"]')?.focus();
        break;
      case 'pickTyped': {
        const name = (bagTrade.pickQuery || '').trim().replace(/^@/, '');
        if (!name) break;
        const f = personByName(name);
        Object.assign(bagTrade, f?.id ? { toId: f.id, toName: f.name, toText: '' } : { toId: '', toName: '', toText: name });
        bagTrade.pickOpen = false;
        refreshTradeBar();
        break;
      }
      case 'pickTarget': {
        bagTrade.pickQuery = '';
        const [id, ...rest] = arg.split('|');
        bagTrade.toId = id || '';
        bagTrade.toName = rest.join('|');
        bagTrade.toText = '';
        bagTrade.pickOpen = false;
        refreshTradeBar();
        break;
      }
      case 'fbFilter':
        state.fbagFilter = arg;
        render();
        break;
      case 'fbWant': {
        if (state.want?.key !== state.friendKey) state.want = { key: state.friendKey, name: state.friendName, names: [] };
        const i = state.want.names.indexOf(arg);
        if (i >= 0) state.want.names.splice(i, 1); else state.want.names.push(arg);
        renderBagList();
        const wb = document.getElementById('mh-wantbar');
        if (wb) { wb.innerHTML = wantBarHtml(); loadThumbs(wb); }
        break;
      }
      case 'fbWantClear':
        state.want = null;
        render();
        break;
      case 'fbWantTrade': {
        const w = state.want && state.want.key === state.friendKey ? state.want.names : [];
        if (!w.length) { toast('先點他背包裡你想要的卡'); break; }
        const id = /^\d{15,21}$/.test(state.friendKey) ? state.friendKey : '';
        Object.assign(bagTrade, { on: true, mode: 'trade', pick: [], ka: '', toId: id, toName: state.friendName, toText: '', want: [...w], tellWant: true });
        navTo('bag');
        state.viewAcc = currentAccount();
        render();
        toast('選你要拿去換的卡，然後按「發起交易」');
        break;
      }
      case 'tellWant':
        bagTrade.tellWant = bagTrade.tellWant === false;
        refreshTradeBar();
        break;
      case 'importScan': {
        state.importList = scanMembers();
        state.importPick = new Set(state.importList.filter((p) => p.id).map((p) => p.id));
        render();
        break;
      }
      case 'importToggle':
        if (state.importPick.has(arg)) state.importPick.delete(arg); else state.importPick.add(arg);
        render();
        break;
      case 'importAll':
        state.importPick = new Set((state.importList || []).filter((p) => p.id).map((p) => p.id));
        render();
        break;
      case 'importNone':
        state.importPick = new Set();
        render();
        break;
      case 'importClose':
        state.importList = null;
        render();
        break;
      case 'importAdd': {
        const add = (state.importList || []).filter((p) => p.id && state.importPick.has(p.id));
        if (!add.length) { toast('先勾選要加入的人'); break; }
        settings.friends = [...friendList(), ...add.map((p) => ({ name: p.name, id: p.id }))];
        saveSettings();
        state.importList = null;
        toast(`已加入 ${add.length} 位好友`);
        render();
        break;
      }
      case 'charGo':
      case 'charJump': {
        const d = state.charQ?.data;
        const n = act === 'charGo' ? toNum(arg) : toNum(panel.querySelector('[data-bind="charJump"]')?.value);
        if (d && n === d.page) break;
        if (!d || !n) { toast('輸入要看第幾張'); break; }
        if (d.pages && n > d.pages) { toast(`這個角色只有 ${d.pages} 張`); break; }
        runQuery(`$im ${d.name} $${n}`);   // Mudae 支援「$im 名字 $張數」直接看那一張
        break;
      }
      case 'msetCmd': {
        const [cmd, , label] = arg.split('|');
        cmdToast(cmd, label);
        break;
      }
      case 'msetToggle': {
        const st = msetOf();
        const cmd = arg === 'western' ? '$tw' : '$toggleirl';
        const label = arg === 'western' ? '西洋作品' : '真人';
        msetSend(cmd, (text) => {
          const v = readToggleReply(text);
          if (v == null) { toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 90)}`); return; }
          st[arg] = v;
          toast(`${label}：${v ? '會抽到' : '不會抽到'}`);
        });
        break;
      }
      case 'dlRead': {
        const st = msetOf();
        msetSend('$dl', (text) => {
          const r = readDlReply(text);
          if (!r.names.length && !r.empty) { toast(`讀不懂停用清單，Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`); return; }
          st.dl = r.names;
          if (r.slots) st.slots = r.slots;
          st.dlAt = Date.now();
          toast(`停用清單：${r.names.length} 部`);
        });
        break;
      }
      case 'dlAdd': {
        const v = (state.dlSearch || '').trim();
        if (!v) { toast('先輸入作品名稱'); break; }
        state.dlSearch = '';
        const inp = panel.querySelector('[data-bind="dlSearch"]'); if (inp) inp.value = '';
        disableSeries(v);
        break;
      }
      case 'sphereClick': {
        const li = findSphereLi();
        const b = li && sphereButtons(li)[+arg];
        if (!b || b.disabled) break;
        b.click();
        setTimeout(renderSphere, 900);
        break;
      }
      case 'ovToggle': {
        if (!/^[a-z]+$/i.test(arg)) break;
        const st = msetOf();
        msetSend(`$${arg}`, (text) => {
          toast(`Mudae：${text.replace(/[*_`]/g, '').replace(/\s+/g, ' ').slice(0, 80)}`);
          setTimeout(() => msetSend('$ov', (t2) => { st.ov = { text: t2, at: Date.now() }; }), 1500);
        });
        break;
      }
      case 'ovRead': {
        const st = msetOf();
        msetSend('$ov', (text) => { st.ov = { text, at: Date.now() }; toast('已讀取 Mudae 個人設定'); });
        break;
      }
      case 'dlFind': {
        const q = (state.dlSearch || '').trim();
        if (!q) { toast('先輸入作品名稱'); break; }
        openSeries(q);
        break;
      }
      case 'dlRemove': enableSeries(arg); break;
      case 'seriesDisable':
        if (await disableSeries(arg)) toast(`已送出：不要再抽到《${arg}》`);
        break;
      case 'charFav': {
        const d = state.charQ?.data;
        if (!d) break;
        if (await sendCmd(`$fm ${d.name}`)) {
          toast(`已把 ${d.name} 設為最愛（個人資料和背包第一張會顯示它）`);
          watchReply(`$fm ${d.name}`, (text) => toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`));
        }
        break;
      }
      case 'starWish':
        if (!(await ensureLobby())) break;
        if (await sendCmd(`$sw ${arg}`)) {
          toast(`已把 ${arg} 設為星號 Wish`);
          watchReply(`$sw ${arg}`, (text) => toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`));
        }
        break;
      case 'upTab': state.upTab = arg; render(); break;
      case 'upDaily': {
        const [cmd, label] = arg.split('|');
        cmdToast(cmd, label);
        break;
      }
      case 'pinChar':
        if (!(await ensureLobby())) break;
        if (await sendCmd(`$sm ${arg}`)) toast(`已把 ${arg} 排到背包第一張`);
        break;
      case 'towerRead':
        if (!(await ensureLobby())) break;
        if (await readTower()) toast('讀取 kakera 塔…');
        break;
      case 'towerBuild': {
        const a = acct(currentAccount());
        const t = a.tower;
        const pk = t?.perks.find((x) => x.n === +arg);
        if (!t || !pk) break;
        if (!(await ensureLobby())) break;
        // 送出 $build 後 Mudae 會再問「真的要花 X kakera 嗎」，到時面板跳確認框送 y
        pendingTower = { at: Date.now(), n: pk.n, perk: pk.en, floor: t.level + 1, cost: t.cost };
        if (!(await sendCmd(`$build ${pk.n}`))) { pendingTower = null; break; }
        toast('Mudae 問你確認時，面板會跳出確認框');
        break;
      }
      case 'towerDestroy':
        if (!(await askBox('確定要拆掉 kakera 塔嗎？\n會退回投入的 kakera，但所有樓層和能力都會消失，要重新蓋。\nMudae 如果再問你一次，要在 Discord 回答。', '拆掉', true))) break;
        if (!(await ensureLobby())) break;
        cmdToast('$destroy', '拆塔');
        break;
      case 'tutoRead': tutoReadSend(); break;
      case 'tutoShowDone': tutoState.showDone = !tutoState.showDone; render(); break;
      case 'tutoDoneSub': tutoState.showDoneSub = true; render(); break;
      case 'tutoOpen': {
        const p = tutoOf();
        const cur = tutoState.open ?? p.step ?? 1;
        tutoState.showDoneSub = false;
        tutoState.open = cur === +arg ? 0 : +arg;
        render();
        break;
      }
      case 'tutoGo': navTo(arg); state.viewAcc = currentAccount(); render(); break;
      case 'tutoMark': {
        const p = tutoOf();
        const [no, i] = arg.split(':').map(Number);
        const was = tutoDone(p, no - 1, i);
        if (was && p.step != null && no < p.step) { toast('這一步 Mudae 已經算你完成了'); break; }
        p.done[`${no}:${i}`] = !was;
        save(); render();
        break;
      }
      case 'tutoDo': {
        const [no, i] = arg.split(':').map(Number);
        const sub = TUTO[no - 1].s[i];
        const a = sub[3];
        let cmd = a.c;
        if (cmd.includes('{x}')) {
          const inp = panel.querySelector(`[data-tuto="${arg}"]`);
          const v = inp?.value.trim();
          if (!v) { toast(`先${inp?.tagName === 'SELECT' ? '選擇' : '輸入'}${a.p.split('，')[0]}`); break; }
          cmd = cmd.replace('{x}', v);
          inp.value = '';
        }
        if (a.warn && !(await askBox(a.warn, '送出'))) break;
        if (!(await ensureLobby())) break;
        if (!(await sendCmd(cmd))) break;
        // 點了就先當作完成，馬上打勾、更新畫面；Mudae 之後通知完成時會再確認
        const p = tutoOf();
        p.done[`${no}:${i}`] = true;
        if (p.step == null) p.step = no;
        save();
        if (state.view === 'tasks') render();
        watchReply(cmd, (text) => { if (/cannot|can't|not found|invalid|no result|already|error/i.test(text)) toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`); });
        break;
      }
      case 'charPrev': charFlip(-1); break;
      case 'charNext': charFlip(1); break;
      case 'charCover': {
        const d = state.charQ?.data;
        if (!d?.page) break;
        if (await sendCmd(`$c ${d.name} $${d.page}`)) {
          setCover(d.name, d.img);   // 面板裡的背包、抽卡也換成這張
          toast(`已把封面換成第 ${d.page} 張`);
          watchReply('$c', (text) => toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`));
        }
        break;
      }
      case 'openFriend': {
        const [fk, fn, tab] = arg.split('|');
        state.friendKey = fk;
        state.friendName = fn;
        state.fbTab = tab === 'like' ? 'like' : 'wish';
        state.bagSearch = '';
        state.fbagFilter = '';
        navTo(tab === 'wish' || tab === 'like' ? 'fwish' : 'fbag');
        render();
        break;
      }
      case 'bagSortBy':
        if (state.bagSort === arg) state.bagRev = !state.bagRev;   // 再點一下：倒過來
        else { state.bagSort = arg; state.bagRev = false; }
        render();
        break;
      case 'bagPickAll': {
        if (bagTrade.mode === 'ka') break;
        const pick = [...bagTrade.pick];
        let full = false;
        for (const n of bagShown) {
          if (pick.includes(n)) continue;
          if (tradeMsgLen([...pick, n]) > MSG_LIMIT) { full = true; break; }   // 照目前的排序選到上限為止
          pick.push(n);
        }
        bagTrade.pick = pick;
        bagTrade.allMode = true;   // 按鈕變成「取消全選」
        if (full) toast(`一則訊息最多放得下這 ${pick.length} 張，剩下的送出後再選`);
        renderBagList();
        refreshTradeBar();
        break;
      }
      case 'bagPickNone':
        bagTrade.pick = [];
        bagTrade.allMode = false;
        renderBagList();
        refreshTradeBar();
        break;
      case 'bagMode':
        bagTrade.mode = arg;
        if (arg === 'ka') bagTrade.pick = [];
        render();
        break;
      case 'bagTradeSend': {
        if (!(await ensureLobby())) break;
        if (GIVE_MODES[bagTrade.mode].self) {
          if (!bagTrade.pick.length) { toast('先點背包裡的卡片'); break; }
          const names = [...bagTrade.pick];
          if (bagTrade.mode === 'divorce') {
            const v = names.reduce((a, n) => a + (knownValue(n) || 0), 0);
            pendingSelfConfirm = { at: Date.now(), divorce: names, count: names.length, to: '', value: v };
          }
          if (await sendCmd(`${GIVE_MODES[bagTrade.mode].cmd} ${names.join(' $ ')}`)) {
            toast('Mudae 問你確認時，面板會跳出確認框');
            Object.assign(bagTrade, { pick: [], allMode: false });
            renderBagList(); refreshTradeBar();
          }
          break;
        }
        const text = outTradeText();
        const M = GIVE_MODES[bagTrade.mode];
        if (!text) {
          toast(!tradeTarget() ? '先選對象' : bagTrade.mode === 'ka' ? '先輸入要送多少 kakera' : '先在背包點選角色');
          break;
        }
        const t = tradeTarget();
        if (isMe(t.name, t.id)) { toast('不能交易或送給自己'); break; }
        if (dmFlow.active && dmFlow.kind === 'harem' && !dmFlow.done) { toast('背包還在更新，等一下再送'); break; }
        // 背包太久沒更新：先更新，確認卡片都還在再送
        const hAt = db.accounts[currentAccount()]?.harem?.at || 0;
        if (Date.now() - hAt > 2 * 60 * 1000) { toast('先更新背包，確認卡片都還在，更新完再按一次送出'); refreshBagForTrade(true); break; }
        const gone = bagTrade.pick.filter((n) => !haremChars(db.accounts[currentAccount()]).some((c) => c.name === n));
        if (gone.length) {
          bagTrade.pick = bagTrade.pick.filter((n) => !gone.includes(n));
          toast(`${gone.join('、')} 已經不在背包裡，已從選擇中拿掉`);
          renderBagList(); refreshTradeBar();
          break;
        }
        if (tradeMsgLen() > MSG_LIMIT) { toast('選太多張了，超過一則訊息的上限，少選幾張再送'); break; }
        // Mudae 會回頭問你「真的要送嗎」：送出前就先開始等（問句可能比送出流程結束還快）
        if (bagTrade.mode === 'ka') pendingSelfConfirm = { at: Date.now(), amount: toNum(bagTrade.ka), to: t.label };
        if (bagTrade.mode === 'give') pendingSelfConfirm = { at: Date.now(), count: bagTrade.pick.length, to: t.label };
        const ok = t.id
          ? await sendCmd(`${M.cmd} <@${t.id}> ${modeRest()}`)          // 有 ID：直接送出真正的 tag
          : await sendWithMention(M.cmd, t.name, modeRest());           // 沒有 ID：用 Discord 的 @ 選單
        if (!ok && pendingSelfConfirm && !pendingSelfConfirm.divorce) pendingSelfConfirm = null;
        if (ok) {
          if (bagTrade.mode === 'trade') lastOutTrade = { give: [...bagTrade.pick], to: t.label, at: Date.now() };
          if (bagTrade.mode === 'give') {
            const cards = bagRemove(currentAccount(), bagTrade.pick);   // 送出去的卡從背包拿掉
            pendingGive = { acc: currentAccount(), names: [...bagTrade.pick], cards, to: t.label, at: Date.now() };
          }
          // 從好友背包挑了想要的卡：補一句告訴對方要放哪幾張
          if (bagTrade.mode === 'trade' && bagTrade.want?.length && bagTrade.tellWant !== false) {
            await sleep(1200);
            await sendCmd(`想換你的：${bagTrade.want.join(' $ ')}`);
          }
          toast(bagTrade.mode === 'trade' ? '已發起交易，等對方回覆；要確認時鈴鐺會通知你' : 'Mudae 問你確認時，面板會跳出確認框');
          Object.assign(bagTrade, { on: false, mode: 'trade', pick: [], ka: '', want: [] });
          if (state.want) state.want = null;
          render();
        }
        break;
      }
      case 'tradeOpen':
        Object.assign(tradeState, { id: arg, pick: [], ka: '', search: '' });
        navTo('tradeReq');
        render();
        refreshBagForTrade();   // 回應交易邀請、要選卡了，這時才立刻刷新背包
        break;
      case 'confirmOpen':
        tradeState.id = arg;
        navTo('tradeConfirm');
        render();
        break;
      case 'tradeToggle': {
        const i = tradeState.pick.indexOf(arg);
        if (i >= 0) tradeState.pick.splice(i, 1); else tradeState.pick.push(arg);
        renderTradePick();
        break;
      }
      case 'tradeSend': {
        const n = findNotif(tradeState.id);
        const text = tradeAnswerText();
        if (!n || !text) { toast('先從背包選要給的角色'); break; }
        if (await sendInChannel(n.channel, text)) {
          n.status = 'answered';
          n.sent = [...tradeState.pick];
          save();
          updateBell();
          toast('已送出，等對方確認');
          navTo('notif');
          render();
        }
        break;
      }
      case 'tradeIgnore': {
        const n = findNotif(tradeState.id);
        if (n) { n.status = 'dismissed'; save(); updateBell(); }
        navTo('notif');
        render();
        break;
      }
      case 'confirmYes':
      case 'confirmNo': {
        const n = findNotif(tradeState.id);
        if (!n) break;
        if (await sendInChannel(n.channel, act === 'confirmYes' ? 'y' : 'n')) {
          n.status = act === 'confirmYes' ? 'answered' : 'declined';
          save();
          updateBell();
          navTo('notif');
          render();
        }
        break;
      }
      case 'ynAnswer': {
        const [nid, ans] = arg.split('|');
        const n = findNotif(nid);
        if (!n) break;
        if (await sendInChannel(n.channel, ans)) {
          n.status = ans === 'y' ? 'answered' : 'declined';
          const info = ynInfo(n.text);
          if (ans === 'y' && info.names.length) bagAdd(n.acc || currentAccount(), info.names);
          else if (ans === 'y' && info.count) toast(`收到 ${info.count} 張卡，Mudae 沒列出名字，重新讀取背包就會看到`);
          save();
          updateBell();
          render();
        }
        break;
      }
      case 'notifClear':
        db.notifs = notifs().filter((n) => n.status === 'open' || n.acc !== currentAccount());
        save();
        render();
        break;
      case 'friendAdd': {
        const t = document.getElementById('mh-friendadd')?.value || '';
        const list = friendList().slice();
        let n = 0;
        for (const line of t.split('\n')) {
          const m = /^\s*(.+?)[\s,，:：]+<?@?!?(\d{15,21})>?\s*$/.exec(line);
          if (!m) continue;
          const name = m[1].replace(/^@/, '').trim();
          const i = list.findIndex((f) => f.id === m[2] || f.name.toLowerCase() === name.toLowerCase());
          if (i >= 0) list[i] = { name, id: m[2] }; else list.push({ name, id: m[2] });
          n++;
        }
        if (!n) { toast('格式不對，一行一個：名字 ID'); break; }
        settings.friends = list;
        saveSettings();
        toast(`已加入／更新 ${n} 位好友`);
        render();
        break;
      }
      case 'friendDel':
        settings.friends = friendList().filter((_, i) => i !== +arg);
        saveSettings();
        render();
        break;
      case 'setLobby':
        if (isDm() || !location.pathname.startsWith('/channels/')) { toast('請先打開 Mudae 所在的伺服器頻道再按'); break; }
        settings.lobby = location.pathname;
        saveSettings();
        toast('已把目前頻道設為 Mudae 大廳');
        render();
        break;
      case 'clearLobby':
        settings.lobby = '';
        saveSettings();
        render();
        break;
      case 'tuRefresh':
        if (!(await ensureLobby())) break;
        tuReq.at = Date.now();
        tuReq.acc = currentAccount();
        sendCmd('$tu');
        break;
      case 'seriesFilter': seriesState.filter = arg; render(); break;
      case 'seriesDmScan': scanSeriesDm(seriesState.info?.name); break;
      case 'seriesDm':
        if (await sendCmd(`$imakors ${seriesState.info?.name || ''}`)) toast('已請 Mudae 私訊你，打開私訊後按「從私訊讀取伺服器資料」');
        break;
      case 'seriesEnrich':
        enrichAll(seriesState.chars.map((c) => ({ name: c.name, rank: c.rank, pre: c })));
        break;
      case 'wishChar':
      case 'likeChar': {
        if (!(await ensureLobby())) break;
        const cmd = `${act === 'wishChar' ? '$wish' : '$like'} ${arg}`;
        if (await sendCmd(cmd)) {
          toast(`已送出：${cmd}`);
          {
            const kind = act === 'wishChar' ? 'wish' : 'like';
            const Ls = listsOf(currentAccount());
            Ls[kind] = Ls[kind] || { chars: [], cap: null, at: Date.now() };
            if (!inMyList(kind, arg)) Ls[kind].chars.push({ name: arg, series: '', owner: '', claimed: false, rank: null, raw: '' });
            save();
            refreshList();
          }
          watchReply(cmd, (text) => {
            const counts = [...text.matchAll(/(\d+)\s*\/\s*(\d+)/g)].some((m) => +m[1] >= +m[2] && +m[2] > 0);
            const full = /full|limit|max(imum)?\b|no more|not enough|can'?t|cannot|already|上限|已滿|滿了|無法|不能/i.test(text);
            if (full || counts) showWarn(act === 'wishChar' ? '願望清單（Wish）' : '喜歡清單（Like）', text);
            else toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`);
          });
        }
        break;
      }
      case 'imChar': runQuery(`$im ${arg}`); break;
      case 'imaSeries': openSeries(arg); break;
      case 'enrich': enrichAll(haremChars(db.accounts[state.viewAcc])); break;
      case 'enrichStop': enrich.stop = true; break;
      case 'fixChar': {
        if (enrich.running) { toast('查詢中，請先停止'); break; }
        const old = infoOf(arg);
        const kw = (prompt(`重新搜尋「${arg}」\n可以輸入 Mudae 上的完整名稱、別名或日文名：`, old?.q || arg) || '').trim();
        if (!kw) break;
        toast('查詢中…');
        const r = await lookupChar(arg, kw, null);
        toast(r.found ? '已更新' : '還是查不到');
        renderBagList();
        break;
      }
      case 'bagDm':
        if (state.viewAcc !== currentAccount()) { toast('請先切到這個帳號'); break; }
        if (!(await ensureLobby())) break;
        if (await sendCmd('$mmkrs')) toast('已請 Mudae 私訊你，打開私訊後按「從畫面讀取」');
        break;
      case 'bagScan':
        if (state.viewAcc !== currentAccount()) { toast('請先切到這個帳號'); break; }
        scanHaremOnScreen();
        break;
      case 'rescan': scanAll(); render(); break;
      case 'bagNext':
        if (state.viewAcc !== currentAccount()) { toast('請先切到這個帳號'); break; }
        clickHaremNext();
        break;
      case 'bagCsv': {
        const chars = haremChars(db.accounts[state.viewAcc]);
        if (!chars.length) { toast('沒有資料可以匯出'); break; }
        const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
        const csv = '﻿名稱,中文名,日文名,作品,排名,kakera\n' + chars.map((c) => {
          const i = infoOf(c.name) || {};
          return [q(c.name), q(i.zh), q(i.native), q(i.seriesZh || i.series), c.rank ?? '', c.value ?? ''].join(',');
        }).join('\n');
        download(`mudae_${state.viewAcc}_背包.csv`, csv, 'text/csv');
        break;
      }

      case 'upRefresh': {
        if (state.viewAcc !== currentAccount()) { toast('請先切到這個帳號'); break; }
        capture.kakera = { until: Date.now() + 60 * 1000, account: currentAccount(), startedAt: Date.now() };
        if (!(await sendCmd('$kakera'))) capture.kakera.until = 0;
        break;
      }
      case 'buy': {
        const b = BADGES.find((x) => x.key === arg);
        const d = db.accounts[currentAccount()]?.badges?.[arg];
        if (!b || !d) break;
        if (!(await ensureLobby())) break;
        pendingBadge = { at: Date.now(), b, d };
        if (!(await sendCmd(b.cmd))) { pendingBadge = null; break; }
        toast('Mudae 問你確認時，面板會跳出確認框');
        break;
      }

      case 'delAcc':
        if (await askBox(`刪除「${arg}」的所有紀錄？`, '刪除', true)) { delete db.accounts[arg]; save(); render(); }
        break;
      case 'exportJson':
        download('mudae_小助手備份.json', JSON.stringify({ settings, db }, null, 1), 'application/json');
        break;
      case 'importJson': {
        const t = document.getElementById('mh-import')?.value.trim();
        if (!t) { toast('先把備份內容貼進下面的框'); break; }
        try {
          const o = JSON.parse(t);
          if (o.db?.accounts) { db.accounts = o.db.accounts; db.rolls = o.db.rolls || []; save(); }
          if (o.settings) { Object.assign(settings, o.settings); saveSettings(); }
          toast('匯入完成');
          render();
        } catch { toast('格式不對，匯入失敗'); }
        break;
      }
      case 'clearAll':
        if (await askBox('清除所有帳號資料和抽卡紀錄？（設定會保留）', '清除', true)) { db.accounts = {}; db.rolls = []; save(); render(); }
        break;
    }
  }

  // ---------- 建立面板 ----------
  function build() {
    if (document.getElementById('mh-panel')) return;
    if (!document.getElementById('mh-style')) {
      const s = document.createElement('style');
      s.id = 'mh-style';
      s.textContent = CSS;
      document.head.appendChild(s);
    }

    const launch = document.createElement('button');
    launch.id = 'mh-launch';
    launch.title = `Mudae 小助手（${hkLabel(settings.hotkey)}）`;
    launch.innerHTML = ROLL_ICON + '<span class="mh-badge" style="display:none"></span>';
    launch.addEventListener('click', togglePanel);
    document.body.appendChild(launch);

    panel = document.createElement('div');
    panel.id = 'mh-panel';
    if (!load('panelOpen', true)) panel.classList.add('mh-hidden');
    panel.innerHTML = `
      <div class="mh-hd">
        <button class="mh-ic mh-back" data-act="back" title="上一頁">${ICON.back}</button>
        <button class="mh-ic mh-homebtn" data-act="home" title="主頁">${ICON.home}</button>
        <div class="mh-title"></div>
        <button class="mh-ic mh-chk" data-act="goChannel" title="回到 Mudae 大廳" style="display:none">${ICON.channel}</button>
        <div class="mh-acc"></div>
        <button class="mh-ic mh-bell" data-act="go" data-arg="notif" title="通知">${ICON.bell}<span class="mh-badge" style="display:none"></span></button>
        <button class="mh-ic" data-act="go" data-arg="query" title="查詢角色／作品">${ICON.search}</button>
        <button class="mh-ic" data-act="go" data-arg="settings" title="設定">${ICON.gear}</button>
        <button class="mh-ic" data-act="mode" title="切換小視窗／全螢幕"></button>
        <button class="mh-ic" data-act="close" title="縮小到右下角（${hkLabel(settings.hotkey)}）">${ICON.minus}</button>
      </div>
      <div class="mh-body"></div>`;
    document.body.appendChild(panel);


    panel.addEventListener('click', (e) => {
      const fi = e.target.closest('img[data-full]');
      if (fi) {
        gm({ method: 'GET', url: fi.dataset.full, responseType: 'blob' })
          .then((r) => showZoom(URL.createObjectURL(r.response)))
          .catch(() => fi.src && showZoom(fi.src));
        return;
      }
      const zi = e.target.closest('img[data-zoom]');
      if (zi) {
        const info = infoOf(zi.dataset.zoom);
        if (info?.imgFull) {
          gm({ method: 'GET', url: info.imgFull, responseType: 'blob' })
            .then((r) => showZoom(URL.createObjectURL(r.response)))
            .catch(() => showZoom(zi.src));
        } else showZoom(zi.src);
        return;
      }
      const el = e.target.closest('[data-act]');
      if (!el || el.disabled) return;
      if (el.dataset.act === 'close') { togglePanel(); return; }
      if (el.dataset.act === 'mode') { setMode(load('panelMode', 'full') === 'win' ? 'full' : 'win'); return; }
      if (el.dataset.act === 'goDm') { goDm(); return; }
      if (el.dataset.act === 'goChannel') { goChannel(); dmFlow.active = false; setTimeout(() => { render(); updateNavBtns(); }, 600); return; }
      onAction(el.dataset.act, el.dataset.arg || '');
    });
    panel.addEventListener('input', (e) => {
      const t = e.target;
      if (t.dataset.bind === 'bagSearch') { state.bagSearch = t.value; renderBagList(); }
      if (t.dataset.bind === 'seriesSearch') { seriesState.search = t.value; renderSeriesList(); }
      if (t.dataset.bind === 'wishSearch') { wishState.search = t.value; renderWishList(); }
      if (t.dataset.bind === 'rankSearch') { rankState.search = t.value; renderRankList(); }
      if (t.dataset.bind === 'dlSearch') { state.dlSearch = t.value; renderDlList(); }
      if (t.dataset.bind === 'tradeSearch') { tradeState.search = t.value; renderTradePick(); }
      if (t.dataset.bind === 'tradeToText') bagTrade.toText = t.value;
      if (t.dataset.bind === 'tpickSearch') {
        bagTrade.pickQuery = t.value;
        const q = t.value.trim().replace(/^@/, '').toLowerCase();
        const pop = t.closest('.mh-tpop');
        let exact = false;
        pop.querySelectorAll('.it[data-name]').forEach((it) => {
          const hit = !q || it.dataset.name.includes(q);
          if (it.dataset.name === q) exact = true;
          it.style.display = hit ? '' : 'none';
        });
        const typed = pop.querySelector('.it.typed');
        typed.style.display = q && !exact ? '' : 'none';
        typed.textContent = `用「${t.value.trim()}」這個名字`;
      }
      if (t.dataset.bind === 'bagTradeKa' || t.dataset.bind === 'tradeKa') {
        const clean = t.value.replace(/[^\d]/g, '');
        if (clean !== t.value) t.value = clean;
      }
      if (t.dataset.bind === 'bagTradeKa') {
        bagTrade.ka = t.value;
        const sum = document.getElementById('mh-tradesum');
        if (sum) sum.innerHTML = tradeSumHtml();
      }
      if (t.dataset.bind === 'tradeKa') { tradeState.ka = t.value; const sum = document.getElementById('mh-tradesum'); if (sum) sum.innerHTML = tradeSummary(); }
    });
    panel.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.bind === 'viewAcc') { state.viewAcc = t.value; render(); }
      if (t.dataset.bind === 'bagSort') { state.bagSort = t.value; renderBagList(); }
      if (t.dataset.bind === 'tradeTo') {
        const [id, ...rest] = t.value.split('|');
        bagTrade.toId = id || '';
        bagTrade.toName = rest.join('|');
        refreshTradeBar();
      }
      if (t.dataset.set) {
        const k = t.dataset.set;
        settings[k] = t.type === 'number' ? Math.max(Number(t.min) || 0, Number(t.value) || 0) : t.value;
        if (settings.rollDelayMax < settings.rollDelayMin) settings.rollDelayMax = settings.rollDelayMin;
        saveSettings();
        toast('已儲存設定');
        if (k === 'uiZoom') { settings.uiZoom = Number(t.value) || 100; saveSettings(); applyZoom(); }
        if (k === 'accountOverride') { state.viewAcc = currentAccount(); render(); }
      }
    });
    // 避免在面板裡打字時觸發 Discord 的快捷鍵
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.dataset?.q) {
        e.preventDefault();
        onAction(e.target.dataset.q === 'im' ? 'qIm' : 'qSer', '');
      }
      if (e.key === 'Enter' && e.target.dataset?.bind === 'charJump') { e.preventDefault(); onAction('charJump', ''); }
      if (e.key === 'Enter' && e.target.dataset?.bind === 'dlSearch') { e.preventDefault(); onAction('dlFind', ''); }
      // 對象選單：Enter = 選第一個符合的人，沒有就直接用打的名字
      if (e.key === 'Enter' && e.target.dataset?.bind === 'tpickSearch') {
        e.preventDefault();
        const pop = e.target.closest('.mh-tpop');
        const first = [...pop.querySelectorAll('.it[data-name]')].find((it) => it.style.display !== 'none' && e.target.value.trim());
        const q = e.target.value.trim().replace(/^@/, '').toLowerCase();
        const exact = [...pop.querySelectorAll('.it[data-name]')].find((it) => it.dataset.name === q);
        if (exact) onAction('pickTarget', exact.dataset.arg);
        else if (first && pop.querySelectorAll('.it[data-name]:not([style*="none"])').length === 1) onAction('pickTarget', first.dataset.arg);
        else onAction('pickTyped', '');
      }
      if (e.key === 'Escape' && bagTrade.pickOpen) { e.stopPropagation(); bagTrade.pickOpen = false; refreshTradeBar(); return; }
      if (e.key !== 'Escape') e.stopPropagation();
    });

    state.viewAcc = currentAccount();
    applyZoom();
    enableDrag();
    applyMode();
    updateNavBtns();
    syncLauncher();
    render();
  }

  function applyZoom() {
    if (!panel) return;
    const z = String((Number(settings.uiZoom) || 100) / 100);
    panel.querySelector('.mh-body').style.zoom = z;
    panel.querySelector('.mh-hd').style.zoom = z;
  }

  function showZoom(src) {
    const z = document.createElement('div');
    z.id = 'mh-zoom';
    z.innerHTML = `<img src="${esc(src)}">`;
    z.addEventListener('click', () => z.remove());
    document.body.appendChild(z);
  }

  function setMode(mode) {
    store('panelMode', mode);
    applyMode();
  }
  // 全螢幕而且畫面夠寬：首頁的功能小圖示移到內容右邊的空白處
  function updateWide() {
    if (!panel) return;
    const body = panel.querySelector('.mh-body');
    // 看內容兩旁實際剩多少空白（不管介面縮放、螢幕縮放都準）
    const wrap = body?.querySelector('.mh-wrap');
    const free = body && wrap ? (body.clientWidth - wrap.offsetWidth) / 2 : 0;
    const wide = !panel.classList.contains('mh-win') && free >= 70;
    panel.classList.toggle('mh-wide', !!wide);
  }
  window.addEventListener('resize', () => updateWide());
  function applyMode() {
    if (!panel) return;
    const win = load('panelMode', 'full') === 'win';
    panel.classList.toggle('mh-win', win);
    updateWide();
    const pos = load('panelPos', null);
    if (win && pos) { panel.style.left = pos.left + 'px'; panel.style.top = pos.top + 'px'; panel.style.right = 'auto'; panel.style.height = Math.max(320, window.innerHeight - pos.top - 20) + 'px'; }
    else { panel.style.left = ''; panel.style.top = ''; panel.style.right = ''; panel.style.height = ''; }
    const b = panel.querySelector('[data-act="mode"]');
    if (b) { b.innerHTML = win ? ICON.full : ICON.win; b.title = win ? '全螢幕' : '小視窗'; }
  }
  function enableDrag() {
    panel.querySelector('.mh-hd').addEventListener('mousedown', (e) => {
      if (!panel.classList.contains('mh-win') || e.target.closest('button')) return;
      e.preventDefault();
      const r = panel.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = (ev) => {
        panel.style.left = Math.max(0, Math.min(window.innerWidth - 120, ev.clientX - dx)) + 'px';
        panel.style.top = Math.max(0, Math.min(window.innerHeight - 50, ev.clientY - dy)) + 'px';
        panel.style.height = Math.max(320, window.innerHeight - parseFloat(panel.style.top) - 20) + 'px';
        panel.style.right = 'auto';
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        const r2 = panel.getBoundingClientRect();
        store('panelPos', { left: Math.round(r2.left), top: Math.round(r2.top) });
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  function syncLauncher() {
    const l = document.getElementById('mh-launch');
    if (l && panel) l.style.display = panel.classList.contains('mh-hidden') ? '' : 'none';
  }

  function togglePanel() {
    if (!panel) return;
    panel.classList.toggle('mh-hidden');
    const open = !panel.classList.contains('mh-hidden');
    store('panelOpen', open);
    syncLauncher();
    if (open) render();
  }

  // ---------- 快捷鍵 ----------
  let hkCapture = false;
  const comboOf = (e) => [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', e.code].filter(Boolean).join('+');
  const hkLabel = (c) => String(c || 'Alt+KeyM').replace(/Key([A-Z])/, '$1').replace(/Digit(\d)/, '$1').replace(/\+/g, ' + ');
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && rolling) { e.preventDefault(); e.stopPropagation(); stopFlag = true; return; }
    if (e.key === 'Escape' && document.getElementById('mh-query')) { e.preventDefault(); e.stopPropagation(); closeQuery(); return; }
    if (hkCapture) {
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') { hkCapture = false; render(); return; }
      if (!e.ctrlKey && !e.altKey && !e.metaKey) { toast('要搭配 Ctrl、Alt 或 Shift+Ctrl 之類的組合鍵，避免打字時誤開'); return; }
      settings.hotkey = comboOf(e); saveSettings(); hkCapture = false; toast(`開關面板的快捷鍵改成 ${hkLabel(settings.hotkey)}`); render(); return;
    }
    if (comboOf(e) === (settings.hotkey || 'Alt+KeyM')) { e.preventDefault(); e.stopPropagation(); togglePanel(); return; }
    if (!e.altKey || e.ctrlKey) return;
    const digit = (e.code || '').replace('Digit', '');
    const single = { 1: '$wa', 2: '$ha', 3: '$ma', 4: '$tu' };
    const multi = { 1: '$wa', 2: '$ha', 3: '$ma' };
    if (e.shiftKey && multi[digit]) { e.preventDefault(); e.stopPropagation(); multiRoll(multi[digit]); render(); }
    else if (!e.shiftKey && single[digit]) { e.preventDefault(); e.stopPropagation(); sendCmd(single[digit]); }
  }, true);

  // Discord 是單頁應用，面板被移除就補回來；帳號名稱也定時刷新
  let lastAcc = '';
  let lastPath = location.pathname;
  setInterval(() => {
    if (!document.body) return;
    if (!document.getElementById('mh-panel')) { panel = null; build(); }
    const acc = currentAccount();
    if (acc !== lastAcc) { lastAcc = acc; if (panel) panel.querySelector('.mh-acc').textContent = acc; }
    rememberPlaces();
    updateNavBtns();
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      if (panel && !panel.classList.contains('mh-hidden')) render();
      dmAutoScanSoon();
    }
  }, 1500);
  build();
})();
