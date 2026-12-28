import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { splitSections, sourcesBySection, QUESTIONS } = await import('../cloudflare/value_questions.js');

test('sections survive headings and bold, and the longer text wins when a tag is repeated', () => {
  const s = splitSections('[Q1] [Q2] outline\n## [Q1] Low share?\n**A** has 5%.\n[Q2]\nGrows 9% a year, says X.');
  assert.match(s.Q1, /A\*\* has 5%/); assert.match(s.Q2, /says X/); assert.equal(s.Q3, undefined);
});

test('a source is shown only under the question whose text it supports', () => {
  const s = splitSections('[Q1] **A** has 5%.\n[Q2] Grows 9%.\n[Q3] Nothing found.');
  const by = sourcesBySection(s, {
    chunks: [{ uri: 'u', title: 'a.com' }, { uri: 'v', title: 'b.com' }],
    supports: [{ text: '**A** has 5%.', chunks: [0] }, { text: 'Grows 9%.', chunks: [1] }],
  });
  assert.deepEqual(by.Q1.map(x => x.title), ['a.com']);
  assert.deepEqual(by.Q2.map(x => x.title), ['b.com']);
  assert.deepEqual(by.Q3, []);
});

test('Worker, API and page know the same questions', () => {
  const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  for (const { id } of QUESTIONS) {
    assert.ok(read('php/value_questions.php').includes(`'${id}'`), id);
    assert.ok(read('value_questions.js').includes(`['${id}',`), id);
  }
});
