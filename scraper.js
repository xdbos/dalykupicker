// DalykuPicker timetable sync. Runs inside a tab on https://tvarkarasciai.vu.lt
// (started by the bookmarklet). It receives the individual-studies lists from the
// local receiver window, reads every subject's timetable from the faculty sites,
// and sends the results back to the receiver, which saves them to data/.
//
// Expects in scope: DP_RECEIVER (the receiver window), DP_BOOT ({ind:{autumn,spring}, config}).
(async () => {
  const RECV_ORIGIN = 'http://localhost:8765';
  const recv = DP_RECEIVER;
  const boot = DP_BOOT;
  const SEM_RANGES = {
    autumn: ['2026-08-25T00:00:00', '2027-02-01T00:00:00'],
    spring: ['2027-02-01T00:00:00', '2027-07-01T00:00:00'],
  };
  const SEM_LABEL = { autumn: 'Ruduo', spring: 'Pavasaris' };

  // ---------- progress overlay ----------
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;z-index:99999;right:16px;bottom:16px;width:360px;padding:14px 16px;background:#14213d;color:#fff;font:13px/1.45 system-ui;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.35)';
  box.innerHTML = '<b>DalykuPicker sinchronizacija</b><div id="dp-msg" style="margin:6px 0">Pradedama…</div><div style="height:6px;background:#ffffff33;border-radius:3px"><div id="dp-bar" style="height:6px;width:0;background:#fca311;border-radius:3px"></div></div>';
  document.body.appendChild(box);
  const msg = (t, frac) => {
    box.querySelector('#dp-msg').textContent = t;
    if (frac != null) box.querySelector('#dp-bar').style.width = Math.round(frac * 100) + '%';
  };

  // ---------- helpers ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function get(url, kind = 'text', tries = 3) {
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(url, { credentials: 'same-origin' });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return kind === 'json' ? await r.json() : await r.text();
      } catch (e) {
        if (i === tries - 1) throw e;
        await sleep(800 * (i + 1));
      }
    }
  }
  async function pool(items, n, fn, label) {
    let done = 0, idx = 0;
    const out = new Array(items.length);
    await Promise.all(Array.from({ length: n }, async () => {
      while (idx < items.length) {
        const i = idx++;
        try { out[i] = await fn(items[i]); } catch (e) { out[i] = { error: String(e) }; }
        done++;
        if (done % 5 === 0 || done === items.length) msg(`${label}: ${done}/${items.length}`, done / items.length);
        await sleep(60);
      }
    }));
    return out;
  }
  let saveId = 0;
  function save(name, payload) {
    if (!recv) return idb.set('out_' + name, payload); // fallback: bridge.html ferries it to the local server
    const id = ++saveId;
    return new Promise((resolve, reject) => {
      const on = ev => {
        if (ev.origin !== RECV_ORIGIN || !ev.data || ev.data.dp !== 'saved' || ev.data.id !== id) return;
        removeEventListener('message', on);
        ev.data.ok ? resolve() : reject(new Error(ev.data.error));
      };
      addEventListener('message', on);
      recv.postMessage({ dp: 'save', id, name, payload }, RECV_ORIGIN);
    });
  }
  // tiny IndexedDB key/value store: checkpoints (so a closed tab can resume) and fallback output
  const idb = (() => {
    const open = new Promise((res, rej) => { const r = indexedDB.open('dalykupicker', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = (mode, fn) => open.then(db => new Promise((res, rej) => { const t = db.transaction('kv', mode); const req = fn(t.objectStore('kv')); t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error); }));
    return { get: k => tx('readonly', st => st.get(k)), set: (k, v) => tx('readwrite', st => st.put(v, k)), del: k => tx('readwrite', st => st.delete(k)) };
  })();
  window.DP_IDB = idb;
  const parser = new DOMParser();
  const unesc = s => parser.parseFromString(s || '', 'text/html').body.textContent.replace(/\s+/g, ' ').trim();
  const strip = (s, label) => s.replace(new RegExp('^' + label + ':\\s*'), '').trim();
  const norm = s => s.toLowerCase()
    .replace(/\(individualiosios studijos\)|\(ind\.? ?stud\.?\)|\(bus\)/g, '')
    .replace(/[„“"]/g, '').replace(/\s+/g, ' ').trim();

  // ---------- faculties & semesters ----------
  msg('Skaitomi fakultetai…', 0);
  const root = parser.parseFromString(await get('/'), 'text/html');
  const facByName = {};
  for (const a of root.querySelectorAll('a')) {
    const h = a.getAttribute('href') || '';
    const m = h.match(/^\/([a-z]+)\/$/);
    const name = a.textContent.replace(/\s+/g, ' ').trim();
    if (m && name && m[1] !== 'login') facByName[name] = m[1];
  }
  const facs = {}; // code -> {name, sem:{autumn, spring}, subjects:[{slug,label,norm}]}
  for (const [name, code] of Object.entries(facByName)) {
    msg('Fakultetas ' + code + '…');
    const d = parser.parseFromString(await get(`/${code}/subjects/`), 'text/html');
    const sem = {};
    for (const f of d.querySelectorAll('form[action="/setsemester/"]')) {
      const label = f.textContent.replace(/\s+/g, ' ').trim();
      const id = +f.querySelector('[name=semester]').value;
      for (const k of ['autumn', 'spring']) if (label === '2026/2027 ' + SEM_LABEL[k]) sem[k] = id;
    }
    const subjects = [...d.querySelectorAll('a[href^="/' + code + '/subjects/"]')]
      .map(a => {
        const slug = (a.getAttribute('href').match(/\/subjects\/([^/]+)\//) || [])[1];
        const label = a.textContent.replace(/\s+/g, ' ').trim();
        return slug ? { slug, label, norm: norm(label.replace(/,[^,]*$/, '')) } : null;
      }).filter(Boolean);
    facs[code] = { name, sem, subjects };
  }

  // ---------- events ----------
  function parseEvents(json, withTitle) {
    const variants = [], vIndex = {}, events = [];
    for (const ev of (json && json.events) || []) {
      if (!ev.className) continue; // holidays / background
      const a = parser.parseFromString(ev.title, 'text/html').querySelector('a');
      const attr = n => unesc(a && a.getAttribute('data-' + n));
      const type = strip(attr('showed_type'), 'Tipas');
      const sg = strip(attr('subgroups'), 'Pogrupiai');
      const rooms = strip(attr('rooms'), 'Patalpos');
      const groups = strip(attr('groups'), 'Grupės').replace(/\s*tvarkaraštis/g, '').replace(/\s+,/g, ',').slice(0, 240);
      const title = withTitle ? attr('title') : '';
      const key = title + '|' + type + '|' + sg + '|' + groups;
      if (!(key in vIndex)) { vIndex[key] = variants.length; variants.push(withTitle ? { title, type, sg, rooms } : { type, sg, groups, rooms }); }
      events.push([ev.start.slice(0, 16), ev.end.slice(11, 16), vIndex[key]]);
    }
    events.sort((x, y) => x[0] < y[0] ? -1 : 1);
    return { variants, events };
  }
  async function eventsFor(fac, kind, slug, semKey, withTitle) {
    const f = facs[fac];
    const semId = f && f.sem[semKey];
    if (!semId) return null;
    const [s, e] = SEM_RANGES[semKey];
    const url = `/${fac}/ajax_fullcalendar_events/${slug}/${kind}/${semId}/?start=${encodeURIComponent(s)}&end=${encodeURIComponent(e)}`;
    return parseEvents(await get(url, 'json'), withTitle);
  }

  // ---------- individual subjects ----------
  for (const semKey of ['autumn', 'spring']) {
    const list = boot.ind[semKey];
    if (!list) continue;
    const ckKey = 'ckpt_' + semKey + '_' + list.subjects.length;
    const ckpt = (await idb.get(ckKey)) || {};
    let sinceSave = 0;
    const results = await pool(list.subjects, 6, async s => {
      if (ckpt[s.id]) return ckpt[s.id];
      const r = await fetchSubject(s);
      if (!r.error) { ckpt[s.id] = r; if (++sinceSave >= 40) { sinceSave = 0; await idb.set(ckKey, ckpt); } }
      return r;
    }, `${SEM_LABEL[semKey]}: dalykai`);
    async function fetchSubject(s) {
      const facCode = s.tt ? s.tt.fac : facByName[s.faculty];
      const base = { id: s.id };
      if (!facCode || !facs[facCode]) return { ...base, match: 'none' };
      if (!facs[facCode].sem[semKey]) return { ...base, match: 'nosem', fac: facCode };
      if (s.tt) {
        const ev = await eventsFor(facCode, 'subject', s.tt.slug, semKey);
        return { ...base, match: 'link', fac: facCode, slug: s.tt.slug, ...ev };
      }
      const n = norm(s.name);
      let cands = facs[facCode].subjects.filter(c => c.norm === n);
      const indC = cands.filter(c => /individuali/i.test(c.label));
      if (indC.length) cands = indC;
      if (!cands.length) return { ...base, match: 'none', fac: facCode };
      const found = [];
      for (const c of cands.slice(0, 4)) {
        const ev = await eventsFor(facCode, 'subject', c.slug, semKey);
        if (ev && ev.events.length) found.push({ slug: c.slug, ...ev });
      }
      if (found.length === 1) return { ...base, match: 'name', fac: facCode, ...found[0] };
      const indF = found.filter(f => f.variants.some(v => /individuali/i.test(v.type + ' ' + v.groups)));
      if (indF.length === 1) return { ...base, match: 'name', fac: facCode, ...indF[0] };
      if (found.length > 1) return { ...base, match: 'ambiguous', fac: facCode, slugs: found.map(f => f.slug) };
      return { ...base, match: 'name-empty', fac: facCode, slug: cands[0].slug, variants: [], events: [] };
    }
    msg('Saugoma ' + semKey + '…');
    await save('tt_' + semKey, { fetched: new Date().toISOString(), semesters: Object.fromEntries(Object.entries(facs).map(([k, v]) => [k, v.sem])), subjects: results });
    await idb.del(ckKey);
  }

  // ---------- group index (for "my calendar" by group) ----------
  msg('Skaitomi grupių sąrašai…');
  const groups = [];
  for (const code of Object.keys(facs)) {
    const html = await get(`/${code}/list/`);
    if (!html) continue;
    const d = parser.parseFromString(html, 'text/html');
    for (const row of d.querySelectorAll('.flex-row')) {
      const prog = (row.querySelector('strong') || {}).textContent;
      if (!prog) continue;
      let course = '';
      for (const el of row.querySelectorAll('span, a')) {
        if (el.tagName === 'SPAN' && !el.querySelector('a')) { course = el.textContent.trim(); continue; }
        if (el.tagName === 'A') {
          const slug = (el.getAttribute('href').match(/\/groups\/([^/]+)\//) || [])[1];
          if (slug) groups.push({ fac: code, slug, label: `${prog.trim()} ${course} ${el.textContent.trim()}`.replace(/\s+/g, ' ') });
        }
      }
    }
  }
  await save('groups', { fetched: new Date().toISOString(), groups });

  // ---------- my groups (from config) ----------
  const mine = {};
  for (const g of (boot.config && boot.config.myGroups) || []) {
    for (const semKey of ['autumn', 'spring']) {
      msg(`Mano grupė ${g.slug} (${SEM_LABEL[semKey]})…`);
      const ev = await eventsFor(g.fac, 'group', g.slug, semKey, true);
      if (!ev) continue;
      (mine[semKey] = mine[semKey] || []).push({ group: g, ...ev });
    }
  }
  if (Object.keys(mine).length) await save('mygroups', { fetched: new Date().toISOString(), ...mine });

  msg('Baigta! Grįžkite į DalykuPicker ir atnaujinkite puslapį.', 1);
  if (recv) recv.postMessage({ dp: 'done' }, RECV_ORIGIN);
  window.DP_DONE = true;
})().catch(e => { alert('DalykuPicker klaida: ' + e); console.error(e); });
