'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gas-env');

const plain = (v) => JSON.parse(JSON.stringify(v));
const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { kind: { type: 'string', enum: ['要望', 'タスク'] }, due: { type: ['string', 'null'] } },
        required: ['kind', 'due'],
        additionalProperties: false
      }
    }
  },
  required: ['items'],
  additionalProperties: false
};
const GOOD = { items: [{ kind: 'タスク', due: null }] };

const claude = (data, extra) => ({
  body: {
    model: 'model-c', stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 3 },
    content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }],
    ...extra
  }
});
const openai = (data, extra) => ({
  body: {
    model: 'model-o', status: 'completed', usage: { input_tokens: 20, output_tokens: 4 },
    output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(data) }] }],
    ...extra
  }
});

function setup(respond) {
  const env = createGasEnv();
  env.UrlFetchApp.respond(respond);
  const ask = (o) => env.WitGas.ai.ask({
    provider: 'claude', apiKey: 'AIKEY', model: 'model-x', instructions: '分けてください', input: '秘密の議事録', schema: SCHEMA, ...o
  });
  return { env, calls: env.UrlFetchApp.calls, ask };
}

test('Claude：形を決めて頼み、最後の文字のかたまりを読む', () => {
  const { calls, ask } = setup(() => claude(GOOD));
  const r = ask({ effort: 'low', maxTokens: 500 });
  assert.deepEqual(plain(r), { data: GOOD, model: 'model-c', usage: { input: 10, output: 3 }, asks: 1 });
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], 'AIKEY');
  assert.equal(calls[0].headers['anthropic-version'], '2026-10-21');
  assert.deepEqual(calls[0].json, {
    model: 'model-x', max_tokens: 500, system: '分けてください',
    messages: [{ role: 'user', content: '秘密の議事録' }],
    output_config: { format: { type: 'json_schema', schema: SCHEMA }, effort: 'low' }
  });
});

test('ChatGPT：応答を保存しない指定（store: false）を必ず付ける', () => {
  const { calls, ask } = setup(() => openai(GOOD));
  const r = ask({ provider: 'openai', effort: 'low', schemaName: 'minutes' });
  assert.deepEqual(plain(r), { data: GOOD, model: 'model-o', usage: { input: 20, output: 4 }, asks: 1 });
  assert.equal(calls[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(calls[0].headers.Authorization, 'Bearer AIKEY');
  assert.equal(calls[0].json.store, false);
  assert.deepEqual(calls[0].json.text.format, { type: 'json_schema', name: 'minutes', schema: SCHEMA, strict: true });
  assert.deepEqual(calls[0].json.reasoning, { effort: 'low' });
});

test('形が合わなければ 1 回だけ頼み直し、使った量は両方を足す', () => {
  const bads = [claude('{"items":'), claude({ items: [{ kind: 'ほか', due: null }] }), claude({ items: [{ kind: 'タスク' }] }),
    claude({ items: [], extra: 1 }), claude({ items: 'x' }), claude('', { stop_reason: 'schema_enforcement_failed', content: [] })];
  for (const bad of bads) {
    const { calls, ask } = setup((c, n) => n === 1 ? bad : claude(GOOD));
    const r = ask();
    assert.equal(r.asks, 2);
    assert.deepEqual(plain(r.usage), { input: 20, output: 6 });
    assert.equal(calls.length, 2);
  }
  const { calls, ask } = setup(() => claude('秘密'));
  assert.throws(() => ask(), (e) => e.name === 'AiFormatError' && e.usage.input === 20);
  assert.equal(calls.length, 2);
});

test('断られた・途中で切れたときは、頼み直さず、別のエラーにする', () => {
  const cases = [
    ['claude', claude('', { stop_reason: 'refusal' }), 'AiRefusalError'],
    ['claude', claude('{', { stop_reason: 'max_tokens' }), 'AiTruncatedError'],
    ['openai', openai(GOOD, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'AiTruncatedError'],
    ['openai', openai(GOOD, { status: 'incomplete', incomplete_details: { reason: 'content_filter' } }), 'AiRefusalError'],
    ['openai', openai(GOOD, { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'x' }] }] }), 'AiRefusalError']
  ];
  for (const [provider, res, name] of cases) {
    const { calls, ask } = setup(() => res);
    assert.throws(() => ask({ provider }), { name });
    assert.equal(calls.length, 1);
  }
});

test('混雑なら待って 1 回やり直す。枠を使い切ったとき・鍵の間違いは、やり直さない', () => {
  const a = setup((c, n) => n === 1 ? { status: 529 } : claude(GOOD));
  assert.equal(a.ask().asks, 1);
  const b = setup(() => ({ status: 429, body: { error: { code: 'insufficient_quota', message: 'x' } } }));
  assert.throws(() => b.ask({ provider: 'openai' }), /insufficient_quota/);
  assert.equal(b.calls.length, 1);
  const c = setup(() => ({ status: 401, body: { error: { type: 'authentication_error' } } }));
  assert.throws(() => c.ask(), { name: 'ClaudeError:401' });
  assert.equal(c.calls.length, 1);
});

test('送った文・返った文・鍵を、ログにもエラーにも書かない', () => {
  for (const res of [claude('秘密の返事'), claude({ items: [{ kind: '秘密', due: null }] }), { status: 400, body: { error: { type: 'x', message: '秘密' } } }]) {
    const { env, ask } = setup(() => res);
    let error;
    try { ask(); } catch (e) { error = e; }
    const seen = error.message + env.logs.map((l) => l.message).join('\n');
    assert.ok(!/秘密|AIKEY/.test(seen), seen);
  }
});

test('引数の確かめ：モデルは必ず渡す。スキーマは、どちらの AI でも通る形に限る', () => {
  const { calls, ask } = setup(() => claude(GOOD));
  assert.throws(() => ask({ model: undefined }), /q\.model/);
  assert.throws(() => ask({ provider: 'other' }), /q\.provider/);
  assert.throws(() => ask({ schema: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] } }), /additionalProperties: false/);
  assert.throws(() => ask({ schema: { ...SCHEMA, required: [] } }), /every property in required/);
  assert.throws(() => ask({ schemaName: 'あ' }), /schemaName/);
  assert.throws(() => ask({ maxTokens: 0 }), /maxTokens/);
  assert.throws(() => ask({ formatRetries: -1 }), /formatRetries/);
  assert.equal(calls.length, 0);
});
