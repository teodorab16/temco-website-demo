import fs from 'node:fs';
// Offline retrieval check: runs the demo questions' likely searches against data/kb.json.
//   node scripts/test-retrieval.mjs
import { KB } from '../src/js/agent/kb.js';
const kb = new KB(JSON.parse(fs.readFileSync(new URL('../data/kb.json', import.meta.url), 'utf8')));
const show = (label, rows, f) => { console.log('\n## ' + label); rows.slice(0, 5).forEach((r) => console.log('  ' + f(r))); };
const P = (q, o) => show(`products: ${q} ${JSON.stringify(o || {})}`, kb.searchProducts(q, o), (r) => `${r.name} | ${r.model} | ${r.manufacturer} | docs=${r.brochures}`);
const D = (q, o) => show(`docs: ${q} ${JSON.stringify(o || {})}`, kb.searchDocs(q, o), (r) => `[${r.source}] ${r.title.slice(0, 60)} p${r.page} :: ${r.text.replace(/\s+/g, ' ').slice(0, 150)}`);
P('bronhoscop bronchoscope');
D('BF-1TH190 BF-H190 BF-P190 working channel diameter outer diameter bronchoscope');
P('compresor fara uscare 2 unituri', { category: 'Stomatologie' });
D('compressor dry 2 dental units without dryer air delivery l/min');
P('microtom', { manufacturer: 'SLEE' });
D('microtome section thickness range µm SLEE');
P('fibroscan');
D('FibroScan liver stiffness elastography CAP');
P('videogastroscop gastroscope');
