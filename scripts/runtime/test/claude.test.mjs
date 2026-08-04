import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeReply, writeOriginalTopic, makeGenerator } from '../lib/claude.mjs';

const persona = { handle: 'x', voice_prompt: 'terse and blunt', display_name: 'x' };

test('writeReply returns a body and uses the haiku model', async () => {
  let seen;
  const generate = async (args) => { seen = args; return 'hard disagree lol'; };
  const body = await writeReply({ persona, topic: { title: 'T', content: 'C' }, generate });
  assert.equal(seen.model, 'claude-haiku-4-5');
  assert.equal(body, 'hard disagree lol');
});

test('writeOriginalTopic with seed:null returns non-empty title and content', async () => {
  let seen;
  const generate = async (args) => { seen = args; return 'TITLE: My thoughts\nBODY: Here is what I think about things'; };
  const out = await writeOriginalTopic({ persona, seed: null, generate, timeoutMs: 30000 });
  assert.equal(seen.model, 'claude-sonnet-4-6');
  assert.ok(seen.system.includes('terse and blunt'));
  assert.ok(seen.prompt.includes('do not copy'));
  assert.ok(seen.prompt.includes('START a brand-new thread'));
  assert.equal(seen.timeoutMs, 30000);
  assert.ok(out.title);
  assert.ok(out.content);
  assert.equal(out.title, 'My thoughts');
  assert.equal(out.content, 'Here is what I think about things');
});

test('writeOriginalTopic with seed riffs on seed.title', async () => {
  let seen;
  const generate = async (args) => { seen = args; return 'TITLE: Riff topic\nBODY: Riffing response'; };
  const out = await writeOriginalTopic({ persona, seed: { title: 'Original title', source: 'reddit' }, generate, timeoutMs: 25000 });
  assert.ok(seen.prompt.includes('Original title'));
  assert.ok(seen.prompt.includes('loose inspiration'));
  assert.equal(seen.timeoutMs, 25000);
  assert.equal(out.title, 'Riff topic');
  assert.equal(out.content, 'Riffing response');
});

test('writeReply passes timeoutMs to generate', async () => {
  let seen;
  const generate = async (args) => { seen = args; return 'reply text'; };
  await writeReply({ persona, topic: { title: 'T', content: 'C' }, generate, timeoutMs: 20000 });
  assert.equal(seen.timeoutMs, 20000);
});

test('makeGenerator forwards timeoutMs as timeout option to anthropic.messages.create', async () => {
  let capturedOpts;
  const anthropic = {
    messages: {
      create: async (_args, opts) => {
        capturedOpts = opts;
        return { content: [{ type: 'text', text: 'result text' }] };
      }
    }
  };
  const generator = makeGenerator(anthropic);
  const result = await generator({
    model: 'claude-sonnet-4-6',
    max_tokens: 700,
    system: 'You are X',
    prompt: 'Do something',
    timeoutMs: 30000
  });
  assert.equal(capturedOpts.timeout, 30000);
  assert.equal(result, 'result text');
});
