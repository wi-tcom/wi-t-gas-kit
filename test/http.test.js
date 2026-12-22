'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gas-env');

const URL = 'https://api.example.com/v1/items?secret=abc';

/** responses を順に返す（関数なら呼ぶ、Error なら通信の失敗） */
function setup(responses) {
  const env = createGasEnv();
  let i = 0;
  env.UrlFetchApp.respond(() => {
    const r = responses[Math.min(i++, responses.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  });
  const start = env.clock.now();
  return { env, request: (o) => env.WitGas.http.request({ api: 'Test', url: URL, ...o }), waited: () => env.clock.now() - start };
}

function caught(fn) {
  try { fn(); } catch (e) { return e; }
  throw new Error('did not throw');
}

test('成功：状態番号・小文字のヘッダー・JSON を返す。JSON でなければ json は null', () => {
  const a = setup([{ status: 201, headers: { 'X-Foo': '1' }, body: { ok: true } }]);
  const r = a.request();
  assert.equal(r.status, 201);
  assert.equal(r.headers['x-foo'], '1');
  assert.equal(r.json.ok, true);
  assert.equal(setup([{ body: '<html>' }]).request().json, null);
});

test('429：Retry-After の秒数だけ待ってから、書き込みでもやり直す', () => {
  const s = setup([{ status: 429, headers: { 'Retry-After': '7' } }, { body: { ok: 1 } }]);
  assert.equal(s.request({ method: 'post', json: { a: 1 } }).json.ok, 1);
  assert.equal(s.env.UrlFetchApp.calls.length, 2);
  assert.ok(s.waited() >= 7000 && s.waited() < 7300, String(s.waited()));
});

test('Retry-After がなければ、間を倍にしながら待つ。上限の回数で止める', () => {
  const s = setup([{ status: 529 }]);
  const e = caught(() => s.request());
  assert.equal(e.name, 'TestError:529');
  assert.equal(s.env.UrlFetchApp.calls.length, 4);
  assert.ok(s.waited() >= 7000 && s.waited() < 7800, '1 + 2 + 4 秒：' + s.waited());
});

test('待つ時間が上限を越えるなら、待たずにエラーにして、待つ時間を持たせる', () => {
  const s = setup([{ status: 429, headers: { 'Retry-After': '300' } }]);
  const e = caught(() => s.request());
  assert.equal(e.status, 429);
  assert.ok(e.retryAfterMs >= 300000);
  assert.equal(s.waited(), 0);
  assert.equal(s.env.UrlFetchApp.calls.length, 1);
});

test('500 番台と通信の失敗：読み取りはやり直し、書き込みはやり直さない', () => {
  for (const bad of [{ status: 503 }, { status: 500 }, new Error('timeout')]) {
    const get = setup([bad, { body: { ok: 1 } }]);
    assert.equal(get.request().json.ok, 1);
    const post = setup([bad, { body: { ok: 1 } }]);
    assert.throws(() => post.request({ method: 'post', json: {} }));
    assert.equal(post.env.UrlFetchApp.calls.length, 1);
    const safe = setup([bad, { body: { ok: 1 } }]);
    assert.equal(safe.request({ method: 'post', json: {}, safeToRetry: true }).json.ok, 1);
  }
});

test('400 番台と、待っても直らない失敗（giveUp）は、やり直さない', () => {
  const s = setup([{ status: 400 }]);
  assert.throws(() => s.request());
  assert.equal(s.env.UrlFetchApp.calls.length, 1);
  const g = setup([{ status: 429, body: { stop: true } }]);
  assert.throws(() => g.request({ giveUp: (r) => r.json.stop }));
  assert.equal(g.env.UrlFetchApp.calls.length, 1);
});

test('エラーとログに、URL の ? より後・相手の文・鍵を書かない', () => {
  const s = setup([{ status: 503, body: { message: '山田太郎の議事録' } }]);
  const e = caught(() => s.request({ headers: { Authorization: 'Bearer KEY' } }));
  const seen = e.message + e.name + s.env.logs.map((l) => l.message).join('\n');
  assert.ok(!/山田|secret|abc|KEY/.test(seen), seen);
  assert.match(e.apiMessage, /山田太郎/);
  const n = caught(() => setup([new Error('failed: ' + URL)]).request({ maxAttempts: 1 }));
  assert.equal(n.name, 'TestError:network');
  assert.ok(!/secret/.test(n.message));
});

test('引数の確かめ', () => {
  const s = setup([{}]);
  assert.throws(() => s.request({ url: 'http://example.com' }), /https URL/);
  assert.throws(() => s.request({ json: {}, form: {} }), /either/);
  assert.throws(() => s.request({ maxAttempts: 0 }), /maxAttempts/);
  assert.throws(() => s.env.WitGas.http.request(), /req is required/);
  assert.deepEqual(s.env.addedGlobals(), ['WitGas']);
});
