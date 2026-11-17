// TEMCO product assistant: chat panel controller (loaded on demand by main.js).
// The SDK, the knowledge base and the agent loop load lazily on first use.

import { renderMarkdown } from './md.js';

const V = new URL(import.meta.url).search; // cache-busting version, forwarded to sibling modules
const ROOT = document.documentElement.dataset.root || './';
const KEY = 'temco-agent-key';
const CHAT = 'temco-agent-chat';
const FEEDBACK = 'temco-agent-feedback';

const store = {
  get: (s, k) => { try { return s.getItem(k); } catch { return null; } },
  set: (s, k, v) => { try { s.setItem(k, v); return true; } catch { return false; } },
  del: (s, k) => { try { s.removeItem(k); } catch { /* blocked storage */ } },
};
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const svg = (d, size = 16) => `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  up: '<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>',
  down: '<path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>',
  copy: '<rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  retry: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  search: '<circle cx="11" cy="11" r="7.5"/><path d="m20.5 20.5-4.2-4.2"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
};
const STEP_ICON = { search_products: I.search, get_product: I.box, search_documentation: I.file };

export function mount(panel, { onLinkNavigate = () => {} } = {}) {
  const log = panel.querySelector('[data-agent-log]');
  const form = panel.querySelector('[data-agent-form]');
  const input = form.querySelector('textarea');
  const submit = form.querySelector('[type=submit]');
  const welcome = panel.querySelector('[data-agent-welcome]');
  const ctx = readContext();

  let state = restore() || { history: [], view: [], ctx: null };
  let busy = false;
  let controller = null;
  let kbPromise = null;
  let clientPromise = null;
  let agentPromise = null;
  let pendingAfterKey = null;

  // ---------------------------------------------------------------- loading (lazy, cached)
  const loadKB = () => (kbPromise ||= Promise.all([
    import('./kb.js' + V),
    fetch(`${ROOT}assets/agent/kb.json${V}`).then((r) => { if (!r.ok) throw new Error('kb ' + r.status); return r.json(); }),
  ]).then(([{ KB }, data]) => new KB(data)).catch((e) => { kbPromise = null; throw e; }));
  const loadAgent = () => (agentPromise ||= import('./agent.js' + V));
  const getClient = () => (clientPromise ||= import(`../../vendor/anthropic-sdk.js${V}`).then(({ default: Anthropic }) =>
    new Anthropic({ apiKey: store.get(localStorage, KEY), dangerouslyAllowBrowser: true, maxRetries: 2, timeout: 120000 })));
  // Warm up in the background once the panel has finished opening.
  setTimeout(() => { loadKB().catch(() => {}); loadAgent(); }, 350);

  // ---------------------------------------------------------------- links inside answers
  const productSlugs = { has: () => true };
  loadKB().then((kb) => { productSlugs.has = (s) => kb.bySlug.has(s); }).catch(() => {});
  function resolveHref(href) {
    href = href.trim();
    const m = href.match(/^https?:\/\/(?:www\.)?temco\.ro(\/(?:produse|categorie-produs|contact|despre-noi|instruire-evenimente|produsele-noastre)\/[^?]*)$/i);
    if (m && !/\.pdf/i.test(href)) href = m[1];
    if (href.startsWith('/') && !href.startsWith('//')) {
      const slug = href.match(/^\/produse\/([^/#?]+)\/?/);
      if (slug && !productSlugs.has(slug[1])) return null; // never link to a page that does not exist
      return { href: ROOT + href.slice(1), external: false };
    }
    if (/^(mailto:|tel:)/i.test(href)) return { href, external: false };
    if (href.startsWith('#')) return { href, external: false };
    if (/^https?:\/\//i.test(href)) return { href, external: true };
    return null;
  }

  // ---------------------------------------------------------------- rendering
  function stepsHtml(steps, live) {
    const items = steps.map((s) => {
      if (s.note) return `<li class="note">${esc(s.note)}</li>`;
      const src = (s.sources || []).map((x) => `<a href="${esc(x.href)}"${x.external ? ' target="_blank" rel="noopener"' : ''}>${esc(x.title)}</a>`).join('');
      return `<li class="${s.done ? 'is-done' : 'is-run'}">${svg(STEP_ICON[s.name] || I.search, 14)}<span><span class="lbl">${esc(s.label)}</span>${s.summary ? ` <span class="res">${esc(s.summary)}</span>` : ''}${src ? `<span class="src">${src}</span>` : ''}</span></li>`;
    }).join('');
    if (live) return `<ol class="steps is-live">${items}</ol>`;
    const n = steps.filter((s) => !s.note).length;
    return n ? `<details class="steps"><summary>${svg(I.chevron, 14)}Cum am găsit răspunsul <span class="count">${n} ${n === 1 ? 'pas' : 'pași'}</span></summary><ol>${items}</ol></details>` : '';
  }

  function msgEl(m, i) {
    if (m.role === 'user') return `<div class="msg msg-user" data-i="${i}"><p>${esc(m.text)}</p></div>`;
    const body = m.error
      ? `<div class="msg-error" role="alert"><p>${esc(m.error)}</p>${m.retry ? `<button type="button" class="btn btn-line btn-sm" data-retry="${i}">${svg(I.retry)}Reîncearcă</button>` : ''}</div>`
      : `<div class="md">${renderMarkdown(m.text || '', resolveHref)}</div>`;
    const tools = !m.error && m.text ? `
      <div class="msg-tools">
        <button type="button" data-agent-copy="${i}" aria-label="Copiază răspunsul" title="Copiază">${svg(I.copy)}</button>
        <button type="button" data-rate="up" data-i="${i}" aria-label="Răspuns util" title="Util" aria-pressed="${m.rating === 'up'}">${svg(I.up)}</button>
        <button type="button" data-rate="down" data-i="${i}" aria-label="Răspuns greșit sau incomplet" title="De îmbunătățit" aria-pressed="${m.rating === 'down'}">${svg(I.down)}</button>
      </div>` : '';
    return `<div class="msg msg-ai" data-i="${i}">${stepsHtml(m.steps || [], false)}${body}${tools}</div>`;
  }

  function renderAll() {
    welcome.hidden = state.view.length > 0;
    log.querySelectorAll('.msg').forEach((n) => n.remove());
    log.insertAdjacentHTML('beforeend', state.view.map(msgEl).join(''));
    scrollDown(true);
  }

  function scrollDown(force = false) {
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 140;
    if (force || nearBottom) log.scrollTop = log.scrollHeight;
  }

  function persist() {
    const json = JSON.stringify(state);
    if (json.length > 4_000_000 || !store.set(sessionStorage, CHAT, json)) store.del(sessionStorage, CHAT);
  }
  function restore() {
    try { const s = JSON.parse(store.get(sessionStorage, CHAT) || 'null'); return s && Array.isArray(s.history) && Array.isArray(s.view) ? s : null; } catch { return null; }
  }

  // ---------------------------------------------------------------- API key (demo: kept in this browser only)
  const keyCard = panel.querySelector('[data-agent-key]');
  const keyForm = keyCard.querySelector('form');
  const keyInput = keyForm.querySelector('input');
  const keyMsg = keyCard.querySelector('[data-key-msg]');
  const keyClear = keyCard.querySelector('[data-key-clear]');
  function showKey(on, msg = '') {
    keyCard.hidden = !on;
    keyMsg.textContent = msg;
    keyMsg.hidden = !msg;
    const has = !!store.get(localStorage, KEY);
    keyClear.hidden = !has;
    keyInput.placeholder = has ? 'Cheie salvată · introduceți una nouă' : 'sk-ant-…';
    if (on) { keyInput.value = ''; setTimeout(() => keyInput.focus(), 30); }
  }
  keyForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = keyInput.value.trim();
    if (!v) { keyInput.focus(); return; }
    if (!store.set(localStorage, KEY, v)) { showKey(true, 'Browserul blochează stocarea locală. Încercați o fereastră obișnuită.'); return; }
    clientPromise = null;
    showKey(false);
    const q = pendingAfterKey; pendingAfterKey = null;
    if (q) send(q); else input.focus();
  });
  keyClear.addEventListener('click', () => { store.del(localStorage, KEY); clientPromise = null; showKey(true, 'Cheia a fost ștearsă din acest browser.'); });
  panel.querySelector('[data-agent-settings]').addEventListener('click', () => showKey(keyCard.hidden));
  keyCard.querySelector('[data-key-export]').addEventListener('click', exportFeedback);

  // ---------------------------------------------------------------- the turn
  async function send(text, { retryOf = null } = {}) {
    text = (text || '').trim();
    if (!text || busy) return;
    if (!store.get(localStorage, KEY)) { pendingAfterKey = text; showKey(true); return; }
    if (retryOf !== null) state.view.splice(retryOf, 1); // drop the failed answer, keep the question
    else state.view.push({ role: 'user', text });
    const view = { role: 'assistant', text: '', steps: [] };
    state.view.push(view);
    const vi = state.view.length - 1;
    renderAll();
    const el = log.querySelector(`.msg[data-i="${vi}"]`);
    el.innerHTML = `<ol class="steps is-live"><li class="is-run thinking"><span class="lbl">Mă gândesc</span></li></ol><div class="md is-streaming" aria-busy="true"></div>`;
    const md = el.querySelector('.md');
    const stepsBox = el.querySelector('.steps');
    setBusy(true);

    let buf = '';
    let raf = 0;
    const paint = () => {
      raf = 0;
      md.innerHTML = renderMarkdown(buf, resolveHref);
      let host = md.lastElementChild || md;
      while (/^(UL|OL)$/.test(host.tagName) && host.lastElementChild) host = host.lastElementChild;
      if (host.classList.contains('md-table')) host = md;
      host.insertAdjacentHTML('beforeend', '<span class="caret" aria-hidden="true"></span>');
      scrollDown();
    };
    const paintSteps = () => { stepsBox.innerHTML = stepsHtml(view.steps, true).replace(/^<ol[^>]*>|<\/ol>$/g, '') || '<li class="is-run thinking"><span class="lbl">Mă gândesc</span></li>'; scrollDown(); };
    const hist = state.history;
    const before = hist.length;
    controller = new AbortController();
    const noteCtx = ctx.note && state.ctx !== ctx.note ? ctx.note : null;

    try {
      const [kb, client, { runTurn }] = await Promise.all([loadKB(), getClient(), loadAgent()]);
      const res = await runTurn({
        client, kb, history: hist, text, context: noteCtx, signal: controller.signal,
        onEvent: (e) => {
          if (e.type === 'iteration' && e.index > 0) {
            // text written before a tool call is an interim thought: move it into the steps
            if (buf.trim()) view.steps.push({ note: buf.trim().slice(0, 220) });
            buf = ''; md.innerHTML = '';
            view.steps.filter((s) => !s.note).forEach((s) => { s.done = true; });
            paintSteps();
          } else if (e.type === 'text') {
            buf += e.delta;
            if (!raf) raf = requestAnimationFrame(paint);
          } else if (e.type === 'step') {
            view.steps.push({ id: e.id, name: e.name, label: e.label });
            paintSteps();
          } else if (e.type === 'result') {
            const s = view.steps.find((x) => x.id === e.id);
            if (s) Object.assign(s, summarize(e), { done: true });
            paintSteps();
          }
        },
      });
      if (noteCtx) state.ctx = noteCtx;
      view.steps.forEach((s) => { s.done = true; });
      view.text = res.text || buf || 'Nu am găsit un răspuns. Reformulați întrebarea sau contactați echipa TEMCO: 021 252 46 50, office@temco.ro.';
      view.q = text;
    } catch (err) {
      hist.length = before; // keep the conversation valid for the next turn
      const aborted = err?.name === 'AbortError' || /abort/i.test(err?.constructor?.name || '') || controller?.signal.aborted;
      if (aborted && buf.trim()) { view.text = buf.trim() + '\n\n*(oprit)*'; }
      else {
        view.error = aborted ? 'Oprit.' : explain(err);
        view.retry = true;
        if (err?.status === 401) { store.del(localStorage, KEY); clientPromise = null; pendingAfterKey = null; showKey(true, 'Cheia API nu a fost acceptată. Introduceți o cheie validă.'); }
      }
      if (!aborted) console.warn('[asistent]', err);
    } finally {
      cancelAnimationFrame(raf);
      controller = null;
      setBusy(false);
      persist();
      renderAll();
    }
  }

  function summarize(e) {
    if (e.error) return { summary: 'eroare' };
    const out = e.output;
    if (e.name === 'search_products') return { summary: Array.isArray(out) ? `${out.length} ${out.length === 1 ? 'produs' : 'produse'}` : 'niciun rezultat' };
    if (e.name === 'get_product') {
      if (!out || typeof out !== 'object') return { summary: 'negăsit' };
      return { summary: out.name, sources: [{ title: 'Fișa produsului', ...resolveHref(out.url) }].filter((x) => x.href) };
    }
    if (e.name === 'search_documentation') {
      if (!Array.isArray(out)) return { summary: 'niciun pasaj' };
      const seen = new Set();
      const sources = [];
      for (const r of out) {
        const key = r.url.replace(/#.*/, '');
        if (seen.has(key) || sources.length >= 3) continue;
        seen.add(key);
        const ref = resolveHref(r.url);
        if (ref) sources.push({ ...ref, title: `${shortTitle(r.title)}${r.page ? `, p. ${r.page}` : ''}` });
      }
      return { summary: `${out.length} pasaje`, sources };
    }
    return {};
  }
  const shortTitle = (t = '') => { t = t.replace(/^(Site producător|Magazin online): /, '').replace(/\s*\([^)]*\)?$/, '') || t; return t.length > 46 ? t.slice(0, 44) + '…' : t; };

  function explain(err) {
    const s = err?.status;
    if (s === 401) return 'Cheia API nu a fost acceptată.';
    if (s === 403) return 'Cheia API nu are acces la acest model.';
    if (s === 429) return 'Prea multe cereri într-un timp scurt. Reîncercați în câteva secunde.';
    if (s === 529 || s >= 500) return 'Serviciul AI este momentan supraîncărcat. Reîncercați.';
    if (s === 400) return `Cererea a fost respinsă: ${(err.message || '').slice(0, 200)}`;
    if (/kb \d+/.test(err?.message || '')) return 'Nu am putut încărca baza de cunoștințe. Reîncărcați pagina.';
    if (/connection|fetch|network/i.test(`${err?.constructor?.name} ${err?.message}`)) return 'Nu mă pot conecta. Verificați conexiunea la internet.';
    return `A apărut o eroare: ${(err?.message || err || '').toString().slice(0, 200)}`;
  }

  function setBusy(on) {
    busy = on;
    panel.classList.toggle('is-busy', on);
    submit.setAttribute('aria-label', on ? 'Oprește' : 'Trimite');
    submit.dataset.mode = on ? 'stop' : 'send';
    input.disabled = false;
    updateSubmit();
  }
  const updateSubmit = () => { submit.disabled = !busy && !input.value.trim(); };

  // ---------------------------------------------------------------- feedback (the loop that makes answers better)
  function rate(i, value) {
    const m = state.view[i];
    if (!m) return;
    m.rating = m.rating === value ? null : value;
    let all = [];
    try { all = JSON.parse(store.get(localStorage, FEEDBACK) || '[]'); } catch { /* reset */ }
    all = all.filter((f) => !(f.q === m.q && f.answer === m.text));
    if (m.rating) all.push({ at: new Date().toISOString(), page: location.pathname, rating: m.rating, q: m.q, answer: m.text, steps: (m.steps || []).filter((s) => !s.note).map((s) => `${s.label} -> ${s.summary || ''}`) });
    store.set(localStorage, FEEDBACK, JSON.stringify(all));
    persist();
    renderAll();
  }
  function exportFeedback() {
    const data = store.get(localStorage, FEEDBACK) || '[]';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    a.download = `temco-asistent-evaluari-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------------------------------------------------------------- events
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy) { controller?.abort(); return; }
    const q = input.value;
    input.value = ''; autosize(); updateSubmit();
    send(q);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) form.requestSubmit(); }
  });
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 140) + 'px'; };
  input.addEventListener('input', () => { autosize(); updateSubmit(); });

  panel.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-agent-chip]');
    if (chip) { send(chip.dataset.agentChip || chip.textContent); return; }
    const retry = e.target.closest('[data-retry]');
    if (retry) {
      const i = +retry.dataset.retry;
      const q = state.view[i - 1]?.role === 'user' ? state.view[i - 1].text : null;
      if (q) send(q, { retryOf: i });
      return;
    }
    const copy = e.target.closest('[data-agent-copy]');
    if (copy) {
      const m = state.view[+copy.dataset.agentCopy];
      try { await navigator.clipboard.writeText(m.text); copy.innerHTML = svg(I.check); setTimeout(() => { copy.innerHTML = svg(I.copy); }, 1500); } catch { /* clipboard blocked */ }
      return;
    }
    const r = e.target.closest('[data-rate]');
    if (r) { rate(+r.dataset.i, r.dataset.rate); return; }
    const a = e.target.closest('.msg a[href]');
    if (a && !a.target) onLinkNavigate(a);
  });
  panel.querySelector('[data-agent-reset]').addEventListener('click', () => {
    controller?.abort();
    state = { history: [], view: [], ctx: null };
    store.del(sessionStorage, CHAT);
    renderAll();
    input.focus();
  });

  // contextual suggestions on product pages
  if (ctx.chips?.length) {
    const box = welcome.querySelector('[data-agent-chips]');
    box.insertAdjacentHTML('afterbegin', ctx.chips.map((c) => `<li><button type="button" data-agent-chip="${esc(c)}" class="is-ctx">${esc(c)}${svg(I.chevron, 14)}</button></li>`).join(''));
    [...box.children].slice(ctx.chips.length + 2).forEach((li) => li.remove());
  }

  renderAll();
  updateSubmit();
  return { send, focus: () => input.focus() };
}

function readContext() {
  const m = document.querySelector('meta[name="temco-agent"]');
  if (!m) return {};
  try { return JSON.parse(m.content); } catch { return {}; }
}
