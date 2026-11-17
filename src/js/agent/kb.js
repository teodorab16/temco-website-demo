// TEMCO knowledge base: BM25 search over products and documentation chunks.
// Runs unchanged in the browser and in Node (no dependencies).

export function fold(s = '') {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[șş]/gi, 's').replace(/[țţ]/gi, 't').toLowerCase();
}

const STOP = new Set(`a ai al ale alt am an ar are as asa au ca cand care cat ce cel cea cei cele cu cum da dar de deci din dintre doar e ea ei el ele este eu fi fie fost iar il in inca intr intre la le li lor lui m ma mai mi mult ne nici nu o ori ori pe pentru prin sa sau se si sunt te ti tot toti un una unde unei unor unui va voi vom
the and or of to in on for with by is are be as at from this that it its an a which can your you our we has have was were not no all any more most such these those than then into over also may per via etc`.split(/\s+/));

export function tokenize(text) {
  const words = fold(text).match(/[a-z0-9]+(?:[-./][a-z0-9]+)*/g) || [];
  const out = [];
  for (const w of words) {
    const parts = w.split(/[-./]/).filter(Boolean);
    for (const p of parts) if (p.length > 1 && !STOP.has(p)) out.push(p);
    if (parts.length > 1) out.push(parts.join('')); // "BF-H190" also matches "bfh190"
  }
  return out;
}

class Index {
  constructor(texts) {
    this.n = texts.length;
    this.len = new Float32Array(this.n);
    this.post = new Map(); // term -> [docIdx, tf, docIdx, tf, ...]
    let total = 0;
    texts.forEach((t, i) => {
      const toks = tokenize(t);
      this.len[i] = toks.length || 1;
      total += this.len[i];
      const tf = new Map();
      for (const w of toks) tf.set(w, (tf.get(w) || 0) + 1);
      for (const [w, c] of tf) {
        let arr = this.post.get(w);
        if (!arr) this.post.set(w, (arr = []));
        arr.push(i, c);
      }
    });
    this.avg = total / Math.max(1, this.n);
    this.vocab = [...this.post.keys()];
  }
  // Query terms + prefix expansion (handles Romanian/English word endings:
  // bronhoscop ~ bronhoscoape ~ bronhoscopie, compresor ~ compresoare)
  expand(term) {
    const out = [[term, 1]];
    if (term.length >= 5) {
      const stem = term.slice(0, Math.max(5, term.length - 3));
      for (const v of this.vocab) if (v !== term && v.startsWith(stem)) out.push([v, 0.55]);
    }
    return out;
  }
  search(query, { filter = null, limit = 8 } = {}) {
    const k1 = 1.4, b = 0.72;
    const scores = new Map();
    const qterms = [...new Set(tokenize(query))];
    for (const q of qterms) {
      for (const [term, w] of this.expand(q)) {
        const arr = this.post.get(term);
        if (!arr) continue;
        const df = arr.length / 2;
        const idf = Math.log(1 + (this.n - df + 0.5) / (df + 0.5));
        for (let j = 0; j < arr.length; j += 2) {
          const d = arr[j];
          if (filter && !filter(d)) continue;
          const tf = arr[j + 1];
          const s = w * idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * this.len[d] / this.avg));
          scores.set(d, (scores.get(d) || 0) + s);
        }
      }
    }
    return [...scores].sort((x, y) => y[1] - x[1]).slice(0, limit);
  }
}

export class KB {
  constructor(data) {
    this.data = data;
    this.products = data.products;
    this.chunks = data.chunks;
    this.bySlug = new Map(this.products.map((p, i) => [p.slug, i]));
    // Product search document: name and model weigh most
    this.pIndex = new Index(this.products.map((p) => [
      p.name, p.name, p.name, p.model, p.model, p.model, p.manufacturer, p.manufacturer,
      p.category, p.category, (p.tags || []).join(' '), (p.description || '').slice(0, 1500),
    ].filter(Boolean).join(' \n ')));
    this.cIndex = new Index(this.chunks.map((c) => `${c.title} \n ${c.x}`));
  }

  productSummary(i) {
    const p = this.products[i];
    return {
      slug: p.slug, name: p.name, model: p.model || null, manufacturer: p.manufacturer || null,
      category: p.category, url: p.url, brochures: (p.docs || []).length,
      online_shop: p.shopUrl || null,
      summary: (p.description || '').slice(0, 260) || null,
    };
  }

  searchProducts(query, { category = '', manufacturer = '', limit = 8 } = {}) {
    const cf = fold(category), mf = fold(manufacturer);
    const filter = (cf || mf) ? (i) => {
      const p = this.products[i];
      return (!cf || fold(p.category).includes(cf)) && (!mf || fold(p.manufacturer || '').includes(mf));
    } : null;
    let hits = query && query.trim() ? this.pIndex.search(query, { filter, limit }) : [];
    if (!hits.length && filter) hits = this.products.map((_, i) => [i, 1]).filter(([i]) => filter(i)).slice(0, limit);
    return hits.map(([i]) => this.productSummary(i));
  }

  getProduct(ref) {
    let i = this.bySlug.get(ref);
    if (i === undefined) {
      const hit = this.pIndex.search(ref, { limit: 1 })[0];
      if (!hit) return null;
      i = hit[0];
    }
    const p = this.products[i];
    return {
      ...p,
      documents: (p.docs || []).map((d) => ({ title: d.label, url: d.url, pages: d.pages || null })),
      docs: undefined,
    };
  }

  searchDocs(query, { product = '', limit = 6 } = {}) {
    let filter = null;
    if (product) {
      const i = this.bySlug.has(product) ? this.bySlug.get(product) : this.pIndex.search(product, { limit: 1 })[0]?.[0];
      if (i !== undefined) filter = (d) => (this.chunks[d].p || []).includes(i);
    }
    let hits = this.cIndex.search(query, { filter, limit });
    if (!hits.length && filter) hits = this.cIndex.search(query, { limit }); // fall back to all docs
    return hits.map(([d, score]) => {
      const c = this.chunks[d];
      return {
        source: c.t, title: c.title, url: c.page ? `${c.url}#page=${c.page}` : c.url,
        page: c.page || null,
        products: (c.p || []).slice(0, 4).map((i) => ({ name: this.products[i].name, url: this.products[i].url })),
        relevance: Math.round(score * 10) / 10,
        text: c.x,
      };
    });
  }
}
