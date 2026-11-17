// Ask the TEMCO product assistant from the terminal (same code as the website widget).
//   ANTHROPIC_API_KEY=... node scripts/agent-cli.mjs "Ce bronhoscoape aveți?"
//   node scripts/agent-cli.mjs --eval            # runs the demo question set
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { KB } from '../src/js/agent/kb.js';
import { runTurn } from '../src/js/agent/agent.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const kb = new KB(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/kb.json'), 'utf8')));
const client = new Anthropic();

const DEMO = [
  'Ce bronhoscoape aveți și care e diferența dintre ele?',
  'Care este diametrul canalului de lucru la BF-H190?',
  'Am un cabinet stomatologic cu 2 unituri. Ce compresor fără uscare îmi recomandați?',
  'Ce microtoame de la SLEE aveți și ce grosime de secțiune permit?',
  'Do you sell Fibroscan? What is it used for?',
  'Cât costă un videogastroscop?',
];

async function ask(q, history = []) {
  const t0 = Date.now();
  const steps = [];
  const res = await runTurn({
    client, kb, history, text: q,
    onEvent: (e) => { if (e.type === 'step') { steps.push(e.label); console.log('   ·', e.label); } },
  });
  console.log(`\n${res.text}\n`);
  const u = res.usage || {};
  console.log(`   [${((Date.now() - t0) / 1000).toFixed(1)}s · ${steps.length} tool calls · stop=${res.stop} · last turn in=${u.input_tokens ?? '?'} cache_read=${u.cache_read_input_tokens ?? '?'} out=${u.output_tokens ?? '?'}]`);
  return res;
}

const args = process.argv.slice(2);
const questions = args[0] === '--eval' ? DEMO : [args.join(' ') || DEMO[0]];
for (const q of questions) {
  console.log('\n================================================================');
  console.log('Q:', q);
  try { await ask(q); } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) { console.error('No valid API key: set ANTHROPIC_API_KEY.'); process.exit(1); }
    if (err instanceof Anthropic.APIError) console.error(`API error ${err.status}:`, err.message);
    else throw err;
  }
}
