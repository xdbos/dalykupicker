'use strict';
// DalykuPicker – shows VU individual-studies subjects that don't clash with your timetable.

const $ = s => document.querySelector(s);
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const BLOCK_SHORT = b => /BUS/.test(b) ? 'BUS' : /Kalbų/.test(b) ? 'Language' : /Kitų krypčių/.test(b) ? 'Other fields' : /Tarpkrypt/.test(b) ? 'Interdisciplinary' : /programos siūlomi/.test(b) ? 'Programme' : b;
const WD_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const TODAY = new Date().toISOString().slice(0, 10);
const PAGE = 120;
// Hosted as a static site (GitHub Pages): no local server, so no sync / api calls.
const STATIC = !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) || /[?&]static\b/.test(location.search);
const NON_CLASS = /egzamin|atsiskait|konsultac|perlaik|koliokv/i;

const store = {
  get(k, d) { try { const v = localStorage.getItem('dp_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('dp_' + k, JSON.stringify(v)); } catch { /* ignore */ } },
};

const state = {
  sem: store.get('sem', new Date().getMonth() >= 1 && new Date().getMonth() <= 6 ? 'spring' : 'autumn'),
  ind: {}, tt: {}, groups: [], mygroups: null, config: { myGroups: [] },
  ics: store.get('ics', []),          // [{name, text}]
  excluded: store.get('excluded', {}), // busy-session keys the user unticked
  subgroup: store.get('subgroup', ''),  // '' = attend all subgroups' sessions
  program: store.get('program', null), // {id, label}
  progIds: {},                         // sem -> Set of subject ids for the programme
  shown: PAGE,
  selected: null,
};

// ---------- time helpers ----------
const toMin = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +s.slice(11, 13), +s.slice(14, 16)) / 60000;
const weekday = date => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;
const semOf = date => { const m = +date.slice(5, 7); return (m >= 8 || m === 1) ? 'autumn' : 'spring'; };
const hm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- ICS ----------
function vilniusLocal(utcStr) { // 20260902T081500Z -> "2026-09-02T11:15"
  const d = new Date(Date.UTC(+utcStr.slice(0, 4), +utcStr.slice(4, 6) - 1, +utcStr.slice(6, 8), +utcStr.slice(9, 11), +utcStr.slice(11, 13)));
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
function icsTime(v) {
  if (!/T/.test(v)) return null; // all-day
  if (v.endsWith('Z')) return vilniusLocal(v);
  return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T${v.slice(9, 11)}:${v.slice(11, 13)}`;
}
function parseICS(text) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out = [];
  let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { ev = {}; continue; }
    if (line === 'END:VEVENT') {
      if (ev && ev.DTSTART) {
        const s = icsTime(ev.DTSTART), e = ev.DTEND ? icsTime(ev.DTEND) : null;
        if (s && e) {
          const desc = (ev.DESCRIPTION || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
          const base = {
            title: (ev.SUMMARY || '').replace(/\\([,;\\])/g, '$1').trim(),
            type: ((desc.match(/Tipas:\s*([^\n]*)/) || [])[1] || '').trim(),
            sg: ((desc.match(/Pogrupiai:\s*([^\n]*)/) || [])[1] || '').trim(),
            room: (ev.LOCATION || '').replace(/\\([,;\\])/g, '$1'),
          };
          const dur = toMin(e) - toMin(s);
          const starts = [s];
          const rr = ev.RRULE && Object.fromEntries(ev.RRULE.split(';').map(x => x.split('=')));
          if (rr && rr.FREQ === 'WEEKLY') {
            const step = 7 * (+rr.INTERVAL || 1);
            const until = rr.UNTIL ? (icsTime(rr.UNTIL.length === 8 ? rr.UNTIL + 'T235900' : rr.UNTIL) || '') : null;
            const count = +rr.COUNT || 200;
            let d = new Date(s.slice(0, 10) + 'T00:00:00Z');
            for (let i = 1; i < count; i++) {
              d = new Date(d.getTime() + step * 864e5);
              const ds = d.toISOString().slice(0, 10) + s.slice(10);
              if (until && ds > until) break;
              starts.push(ds);
            }
          }
          for (const st of starts) {
            const sm = toMin(st);
            out.push({ ...base, date: st.slice(0, 10), s: sm, e: sm + dur });
          }
        }
      }
      ev = null; continue;
    }
    if (!ev) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const name = line.slice(0, i).split(';')[0].toUpperCase();
    ev[name] = line.slice(i + 1);
  }
  return out;
}

// ---------- my busy sessions ----------
// Synced group timetables, limited to the groups the user picked.
function activeGroups(sem) {
  const picked = new Set((state.config.myGroups || []).map(g => g.slug));
  return ((state.mygroups && state.mygroups[sem]) || []).filter(g => picked.has(g.group.slug));
}
const busyKey = b => `${b.title}|${b.type}|${b.sg}`;
function myEvents(sem) {
  const all = [];
  for (const f of state.ics) for (const e of parseICS(f.text)) all.push(e);
  {
    for (const g of activeGroups(sem)) for (const [st, en, vi] of g.events) {
      const v = g.variants[vi];
      const s = toMin(st);
      all.push({ title: v.title, type: v.type, sg: v.sg, room: v.rooms, date: st.slice(0, 10), s, e: toMin(st.slice(0, 11) + en) });
    }
  }
  // de-duplicate (same session imported twice)
  const seen = new Set();
  return all.filter(e => semOf(e.date) === sem && !seen.has(e.s + '|' + e.title) && seen.add(e.s + '|' + e.title));
}

// ---------- clash computation ----------
// Is this session of mine counted as busy? (not unticked, not an exam, and in my subgroup)
const sgList = sg => String(sg || '').split(/[,;\s]+/).filter(Boolean);
function counts(e) {
  if (state.excluded[busyKey(e)] || NON_CLASS.test(e.type)) return false;
  if (state.subgroup && e.sg && !sgList(e.sg).includes(state.subgroup)) return false;
  return true;
}
function buildBusyIndex(events, upcomingOnly) {
  const byDate = new Map();
  for (const e of events) {
    if (!counts(e)) continue;
    if (upcomingOnly && e.date < TODAY) continue;
    if (!byDate.has(e.date)) byDate.set(e.date, []);
    byDate.get(e.date).push(e);
  }
  return byDate;
}

function analyse(subject, tt, busy, upcomingOnly, myTitles) {
  const r = { subject, tt, status: 'unk', clashes: 0, total: 0, slots: [], clashList: [], inMine: myTitles.has(subject.name.toLowerCase()) };
  if (!tt || !tt.events || !tt.events.length) return r;
  const perVariant = tt.variants.map(() => ({ n: 0, clash: 0, list: [], slots: new Map() }));
  for (const [st, en, vi] of tt.events) {
    const date = st.slice(0, 10);
    const s = toMin(st), e = toMin(st.slice(0, 11) + en);
    const pv = perVariant[vi];
    const sk = `${weekday(date)}|${st.slice(11, 16)}|${en}`;
    if (!pv.slots.has(sk)) pv.slots.set(sk, { wd: weekday(date), s: st.slice(11, 16), e: en, n: 0, clash: 0, first: date, last: date });
    const slot = pv.slots.get(sk);
    slot.n++; slot.last = date;
    if (upcomingOnly && date < TODAY) continue;
    pv.n++;
    const hits = (busy.get(date) || []).filter(b => b.s < e && s < b.e && b.title.toLowerCase() !== subject.name.toLowerCase());
    if (hits.length) {
      pv.clash++; slot.clash++;
      pv.list.push({ date, time: `${st.slice(11, 16)}–${en}`, with: hits.map(h => h.title + (h.type ? ` (${h.type.split(',')[0]})` : '')).join(', ') });
    }
  }
  // Which sessions would you actually attend?
  //  - exams/consultations are one-offs and not counted;
  //  - if some sessions are marked for individual-studies students, only those count;
  //  - per session type (lecture, practice, lab…), one variant => you attend it;
  //    several variants (different subgroups or student groups) => you attend one, the best is counted.
  let usable = tt.variants.map((v, i) => i).filter(i => !NON_CLASS.test(tt.variants[i].type));
  const indOnly = usable.filter(i => /individuali/i.test(tt.variants[i].type + ' ' + (tt.variants[i].groups || '')));
  if (indOnly.length) usable = indOnly;
  const byType = new Map();
  for (const i of usable) {
    const t = tt.variants[i].type.split(',')[0].trim();
    if (!byType.has(t)) byType.set(t, []);
    byType.get(t).push(i);
  }
  const chosen = [];
  for (const vs of byType.values()) {
    if (vs.length === 1) { chosen.push({ i: vs[0], alt: false }); continue; }
    const score = i => perVariant[i].n ? perVariant[i].clash / perVariant[i].n : 2;
    const best = vs.reduce((a, b) => score(b) < score(a) ? b : a);
    for (const i of vs) chosen.push({ i, alt: true, best: i === best });
  }
  if (!chosen.length) return r;
  for (const c of chosen) {
    const pv = perVariant[c.i], v = tt.variants[c.i];
    if (!c.alt || c.best) { r.clashes += pv.clash; r.total += pv.n; r.clashList.push(...pv.list); }
    for (const sl of pv.slots.values()) r.slots.push({ ...sl, type: v.type.split(',')[0], sg: v.sg, alt: c.alt, best: c.best, rooms: v.rooms });
  }
  const rk = x => x.alt ? (x.best ? 1 : 2) : 0;
  r.slots.sort((a, b) => rk(a) - rk(b) || a.wd - b.wd || a.s.localeCompare(b.s) || b.n - a.n);
  r.status = r.clashes === 0 ? 'ok' : 'warn';
  return r;
}

// ---------- data loading ----------
async function getJSON(u) { try { const r = await fetch(u, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
async function load() {
  const [ia, is, ta, ts, g, mg, cfg] = await Promise.all(['ind_autumn', 'ind_spring', 'tt_autumn', 'tt_spring', 'groups', 'mygroups', 'config'].map(n => n === 'config' && STATIC ? null : getJSON(`data/${n}.json`)));
  state.ind = { autumn: ia, spring: is };
  for (const [k, t] of [['autumn', ta], ['spring', ts]]) {
    state.tt[k] = t ? { fetched: t.fetched, byId: new Map(t.subjects.map(x => [x.id, x])) } : null;
  }
  state.groups = (g && g.groups) || [];
  state.mygroups = mg;
  state.config = (STATIC ? store.get('config', null) : cfg) || { myGroups: [] };
  if (STATIC) {
    // only groups whose timetable is bundled with the site can be picked
    const have = new Set(['autumn', 'spring'].flatMap(k => ((mg && mg[k]) || []).map(x => x.group.slug)));
    state.groups = state.groups.filter(x => have.has(x.slug));
  }
}

// ---------- UI ----------
function fillSelect(sel, values, keep) {
  const cur = keep ? sel.value : '';
  sel.length = 1;
  for (const v of values) sel.add(new Option(v, v));
  if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
}
function filtersUI() {
  const list = state.ind[state.sem]?.subjects || [];
  const uniq = f => [...new Set(list.map(f).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'lt'));
  fillSelect($('#fFaculty'), uniq(s => s.faculty), true);
  fillSelect($('#fBlock'), uniq(s => s.block), true);
  fillSelect($('#fLang'), uniq(s => s.lang), true);
  fillSelect($('#fMode'), uniq(s => s.mode), true);
}

function calendarUI(mine) {
  const sem = state.sem === 'autumn' ? 'autumn' : 'spring';
  const included = mine.filter(counts);
  const sgs = [...new Set(mine.flatMap(e => sgList(e.sg)))].sort();
  $('#subgroupBox').style.display = sgs.length ? '' : 'none';
  $('#subgroup').innerHTML = '<option value="">All subgroups (count every session)</option>' + sgs.map(g => `<option value="${esc(g)}">Subgroup ${esc(g)}</option>`).join('');
  $('#subgroup').value = sgs.includes(state.subgroup) ? state.subgroup : '';
  const src = [...state.ics.map(f => f.name), ...activeGroups(sem).map(g => g.group.label || g.group.slug)];
  $('#calSummary').innerHTML = mine.length
    ? `<b>${included.length}</b> busy sessions this semester from ${src.map(esc).join(', ')}`
    : (src.length ? `Imported calendars have no sessions in the ${sem} semester. Import that semester's .ics too.` : 'No timetable imported yet – every subject will show as clash-free.');
  // per-subject toggles
  const groups = new Map();
  for (const e of mine) {
    const k = busyKey(e);
    if (!groups.has(k)) groups.set(k, { k, title: e.title, type: e.type, sg: e.sg, n: 0, wd: new Set() });
    const g = groups.get(k); g.n++; g.wd.add(WD_EN[weekday(e.date)] + ' ' + hm(e.s % 1440));
  }
  const rows = [...groups.values()].sort((a, b) => a.title.localeCompare(b.title, 'lt'));
  $('#mySubjectsBox').style.display = rows.length ? '' : 'none';
  $('#mySubjects').innerHTML = rows.map(g => `<label class="ms"><input type="checkbox" data-k="${esc(g.k)}" ${state.excluded[g.k] ? '' : 'checked'} ${state.subgroup && g.sg && !sgList(g.sg).includes(state.subgroup) ? 'disabled title="Other subgroup"' : ''}>
    <span>${esc(g.title)} <small>· ${esc(g.type.split(',')[0] || 'session')}${g.sg ? ' · subgroup ' + esc(g.sg) : ''} · ${g.n}× · ${esc([...g.wd].slice(0, 2).join(', '))}</small></span></label>`).join('');
  $('#clearCal').style.display = state.ics.length ? '' : 'none';
  // my groups
  $('#myGroupsList').innerHTML = (state.config.myGroups || []).map((g, i) => `<li>${esc(g.label || g.slug)}<button data-i="${i}" title="Remove">×</button></li>`).join('');
  $('#groupList').innerHTML = state.groups.slice(0, 3000).map(g => `<option value="${esc(g.label)} · ${esc(g.fac)}">`).join('');
}

function dataInfoUI() {
  const t = state.tt[state.sem], ind = state.ind[state.sem];
  if (!ind) { $('#dataInfo').innerHTML = STATIC ? 'Subject list missing.' : 'Subject list missing – start <code>python server.py --refresh</code>.'; return; }
  let s = `${esc(ind.label)}: ${ind.subjects.length} subjects.`;
  if (t) {
    const vals = [...t.byId.values()];
    const withTimes = vals.filter(x => x.events && x.events.length).length;
    s += ` Timetables found for ${withTimes}. Synced ${new Date(t.fetched).toLocaleString()}.`;
  } else s += ' <b>No timetables yet – run a sync.</b>';
  $('#dataInfo').innerHTML = s;
}

function weekUI(mine, focus) {
  const H0 = 8, H1 = 21, span = (H1 - H0) * 60;
  const pattern = new Map(); // wd|s|e -> count
  for (const e of mine) {
    if (!counts(e)) continue;
    if ($('#fUpcoming').checked && e.date < TODAY) continue;
    const k = `${weekday(e.date)}|${e.s % 1440}|${e.e % 1440}`;
    pattern.set(k, (pattern.get(k) || 0) + 1);
  }
  const hasWeekend = [...pattern.keys()].some(k => +k.split('|')[0] >= 5) || (focus && focus.slots.some(s => s.wd >= 5));
  const days = hasWeekend ? 6 : 5;
  const top = m => Math.max(0, Math.min(100, (m - H0 * 60) / span * 100));
  let cols = '';
  for (let d = 0; d < days; d++) {
    let blocks = '';
    for (const [k, n] of pattern) {
      const [wd, s, e] = k.split('|').map(Number);
      if (wd !== d) continue;
      blocks += `<div class="blk" title="busy ${hm(s)}–${hm(e)} (${n}×)" style="top:${top(s)}%;height:${top(e) - top(s)}%"></div>`;
    }
    if (focus) for (const sl of focus.slots) {
      if (sl.wd !== d || (sl.alt && !sl.best)) continue;
      const s = toMin('2000-01-01T' + sl.s) % 1440, e = toMin('2000-01-01T' + sl.e) % 1440;
      blocks += `<div class="blk cand ${sl.clash ? 'clash' : ''}" title="${esc(focus.subject.name)} ${sl.s}–${sl.e}" style="top:${top(s)}%;height:${top(e) - top(s)}%"></div>`;
    }
    cols += `<div><div class="dname">${WD_EN[d]}</div><div class="day">${blocks}</div></div>`;
  }
  let hours = '';
  for (let h = H0; h <= H1; h += 2) hours += `<span style="top:${(h - H0) * 60 / span * 100}%">${h}:00</span>`;
  $('#week').innerHTML = `<div class="hours" style="top:30px;height:170px">${hours}</div><div class="cols" style="--days:${days}">${cols}</div>
    <div class="cap">${focus ? `Grey = your timetable, blue = <b>${esc(focus.subject.name)}</b> (red where it clashes).` : 'Grey = your weekly timetable. Click a subject to overlay it.'}</div>`;
}

function card(r) {
  const s = r.subject;
  const free = s.seats != null ? s.seats - s.taken : null;
  const badge = r.status === 'unk' ? (r.tt && r.tt.match === 'ambiguous' ? 'timetable unclear' : 'no timetable')
    : r.clashes === 0 ? (r.total ? 'no clashes' : 'no upcoming sessions') : `${r.clashes} clash${r.clashes > 1 ? 'es' : ''} / ${r.total}`;
  const slots = r.slots.slice(0, 8).map(sl => `<span class="slot ${sl.clash ? 'clash' : ''} ${sl.alt ? 'alt' : ''}" title="${esc(sl.type)}${sl.sg ? ' · subgroup ' + esc(sl.sg) : ''} · ${esc(sl.rooms)} · ${sl.first} → ${sl.last}">${WD[sl.wd]} ${sl.s}–${sl.e} <small>${esc(sl.type.slice(0, 10))}${sl.sg ? ' ' + esc(sl.sg) + 'pgr' : ''} ×${sl.n}</small></span>`).join('');
  const ttUrl = s.tt ? s.tt.url : (r.tt && r.tt.slug ? `https://tvarkarasciai.vu.lt/${r.tt.fac}/subjects/${r.tt.slug}/` : null);
  const clashes = r.clashList.length ? `<div class="clashes">Clashes: ${r.clashList.slice(0, 4).map(c => `${c.date} ${c.time} with ${esc(c.with)}`).join('; ')}${r.clashList.length > 4 ? ` … +${r.clashList.length - 4}` : ''}</div>` : '';
  return `<article class="card ${r.status} ${state.selected === s.id ? 'sel' : ''}" data-id="${s.id}">
    <div class="row1"><h3>${esc(s.name)}${r.inMine ? '<span class="tag">already in your timetable</span>' : ''}</h3><span class="badge">${badge}</span></div>
    <div class="meta"><b>${esc(s.credits)} cr</b> · <span title="${esc(s.block)}">${esc(BLOCK_SHORT(s.block))}</span> · ${esc(s.faculty)} · ${esc(s.lecturer)} · ${esc(s.lang)} · ${esc(s.mode)} · ${esc(s.assessment)}${free != null ? ` · <b>${free}</b>/${s.seats} seats free` : ''}</div>
    ${slots ? `<div class="slots">${slots}</div>` : ''}
    ${clashes}
    <div class="links">${ttUrl ? `<a href="${esc(ttUrl)}" target="_blank" rel="noopener">Timetable ↗</a>` : ''}${s.pdf ? `<a href="${esc(s.pdf)}" target="_blank" rel="noopener">Description (PDF) ↗</a>` : ''}${s.requirements && s.requirements !== 'Nėra' ? `<span class="hint">Req: ${esc(s.requirements.slice(0, 120))}</span>` : ''}</div>
  </article>`;
}

let lastResults = [];
function render() {
  document.querySelectorAll('#semSeg button').forEach(b => b.classList.toggle('on', b.dataset.sem === state.sem));
  const ind = state.ind[state.sem];
  const mine = myEvents(state.sem);
  calendarUI(mine);
  dataInfoUI();
  if (!ind) { $('#list').innerHTML = '<div class="empty">No subject list. Run <code>python server.py --refresh</code>.</div>'; return; }

  const up = $('#fUpcoming').checked;
  const busy = buildBusyIndex(mine, up);
  const myTitles = new Set(mine.map(e => e.title.toLowerCase()));
  const tt = state.tt[state.sem];
  const q = $('#q').value.trim().toLowerCase();
  const fac = $('#fFaculty').value, blk = $('#fBlock').value, lang = $('#fLang').value, mode = $('#fMode').value;
  const tol = Math.max(0, +$('#fTol').value || 0);

  const prog = state.program && state.progIds[state.sem];
  let res = [], hiddenClash = 0, hiddenUnk = 0;
  for (const s of ind.subjects) {
    if (prog && !prog.has(s.id)) continue;
    if (fac && s.faculty !== fac) continue;
    if (blk && s.block !== blk) continue;
    if (lang && s.lang !== lang) continue;
    if (mode && s.mode !== mode) continue;
    if ($('#fFree').checked && s.seats != null && s.taken >= s.seats) continue;
    if (q && !(`${s.name} ${s.lecturer} ${s.faculty}`.toLowerCase().includes(q))) continue;
    const r = analyse(s, tt && tt.byId.get(s.id), busy, up, myTitles);
    if (r.status === 'unk' && !$('#fUnknown').checked) { hiddenUnk++; continue; }
    if (r.status !== 'unk' && r.clashes > tol && !$('#fClashing').checked) { hiddenClash++; continue; }
    res.push(r);
  }
  const sort = $('#fSort').value;
  const name = (a, b) => a.subject.name.localeCompare(b.subject.name, 'lt');
  const rank = r => r.status === 'unk' ? 1e9 : r.clashes;
  res.sort(sort === 'name' ? name
    : sort === 'seats' ? (a, b) => ((b.subject.seats || 0) - (b.subject.taken || 0)) - ((a.subject.seats || 0) - (a.subject.taken || 0)) || name(a, b)
    : (a, b) => rank(a) - rank(b) || name(a, b));
  lastResults = res;

  const ok = res.filter(r => r.status === 'ok').length;
  const hidden = [hiddenClash && `<a href="#" id="showClash">${hiddenClash} hidden for clashing</a>`, hiddenUnk && `<a href="#" id="showUnk">${hiddenUnk} hidden with no timetable found</a>`].filter(Boolean).join(' · ');
  $('#count').innerHTML = `<b>${ok}</b> subjects fit · ${res.length} shown${hidden ? ' · ' + hidden : ''} · ${state.sem === 'autumn' ? 'Autumn' : 'Spring'} 2026/27`;
  $('#list').innerHTML = res.length
    ? res.slice(0, state.shown).map(card).join('') + (res.length > state.shown ? `<button class="btn more" id="more">Show more (${res.length - state.shown} left)</button>` : '')
    : '<div class="empty">Nothing matches. Loosen the filters or allow a few clashes.</div>';
  weekUI(mine, res.find(r => r.subject.id === state.selected));
}

function programLabel(p) { return `${p.label} · ${p.faculty}`; }
function programUI() {
  const progs = state.ind[state.sem]?.programs || [];
  $('#programList').innerHTML = progs.map(p => `<option value="${esc(programLabel(p))}">`).join('');
  $('#fProgram').value = state.program ? state.program.text : '';
  const ids = state.program && state.progIds[state.sem];
  $('#programInfo').textContent = !state.program ? 'Showing subjects for all programmes.'
    : ids ? `${ids.size} subjects offered to this programme this semester.` : 'Loading this programme’s list from vu.lt/ind…';
}
async function loadProgram() {
  const sem = state.sem, p = state.program;
  if (!p || state.progIds[sem]) return;
  const progs = state.ind[sem]?.programs || [];
  const hit = progs.find(x => x.id === p.id) || progs.find(x => x.label === p.label);
  if (!hit) { state.progIds[sem] = new Set(); programUI(); $('#programInfo').textContent = 'This programme isn’t listed for this semester.'; return; }
  programUI();
  try {
    if (STATIC) {
      state.progAll = state.progAll || {};
      if (!state.progAll[sem]) {
        const r = await fetch(`data/programs_${sem}.json`);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        state.progAll[sem] = await r.json();
      }
      const ids = state.progAll[sem][hit.id];
      if (!ids) throw new Error('not in the bundled data');
      state.progIds[sem] = new Set(ids);
    } else {
      const r = await fetch(`api/program/${sem}/${hit.id}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      state.progIds[sem] = new Set((await r.json()).ids);
    }
  } catch (e) {
    $('#programInfo').textContent = 'Could not load the programme list from vu.lt/ind (' + e.message + ').';
    return;
  }
  if (state.sem === sem) { programUI(); render(); }
}

function persistFilters() {
  store.set('filters', Object.fromEntries(['q', 'fFaculty', 'fBlock', 'fLang', 'fMode', 'fTol', 'fSort', 'fUpcoming', 'fFree', 'fClashing', 'fUnknown']
    .map(id => { const el = $('#' + id); return [id, el.type === 'checkbox' ? el.checked : el.value]; })));
}
function restoreFilters() {
  const f = store.get('filters', {});
  for (const [id, v] of Object.entries(f)) { const el = $('#' + id); if (!el) continue; if (el.type === 'checkbox') el.checked = v; else el.value = v; }
}

function bookmarklet() {
  const code = `(()=>{if(location.host!=='tvarkarasciai.vu.lt'){alert('Open tvarkarasciai.vu.lt first, then click this bookmark.');return}const O='${location.origin}';const w=window.open(O+'/receiver.html','dp_recv','width=520,height=420');if(!w){alert('Allow popups for tvarkarasciai.vu.lt and try again.');return}addEventListener('message',function h(e){if(e.origin!==O||!e.data||e.data.dp!=='boot')return;removeEventListener('message',h);new Function('DP_RECEIVER','DP_BOOT',e.data.code)(w,e.data.boot)})})()`;
  $('#bookmarklet').href = 'javascript:' + encodeURIComponent(code);
  $('#bookmarklet').addEventListener('click', e => { e.preventDefault(); alert('Drag this button to your bookmarks bar, then click it while on tvarkarasciai.vu.lt.'); });
}

async function saveConfig() {
  if (STATIC) { store.set('config', state.config); return; }
  await fetch('api/save/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state.config) });
}

function wire() {
  $('#semSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.sem = b.dataset.sem; store.set('sem', state.sem); state.shown = PAGE; state.selected = null;
    filtersUI(); programUI(); render(); loadProgram();
  });
  for (const id of ['q', 'fFaculty', 'fBlock', 'fLang', 'fMode', 'fTol', 'fSort', 'fUpcoming', 'fFree', 'fClashing', 'fUnknown']) {
    $('#' + id).addEventListener(id === 'q' || id === 'fTol' ? 'input' : 'change', () => { state.shown = PAGE; persistFilters(); render(); });
  }
  $('#fProgram').addEventListener('change', () => {
    const v = $('#fProgram').value.trim();
    const p = (state.ind[state.sem]?.programs || []).find(x => programLabel(x) === v);
    if (v && !p) return; // still typing / not from the list
    state.program = p ? { id: p.id, label: p.label, text: v } : null;
    state.progIds = {};
    store.set('program', state.program);
    state.shown = PAGE; programUI(); render(); loadProgram();
  });
  $('#count').addEventListener('click', e => {
    const box = { showUnk: '#fUnknown', showClash: '#fClashing' }[e.target.id];
    if (!box) return;
    e.preventDefault(); $(box).checked = true; persistFilters(); render();
  });
  $('#icsInput').addEventListener('change', async e => {
    for (const f of e.target.files) {
      const text = await f.text();
      if (!/BEGIN:VCALENDAR/.test(text)) { alert(f.name + ' is not an .ics calendar'); continue; }
      state.ics = state.ics.filter(x => x.name !== f.name).concat({ name: f.name, text });
    }
    store.set('ics', state.ics); e.target.value = ''; render();
  });
  $('#clearCal').addEventListener('click', () => { if (confirm('Remove imported .ics calendars?')) { state.ics = []; store.set('ics', []); render(); } });
  $('#subgroup').addEventListener('change', e => {
    state.subgroup = e.target.value; store.set('subgroup', state.subgroup); render();
  });
  $('#mySubjects').addEventListener('change', e => {
    const k = e.target.dataset.k; if (!k) return;
    if (e.target.checked) delete state.excluded[k]; else state.excluded[k] = true;
    store.set('excluded', state.excluded); render();
  });
  $('#addGroup').addEventListener('click', async () => {
    const v = $('#groupSearch').value;
    const g = state.groups.find(x => `${x.label} · ${x.fac}` === v);
    if (!g) { alert('Pick a group from the suggestions list.'); return; }
    state.config.myGroups = (state.config.myGroups || []).filter(x => x.slug !== g.slug).concat(g);
    await saveConfig(); $('#groupSearch').value = ''; render();
    if (!STATIC) alert('Saved. Run a sync (Data → Refresh timetables) to load this group\'s sessions.');
  });
  $('#myGroupsList').addEventListener('click', async e => {
    const i = e.target.dataset.i; if (i == null) return;
    state.config.myGroups.splice(+i, 1); await saveConfig(); render();
  });
  $('#list').addEventListener('click', e => {
    if (e.target.id === 'more') { state.shown += PAGE; render(); return; }
    if (e.target.closest('a')) return;
    const c = e.target.closest('.card'); if (!c) return;
    state.selected = state.selected === +c.dataset.id ? null : +c.dataset.id;
    document.querySelectorAll('.card.sel').forEach(x => x.classList.remove('sel'));
    if (state.selected) c.classList.add('sel');
    weekUI(myEvents(state.sem), lastResults.find(r => r.subject.id === state.selected));
  });
}

(async () => {
  if (location.protocol === 'file:') {
    document.querySelector('.layout').innerHTML = '<div class="empty" style="grid-column:1/-1">Open the app through its local server: double-click <code>start.bat</code> (or run <code>python server.py</code>) and go to <a href="http://localhost:8765/">http://localhost:8765/</a>.</div>';
    return;
  }
  await load();
  restoreFilters();
  filtersUI();
  restoreFilters();
  if (STATIC) document.querySelectorAll('.local-only').forEach(x => x.remove());
  else bookmarklet();
  wire();
  programUI();
  render();
  loadProgram();
})();
