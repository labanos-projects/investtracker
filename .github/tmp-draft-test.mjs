import { draftQuestions } from '../cloudflare/value_questions.js';
const env = { GEMINI_API_KEY: process.env.GEMINI_API_KEY };
const run = async s => {
  try { return [s, await draftQuestions(s, env, { gate: Promise.resolve() })]; }
  catch (e) { return [s, { error: e.message }]; }
};
const first = await run('GOOGL');            // one Yahoo handshake first
const rest = await Promise.all(['JYSK.CO', 'NOVO-B.CO', 'ZEAL.CO', 'MLI'].map(run));
for (const [s, r] of [first, ...rest]) console.log(`=== ${s}\n${JSON.stringify(r, null, 1)}`);
