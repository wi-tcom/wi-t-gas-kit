'use strict';

// 外の API を呼ぶ部品のテストで使う、UrlFetchApp と Utilities.sleep の偽物が GAS と同じ約束で動くか。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gas-env');

test('UrlFetchApp の偽物：決めた答えを返し、呼び出しを残す', () => {
  const env = createGasEnv();
  env.UrlFetchApp.respond((call) => ({ body: { got: call.json.a }, headers: { 'X-Id': '1' } }));
  const res = env.UrlFetchApp.fetch('https://api.example.com/x', { method: 'post', payload: '{"a":2}' });
  assert.equal(res.getResponseCode(), 200);
  assert.deepEqual(JSON.parse(res.getContentText()), { got: 2 });
  assert.deepEqual(res.getAllHeaders(), { 'X-Id': '1' });
  assert.equal(env.UrlFetchApp.calls.length, 1);
  assert.equal(env.UrlFetchApp.calls[0].method, 'post');
});

test('UrlFetchApp の偽物：muteHttpExceptions がなければ 4xx・5xx で投げる', () => {
  const env = createGasEnv();
  env.UrlFetchApp.respond(() => ({ status: 429, body: 'x' }));
  assert.throws(() => env.UrlFetchApp.fetch('https://api.example.com/x'), /returned code 429/);
  const res = env.UrlFetchApp.fetch('https://api.example.com/x', { muteHttpExceptions: true });
  assert.equal(res.getResponseCode(), 429);
});

test('Utilities.sleep の偽物：待つかわりに時計を進める', () => {
  const env = createGasEnv();
  const before = env.clock.now();
  env.Utilities.sleep(1500);
  assert.equal(env.clock.now() - before, 1500);
});
