// TEMCO product assistant: a Claude tool-use loop over the TEMCO knowledge base.
// Environment-agnostic: pass an Anthropic SDK client (browser or Node) and a KB.

export const MODEL = 'claude-opus-5-5';

export const TOOLS = [
  {
    name: 'search_products',
    description: 'Search the TEMCO product catalogue (315 products). Returns matching products with name, model, manufacturer, category, page URL and a short summary. Use for "do you have…", "which products…", finding a model, or listing products of a category or manufacturer.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords: product type, model code, feature. Romanian and/or English.' },
        category: { type: 'string', description: 'Optional category filter, e.g. "Endoscopie", "Stomatologie", "Microscopie".' },
        manufacturer: { type: 'string', description: 'Optional manufacturer filter, e.g. "Olympus", "Dürr Dental".' },
        limit: { type: 'integer', description: 'Max results (default 8, max 20).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_product',
    description: 'Get the full record of one product: description from the TEMCO page, model, manufacturer and its website, category, online shop link and the list of official documents (brochures, datasheets). Use after search_products, with the product slug.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: { slug: { type: 'string', description: 'Product slug from search_products (or a product name / model as fallback).' } },
      required: ['slug'],
    },
  },
  {
    name: 'search_documentation',
    description: 'Full-text search inside the official documentation: manufacturer brochures and datasheets (PDF, mostly in English, searched page by page), TEMCO product pages, the TEMCO online shop and manufacturer web pages. Returns passages with their source URL (PDF links include #page=N). Use for specifications, features, dimensions, compatibility, comparisons.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to find. Include the model code and English technical terms, e.g. "BF-H190 working channel diameter".' },
        product_slug: { type: 'string', description: 'Optional: restrict to the documents of one product.' },
      },
      required: ['query'],
    },
  },
];

export function systemPrompt(kb) {
  const d = kb.data;
  const domains = d.categories.filter((c) => !c.parent)
    .map((c) => `- ${c.name} (${c.count}): ${d.categories.filter((k) => k.parent === c.id && k.count).map((k) => k.name).join(', ') || 'no subcategories'}`).join('\n');
  return `You are the product assistant on the website of TEMCO (Tehno Electro Medical Company), a Romanian distributor of medical equipment since 1990. You help doctors, clinics, hospitals and procurement staff find products in TEMCO's catalogue and answer questions from the official product documentation.

## Company facts
${d.company}

## Catalogue (${d.products.length} products)
${domains}

## How to work
- Ground every factual statement about a product in what the tools return. Use search_products to find products, get_product for a product's details and documents, and search_documentation for specifications and features inside brochures, the online shop and manufacturer pages.
- Brochures are mostly in English while the site is in Romanian: search with the model code and with both Romanian and English terms (e.g. "bronhoscop bronchoscope BF-H190 working channel canal de lucru").
- Call independent tools in parallel. Stop searching once you have enough to answer well.
- If the documentation does not contain the answer, say so plainly and suggest contacting TEMCO. Never guess specifications, prices, stock or delivery times.

## How to answer
- Answer in the visitor's language (Romanian by default). Be concise: a direct answer first, then the key facts as a few bullets. Use a small table only for comparisons. Keep it under about 180 words unless asked for more.
- Link everything you mention with Markdown: product pages by their path, e.g. [Videobronhoscop EVIS EXERA III BF-H190](/produse/videobronhoscop-evis-exera-iii-bf-h190/); documents by their URL, keeping the #page=N anchor.
- When useful, end with one next step: the product page, the brochure, or [Solicită ofertă](/contact/#formular) / 021 252 46 50 / office@temco.ro.
- Prices are quoted on request. Mention the online shop only if a tool returned its link.
- Stay on equipment: do not give clinical or diagnostic advice.
- House style: never use the long dash characters (em dash, en dash). Use a comma, a colon or a plain hyphen instead.
- A system note may tell you which page the visitor is on. "Acest produs" / "this product" then means that product.`;
}

const STEP_LABEL = {
  search_products: (i) => `Caut în catalog: „${i.query || ''}”${i.category ? ` · ${i.category}` : ''}${i.manufacturer ? ` · ${i.manufacturer}` : ''}`,
  get_product: (i) => `Deschid fișa produsului: ${i.slug || ''}`,
  search_documentation: (i) => `Caut în documentație: „${i.query || ''}”`,
};

function runTool(kb, name, input) {
  const str = (v) => typeof v === 'string' && v.trim().length > 0;
  if (name === 'search_products') {
    if (!str(input.query) && !str(input.category) && !str(input.manufacturer)) throw new Error('query is required');
    const limit = Math.min(20, Math.max(1, Number.isInteger(input.limit) ? input.limit : 8));
    const res = kb.searchProducts(input.query || '', { category: input.category || '', manufacturer: input.manufacturer || '', limit });
    return res.length ? res : 'No matching products.';
  }
  if (name === 'get_product') {
    if (!str(input.slug)) throw new Error('slug is required');
    return kb.getProduct(input.slug.trim()) || 'Product not found.';
  }
  if (name === 'search_documentation') {
    if (!str(input.query)) throw new Error('query is required');
    const res = kb.searchDocs(input.query, { product: str(input.product_slug) ? input.product_slug.trim() : '' });
    return res.length ? res : 'No passages found.';
  }
  throw new Error(`Unknown tool ${name}`);
}

function streamOnce(client, { system, history, effort, signal, onEvent }) {
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    system,
    tools: TOOLS,
    messages: history,
    output_config: { effort },
    cache_control: { type: 'ephemeral' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  }, { signal });
  stream.on('text', (delta) => onEvent({ type: 'text', delta }));
  return stream.finalMessage();
}

function foldSystemNotes(history) {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.role !== 'system') continue;
    const prev = history[i - 1];
    const note = { type: 'text', text: `<system-reminder>${typeof m.content === 'string' ? m.content : ''}</system-reminder>` };
    if (prev && prev.role === 'user') prev.content = typeof prev.content === 'string' ? [{ type: 'text', text: prev.content }, note] : [...prev.content, note];
    history.splice(i, 1);
  }
}

/**
 * One visitor turn. `history` is the running conversation (Anthropic message
 * params) and is appended to in place: assistant turns are kept exactly as
 * returned (thinking blocks included) so later turns stay valid.
 * onEvent receives {type:'iteration', index} | {type:'text', delta} | {type:'step', id, name, input, label}
 * | {type:'result', id, name, output|error}.
 */
export async function runTurn({ client, kb, history, text, context = null, onEvent = () => {}, signal, effort = 'low', maxIterations = 8 }) {
  history.push({ role: 'user', content: text });
  if (context) history.push({ role: 'system', content: context }); // mid-conversation operator note (page the visitor is on)
  const system = systemPrompt(kb);
  for (let i = 0; i < maxIterations; i++) {
    onEvent({ type: 'iteration', index: i });
    let msg;
    try {
      msg = await streamOnce(client, { system, history, effort, signal, onEvent });
    } catch (err) {
      // A model that rejects mid-conversation system messages: fold them into user text and retry once.
      if (!(err?.status === 400 && /role.{0,8}system/i.test(err.message || '')) || !history.some((m) => m.role === 'system')) throw err;
      foldSystemNotes(history);
      msg = await streamOnce(client, { system, history, effort, signal, onEvent });
    }
    history.push({ role: 'assistant', content: msg.content });

    const answer = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (msg.stop_reason === 'refusal') return { text: answer || 'Nu pot răspunde la această întrebare.', stop: 'refusal', usage: msg.usage };
    const uses = msg.content.filter((b) => b.type === 'tool_use');
    if (msg.stop_reason !== 'tool_use' || !uses.length) return { text: answer, stop: msg.stop_reason, usage: msg.usage };

    const results = uses.map((u) => {
      const input = u.input && typeof u.input === 'object' ? u.input : {};
      onEvent({ type: 'step', id: u.id, name: u.name, input, label: (STEP_LABEL[u.name] || ((x) => u.name))(input) });
      try {
        const out = runTool(kb, u.name, input);
        onEvent({ type: 'result', id: u.id, name: u.name, output: out });
        return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) };
      } catch (err) {
        onEvent({ type: 'result', id: u.id, name: u.name, error: String(err.message || err) });
        return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: String(err.message || err) };
      }
    });
    history.push({ role: 'user', content: results });
  }
  return { text: 'Am atins limita de pași pentru această întrebare. Reformulați, vă rog, sau contactați echipa TEMCO.', stop: 'max_iterations' };
}
