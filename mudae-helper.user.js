// ==UserScript==
// @name         Mudae 小助手
// @namespace    mudae-helper
// @version      6.6
// @description  網頁版 Discord 的 Mudae 介面：抽卡、背包、祈願、排行榜、能力提升、倒數計時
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
    { key: 'Gold',     zh: '金',     cmd: '$gold',     effect: '點 kakera 消耗 power -10%（IV：$dk 回滿 power）' },
    { key: 'Sapphire', zh: '藍寶石', cmd: '$sapphire', effect: '每級永久 +1 roll' },
    { key: 'Ruby',     zh: '紅寶石', cmd: '$ruby',     effect: 'I 願望+2格／II 願望率+50%／III power -20%／IV +2 roll、徽章 75 折' },
    { key: 'Emerald',  zh: '祖母綠', cmd: '$emerald',  effect: 'I 解鎖 $rt／II～IV $rt 冷卻 -10 小時' },
    { key: 'Diamond',  zh: '鑽石',   cmd: '$diamond',  effect: '每級每天 +1 $oh（IV 再 +1 $oc）' },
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
    rollDelayMin: 1500,
    rollDelayMax: 2300,
    highValue: 100,
    accountOverride: '',
    uiZoom: 100,
  }, load('settings', {}));
  if (Number(settings.highValue) === 200) settings.highValue = 100;
  const db = Object.assign({ accounts: {}, rolls: [] }, load('db', {}));

  let saveTimer = null;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => store('db', db), 300); };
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
  let infoTimer = null;
  const saveInfo = () => { clearTimeout(infoTimer); infoTimer = setTimeout(() => store('charinfo', charInfo), 2000); };
  (() => {
    let stripped = false;
    for (const v of Object.values(charInfo)) if (v && v.imgData) { delete v.imgData; stripped = true; }
    if (stripped) store('charinfo', charInfo);
  })();
  const infoOf = (name) => charInfo[String(name).toLowerCase()];

  let toTW = (s) => s;
  try {
    // eslint-disable-next-line no-undef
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
  async function mudaeNet(keyword, exactName, rank) {
    const j = await gmJson({
      method: 'GET',
      url: `https://mudae.net/api/search?type=character&name=${encodeURIComponent(keyword)}&mainSearch=true`,
      headers: { Accept: 'application/json' },
    });
    const res = j?.results || [];
    if (!res.length) return null;
    const lc = String(exactName || keyword).toLowerCase();
    let cand = res.filter((x) => (x.name || '').toLowerCase() === lc);
    if (!cand.length) cand = res;
    if (rank && cand.length > 1) {
      cand = [...cand].sort((a, b) => Math.abs((a.rank || 1e9) - rank) - Math.abs((b.rank || 1e9) - rank));
    }
    return cand[0];
  }

  const BGM_HEADERS = { 'User-Agent': 'mudae-helper (tampermonkey)', 'Content-Type': 'application/json' };
  const seriesZhCache = load('serieszh', {});   // Mudae 作品名 → 中文作品名
  let szTimer = null;
  const saveSeriesZh = () => { clearTimeout(szTimer); szTimer = setTimeout(() => store('serieszh', seriesZhCache), 500); };

  const bgmEnglish = (h) => {
    const al = (h.infobox || []).find((x) => x.key === '别名');
    return Array.isArray(al?.value) ? al.value.filter((v) => v.k === '英文名').map((v) => String(v.v)) : [];
  };

  // 搜尋結果本身就有 infobox，不用再查角色詳細資料
  async function bangumi(keyword, englishName, seriesKey) {
    const s = await gmJson({
      method: 'POST', url: 'https://api.bgm.tv/v0/search/characters?limit=5',
      headers: BGM_HEADERS, data: JSON.stringify({ keyword }),
    });
    const list = s?.data || [];
    const en = String(englishName || '').toLowerCase();
    const isJp = /[\u3040-\u30ff\u4e00-\u9fff]/.test(keyword);
    const hit = list.find((h) => h.name === keyword)
      || (en && list.find((h) => bgmEnglish(h).some((e) => e.toLowerCase() === en)))
      || (isJp ? list[0] : null);   // 用英文搜又對不上，就當作沒找到，避免配錯
    if (!hit) return null;

    const item = (hit.infobox || []).find((x) => x.key === '简体中文名');
    let zh = '';
    if (item) zh = typeof item.value === 'string' ? item.value : (item.value?.[0]?.v || '');

    let series = seriesKey ? seriesZhCache[seriesKey] : undefined;
    if (series === undefined) {
      series = '';
      try {
        const subs = await gmJson({ method: 'GET', url: `https://api.bgm.tv/v0/characters/${hit.id}/subjects`, headers: BGM_HEADERS });
        const sub = (subs || []).find((x) => x.name_cn) || (subs || [])[0];
        series = sub ? (sub.name_cn || sub.name) : '';
      } catch { /* 沒有作品資料 */ }
      if (seriesKey && series) { seriesZhCache[seriesKey] = series; saveSeriesZh(); }
    }
    return { id: hit.id, zh, series, img: hit.images?.grid || hit.images?.small || '' };
  }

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

  async function imgData(url) {
    const r = await gm({ method: 'GET', url, responseType: 'blob' });
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => resolve(null);
      fr.readAsDataURL(r.response);
    });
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
      `${e.phase === n ? '▶' : e.phase > n ? '✔' : '○'} ${label} ${done}/${total}`;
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

  async function pool(items, n, fn) {
    let i = 0;
    const worker = async () => {
      while (!enrich.stop && i < items.length) {
        while (fgBusy > 0) await sleep(150);   // 讓使用者的查詢先走
        const it = items[i++];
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
    const t0 = Date.now();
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
  const currentAccount = () => settings.accountOverride.trim() || detectAccount() || '未命名帳號';

  // =====================================================================
  //  送出指令
  // =====================================================================
  let busy = false;
  let rolling = false;
  let stopFlag = false;
  let rollStatus = '';

  const getBox = () => document.querySelector('[role="textbox"][data-slate-editor="true"]');

  async function rawSend(text) {
    const box = getBox();
    if (!box) return false;
    box.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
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
  function goChannel() {
    if (db.mudaeChannel) goPath(db.mudaeChannel);
    else toast('還不知道 Mudae 頻道在哪，先在 Mudae 頻道用一次面板的指令');
  }
  // 不在 Mudae 頻道時，右上角顯示「✔ 回頻道」
  function updateNavBtns() {
    if (!panel) return;
    const chBtn = panel.querySelector('[data-act="goChannel"]');
    if (chBtn) chBtn.style.display = db.mudaeChannel && location.pathname !== db.mudaeChannel ? '' : 'none';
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
    if (left === 0) { toast('抽卡次數用完了，等重置或用重置券（$rolls）'); return; }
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

  function readEmbed(e) {
    const q = (s) => e.querySelector(s);
    return {
      author: textOf(q('[class*="embedAuthorName"]')),
      title: textOf(q('[class*="embedTitle"]')),
      desc: textOf(q('[class*="embedDescription"]')),
      footer: textOf(q('[class*="embedFooterText"]')),
      hasImage: !!q('[class*="embedImage"], [class*="embedThumbnail"], [class*="imageWrapper"] img'),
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
        if (!confirm(`這個 $tu 結果是「${r.user}」的。\n要把「${r.user}」綁定為目前帳號「${cur}」的 Mudae 名稱嗎？`)) return true;
        acct(cur).mudaeName = r.user;
        accName = cur;
      } else return true;
    }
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

  function parseHaremLine(line) {
    const vals = [...line.matchAll(KA_RE)];
    if (!vals.length) return null;
    const val = vals[vals.length - 1];
    const rank = /#\s?([\d,]+)/.exec(line);
    let s = line.replace(val[0], ' ');
    if (rank) s = s.replace(rank[0], ' ');
    s = s.replace(/:[\w~]+:/g, ' ').replace(/[*_`]/g, '');
    const segs = s.split(/\s+[·|=>\-–]+\s+|=>|\|/)
      .map((x) => x.replace(/^[\s\-·|=>()]+|[\s\-·|=>()]+$/g, '').trim())
      .filter(Boolean);
    const name = segs[0] || '';
    if (!name) return null;
    // 跳過 "Total value: 158,205" 這類統計行
    if (/:\s*$/.test(name) || /^(total|avg|top\s*\d*)\b/i.test(name)) return null;
    return { name, value: toNum(val[1]), rank: rank ? toNum(rank[1]) : null, raw: line };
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
      if (chars.length < 2) { if (blocks.length) break; continue; }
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
        if (owner && known && owner !== known
          && !confirm(`這是「${owner}」的背包，要存到「${acc}」嗎？`)) return;
        capture.harem = { until: Date.now() + 5 * 60 * 1000, account: acc, msgId: id, startedAt: 0 };
        storeHaremPage(acc, id, p, chars);
        return;
      }
    }
    toast('畫面上找不到背包訊息，先打 $mmkr 或按「更新背包」');
  }

  // ---- $imaor（作品角色清單 + 伺服器擁有者）----
  const IMA_LINE = /^#\s?([\d,]+)\s*[-–]\s*(.+?)(?:\s*=>\s*(.+))?$/;
  function parseImaLines(text) {
    const out = [];
    for (const raw of String(text || '').split('\n')) {
      const line = raw.trim();
      if (/\bka\b|:kakera/i.test(line)) continue;   // 背包格式，不是 $imaor
      const m = IMA_LINE.exec(line);
      if (!m) continue;
      const name = m[2].replace(/:[\w~]+:/g, ' ').replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F\u200d]/gu, ' ')
        .replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
      const owner = (m[3] || '').replace(/[*_`]/g, '').trim();
      if (name) out.push({ rank: toNum(m[1]), name, owner });
    }
    return out;
  }

  function storeIma(series, lines, page, total, counts) {
    db.seriesData = db.seriesData || {};
    const k = series.toLowerCase();
    let d = db.seriesData[k];
    // 重新讀第 1 頁、而且舊資料超過 5 分鐘 → 視為重新整理
    if (!d || (page === 1 && Date.now() - (d.at || 0) > 5 * 60 * 1000)) d = { name: series, chars: {}, pages: {}, total: 1, at: 0 };
    for (const l of lines) d.chars[l.name.toLowerCase()] = { rank: l.rank, owner: l.owner };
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

  // 私訊版（$imaors）：一次讀完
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
    const old = db.rolls.find((r) => r.id === id);
    if (old) {
      if (owner && old.owner !== owner) {
        old.owner = owner;
        save();
        const acc = accByMudaeName(owner);
        if (acc && Date.now() - (old.at || 0) < 5 * 60 * 1000) markClaimed(acc);
        if (state.view === 'roll') renderRollList();
    if (state.view === 'rank') renderRankList();
      }
      return true;
    }
    const series = p.desc.split('\n')[0].replace(/[*_]/g, '').trim();
    db.rolls.push({ id, name: p.author, series, value: toNum(v[1]), owner, at: ts || Date.now() });
    db.rolls.sort((x, y) => y.at - x.at);
    db.rolls = db.rolls.slice(0, 100);
    save();
    if (state.view === 'roll') { renderRollList(); autoEnrich(); }
    return true;
  }

  // ---- 監看聊天室 ----
  const pending = new Set();
  let flushTimer = null;
  function flush() {
    const items = [...pending];
    pending.clear();
    for (const li of items) {
      if (!li.isConnected) continue;
      try { checkQuery(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      try { checkReplies(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
      dmAutoScanSoon();
      try { parseMessage(li); } catch (e) { console.warn('[Mudae 小助手]', e); }
    }
  }
  new MutationObserver((muts) => {
    for (const m of muts) {
      const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (!t || t.closest?.('#mh-panel')) continue;
      const li = t.closest?.('li[id^="chat-messages-"]');
      if (li) pending.add(li);
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches?.('li[id^="chat-messages-"]')) pending.add(n);
        else n.querySelectorAll?.('li[id^="chat-messages-"]').forEach((x) => pending.add(x));
      }
    }
    if (pending.size) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, 350); }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  // ---- 背包翻頁（點一次 = 翻一頁）----
  function compButtons(li) {
    const acc = li.querySelector('[id^="message-accessories-"]');
    const all = acc ? [...acc.querySelectorAll('button, [role="button"]')] : [];
    const comps = all.filter((b) => !b.closest('article,[class*="embed"]') && !/reactionBtn|addReaction/.test(b.className));
    return comps.length ? comps : all;
  }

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
            <button class="mh-qx" data-q="close" title="關閉（Esc）">✕</button>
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
    if (location.pathname.startsWith('/channels/@me')) { toast('請在有 Mudae 的伺服器頻道查詢'); return; }
    if (rolling) { toast('連抽中，先按停止或 Esc'); return; }
    Object.assign(query, { active: true, since: Date.now(), cmd, msgId: null });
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
  }
  function checkReplies(li) {
    if (!replyWatch.length || replySeen.has(li.id)) return;
    const w = replyWatch[0];
    const ts = msgTime(li);
    if (ts && ts < w.since - 3000) return;
    const ct = textOf(li.querySelector('[id^="message-content-"]'));
    const emb = embedRoots(li).map(readEmbed);
    const text = [ct, ...emb.map((e) => [e.author, e.title, e.desc, e.footer].filter(Boolean).join('\n'))]
      .filter(Boolean).join('\n').trim();
    if (!text || text === w.cmd || text.startsWith('$')) return;
    replySeen.add(li.id);
    replyWatch.shift();
    try { w.cb(text); } catch (e) { console.warn('[Mudae 小助手]', e); }
  }

  function showWarn(title, text) {
    document.getElementById('mh-warn')?.remove();
    const m = document.createElement('div');
    m.id = 'mh-warn';
    m.innerHTML = `<div class="mh-wbox">
        <div class="mh-whd">⚠ ${esc(title)}可能滿了</div>
        <div class="mh-wbody">${esc(text).replace(/\n/g, '<br>')}</div>
        <div class="mh-wft"><button class="mh-btn" data-w="ok">知道了</button></div>
      </div>`;
    m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-w]')) m.remove(); });
    document.body.appendChild(m);
  }

  function checkQuery(li) {
    if (!query.active) return;
    const id = li.id.split('-').pop();
    if (query.msgId) { if (id === query.msgId) renderQueryFrom(li); return; }
    if (Date.now() - query.since > 20000) return;
    const ts = msgTime(li);
    if (ts && ts < query.since - 3000) return;
    const hasEmbed = embedRoots(li).length > 0;
    const ct = textOf(li.querySelector('[id^="message-content-"]'));
    const isBotText = !!li.querySelector('[class*="botTag"]') && ct && ct !== query.cmd;
    if (!hasEmbed && !isBotText) return;
    query.msgId = id;
    renderQueryFrom(li);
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
      版本: '6.6',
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
  function navTo(view) {
    if (state.view !== view) state.hist.push(state.view);
    if (state.hist.length > 20) state.hist.shift();
    state.view = view;
  }

  const CSS = `
  #mh-launch{position:fixed;z-index:99998;right:22px;bottom:90px;width:54px;height:54px;border-radius:50%;
    background:#5865f2;color:#fff;font-size:26px;border:0;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.45)}
  #mh-launch:hover{background:#4752c4}
  #mh-panel{position:fixed;z-index:99999;inset:0;width:auto;height:auto;
    display:flex;flex-direction:column;background:#2b2d31;
    font-family:"Microsoft JhengHei UI","Noto Sans TC",sans-serif;color:#dbdee1;font-size:15px;line-height:1.45;
    animation:mh-in .16s ease-out;transform-origin:bottom right}
  #mh-panel.mh-win{inset:auto;top:60px;right:80px;width:620px;max-width:calc(100vw - 40px);height:82vh;
    border:1px solid #1e1f22;border-radius:14px;box-shadow:0 12px 36px rgba(0,0,0,.6);overflow:hidden}
  #mh-panel.mh-win .mh-hd{cursor:move;padding:10px 14px}
  #mh-panel.mh-win .mh-body{padding:14px}
  #mh-panel.mh-win .mh-nav{font-size:13px;padding:4px 8px}
  #mh-panel .mh-nav{color:#dbdee1;background:#2b2d31}
  #mh-panel .mh-nav:hover{background:#5865f2}
  @keyframes mh-in{from{opacity:0;transform:scale(.97)}to{opacity:1;transform:none}}
  #mh-panel.mh-hidden{display:none}
  #mh-panel .mh-hd{display:flex;align-items:center;gap:10px;padding:12px 24px;border-bottom:1px solid #1e1f22;user-select:none;background:#232428}
  #mh-panel .mh-hd .mh-title{font-weight:700;font-size:18px;flex:1}
  #mh-panel .mh-hd .mh-acc{font-size:13px;background:#1e1f22;padding:3px 10px;border-radius:12px;color:#b5bac1;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #mh-panel .mh-ic{background:none;border:0;color:#b5bac1;cursor:pointer;font-size:16px;padding:4px 10px;border-radius:6px;font-family:inherit}
  #mh-panel .mh-ic:hover{background:#3f4147;color:#fff}
  #mh-panel .mh-body{flex:1;overflow-y:auto;padding:20px 28px 40px}
  #mh-panel .mh-body > *{max-width:1400px;margin-left:auto;margin-right:auto}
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
  #mh-panel .mh-btn{background:#5865f2;color:#fff;border:0;border-radius:8px;padding:10px 6px;font-size:15px;cursor:pointer;font-family:inherit}
  #mh-panel .mh-btn:hover{filter:brightness(.88)}
  #mh-panel .mh-btn.gray{background:#4e5058}
  #mh-panel .mh-btn.green{background:#248046}
  #mh-panel .mh-btn.red{background:#da373c}
  #mh-panel .mh-btn.gold{background:#b8860b}
  #mh-panel .mh-btn:disabled{opacity:.4;cursor:default;filter:none}
  #mh-panel .mh-stop{display:none;margin-top:8px;width:100%}
  #mh-panel.mh-rolling .mh-stop{display:block}
  #mh-panel.mh-rolling .mh-body .mh-btn:not(.mh-stop){opacity:.4;pointer-events:none}
  #mh-panel .mh-status{font-size:14px;color:#b5bac1;min-height:20px;margin-top:6px}
  #mh-panel .mh-card{background:#313338;border-radius:10px;padding:12px 14px;margin-bottom:8px}
  #mh-panel .mh-row{display:flex;justify-content:space-between;align-items:center;gap:10px}
  #mh-panel .mh-muted{color:#949ba4;font-size:13px}
  #mh-panel .mh-big{font-size:26px;font-weight:700;color:#fff}
  #mh-panel .mh-ka{color:#f0b232;font-weight:700;white-space:nowrap;font-size:16px}
  #mh-panel .mh-hi{background:#3d3418 !important}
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
  #mh-panel .mh-cover{width:96px;height:128px}
  #mh-panel .mh-own{background:#2a3a30 !important;border-color:#2f5a3c}
  #mh-panel .mh-timers{margin-bottom:12px}
  #mh-panel .mh-chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
  #mh-panel .mh-chip{background:#2b2d31;border-radius:8px;padding:8px 10px}
  #mh-panel .mh-chip-l{font-size:12.5px;color:#949ba4}
  #mh-panel .mh-chip-v{font-size:17px;font-weight:700;color:#f2f3f5;margin-top:2px;font-variant-numeric:tabular-nums}
  #mh-panel .mh-chip-s{font-size:12px;color:#949ba4;margin-top:1px;font-variant-numeric:tabular-nums}
  #mh-panel .mh-ok{color:#3ba55d}
  #mh-panel .mh-back{font-size:30px;line-height:1;padding:0 12px 4px;font-weight:700}
  #mh-panel .mh-homebtn{font-size:20px;padding:2px 10px}
  #mh-panel .mh-tag{font-size:12px;color:#949ba4;background:#2b2d31;border-radius:6px;padding:4px 8px;white-space:nowrap}
  #mh-panel .mh-rk{display:inline-block;min-width:44px;color:#f0b232;font-weight:800;margin-right:6px;font-variant-numeric:tabular-nums}
  #mh-panel .mh-marry{background:#eb459e;font-weight:700;margin-top:3px}
  #mh-panel .mh-marry:hover{background:#c13584 !important}
  #mh-panel .mh-ico{width:1.15em;height:1.15em;vertical-align:-.2em;display:inline-block}
  #mh-panel .mh-tile .i .mh-ico{width:34px;height:34px}

  #mh-panel .mh-refresh{font-size:16px;padding:4px 10px}
  #mh-panel .mh-chk{background:#248046;color:#fff;font-size:14px;font-weight:700}
  #mh-panel .mh-chk:hover{background:#1a6334}
  #mh-panel .mh-taken{opacity:.75}
  #mh-panel .mh-del:hover{background:#da373c !important}
  #mh-panel .mh-go{background:#248046;font-size:14px;font-weight:700;padding:5px 12px}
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

  function toast(msg) {
    let t = document.getElementById('mh-toast');
    if (!t) { t = document.createElement('div'); t.id = 'mh-toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(t._h);
    t._h = setTimeout(() => (t.style.opacity = '0'), 2200);
  }

  let panel = null;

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
  const TITLES = { home: 'Mudae 小助手', roll: '🃏 抽卡', bag: BAG_ICON + ' 背包', up: '⬆️ 能力提升', daily: '📅 每日 / 計時', overview: '📊 帳號總覽', settings: '⚙️ 設定', query: '🔍 查詢', wish: '🌠 祈願', rank: '🏆 排行榜', series: '📚 作品', debug: '🔧 除錯' };

  // ---------- 各畫面 ----------
  const btn = (label, act, arg = '', cls = '') =>
    `<button class="mh-btn ${cls}" data-act="${act}" data-arg="${esc(arg)}">${esc(label)}</button>`;

  const fmtLeft = (ms) => {
    const sec = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
  };
  // 有倒數就顯示倒數，時間到或現在就可以 → 顯示「可以」
  const CHIP_LABEL = { daily: '領取', dk: '領取', rt: '重置 claim', rolls: '重置抽卡' };
  const chipBtn = (cmd, field) => `<button class="mh-mini mh-go" data-act="chipCmd" data-arg="${esc(cmd)}|${field}" title="${esc(cmd)}">▶ ${CHIP_LABEL[field] || esc(cmd)}</button>`;
  const cd = (deadline, nowOk, okText = '✅ 可以', cmd = '', field = '') => {
    const ok = cmd ? chipBtn(cmd, field) : `<span class="mh-ok">${okText}</span>`;
    if (nowOk || (deadline && deadline <= Date.now())) return ok;
    if (!deadline) return '<span class="mh-muted">—</span>';
    return `<span class="mh-cd" data-t="${deadline}" data-done="${esc(okText)}"${cmd ? ` data-btn="${esc(cmd)}|${field}"` : ''}>${fmtLeft(deadline - Date.now())}</span>`;
  };
  function timersCard() {
    const acc = currentAccount();
    const a = db.accounts[acc];
    const t = a?.tu;
    const chip = (icon, label, val, sub = '') =>
      `<div class="mh-chip"><div class="mh-chip-l">${icon} ${label}</div><div class="mh-chip-v">${val}</div>${sub ? `<div class="mh-chip-s">${sub}</div>` : ''}</div>`;
    const chips = t ? [
      chip('💍', 'Claim', t.claimNow ? '<span class="mh-ok">✅ 可領取</span>'
          : t.claimReset ? `<span class="mh-cd" data-t="${t.claimReset}" data-done="✅ 可領取">${fmtLeft(t.claimReset - Date.now())}</span>`
          : '<span class="mh-muted">已結婚</span>',
        t.claimNow
          ? (t.claimReset ? `重置 <span class="mh-cd" data-t="${t.claimReset}" data-done="已重置">${fmtLeft(t.claimReset - Date.now())}</span>` : '')
          : (t.rtNow || (t.rtAt && t.rtAt <= Date.now())) ? chipBtn('$rt', 'rt')
          : t.rtAt ? `$rt 冷卻 <span class="mh-cd" data-t="${t.rtAt}" data-btn="$rt|rt">${fmtLeft(t.rtAt - Date.now())}</span>`
          : '<span class="mh-muted">$rt 冷卻中（按 🔄 看剩多久）</span>'),
      chip('🃏', '抽卡', t.rolls != null ? `剩 <b>${t.rolls}</b> 次${t.rolls === 0 && t.rollStock && !t.rollsSent ? ' ' + chipBtn('$rolls', 'rolls') : ''}` : '—',
        t.rollReset ? `重置 <span class="mh-cd" data-t="${t.rollReset}" data-done="已重置">${fmtLeft(t.rollReset - Date.now())}</span>` : ''),
      chip('📅', '每日獎勵', t.dailySent ? '<span class="mh-muted">已送出</span>' : cd(t.dailyNow ? null : t.dailyAt, t.dailyNow, '✅ 可領', '$daily', 'daily')),
      chip('💎', '每日 Kakera', t.dkSent ? '<span class="mh-muted">已送出</span>' : cd(t.dkNow ? null : t.dkAt, t.dkNow, '✅ 可領', '$dky', 'dk')),
      chip('✨', 'Kakera', t.power != null ? `${t.power}%` : cd(t.kakNow ? null : t.kakAt, t.kakNow, '✅ 可領取'),
        t.cost ? `每次 ${t.cost}%` : ''),
    ].join('') : '<div class="mh-muted" style="padding:6px 2px">還沒有資料，按右上的 🔄 更新。</div>';
    return `
      <div class="mh-card mh-timers">
        <div class="mh-row" style="margin-bottom:8px">
          <div><b style="font-size:16px">${esc(acc)}</b>
            <span class="mh-ka" style="margin-left:10px">${fmt(a?.kakera)} ka</span>
            ${t?.rollStock ? `<span class="mh-muted" style="margin-left:10px">🎟 重置券 ${t.rollStock}</span>` : ''}</div>
          <div class="mh-row" style="gap:8px">
            <span class="mh-muted">${t ? `上次更新：${timeAgo(t.at)}` : ''}</span>
            <button class="mh-mini mh-refresh" data-act="tuRefresh" title="重新整理（$tu）">🔄</button>
          </div>
        </div>
        <div class="mh-chips">${chips}</div>
      </div>`;
  }
  setInterval(() => {
    document.querySelectorAll('#mh-panel .mh-cd[data-t]').forEach((el) => {
      const left = +el.dataset.t - Date.now();
      if (left > 0) el.textContent = fmtLeft(left);
      else if (el.dataset.btn) {
        const [cmd, field] = el.dataset.btn.split('|');
        el.outerHTML = chipBtn(cmd, field);
      } else { el.textContent = el.dataset.done || '✅'; el.classList.add('mh-ok'); el.removeAttribute('data-t'); }
    });
  }, 1000);

  // ===== 不用按 $tu 也會自己更新的狀態 =====
  function refreshTimers() {
    const el = document.querySelector('#mh-panel .mh-timers');
    if (el) el.outerHTML = timersCard();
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
    if (accName === currentAccount()) { refreshTimers(); toast('💍 結婚成功！Claim 進入冷卻'); }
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

  function accSelect() {
    const names = new Set(Object.keys(db.accounts));
    names.add(currentAccount());
    if (!state.viewAcc) state.viewAcc = currentAccount();
    names.add(state.viewAcc);
    return `<select data-bind="viewAcc">${[...names].map((n) =>
      `<option value="${esc(n)}" ${n === state.viewAcc ? 'selected' : ''}>${esc(n)}${n === currentAccount() ? '（目前）' : ''}</option>`).join('')}</select>`;
  }

  const views = {
    home() {
      const tiles = [
        ['roll', '🃏', '抽卡', '單抽、連抽、抽卡紀錄'],
        ['bag', BAG_ICON, '背包', '後宮角色、價值統計'],
        ['wish', '🌠', '祈願', 'Wish／Like 清單、刪除'],
        ['rank', '🏆', '排行榜', '全 Mudae 角色人氣排名'],
        ['up', '⬆️', '能力提升', '徽章等級、升級花費'],
      ];
      const a = db.accounts[currentAccount()];
      return `
        ${timersCard()}
        <div class="mh-tiles">${tiles.map(([v, i, t, d]) =>
          `<div class="mh-tile" data-act="go" data-arg="${v}"><div class="i">${i}</div><div class="t">${t}</div><div class="d">${d}</div></div>`).join('')}
        </div>`;
    },

    roll() {
      const hv = settings.highValue;
      const rolls = db.rolls.slice(0, 30);
      return `
        ${timersCard()}
        <div class="mh-sec">單抽</div>
        <div class="mh-grid">
          ${btn('$wa 女角', 'send', '$wa')}${btn('$ha 男角', 'send', '$ha')}${btn('$ma 混合', 'send', '$ma')}
          ${btn('$wg 遊戲女', 'send', '$wg')}${btn('$hg 遊戲男', 'send', '$hg')}${btn('$mg 遊戲混', 'send', '$mg')}
        </div>
        <div class="mh-sec">連抽 ×${rollsLeft() ?? settings.rollCount}${rollsLeft() == null ? '（按 🔄 更新後會照剩餘次數抽）' : '（剩餘次數全部抽完）'}</div>
        <div class="mh-grid">
          ${btn('連抽 $wa', 'multi', '$wa', 'green')}${btn('連抽 $ha', 'multi', '$ha', 'green')}${btn('連抽 $ma', 'multi', '$ma', 'green')}
        </div>
        <button class="mh-btn red mh-stop" data-act="stop">■ 停止連抽（Esc）</button>
        <div class="mh-status" id="mh-rollstatus">${esc(rollStatus)}</div>
        <div class="mh-sec mh-row"><span>最近抽到（≥ ${hv} ka 會標金色）</span><a data-act="clearRolls" style="cursor:pointer;color:#949ba4">清除</a></div>
        <div class="mh-list" id="mh-rolllist"></div>
        </div>`;
    },

    bag() {
      const isCur = state.viewAcc === currentAccount();
      const a = db.accounts[state.viewAcc];
      const chars = haremChars(a);
      const total = chars.reduce((s, c) => s + (c.value || 0), 0);
      return `
        ${timersCard()}
        <div class="mh-muted" style="margin:-2px 2px 8px">背包更新：${timeAgo(a?.harem?.at)}</div>
        <div class="mh-grid" style="grid-template-columns:1fr">
          ${dmBtn('harem', '$mmkrs', '📨 私訊讀取背包（$mmkrs）')}
        </div>
        <div class="mh-muted" id="mh-enrich">${enrichText()}</div>
        ${isCur ? '' : '<div class="mh-muted" style="margin-top:4px">讀取只能用在「目前」帳號。</div>'}
        <div class="mh-grid g2" style="margin-top:8px">
          <div class="mh-card"><div class="mh-muted">角色數</div><div class="mh-big">${fmt(chars.length)}</div></div>
          <div class="mh-card"><div class="mh-muted">總價值</div><div class="mh-big mh-ka">${fmt(total)}</div></div>
        </div>
        <div class="mh-row" style="margin:8px 0 4px">
          <input type="text" data-bind="bagSearch" placeholder="搜尋角色…" value="${esc(state.bagSearch)}" style="flex:1">
          <select data-bind="bagSort">
            <option value="value" ${state.bagSort === 'value' ? 'selected' : ''}>價值高→低</option>
            <option value="rank" ${state.bagSort === 'rank' ? 'selected' : ''}>排名</option>
            <option value="name" ${state.bagSort === 'name' ? 'selected' : ''}>名稱</option>
            <option value="orig" ${state.bagSort === 'orig' ? 'selected' : ''}>原本順序</option>
          </select>
        </div>
        <div class="mh-list" id="mh-baglist"></div>`;
    },

    up() {
      const isCur = state.viewAcc === currentAccount();
      const a = db.accounts[state.viewAcc];
      const bal = a?.kakera;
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
      return `
        ${timersCard()}
        <div class="mh-muted" style="margin:-2px 2px 8px">能力資料更新：${timeAgo(a?.kakeraAt)}</div>
        <div class="mh-card mh-row">
          <div><div class="mh-muted">kakera 餘額</div><div class="mh-big mh-ka">${fmt(bal)}</div></div>
          ${btn('🔄 更新（$kakera）', 'upRefresh', '', isCur ? '' : 'gray')}
        </div>
        ${rows}
        <div class="mh-muted" style="margin-top:6px">升級要花 kakera，按下去會先問你確認。升完記得再按一次「更新」。</div>`;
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
      const inDm = location.pathname.startsWith('/channels/@me');
      const sdLine = sd
        ? `伺服器資料：已讀 ${readPages}/${sd.total} 頁 · ${timeAgo(sd.at)}${sd.rollable ? ` · ${sd.claimed}/${sd.rollable} 個已被 claim` : ''}`
        : '還沒有伺服器資料（誰擁有、遊戲排名）→ 按下面「私訊讀取伺服器資料」';
      const zhName = seriesZhOf(inf.name);
      const cover = inf.image && !inf.image.includes('none.png') ? `<img data-src="${esc(absUrl(inf.image))}" data-full="${esc(absUrl(inf.image))}">` : '';
      const missing = st.chars.filter((c) => infoOf(c.name)?.src !== 'v2').length;
      return `
        <div class="mh-card mh-row" style="align-items:flex-start;gap:14px">
          <div class="mh-thumb mh-cover">${cover}</div>
          <div style="flex:1;min-width:0">
            <div style="font-size:19px;font-weight:700;color:#fff">${esc(zhName || inf.name)}</div>
            ${zhName ? `<div class="mh-muted">${esc(inf.name)}</div>` : ''}
            <div class="mh-muted" style="margin-top:6px">共 ${fmt(inf.characters)} 個角色 · 作品排名 #${fmt(inf.rank)}</div>
            <div style="margin-top:4px">${st.loading ? `載入中 ${st.chars.length}/${fmt(inf.characters)}…` : `已載入 ${st.chars.length} 個`}，<span style="color:#3ba55d;font-weight:700">你擁有 ${ownCount} 個</span></div>
            <div class="mh-muted" style="margin-top:4px">${esc(sdLine)}</div>
            ${sd && readPages < sd.total ? '<div class="mh-muted">只讀到部分頁面，用「私訊讀取」可以一次讀完。</div>' : ''}
          </div>
        </div>
        <div class="mh-grid">
          ${dmBtn('series', `$imaors ${inf.name}`, '📨 私訊讀取伺服器資料（$imaors）')}
        </div>
        <div class="mh-row" style="margin-top:8px;gap:6px;flex-wrap:wrap">
          ${[['all', '全部'], ['mine', '我擁有的'], ['claimed', '已被 claim'], ['free', '還沒被 claim']].map(([v, t]) =>
            `<button class="mh-btn ${st.filter === v ? '' : 'gray'}" data-act="seriesFilter" data-arg="${v}" style="flex:1">${t}</button>`).join('')}
        </div>
        <div class="mh-muted" id="mh-enrich">${enrichText()}</div>
        <input type="text" data-bind="seriesSearch" placeholder="在這部作品裡搜尋…" value="${esc(st.search)}" style="margin:8px 0 4px">
        <div class="mh-list" id="mh-serieslist"></div>
        <div class="mh-muted" style="margin-top:6px">圖片與完整清單來自 mudae.net；擁有者和遊戲排名來自這個伺服器的 Mudae 訊息。「還沒被 claim」只算已讀到伺服器資料的角色。</div>`;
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
        return `<button class="mh-btn ${wishState.tab === k ? '' : 'gray'}" data-act="wishTab" data-arg="${k}">${label}${n != null ? `（${n}）` : ''}</button>`;
      };
      return `
        <div class="mh-grid g2">${tabBtn('wish', '⭐ Wish 清單')}${tabBtn('like', '❤ Like 清單')}</div>
        <div class="mh-muted" style="margin:6px 2px 10px">
          ${L ? `更新：${timeAgo(L.at)}${L.cap ? ` · 上限 ${L.cap[0]}/${L.cap[1]}` : ''}` : '還沒有資料'}
        </div>
        <div class="mh-grid g2">
          ${dmBtn(wishState.tab, LIST_CMD[wishState.tab], `📨 私訊讀取（${LIST_CMD[wishState.tab]}）`)}
          ${btn(`🧹 一鍵刪除已被抽走的（${taken.length}）`, 'listPurge', '', taken.length ? 'red' : 'gray')}
        </div>
        <div class="mh-row" style="margin-top:8px;gap:6px;flex-wrap:wrap">
          ${[['all', '全部'], ['free', '還沒被 claim'], ['taken', '被別人抽走'], ['mine', '我擁有的']].map(([v, t]) =>
            `<button class="mh-btn ${wishState.filter === v ? '' : 'gray'}" data-act="wishFilter" data-arg="${v}" style="flex:1">${t}</button>`).join('')}
        </div>
        <input type="text" data-bind="wishSearch" placeholder="搜尋…" value="${esc(wishState.search)}" style="margin:8px 0 4px">
        <div class="mh-list" id="mh-wishlist"></div>`;
    },

    rank() {
      const g = rankState.gender;
      return `
        <div class="mh-row" style="gap:6px;flex-wrap:wrap">
          ${[['', '全部'], ['female', '女角'], ['male', '男角']].map(([v, t]) =>
            `<button class="mh-btn ${g === v ? '' : 'gray'}" data-act="rankGender" data-arg="${v}" style="flex:1">${t}</button>`).join('')}
        </div>
        <div class="mh-muted" style="margin:8px 2px 6px">${(() => {
          const sd = serverTopOf(g) || serverTopOf('');
          return sd ? `伺服器資料：${timeAgo(sd.at)} · 讀到 ${fmt(sd.count)} 名（誰擁有、遊戲排名）` : '還沒有伺服器資料（誰擁有、遊戲排名）→ 按下面的私訊讀取';
        })()}</div>
        <div class="mh-grid" style="grid-template-columns:1fr">
          ${dmBtn('top', TOP_CMD[g], `📨 私訊讀取伺服器資料（${TOP_CMD[g]}）`)}
        </div>
        <div class="mh-row" style="margin-top:8px;gap:6px;flex-wrap:wrap">
          ${[['all', '全部'], ['free', '還沒被 claim'], ['taken', '被別人抽走'], ['mine', '我擁有的']].map(([v, t]) =>
            `<button class="mh-btn ${rankState.filter === v ? '' : 'gray'}" data-act="rankFilter" data-arg="${v}" style="flex:1">${t}</button>`).join('')}
        </div>
        <input type="text" data-bind="rankSearch" placeholder="在已載入的排名裡搜尋…" value="${esc(rankState.search)}" style="margin:8px 0 4px">
        <div class="mh-list" id="mh-ranklist"></div>
        <div class="mh-muted" style="margin-top:6px">圖片和名次來自 mudae.net；「誰擁有」和「遊戲 #名次」來自這個伺服器的 $top。篩選只算已讀到伺服器資料的角色。</div>`;
    },

    query() {
      const hist = db.queries || [];
      return `
        <label>查角色（$im）</label>
        <div class="mh-row"><input type="text" data-q="im" placeholder="例如：Kana Arima"
          style="flex:1">${btn('查詢', 'qIm')}</div>
        <label>查作品（顯示成跟背包一樣的清單）</label>
        <div class="mh-row"><input type="text" data-q="ser" placeholder="例如：Oshi no Ko、推しの子"
          style="flex:1">${btn('查詢', 'qSer')}</div>
        <div class="mh-muted" style="margin-top:6px">要在有 Mudae 的頻道裡查。結果會跳出視窗顯示，有好幾頁的話可以在視窗裡翻頁。</div>
        ${hist.length ? `<div class="mh-sec">最近查過</div>
          <div class="mh-grid g2">${hist.map((h) => btn(h, 'qRaw', h, 'gray')).join('')}</div>` : ''}
        <div class="mh-muted" style="margin-top:8px">小技巧：在「背包」裡點角色名稱可以直接 $im，點作品名稱可以直接打開那部作品的角色清單。</div>`;
    },

    settings() {
      return `
        <label>帳號名稱（留空 = 自動偵測：<b>${esc(detectAccount() || '偵測不到')}</b>）</label>
        <input type="text" data-set="accountOverride" value="${esc(settings.accountOverride)}" placeholder="例如：帳號一">
        <div class="mh-muted">切換 Discord 帳號後，如果自動偵測的名字不對，就在這裡手動填。每個名字會分開存資料。</div>
        <label>連抽次數（沒有 $tu 資料時才用這個）</label><input type="number" min="1" max="30" data-set="rollCount" value="${settings.rollCount}">
        <div class="mh-grid g2">
          <div><label>連抽間隔下限（毫秒）</label><input type="number" min="1000" data-set="rollDelayMin" value="${settings.rollDelayMin}"></div>
          <div><label>連抽間隔上限（毫秒）</label><input type="number" min="1000" data-set="rollDelayMax" value="${settings.rollDelayMax}"></div>
        </div>
        <label>介面大小</label>
        <select data-set="uiZoom">${[80, 90, 100, 115, 130, 150].map((z) =>
          `<option value="${z}" ${Number(settings.uiZoom) === z ? 'selected' : ''}>${z}%</option>`).join('')}</select>
        <label>抽卡紀錄標金色的門檻（ka）</label><input type="number" min="0" data-set="highValue" value="${settings.highValue}">
        <div class="mh-sec">資料</div>
        <div class="mh-grid">
          ${btn('匯出備份', 'exportJson', '', 'gray')}${btn('匯入備份', 'importJson', '', 'gray')}${btn('清除全部', 'clearAll', '', 'red')}
        </div>
        <textarea id="mh-import" rows="3" placeholder="匯入：把備份的 JSON 貼在這裡，再按「匯入備份」" style="margin-top:6px"></textarea>
        <div class="mh-sec">疑難排解</div>
        ${btn('🔧 查看最近讀到的訊息原文', 'go', 'debug', 'gray')}`;
    },

    debug() {
      return `
        <div class="mh-muted" style="margin-bottom:6px">背包或能力資料讀不到時，先按「重新掃描」，再把下面的內容全選複製給 Claude。</div>
        ${btn('🔍 重新掃描畫面', 'rescan', '', 'gray')}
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
      const u = img.dataset.src;
      if (thumbCache.has(u)) { img.src = thumbCache.get(u); img.removeAttribute('data-src'); }
      else thumbIO.observe(img);
    });
  }
  function fetchThumb(u) {
    if (thumbCache.has(u)) return Promise.resolve(thumbCache.get(u));
    if (thumbPending.has(u)) return thumbPending.get(u);
    const job = gm({ method: 'GET', url: u, responseType: 'blob' })
      .then((r) => { const b = URL.createObjectURL(r.response); thumbCache.set(u, b); return b; })
      .finally(() => thumbPending.delete(u));
    thumbPending.set(u, job);
    return job;
  }
  function pumpThumbs() {
    if (fgBusy > 0) { setTimeout(pumpThumbs, 200); return; }
    while (thumbActive < 6 && thumbQueue.length) {
      const img = thumbQueue.shift();
      const u = img.dataset.src;
      if (!u || !img.isConnected) continue;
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
      const ownerHtml = own ? `<div class="mh-ownby">✔ ${esc(own.join('、'))}</div>`
        : mineByServer ? `<div class="mh-ownby">✔ ${esc(sc.owner)}</div>`
        : sc?.owner ? `<div class="mh-owner">💞 ${esc(sc.owner)}</div>`
        : sc ? '<div class="mh-free">還沒被 claim</div>' : '';
      const title = i?.zh || c.name;
      const orig = i?.zh ? c.name : (i?.native || (String(c.aliases || '').split('|').map((x) => x.trim())
        .find((x) => /[\u3040-\u30ff]/.test(x)) || ''));
      const thumb = c.image && !c.image.includes('none.png')
        ? `<img data-src="${esc(thumbUrl(c.image))}" data-full="${esc(absUrl(c.image))}">` : '';
      return `<div class="mh-item mh-char ${own || mineByServer ? 'mh-own' : ''}">
        <div class="mh-thumb">${thumb}</div>
        <div style="min-width:0;flex:1">
          <div class="n"><a data-act="imChar" data-arg="${esc(c.name)}" class="mh-link" title="$im ${esc(c.name)}">${esc(title)}</a>
            ${sc ? `<span class="mh-muted" title="遊戲內排名（mudae.net 上是 #${fmt(c.rank)}）">#${fmt(sc.rank)}</span>`
              : `<span class="mh-muted" title="mudae.net 排名">#${fmt(c.rank)}</span>`}</div>
          <div class="mh-muted n">${esc(orig)}${orig && c.gender ? ' · ' : ''}${esc({ Female: '女', Male: '男' }[c.gender] || c.gender || '')}</div>
          ${ownerHtml}
        </div>
        <div style="text-align:right;flex:none">
          ${own || mineByServer ? '' : wlButtons(c.name)}
        </div></div>`;
    }).join('') : `<div class="mh-muted">${{ mine: '你的帳號裡還沒有這部作品的角色。', claimed: '還沒讀到伺服器資料，或沒有人 claim。', free: '還沒讀到伺服器資料，或全部都被 claim 了。' }[f] || '沒有符合的角色。'}</div>`;
    loadThumbs(el);
  }

  function refreshList() {
    if (state.view === 'bag') renderBagList();
    else if (state.view === 'series') renderSeriesList();
    else if (state.view === 'wish') renderWishList();
    else if (state.view === 'roll') renderRollList();
    else if (state.view === 'rank') renderRankList();
  }

  // =====================================================================
  //  祈願：Wish / Like 清單
  // =====================================================================
  const wishState = { tab: 'wish', filter: 'all', search: '' };
  const LIST_CMD = { wish: '$wlos', like: '$llos' };          // o = 顯示擁有者、s = 私訊
  const LIST_RM = { wish: '$wishremove', like: '$likeremove' };
  const listsOf = (acc) => {
    db.lists = db.lists || {};
    db.lists[acc] = db.lists[acc] || { wish: null, like: null };
    return db.lists[acc];
  };

  // 實際格式：
  //   Wish：「user's Wishlist - 13/13 $wl, 1/1 $sw」、「角色 ❌ => 擁有者」、「角色 ✅ => user ⭐」
  //   Like：「user · Liked Characters」、「1 - 角色 💞 => 擁有者 ~ 作品」、「10 - 角色 ~ 作品」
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
      if (/^page\s*\d|^avg|^total|^top\s*\d|\bka\b|:kakera/i.test(line)) continue;
      // 作品：「 ~ 作品名」
      let series = '';
      const sm = /\s~\s(.+)$/.exec(line);
      if (sm) { series = clean(sm[1]); line = line.slice(0, sm.index); }
      // 擁有者：「=> 名字」
      let owner = '';
      const om = /\s*=>\s*(.+)$/.exec(line);
      if (om) { owner = clean(om[1]); line = line.slice(0, om.index); }
      const claimedMark = /💞|💍|✅|❌/.test(line);
      // 開頭的順序編號「1 - 」或排名「#433 - 」
      const rm = /^#\s?([\d,]+)\s*[-–.]\s*/.exec(line);
      line = line.replace(/^#?\s?[\d,]+\s*[-–.]\s+/, '');
      const name = clean(line);
      if (!name || name.length > 80 || /[:：]$/.test(name)) continue;
      out.push({ name, series, owner, claimed: !!owner || claimedMark, rank: rm ? toNum(rm[1]) : null, raw: raw.trim() });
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
    const L = listsOf(acc);
    L[kind] = { chars: all, cap, at: Date.now() };
    save();
    return all.length;
  }

  // =====================================================================
  //  私訊流程：私訊讀取 → 前往私訊（自動讀取）→ 回到頻道
  // =====================================================================
  const dmFlow = { active: false, kind: '', since: 0, acc: '', series: '', done: false, count: 0 };
  const DM_LABEL = { harem: '背包', series: '伺服器資料', wish: 'Wish 清單', like: 'Like 清單', top: '排行榜伺服器資料' };

  function dmBtn(kind, cmd, idleLabel) {
    const f = dmFlow;
    const mine = f.active && f.kind === kind;
    if (mine && f.done) return btn(`↩ 回到 Mudae 頻道（已讀取 ${f.count} 個）`, 'dmBack', '', '');
    if (mine && isDm()) return '<button class="mh-btn gray" disabled>⏳ 正在讀取私訊…</button>';
    if (mine) return btn('📨 前往 Mudae 私訊', 'dmGo', '', 'green');
    if (isDm()) return btn('↩ 回到 Mudae 頻道', 'dmBack', '', 'gray');
    return btn(idleLabel, 'dmStart', `${kind}|${cmd}`, 'green');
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
    else if (f.kind === 'series') n = scanSeriesDm(f.series, f.since);
    else if (f.kind === 'top') n = scanTopDm(f.gender || '', f.since);
    else n = scanListDm(f.kind, f.since);
    if (!n) return;
    f.done = true;
    f.count = n;
    acct(f.acc).dmPath = location.pathname;
    save();
    toast(`已讀取${DM_LABEL[f.kind]}：${n} 個，按「回到 Mudae 頻道」回去`);
    render();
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
    el.innerHTML = chars.length ? chars.map((c) => {
      const i = infoOf(c.name);
      const title = i?.zh || c.name;
      const sub = [i?.zh ? c.name : (i?.native || ''), i?.seriesZh || i?.series || c.series].filter(Boolean).join(' · ');
      const thumb = i?.img ? `<img data-src="${esc(i.img)}" data-full="${esc(i.imgFull || i.img)}">` : '';
      const st = isMine(c) ? `<div class="mh-ownby">✔ 你擁有${c.owner ? `（${esc(c.owner)}）` : ''}</div>`
        : c.owner ? `<div class="mh-owner">💞 被 ${esc(c.owner)} 抽走了</div>`
        : c.claimed ? '<div class="mh-owner">💞 已被抽走</div>'
        : '<div class="mh-free">還沒被 claim</div>';
      return `<div class="mh-item mh-char ${c.claimed && !isMine(c) ? 'mh-taken' : ''}">
        <div class="mh-thumb">${thumb}</div>
        <div style="min-width:0;flex:1">
          <div class="n"><a data-act="imChar" data-arg="${esc(c.name)}" class="mh-link">${esc(title)}</a>
            ${c.rank ? `<span class="mh-muted">#${fmt(c.rank)}</span>` : ''}</div>
          <div class="mh-muted n">${esc(sub)}</div>
          ${st}
        </div>
        <div style="text-align:right;flex:none">
          <button class="mh-mini mh-del" data-act="listRemove" data-arg="${esc(c.name)}" title="${LIST_RM[wishState.tab]} ${esc(c.name)}">🗑 刪除</button>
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
      const g = rankState.gender ? `&genders[]=${rankState.gender}` : '';
      const j = await fg(() => gmJson({ method: 'GET', url: `${MUDAE}/api/search?type=character${g}&page=${p}`, timeout: 10000 }));
      if (rankState.gender !== myRun) return;
      const have = new Set(rankState.chars.map((c) => c.idChar));
      rankState.chars.push(...(j.results || []).filter((c) => !have.has(c.idChar)));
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

  const TOP_CMD = { '': '$topos', female: '$topwos', male: '$tophos' };   // o = 擁有者、s = 私訊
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
      chars[name.toLowerCase()] = { rank: l.rank, owner: l.owner };
    }
    db.serverTop = db.serverTop || {};
    db.serverTop[gender || 'all'] = { at: Date.now(), chars, count: Object.keys(chars).length };
    save();
    return Object.keys(chars).length;
  }

  const MEDAL = { 1: '🥇', 2: '🥈', 3: '🥉' };
  let rankIO = null;
  function renderRankList() {
    const el = document.getElementById('mh-ranklist');
    if (!el) return;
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
      return `<div class="mh-item mh-char ${own ? 'mh-own' : ''}">
        <div class="mh-thumb">${thumb}</div>
        <div style="min-width:0;flex:1">
          <div class="n"><span class="mh-rk">${MEDAL[c.rank] || '#' + fmt(c.rank)}</span>
            <a data-act="imChar" data-arg="${esc(c.name)}" class="mh-link" title="$im ${esc(c.name)}">${esc(title)}</a></div>
          <div class="mh-muted n">${[orig ? esc(orig) : '', serShow ? `<a data-act="imaSeries" data-arg="${esc(c.series)}" class="mh-link" title="查看《${esc(c.series)}》的所有角色">${esc(serShow)}</a>` : '',
            esc({ Female: '女', Male: '男' }[c.gender] || '')].filter(Boolean).join(' · ')}</div>
          ${own ? `<div class="mh-ownby">✔ ${esc(own.join('、'))}</div>`
            : sc?.owner ? `<div class="mh-owner">💞 ${esc(sc.owner)}</div>`
            : sc ? '<div class="mh-free">還沒被 claim</div>' : ''}
        </div>
        <div style="text-align:right;flex:none">
          ${sc?.rank ? `<div class="mh-muted" title="這個伺服器 Mudae 裡的排名">遊戲 #${fmt(sc.rank)}</div>` : ''}
          ${own ? '' : wlButtons(c.name)}
        </div></div>`;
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
      ${w ? '<span class="mh-tag">⭐ 已 Wish</span>' : `<button class="mh-mini" data-act="wishChar" data-arg="${esc(name)}" title="$wish ${esc(name)}">⭐ Wish</button>`}
      ${l ? '<span class="mh-tag">❤ 已 Like</span>' : `<button class="mh-mini" data-act="likeChar" data-arg="${esc(name)}" title="$like ${esc(name)}">❤ Like</button>`}
    </div>`;
  }

  // 抽到的卡片：跟背包一樣的呈現
  function renderRollList() {
    const el = document.getElementById('mh-rolllist');
    if (!el) return;
    const hv = Number(settings.highValue) || 100;
    const rolls = db.rolls.slice(0, 30);
    const mine = myNames();
    el.innerHTML = rolls.length ? rolls.map((r) => {
      const i = infoOf(r.name);
      const title = i?.zh || r.name;
      const orig = i?.zh ? r.name : (i?.native || '');
      const mudaeSeries = i?.series || r.series;
      const serShow = i?.seriesZh || mudaeSeries || '';
      const serLink = serShow
        ? `<a data-act="imaSeries" data-arg="${esc(mudaeSeries)}" class="mh-link" title="查看《${esc(mudaeSeries)}》的所有角色">${esc(serShow)}</a>` : '';
      const sub = [orig ? esc(orig) : '', serLink].filter(Boolean).join(' · ');
      const thumb = i?.img ? `<img data-src="${esc(i.img)}" data-full="${esc(i.imgFull || i.img)}">` : '';
      const st = r.owner
        ? (mine.has(r.owner.toLowerCase()) ? `<div class="mh-ownby">✔ ${esc(r.owner)}</div>` : `<div class="mh-owner">💞 ${esc(r.owner)}</div>`)
        : (Date.now() - (r.at || 0) < 3 * 60 * 1000
          ? `<button class="mh-mini mh-marry" data-act="marry" data-arg="${esc(r.id)}" title="點了會幫你按這張卡下面的 claim 按鈕">💍 結婚</button>`
          : '<div class="mh-muted" style="font-size:13px">沒人 claim</div>');
      return `<div class="mh-item mh-char ${r.value >= hv ? 'mh-hi' : ''}">
        <div class="mh-thumb">${thumb}</div>
        <div style="min-width:0;flex:1">
          <div class="n"><a data-act="imChar" data-arg="${esc(i?.mudaeName || r.name)}" class="mh-link" title="$im ${esc(i?.mudaeName || r.name)}">${esc(title)}</a></div>
          <div class="mh-muted n">${sub}</div>
          ${st}
        </div>
        <div style="text-align:right;flex:none">
          <div class="mh-ka">${fmt(r.value)} ka</div>
          <div class="mh-muted">${timeAgo(r.at)}</div>
        </div></div>`;
    }).join('') : '<div class="mh-muted">還沒有紀錄。頻道裡有人抽卡就會自動出現在這裡。</div>';
    loadThumbs(el);
  }

  function renderBagList() {
    const el = document.getElementById('mh-baglist');
    if (!el) return;
    let chars = haremChars(db.accounts[state.viewAcc]).map((c, i) => ({ ...c, i }));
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
          return `<div class="mh-item mh-char" title="${esc(c.raw)}">
            <div class="mh-thumb">${thumb}</div>
            <div style="min-width:0;flex:1">
              <div class="n"><a data-act="imChar" data-arg="${esc(i?.mudaeName || c.name)}" class="mh-link" title="$im ${esc(i?.mudaeName || c.name)}">${esc(title)}</a>${c.rank ? ` <span class="mh-muted">#${fmt(c.rank)}</span>` : ''}</div>
              <div class="mh-muted n">${sub || (i ? '查無資料' : '')}</div>
            </div>
            <div style="text-align:right;flex:none">
              <div class="mh-ka">${fmt(c.value)} ka</div>
              <a data-act="fixChar" data-arg="${esc(c.name)}" class="mh-muted" style="cursor:pointer" title="查錯了？重新搜尋">✎ 修正</a>
            </div></div>`;
        }).join('')
      : `<div class="mh-muted">${db.accounts[state.viewAcc]?.harem ? '沒有符合的角色。' : '還沒有資料，按「私訊完整讀取」。'}</div>`;
    loadThumbs(el);
  }

  // 打開背包／作品時自動補資料
  let autoTimer = null;
  const autoTried = new Set();   // 這次開網頁已經自動查過的（查不到的就不重複查）
  function autoEnrich() {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => {
      if (enrich.running) return;
      let list = [];
      if (state.view === 'bag') {
        list = haremChars(db.accounts[state.viewAcc]);
      } else if (state.view === 'rank' && BGM) {
        list = rankState.chars.map((c) => ({ name: c.name, rank: c.rank, pre: c }));
      } else if (state.view === 'roll') {
        list = db.rolls.slice(0, 30).map((r) => ({ name: r.name }));
      } else if (state.view === 'wish') {
        list = (listsOf(currentAccount())[wishState.tab]?.chars || []).map((c) => ({ name: c.name, rank: c.rank }));
      } else if (state.view === 'series' && seriesState.chars.length && BGM) {
        list = seriesState.chars.map((c) => ({ name: c.name, rank: c.rank, pre: c }));
      }
      list = list.filter((c) => infoOf(c.name)?.src !== 'v2' && !autoTried.has(c.name.toLowerCase()));
      if (!list.length) return;
      list.forEach((c) => autoTried.add(c.name.toLowerCase()));
      enrichAll(list);
    }, 300);
  }

  function render() {
    if (!panel) return;
    if (state.view === 'bag' || state.view === 'up') state.viewAcc = currentAccount();
    panel.querySelector('.mh-title').innerHTML = TITLES[state.view] || '';
    panel.querySelector('.mh-back').style.visibility = state.view === 'home' ? 'hidden' : 'visible';
    panel.querySelector('.mh-homebtn').style.visibility = state.view === 'home' ? 'hidden' : 'visible';
    panel.querySelector('.mh-acc').textContent = currentAccount();
    const body = panel.querySelector('.mh-body');
    const st = body.scrollTop;
    const focused = document.activeElement?.dataset?.bind;
    body.innerHTML = views[state.view]();
    body.scrollTop = st;
    if (state.view === 'bag') renderBagList();
    if (state.view === 'series') renderSeriesList();
    if (state.view === 'wish') renderWishList();
    if (state.view === 'roll') renderRollList();
    loadThumbs(body);
    autoEnrich();
    if (focused === 'bagSearch' || focused === 'seriesSearch' || focused === 'wishSearch' || focused === 'rankSearch') {
      const inp = body.querySelector(`[data-bind="${focused}"]`);
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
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
  async function onAction(act, arg) {
    switch (act) {
      case 'go':
        navTo(arg);
        state.viewAcc = currentAccount();
        render();
        if (arg === 'rank' && !rankState.chars.length) openRank(rankState.gender);
        break;
      case 'rankGender': rankState.search = ''; openRank(arg); break;
      case 'rankFilter': rankState.filter = arg; render(); break;
      case 'home': state.view = 'home'; state.hist = []; render(); break;
      case 'back': state.view = state.hist.pop() || 'home'; render(); break;
      case 'send': sendCmd(arg); break;
      case 'multi': multiRoll(arg); render(); break;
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
        if (isDm()) { toast('請在有 Mudae 的伺服器頻道使用'); break; }
        const [cmd, field] = arg.split('|');
        if (await sendCmd(cmd)) {
          const t = db.accounts[currentAccount()]?.tu;
          if (field === 'rt') { markRtUsed(currentAccount()); toast('已用 $rt，可以再結婚一次'); break; }
          if (t) { t[`${field}Sent`] = true; save(); }
          toast(`已送出：${cmd}`);
          render();
        }
        break;
      }
      case 'wishTab': wishState.tab = arg; render(); break;
      case 'wishFilter': wishState.filter = arg; render(); break;
      case 'listScan': scanListDm(wishState.tab); render(); break;
      case 'listDm':
        if (isDm()) { toast('請在有 Mudae 的伺服器頻道使用'); break; }
        if (await sendCmd(LIST_CMD[wishState.tab])) toast('已請 Mudae 私訊你，按上面的「📨 Mudae 私訊」過去，再按「從私訊讀取」');
        break;
      case 'listRemove': {
        if (isDm()) { toast('刪除要在 Mudae 頻道送指令，按「💬 回 Mudae 頻道」'); break; }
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
        if (isDm()) { toast('刪除要在 Mudae 頻道送指令，按「💬 回 Mudae 頻道」'); break; }
        const tab = wishState.tab;
        const L = listsOf(currentAccount())[tab];
        const mine = myNames();
        const owned = ownedMap();
        const taken = (L?.chars || []).filter((c) => c.claimed && !(owned.has(c.name.toLowerCase()) || (c.owner && mine.has(c.owner.toLowerCase()))));
        if (!taken.length) { toast('沒有被抽走的角色'); break; }
        if (tab === 'wish') {
          // Mudae 內建：$wishpurge 會刪掉重複的和已被 claim 的願望
          if (!confirm(`送出 $wishpurge：刪除 Wish 清單裡已被 claim 的角色（目前讀到 ${taken.length} 個）？\n注意：你自己 claim 的願望也會一起刪掉。`)) break;
          if (await sendCmd('$wishpurge')) {
            L.chars = L.chars.filter((c) => !c.claimed);
            save();
            watchReply('$wishpurge', (text) => toast(`Mudae：${text.replace(/\s+/g, ' ').slice(0, 80)}`));
            render();
          }
        } else {
          // Like 清單沒有一鍵指令，逐一 $likeremove
          if (!confirm(`要從 Like 清單刪除 ${taken.length} 個已被別人抽走的角色嗎？\n會連續送出 ${taken.length} 個 $likeremove 指令（每個間隔約 1.5 秒）。`)) break;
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
        if (isDm()) { toast('請在有 Mudae 的伺服器頻道使用'); break; }
        const i = arg.indexOf('|');
        const kind = arg.slice(0, i), cmd = arg.slice(i + 1);
        if (await sendCmd(cmd)) {
          Object.assign(dmFlow, { active: true, kind, since: Date.now(), acc: currentAccount(), series: seriesState.info?.name || '', gender: rankState.gender, done: false, count: 0 });
          toast('Mudae 會私訊你，按「📨 前往 Mudae 私訊」');
          render();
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
      case 'marry': {
        const li = document.querySelector(`li[id$="-${arg}"]`);
        if (!li) { toast('這張卡的訊息不在畫面上了，按「縮小」回頻道找一下'); break; }
        // 這個伺服器的 Mudae 用按鈕 claim；沒有按鈕的話就點訊息下方第一個表情
        const acc = li.querySelector('[id^="message-accessories-"]');
        const all = acc ? [...acc.querySelectorAll('button, [role="button"]')] : [];
        const comps = all.filter((b) => !b.closest('article,[class*="embed"]') && !/reactionBtn|addReaction/.test(b.className));
        const target = comps[0] || all.find((b) => !/reactionBtn|addReaction/.test(b.className));
        if (!target) { toast('這張卡下面沒有可以按的 claim 按鈕'); break; }
        target.click();
        toast('💍 已送出結婚，等 Mudae 回覆');
        break;
      }
      case 'tuRefresh':
        if (isDm()) { toast('請在有 Mudae 的伺服器頻道使用'); break; }
        tuReq.at = Date.now();
        tuReq.acc = currentAccount();
        sendCmd('$tu');
        break;
      case 'seriesFilter': seriesState.filter = arg; render(); break;
      case 'seriesDmScan': scanSeriesDm(seriesState.info?.name); break;
      case 'seriesDm':
        if (await sendCmd(`$imaors ${seriesState.info?.name || ''}`)) toast('已請 Mudae 私訊你，打開私訊後按「從私訊讀取伺服器資料」');
        break;
      case 'seriesEnrich':
        enrichAll(seriesState.chars.map((c) => ({ name: c.name, rank: c.rank, pre: c })));
        break;
      case 'wishChar':
      case 'likeChar': {
        if (location.pathname.startsWith('/channels/@me')) { toast('請在有 Mudae 的伺服器頻道使用'); break; }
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
        if (location.pathname.startsWith('/channels/@me')) { toast('請在有 Mudae 的伺服器頻道按這個'); break; }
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
        const nextLv = ROMAN_S[d.level + 1];
        if (confirm(`確定花 ${fmt(d.next)} kakera，把「${currentAccount()}」的 ${b.zh}（${b.key}）升到 ${nextLv}？`)) {
          await sendCmd(b.cmd);
        }
        break;
      }

      case 'delAcc':
        if (confirm(`刪除「${arg}」的所有紀錄？`)) { delete db.accounts[arg]; save(); render(); }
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
        if (confirm('清除所有帳號資料和抽卡紀錄？（設定會保留）')) { db.accounts = {}; db.rolls = []; save(); render(); }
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
    launch.title = 'Mudae 小助手（Alt+M）';
    launch.textContent = '🎴';
    launch.addEventListener('click', togglePanel);
    document.body.appendChild(launch);

    panel = document.createElement('div');
    panel.id = 'mh-panel';
    if (!load('panelOpen', true)) panel.classList.add('mh-hidden');
    panel.innerHTML = `
      <div class="mh-hd">
        <button class="mh-ic mh-back" data-act="back" title="上一頁">‹</button>
        <button class="mh-ic mh-homebtn" data-act="home" title="主頁">🏠</button>
        <div class="mh-title"></div>
        <button class="mh-ic mh-chk" data-act="goChannel" title="回到 Mudae 頻道" style="display:none">✔ 回 Mudae 頻道</button>
        <div class="mh-acc"></div>
        <button class="mh-ic" data-act="go" data-arg="query" title="查詢角色／作品（$im、作品清單）">🔍</button>
        <button class="mh-ic" data-act="go" data-arg="settings" title="設定">⚙️</button>
        <button class="mh-ic" data-act="mode" title="切換小視窗／全螢幕"></button>
        <button class="mh-ic" data-act="close" title="收到右下角（Alt+M）">✕</button>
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
    });
    panel.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.bind === 'viewAcc') { state.viewAcc = t.value; render(); }
      if (t.dataset.bind === 'bagSort') { state.bagSort = t.value; renderBagList(); }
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
  function applyMode() {
    if (!panel) return;
    const win = load('panelMode', 'full') === 'win';
    panel.classList.toggle('mh-win', win);
    const pos = load('panelPos', null);
    if (win && pos) { panel.style.left = pos.left + 'px'; panel.style.top = pos.top + 'px'; panel.style.right = 'auto'; }
    else { panel.style.left = ''; panel.style.top = ''; panel.style.right = ''; }
    const b = panel.querySelector('[data-act="mode"]');
    if (b) b.textContent = win ? '⛶ 全螢幕' : '🗗 小視窗';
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
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && rolling) { e.preventDefault(); e.stopPropagation(); stopFlag = true; return; }
    if (e.key === 'Escape' && document.getElementById('mh-query')) { e.preventDefault(); e.stopPropagation(); closeQuery(); return; }
    if (!e.altKey || e.ctrlKey) return;
    if (e.code === 'KeyM') { e.preventDefault(); e.stopPropagation(); togglePanel(); return; }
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
