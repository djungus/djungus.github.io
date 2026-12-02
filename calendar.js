/*
  Calendar Builder: turns a list of deadlines and their requirements into a
  calendar of when to start each one. Data stays in this browser's
  localStorage; CSV and .ics exports let people keep or move it.
*/

/* ========== Helpers ========== */
const $ = id => document.getElementById(id);
const STORAGE_KEY = 'calendar-builder-v1';

const DEFAULT_LEAD_TIMES = { Letter: 28, Transcript: 14, Essay: 14, Resume: 7, Other: 7 };

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

// Parse YYYY-MM-DD as a local date (new Date('2027-01-15') would be UTC)
function parseDate(s) {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
const pad = n => String(n).padStart(2, '0');
const toIso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const formatShort = d => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const formatLong = d => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

function todayDate() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

// Accepts 2027-01-15, 1/15/2027 or 1/15/27; returns YYYY-MM-DD or null
function normalizeDate(text) {
  const s = (text || '').trim();
  let y, m, d;
  let match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) [, y, m, d] = match.map(Number);
  else if ((match = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/))) {
    [, m, d, y] = match.map(Number);
    if (y < 100) y += 2000;
  } else return null;
  const date = new Date(y, m - 1, d);
  return date.getMonth() === m - 1 && date.getDate() === d ? toIso(date) : null;
}

function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function downloadFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function setStatus(text, isError = false) {
  const el = $('status-message');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

/* ========== State & storage ========== */
const state = {
  items: [],
  leadTimes: { ...DEFAULT_LEAD_TIMES },
  month: null,
  colorBy: 'category',
  scheme: null,
  events: [],
  selectedId: null
};

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ items: state.items, leadTimes: state.leadTimes }));
  } catch {
    // Storage can be blocked (private windows); the page still works for this visit
  }
}

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && Array.isArray(saved.items)) {
      state.items = saved.items;
      state.leadTimes = { ...DEFAULT_LEAD_TIMES, ...saved.leadTimes };
    }
  } catch {
    // Nothing saved, or storage unavailable
  }
}

/* ========== Requirements ========== */
function normalizeType(type) {
  const t = (type || '').trim();
  if (!t) return 'Other';
  if (/^(letter|rec\b|recommendation|lor\b)/i.test(t)) return 'Letter';
  return t[0].toUpperCase() + t.slice(1);
}

function leadFor(req) {
  if (Number.isFinite(req.lead)) return req.lead;
  return state.leadTimes[req.type] ?? state.leadTimes.Other;
}

// "[x] Letter: Prof. Smith @21" -> { done, type, detail, lead }
function parseRequirement(text) {
  let s = text.trim();
  if (!s) return null;
  const done = /^\[x\]\s*/i.test(s);
  s = s.replace(/^\[[x ]?\]\s*/i, '');
  let lead = null;
  const leadMatch = s.match(/\s*@\s*(\d+)\s*$/);
  if (leadMatch) {
    lead = Number(leadMatch[1]);
    s = s.slice(0, leadMatch.index);
  }
  const colon = s.indexOf(':');
  const type = normalizeType(colon >= 0 ? s.slice(0, colon) : s);
  const detail = colon >= 0 ? s.slice(colon + 1).trim() : '';
  return { id: newId(), type, detail, lead, done };
}

function formatRequirement(req) {
  return `${req.done ? '[x] ' : ''}${req.type}${req.detail ? ': ' + req.detail : ''}${Number.isFinite(req.lead) ? ' @' + req.lead : ''}`;
}

/* ========== CSV ========== */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(cell => cell.trim()));
}

const CSV_COLUMNS = ['name', 'deadline', 'category', 'location', 'pay', 'requirements', 'blurb', 'link'];

function csvField(value) {
  const s = String(value ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function itemsToCsv(items) {
  const lines = [CSV_COLUMNS.join(',')];
  items.forEach(item => {
    lines.push([
      item.name, item.deadline, item.category, item.location,
      item.pay ?? '', (item.requirements || []).map(formatRequirement).join('; '),
      item.blurb, item.link
    ].map(csvField).join(','));
  });
  return lines.join('\r\n') + '\r\n';
}

function csvToItems(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { items: [], errors: ['The file is empty.'] };
  const header = rows[0].map(h => h.trim().toLowerCase());
  const col = name => header.indexOf(name);
  if (col('name') < 0 || col('deadline') < 0) {
    return { items: [], errors: ['The first row needs "name" and "deadline" column headings.'] };
  }
  const items = [], errors = [];
  rows.slice(1).forEach((row, n) => {
    const get = name => (col(name) >= 0 ? (row[col(name)] || '').trim() : '');
    const line = n + 2;
    const deadline = normalizeDate(get('deadline'));
    if (!get('name')) return errors.push(`Row ${line}: missing a name`);
    if (!deadline) return errors.push(`Row ${line}: "${get('deadline')}" isn't a date like 2027-01-15`);
    const payText = get('pay').replace(/[$,]/g, '');
    const pay = /^unpaid$/i.test(payText) ? 0 : (payText && Number.isFinite(Number(payText)) ? Number(payText) : null);
    items.push({
      id: newId(),
      name: get('name'),
      deadline,
      category: get('category'),
      location: get('location'),
      pay,
      requirements: get('requirements').split(/[;\n]/).map(parseRequirement).filter(Boolean),
      blurb: get('blurb'),
      link: get('link')
    });
  });
  return { items, errors };
}

const TEMPLATE_CSV = itemsToCsv([
  { name: 'Summer Research Fellowship', deadline: '2027-01-15', category: 'Research', location: 'Boston, MA', pay: 22, requirements: [{ type: 'Letter', detail: 'Prof. Smith' }, { type: 'Letter', detail: 'Dr. Lee', lead: 35 }, { type: 'Essay', detail: 'Research statement' }], blurb: '10 weeks, $8,000 stipend', link: 'https://example.com/fellowship' },
  { name: 'Software Engineering Intern', deadline: '2026-12-20', category: 'Internship', location: 'Remote', pay: 45, requirements: [{ type: 'Resume' }], blurb: '', link: '' },
  { name: 'Community Scholarship', deadline: '2027-02-01', category: 'Scholarship', location: '', pay: '', requirements: [{ type: 'Transcript' }, { type: 'Letter', detail: 'Coach Rivera', done: true }], blurb: '$2,500 award', link: '' }
]);

/* ========== .ics export ========== */
function icsEscape(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

// Lines over 75 characters are folded with a leading space, per RFC 5545
const icsFold = line => line.match(/.{1,73}/g).join('\r\n ');

function buildIcs() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const ymd = d => toIso(d).replace(/-/g, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//djungus//Calendar Builder//EN', 'CALSCALE:GREGORIAN'];
  state.events.filter(e => !e.req || !e.req.done).forEach(e => {
    const description = [e.item.name, e.kind === 'deadline' ? '' : `Deadline: ${formatLong(parseDate(e.item.deadline))}`, e.item.blurb, e.item.link].filter(Boolean).join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.item.id}-${e.req ? e.req.id : 'deadline'}@djungus.github.io`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(e.date)}`,
      `DTEND;VALUE=DATE:${ymd(addDays(e.date, 1))}`,
      `SUMMARY:${icsEscape(e.kind === 'deadline' ? `Deadline: ${e.item.name}` : `${e.title} (${e.item.name})`)}`,
      `DESCRIPTION:${icsEscape(description)}`,
      'END:VEVENT'
    );
  });
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

/* ========== Colour coding ========== */
const PALETTE = ['#60a5fa', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#fb923c', '#22d3ee', '#f87171', '#a3e635', '#e879f9'];

const PAY_TIERS = [
  { label: 'Pay unknown', color: '#64748b', test: p => p === null || p === undefined || p === '' },
  { label: 'Unpaid', color: '#f87171', test: p => Number(p) === 0 },
  { label: 'Under $20/hr', color: '#fbbf24', test: p => Number(p) < 20 },
  { label: '$20–30/hr', color: '#34d399', test: p => Number(p) < 30 },
  { label: '$30+/hr', color: '#22d3ee', test: () => true }
];

function buildColorScheme(items, mode) {
  if (mode === 'pay') {
    const tierOf = i => PAY_TIERS.find(t => t.test(i.pay));
    const used = new Set(items.map(tierOf));
    return {
      colorOf: i => tierOf(i).color,
      legend: PAY_TIERS.filter(t => used.has(t)).map(t => ({ label: t.label, color: t.color }))
    };
  }
  // Category or location: one colour per distinct value, in order of first appearance
  const fallback = mode === 'location' ? 'No location' : 'No category';
  const valueOf = i => (i[mode] || '').trim() || fallback;
  const values = [...new Set(items.map(valueOf))];
  return {
    colorOf: i => PALETTE[values.indexOf(valueOf(i)) % PALETTE.length],
    legend: values.map((v, n) => ({ label: v, color: PALETTE[n % PALETTE.length] }))
  };
}

/* ========== Events ========== */
const KIND_ICONS = { deadline: '●', letter: '✉', prep: '✎' };

function buildEvents() {
  const events = [];
  state.items.forEach(item => {
    const deadline = parseDate(item.deadline);
    if (!deadline) return;
    events.push({ date: deadline, kind: 'deadline', title: 'Deadline', item, req: null });
    (item.requirements || []).forEach(req => {
      const isLetter = req.type === 'Letter';
      events.push({
        date: addDays(deadline, -leadFor(req)),
        kind: isLetter ? 'letter' : 'prep',
        title: isLetter ? `Ask ${req.detail || 'a recommender'} for a letter` : `Start ${req.type.toLowerCase()}${req.detail ? ': ' + req.detail : ''}`,
        item,
        req
      });
    });
  });
  return events.sort((a, b) => a.date - b.date || (a.kind === 'deadline') - (b.kind === 'deadline'));
}

/* ========== Rendering ========== */
const itemById = id => state.items.find(i => i.id === id);

function renderLegend() {
  $('legend').innerHTML = state.scheme.legend
    .map(l => `<span class="legend-item"><span class="swatch" style="background:${l.color}"></span>${escapeHtml(l.label)}</span>`)
    .join('') + '<span class="legend-item">✉ ask for letter · ✎ start requirement · ● deadline</span>';
}

function renderCalendar() {
  const { month } = state;
  $('month-label').textContent = month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  const byDay = new Map();
  state.events.forEach(e => {
    const key = toIso(e.date);
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(e);
  });

  const start = addDays(month, -month.getDay());
  const weeks = Math.ceil((month.getDay() + new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()) / 7);
  const today = toIso(todayDate());
  const MAX_CHIPS = 3;

  let html = '';
  for (let n = 0; n < weeks * 7; n++) {
    const day = addDays(start, n);
    const dayEvents = byDay.get(toIso(day)) || [];
    const classes = ['day'];
    if (day.getMonth() !== month.getMonth()) classes.push('other-month');
    if (toIso(day) === today) classes.push('today');
    const chips = dayEvents.slice(0, MAX_CHIPS).map(e => {
      const label = `${KIND_ICONS[e.kind]} ${e.item.name}: ${e.title}`;
      return `<button class="event-chip${e.req?.done ? ' done' : ''}" style="--chip-color:${state.scheme.colorOf(e.item)}" data-item="${e.item.id}" title="${escapeHtml(label)}">${escapeHtml(label)}</button>`;
    }).join('');
    const more = dayEvents.length > MAX_CHIPS ? `<span class="more-events">+${dayEvents.length - MAX_CHIPS} more</span>` : '';
    html += `<div class="${classes.join(' ')}"><span class="day-number">${day.getDate()}</span>${chips}${more}</div>`;
  }
  $('calendar-grid').innerHTML = html;
}

function eventRow(e, overdue) {
  const check = e.req
    ? `<input type="checkbox" data-toggle-item="${e.item.id}" data-toggle-req="${e.req.id}" ${e.req.done ? 'checked' : ''} aria-label="Mark done">`
    : '<span class="no-check"></span>';
  const classes = ['event-row', overdue ? 'overdue' : '', e.req?.done ? 'done' : ''].filter(Boolean).join(' ');
  return `<li>${check}<button class="${classes}" data-item="${e.item.id}">
    <span class="swatch" style="background:${state.scheme.colorOf(e.item)}"></span>
    <span><span class="event-title">${KIND_ICONS[e.kind]} ${escapeHtml(e.title)}</span>
      <span class="event-sub">${escapeHtml(e.item.name)}</span></span>
    <span class="event-when">${overdue ? 'overdue' : formatShort(e.date)}</span>
  </button></li>`;
}

function renderUpcoming() {
  const today = todayDate();
  const horizon = addDays(today, 60);
  // Unfinished requirements whose start date has passed, while the deadline hasn't
  const overdue = state.events.filter(e => e.req && !e.req.done && e.date < today && parseDate(e.item.deadline) >= today);
  const upcoming = state.events.filter(e => e.date >= today && e.date <= horizon).slice(0, 15);
  const rows = overdue.map(e => eventRow(e, true)).concat(upcoming.map(e => eventRow(e, false)));
  $('upcoming-list').innerHTML = rows.length ? rows.join('') : '<li class="empty">Nothing in the next 60 days.</li>';
}

function renderLeadTimes() {
  const types = [...new Set([...Object.keys(DEFAULT_LEAD_TIMES).filter(t => t !== 'Other'),
    ...state.items.flatMap(i => (i.requirements || []).map(r => r.type)), 'Other'])];
  $('lead-times').innerHTML = types.map(t => `
    <label class="lead-row"><span>${escapeHtml(t === 'Other' ? 'Anything else' : t)}</span>
      <input type="number" min="0" max="365" value="${state.leadTimes[t] ?? state.leadTimes.Other}" data-lead-type="${escapeHtml(t)}"></label>`).join('');
}

function renderItemList() {
  const items = [...state.items].sort((a, b) => a.deadline.localeCompare(b.deadline));
  $('item-list').innerHTML = items.map(item => {
    const reqs = item.requirements || [];
    const left = reqs.filter(r => !r.done).length;
    return `<button class="item-card" style="--chip-color:${state.scheme.colorOf(item)}" data-item="${item.id}">
      <strong>${escapeHtml(item.name)}</strong>
      <span>${escapeHtml([item.category, item.location].filter(Boolean).join(' · ') || ' ')}</span>
      <span>Due ${formatShort(parseDate(item.deadline))} · ${reqs.length ? `${left} of ${reqs.length} requirements left` : 'No requirements'}</span>
    </button>`;
  }).join('');
}

function renderDetail() {
  const panel = $('detail-panel');
  const item = itemById(state.selectedId);
  if (!item) { panel.hidden = true; return; }
  const deadline = parseDate(item.deadline);
  const rows = [];
  const row = (label, value, cls = '') => { if (value) rows.push(`<dt>${label}</dt><dd class="${cls}">${value}</dd>`); };

  row('Deadline', formatLong(deadline));
  row('Category', escapeHtml(item.category));
  row('Location', escapeHtml(item.location));
  row('Pay', item.pay === 0 ? 'Unpaid' : (Number.isFinite(item.pay) ? `$${escapeHtml(item.pay)}/hr` : ''));
  (item.requirements || []).forEach(req => {
    const label = `${escapeHtml(req.type)}${req.detail ? ': ' + escapeHtml(req.detail) : ''}`;
    row(req.done ? 'Done' : 'Start by', `${label} · ${formatShort(addDays(deadline, -leadFor(req)))}`, req.done ? 'done' : '');
  });

  const link = safeUrl(item.link);
  panel.style.borderLeft = `4px solid ${state.scheme.colorOf(item)}`;
  panel.innerHTML = `
    <button class="close-detail" data-action="close" aria-label="Close details">&times;</button>
    <h4>${escapeHtml(item.name)}</h4>
    <p class="detail-sub">${escapeHtml([item.category, item.location].filter(Boolean).join(' · '))}</p>
    <dl class="detail-grid">${rows.join('')}</dl>
    ${item.blurb ? `<p class="detail-blurb">${escapeHtml(item.blurb)}</p>` : ''}
    ${link ? `<a class="detail-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Open link ↗</a>` : ''}
    <div class="detail-actions">
      <button data-action="edit">Edit</button>
      <button data-action="delete" class="danger-text">Delete</button>
    </div>`;
  panel.hidden = false;
}

function renderAll() {
  const hasItems = state.items.length > 0;
  $('empty-state').hidden = hasItems;
  $('calendar-area').hidden = !hasItems;
  $('export-csv-button').disabled = !hasItems;
  $('export-ics-button').disabled = !hasItems;
  $('clear-button').disabled = !hasItems;
  if (!hasItems) return;

  state.events = buildEvents();
  state.scheme = buildColorScheme(state.items, state.colorBy);
  renderLegend();
  renderCalendar();
  renderUpcoming();
  renderLeadTimes();
  renderItemList();
  renderDetail();
}

function commit() {
  save();
  renderAll();
}

/* ========== Editor dialog ========== */
const editor = $('editor');
const form = $('editor-form');
let editingId = null;

function requirementRow(req = {}) {
  const div = document.createElement('div');
  div.className = 'requirement-row';
  div.innerHTML = `
    <input name="req-type" placeholder="Letter" list="type-options" value="${escapeHtml(req.type || '')}" aria-label="Requirement type">
    <input name="req-detail" placeholder="Who or what (optional)" value="${escapeHtml(req.detail || '')}" aria-label="Detail">
    <input name="req-lead" type="number" min="0" max="365" placeholder="days" value="${Number.isFinite(req.lead) ? req.lead : ''}" aria-label="Days before deadline (blank for default)" title="Days before the deadline to start. Leave blank to use the default.">
    <label><input type="checkbox" name="req-done" ${req.done ? 'checked' : ''}> Done</label>
    <button type="button" class="remove-requirement" aria-label="Remove requirement">&times;</button>`;
  div.dataset.id = req.id || newId();
  div.querySelector('.remove-requirement').addEventListener('click', () => div.remove());
  return div;
}

function fillDatalists() {
  const options = values => [...new Set(values.filter(Boolean))].map(v => `<option value="${escapeHtml(v)}">`).join('');
  $('category-options').innerHTML = options(state.items.map(i => i.category));
  $('location-options').innerHTML = options(state.items.map(i => i.location));
  let typeList = $('type-options');
  if (!typeList) {
    typeList = Object.assign(document.createElement('datalist'), { id: 'type-options' });
    form.appendChild(typeList);
  }
  typeList.innerHTML = options([...Object.keys(state.leadTimes).filter(t => t !== 'Other'), ...state.items.flatMap(i => (i.requirements || []).map(r => r.type))]);
}

function openEditor(item = null) {
  editingId = item ? item.id : null;
  form.reset();
  $('editor-title').textContent = item ? 'Edit deadline' : 'Add deadline';
  const fields = form.elements;
  if (item) {
    ['name', 'deadline', 'category', 'location', 'link', 'blurb'].forEach(k => { fields[k].value = item[k] || ''; });
    fields.pay.value = Number.isFinite(item.pay) ? item.pay : '';
  }
  const rows = $('requirement-rows');
  rows.innerHTML = '';
  (item?.requirements?.length ? item.requirements : [{}]).forEach(r => rows.appendChild(requirementRow(r)));
  fillDatalists();
  editor.showModal();
}

form.addEventListener('submit', e => {
  const fields = form.elements;
  const requirements = [...document.querySelectorAll('#requirement-rows .requirement-row')].map(row => {
    const type = row.querySelector('[name="req-type"]').value.trim();
    const detail = row.querySelector('[name="req-detail"]').value.trim();
    const leadText = row.querySelector('[name="req-lead"]').value;
    if (!type && !detail) return null;
    return {
      id: row.dataset.id,
      type: normalizeType(type),
      detail,
      lead: leadText === '' ? null : Number(leadText),
      done: row.querySelector('[name="req-done"]').checked
    };
  }).filter(Boolean);

  const item = {
    id: editingId || newId(),
    name: fields.name.value.trim(),
    deadline: fields.deadline.value,
    category: fields.category.value.trim(),
    location: fields.location.value.trim(),
    pay: fields.pay.value === '' ? null : Number(fields.pay.value),
    link: fields.link.value.trim(),
    blurb: fields.blurb.value.trim(),
    requirements
  };
  if (!item.name || !normalizeDate(item.deadline)) { e.preventDefault(); return; }

  const index = state.items.findIndex(i => i.id === item.id);
  if (index >= 0) state.items[index] = item;
  else state.items.push(item);
  state.selectedId = item.id;
  const d = parseDate(item.deadline);
  state.month = new Date(d.getFullYear(), d.getMonth(), 1);
  setStatus(`Saved "${item.name}".`);
  commit();
});

$('add-requirement').addEventListener('click', () => {
  const row = requirementRow();
  $('requirement-rows').appendChild(row);
  row.querySelector('input').focus();
});
$('cancel-edit').addEventListener('click', () => editor.close());

/* ========== Actions ========== */
function importItems(items) {
  // Rows matching an existing name + deadline replace it; others are added
  let replaced = 0;
  items.forEach(item => {
    const index = state.items.findIndex(i => i.name.toLowerCase() === item.name.toLowerCase() && i.deadline === item.deadline);
    if (index >= 0) { item.id = state.items[index].id; state.items[index] = item; replaced++; }
    else state.items.push(item);
  });
  return replaced;
}

$('add-button').addEventListener('click', () => openEditor());
$('import-button').addEventListener('click', () => $('csv-input').click());

$('csv-input').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const { items, errors } = csvToItems(await file.text());
  if (!items.length) {
    setStatus(`Couldn't import ${file.name}. ${errors.slice(0, 3).join(' ')}`, true);
    return;
  }
  const replaced = importItems(items);
  state.selectedId = null;
  const first = parseDate([...items].sort((a, b) => a.deadline.localeCompare(b.deadline))[0].deadline);
  const today = todayDate();
  const target = first > today ? today : first;
  state.month = new Date(target.getFullYear(), target.getMonth(), 1);
  const added = items.length - replaced;
  let message = `Imported ${items.length} deadline${items.length === 1 ? '' : 's'} (${added} new, ${replaced} updated).`;
  if (errors.length) message += ` Skipped ${errors.length}: ${errors.slice(0, 3).join('; ')}${errors.length > 3 ? '…' : ''}`;
  setStatus(message, errors.length > 0);
  commit();
});

$('export-csv-button').addEventListener('click', () => downloadFile('deadlines.csv', itemsToCsv(state.items), 'text/csv'));
$('export-ics-button').addEventListener('click', () => {
  downloadFile('deadlines.ics', buildIcs(), 'text/calendar');
  setStatus('Downloaded deadlines.ics. Open it to add these dates to Apple, Google or Outlook Calendar.');
});
$('template-button').addEventListener('click', () => downloadFile('calendar-template.csv', TEMPLATE_CSV, 'text/csv'));

$('clear-button').addEventListener('click', () => {
  if (!confirm(`Delete all ${state.items.length} deadlines from this browser? Export a CSV first if you want to keep them.`)) return;
  state.items = [];
  state.selectedId = null;
  setStatus('Cleared.');
  commit();
});

$('example-button').addEventListener('click', () => {
  // Example dates are relative to today so the calendar always has something nearby
  const today = todayDate();
  const iso = n => toIso(addDays(today, n));
  const { items } = csvToItems(TEMPLATE_CSV);
  [40, 18, 60].forEach((n, i) => { items[i].deadline = iso(n); });
  importItems(items);
  state.month = new Date(today.getFullYear(), today.getMonth(), 1);
  setStatus('Loaded example data. Edit or clear it whenever you like.');
  commit();
});

const shiftMonth = n => { state.month = new Date(state.month.getFullYear(), state.month.getMonth() + n, 1); renderCalendar(); };
$('prev-month').addEventListener('click', () => shiftMonth(-1));
$('next-month').addEventListener('click', () => shiftMonth(1));
$('today-button').addEventListener('click', () => { const t = todayDate(); state.month = new Date(t.getFullYear(), t.getMonth(), 1); renderCalendar(); });
$('color-by').addEventListener('change', e => { state.colorBy = e.target.value; renderAll(); });

// Delegated clicks: chips, rows and cards open details; detail buttons act on the selection
$('calendar-area').addEventListener('click', e => {
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (action === 'close') { state.selectedId = null; renderDetail(); return; }
  if (action === 'edit') { openEditor(itemById(state.selectedId)); return; }
  if (action === 'delete') {
    const item = itemById(state.selectedId);
    if (item && confirm(`Delete "${item.name}"?`)) {
      state.items = state.items.filter(i => i.id !== item.id);
      state.selectedId = null;
      setStatus(`Deleted "${item.name}".`);
      commit();
    }
    return;
  }
  const target = e.target.closest('[data-item]');
  if (target && !e.target.matches('input')) {
    state.selectedId = target.dataset.item;
    renderDetail();
    if (window.innerWidth <= 960) $('detail-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});

$('calendar-area').addEventListener('change', e => {
  const { toggleItem, toggleReq, leadType } = e.target.dataset;
  if (toggleItem) {
    const req = itemById(toggleItem)?.requirements.find(r => r.id === toggleReq);
    if (req) { req.done = e.target.checked; commit(); }
  } else if (leadType) {
    const days = Number(e.target.value);
    if (e.target.value !== '' && days >= 0) { state.leadTimes[leadType] = days; commit(); }
  }
});

/* ========== Start ========== */
load();
state.month = (() => { const t = todayDate(); return new Date(t.getFullYear(), t.getMonth(), 1); })();
renderAll();
