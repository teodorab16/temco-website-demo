// Browser test of the product assistant with a mocked Anthropic API (SSE): exercises the real
// SDK, the tool loop, streaming, links, rating, persistence across pages and the mobile layout.
//   node scripts/serve.mjs            (in another terminal)
//   node scripts/test-agent-ui.cjs     BASE=https://teodorab16.github.io/temco-website-demo/ to test live
// Screenshots go to OUT (default: the system temp folder).
const { chromium } = require('playwright');
const OUT = process.env.OUT || require('path').join(require('os').tmpdir(), 'temco-agent-shots');
require('fs').mkdirSync(OUT, { recursive: true });

const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const start = (id) => ({ type: 'message_start', message: { id, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 1 } } });
function toolTurn(id, calls) {
  const ev = [start(id)];
  calls.forEach((c, i) => {
    ev.push({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: `toolu_${id}_${i}`, name: c.name, input: {} } });
    ev.push({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } });
    ev.push({ type: 'content_block_stop', index: i });
  });
  ev.push({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 40 } });
  ev.push({ type: 'message_stop' });
  return sse(ev);
}
function textTurn(id, text) {
  const ev = [start(id), { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }];
  for (let i = 0; i < text.length; i += 18) ev.push({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 18) } });
  ev.push({ type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 120 } }, { type: 'message_stop' });
  return sse(ev);
}
const ANSWER = `Canalul de lucru al **BF-H190** are **2,0 mm** \u2014 conform broșurii Olympus.

- Imagine HDTV, compatibil cu procesorul EVIS EXERA III
- Pagina produsului: [Videobronhoscop EVIS EXERA III BF-H190](/produse/videobronhoscop-evis-exera-iii-bf-h190/)
- Link inventat: [Produs inexistent](/produse/nu-exista/)

| Model | Canal |
|---|---|
| BF-H190 | 2,0 mm |

Pentru ofertă: [Solicită ofertă](/contact/#formular) sau 021 252 46 50.`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`console.${m.type()}: ${m.text()}`); });
  const bodies = [];
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = JSON.parse(req.postData());
    bodies.push({ body, headers: await req.allHeaders() });
    const last = body.messages[body.messages.length - 1];
    const hasResults = Array.isArray(last.content) && last.content.some((b) => b.type === 'tool_result');
    const n = bodies.length;
    const payload = !hasResults
      ? toolTurn('m' + n, [{ name: 'search_products', input: { query: 'BF-H190 bronhoscop' } }, { name: 'search_documentation', input: { query: 'BF-H190 working channel diameter', product_slug: 'videobronhoscop-evis-exera-iii-bf-h190' } }])
      : textTurn('m' + n, ANSWER);
    await new Promise((r) => setTimeout(r, 400));
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream', 'request-id': 'req_test' }, body: payload });
  });

  await page.goto((process.env.BASE || 'http://localhost:8080/') + 'produse/videobronhoscop-evis-exera-iii-bf-h190/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1600);
  await page.screenshot({ path: OUT + '/1-fab.png' });

  // open -> welcome with contextual chips
  await page.click('[data-agent-open]');
  await page.waitForTimeout(600);
  await page.screenshot({ path: OUT + '/2-open.png' });
  const chips = await page.$$eval('[data-agent-chip]', (b) => b.map((x) => x.textContent.trim()));
  console.log('chips:', chips);

  // no key -> key card
  await page.click('[data-agent-chip]');
  await page.waitForTimeout(300);
  console.log('key card visible:', await page.isVisible('[data-agent-key]'));
  await page.screenshot({ path: OUT + '/3-key.png' });
  await page.fill('#agent-key-input', 'sk-ant-test-dummy');
  await page.press('#agent-key-input', 'Enter');

  // streaming
  await page.waitForSelector('.msg-ai .steps li', { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: OUT + '/4-steps.png' });
  await page.waitForSelector('.msg-ai .msg-tools', { timeout: 20000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: OUT + '/5-answer.png' });

  const html = await page.$eval('.msg-ai .md', (e) => e.innerHTML);
  console.log('dash-free:', !/[\u2013\u2014]/.test(html));
  console.log('bad link removed:', !html.includes('nu-exista'), '| product link:', (html.match(/href="([^"]*bf-h190[^"]*)"/) || [])[1]);
  console.log('requests:', bodies.length);
  const b1 = bodies[0].body;
  console.log('req1 model/effort/betas/fallbacks:', b1.model, JSON.stringify(b1.output_config), bodies[0].headers['anthropic-beta'], b1.fallbacks, '| cache_control:', JSON.stringify(b1.cache_control));
  console.log('req1 roles:', b1.messages.map((m) => m.role).join(','), '| system note:', JSON.stringify(b1.messages.find((m) => m.role === 'system')?.content).slice(0, 90));
  console.log('req1 header names:', Object.keys(bodies[0].headers).join(' '), '| key value ok:', bodies[0].headers['x-api-key'] === 'sk-ant-test-dummy' || bodies[0].headers['authorization'] === 'Bearer sk-ant-test-dummy');
  console.log('req1 browser header:', bodies[0].headers['anthropic-dangerous-direct-browser-access'], '| api key header present:', !!bodies[0].headers['x-api-key']);
  const b2 = bodies[1].body;
  console.log('req2 roles:', b2.messages.map((m) => m.role).join(','));
  const tr = b2.messages[b2.messages.length - 1].content;
  console.log('tool results:', tr.map((r) => `${r.is_error ? 'ERR ' : ''}${r.content.length}ch`).join(', '));
  console.log('doc result head:', JSON.parse(tr[1].content)[0]?.title, JSON.parse(tr[1].content)[0]?.url);

  // steps details expand
  await page.click('details.steps summary');
  await page.waitForTimeout(250);
  await page.screenshot({ path: OUT + '/6-steps-open.png' });
  // rating
  await page.click('[data-rate="up"]');
  console.log('feedback stored:', await page.evaluate(() => JSON.parse(localStorage.getItem('temco-agent-feedback') || '[]').length));

  // navigate via answer link: conversation persists and panel stays open
  await Promise.all([page.waitForNavigation(), page.click('.msg-ai .md a[href*="contact"]')]);
  await page.waitForTimeout(900);
  console.log('after nav: panel open:', await page.isVisible('[data-agent]'), '| messages:', await page.$$eval('.msg', (m) => m.length));
  await page.screenshot({ path: OUT + '/7-after-nav.png' });

  // second turn on new page: context note should not repeat, history continues
  await page.fill('#agent-input', 'Și BF-1TH190?');
  await page.press('#agent-input', 'Enter');
  await page.waitForFunction(() => document.querySelectorAll('.msg-ai .msg-tools').length === 2, null, { timeout: 20000 });
  const b3 = bodies[2].body;
  console.log('req3 roles:', b3.messages.map((m) => m.role).join(','));

  // reset
  await page.click('[data-agent-reset]');
  console.log('after reset msgs:', await page.$$eval('.msg', (m) => m.length), '| welcome visible:', await page.isVisible('[data-agent-welcome]'));
  // Esc closes
  await page.focus('#agent-input');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  console.log('after Esc hidden:', await page.isHidden('[data-agent]'));

  // mobile
  const m = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await m.route('https://api.anthropic.com/**', (r) => r.abort());
  await m.goto((process.env.BASE || 'http://localhost:8080/') + '', { waitUntil: 'networkidle' });
  await m.waitForTimeout(900); await m.screenshot({ path: OUT + '/8a-mobile-cookie.png' }); await m.tap('[data-cookie-choice="accepted"]');
  await m.waitForTimeout(1600);
  await m.screenshot({ path: OUT + '/8-mobile-fab.png' });
  await m.tap('[data-agent-open]');
  await m.waitForTimeout(600);
  await m.screenshot({ path: OUT + '/9-mobile-open.png' });
  console.log('mobile overflow:', await m.evaluate(() => document.documentElement.scrollWidth > innerWidth));

  console.log('errors:', errors.length ? errors : 'none');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
