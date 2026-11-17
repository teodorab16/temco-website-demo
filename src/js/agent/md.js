// Small, safe Markdown renderer for assistant answers.
// Escapes all HTML first, then supports: paragraphs, **bold**, *italic*, `code`,
// [links](url), bullet / numbered lists, ### headings and pipe tables.

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// No long dashes on this site (house style), even if the model writes them.
export const undash = (s) => s
  .replace(/(\d)\s*[–—]\s*(\d)/g, '$1-$2')
  .replace(/\s+[–—]\s+/g, ', ')
  .replace(/[–—]/g, '-');

/** resolveHref(href) -> {href, external} | null (null = render as plain text) */
const anchor = (r, label) => `<a href="${esc(r.href)}"${r.external ? ' target="_blank" rel="noopener"' : ''}>${label}</a>`;

function inline(s, resolveHref) {
  // Work on escaped text; code spans and finished links are parked as placeholders.
  let out = esc(s);
  const parked = [];
  const park = (html) => { parked.push(html); return `\u0000${parked.length - 1}\u0000`; };
  const unesc = (u) => u.replace(/&amp;/g, '&');
  out = out.replace(/`([^`\n]+)`/g, (m, c) => park(`<code>${c}</code>`));
  out = out.replace(/\[([^\]\n]{1,300})\]\(([^)\s]{1,600})\)/g, (m, label, href) => {
    const r = resolveHref(unesc(href));
    const text = label.replace(/\*\*/g, '');
    return r ? park(anchor(r, text)) : text;
  });
  out = out.replace(/https?:\/\/[^\s<)"]+[^\s<)".,;:!?]/gi, (url) => {
    const r = resolveHref(unesc(url));
    const short = unesc(url).replace(/^https?:\/\/(www\.)?/, '');
    return r ? park(anchor(r, esc(short.length > 52 ? short.slice(0, 50) + '…' : short))) : url;
  });
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (m, i) => parked[+i]);
}

const isTableRow = (l) => /^\s*\|.*\|\s*$/.test(l);
const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export function renderMarkdown(src, resolveHref) {
  const lines = undash(src).replace(/\r/g, '').split('\n');
  const html = [];
  let para = [];
  let list = null; // {type, items}
  const flushPara = () => { if (para.length) { html.push(`<p>${para.map((l) => inline(l, resolveHref)).join('<br>')}</p>`); para = []; } };
  const flushList = () => {
    if (list) { html.push(`<${list.type}>${list.items.map((i) => `<li>${inline(i, resolveHref)}</li>`).join('')}</${list.type}>`); list = null; }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { flushPara(); flushList(); continue; }
    // table
    if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flushPara(); flushList();
      const head = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && isTableRow(lines[i])) rows.push(cells(lines[i++]));
      i--;
      html.push(`<div class="md-table"><table><thead><tr>${head.map((c) => `<th>${inline(c, resolveHref)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c, resolveHref)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const h = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (h) { flushPara(); flushList(); html.push(`<h4>${inline(h[1].replace(/\*\*/g, ''), resolveHref)}</h4>`); continue; }
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const type = ul ? 'ul' : 'ol';
      if (!list || list.type !== type) { flushList(); list = { type, items: [] }; }
      list.items.push((ul || ol)[1]);
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += ' ' + line.trim(); continue; }
    flushList();
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushPara(); continue; }
    para.push(line.trim());
  }
  flushPara(); flushList();
  return html.join('');
}
