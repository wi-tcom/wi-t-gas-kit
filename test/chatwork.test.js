'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gas-env');

const plain = (v) => JSON.parse(JSON.stringify(v));
const message = (id, body) => ({ message_id: id, account: { account_id: 7, name: '名前' }, body: body || 'x', send_time: 1767225600, update_time: 0 });

function setup(respond) {
  const env = createGasEnv();
  env.UrlFetchApp.respond(respond);
  return { env, calls: env.UrlFetchApp.calls, chatwork: env.WitGas.chatwork.client({ token: 'CWKEY' }) };
}

test('send：フォームの形で送り、メッセージの ID を文字で返す', () => {
  const { calls, chatwork } = setup(() => ({ body: { message_id: '2078123456789012345' } }));
  assert.equal(chatwork.send(123, '本文', { selfUnread: true }), '2078123456789012345');
  assert.equal(calls[0].url, 'https://api.chatwork.com/v2/rooms/123/messages');
  assert.equal(calls[0].headers['x-chatworktoken'], 'CWKEY');
  assert.deepEqual(calls[0].form, { body: '本文', self_unread: '1' });
});

test('send：送れたか分からない失敗では、送り直さない', () => {
  for (const bad of [() => ({ status: 500 }), () => { throw new Error('timeout'); }]) {
    const { calls, chatwork } = setup(bad);
    assert.throws(() => chatwork.send('1', 'x'));
    assert.equal(calls.length, 1);
  }
});

test('429：5 分の上限なら戻る時刻まで、ルームの上限なら 10 秒待つ', () => {
  let env;
  const a = setup((c, n) => n === 1
    ? { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(env.clock.now() / 1000) + 40) } }
    : { body: { message_id: '1' } });
  env = a.env;
  let start = env.clock.now();
  a.chatwork.send('1', 'x');
  assert.ok(env.clock.now() - start >= 40000 && env.clock.now() - start < 41500);

  const b = setup((c, n) => n === 1 ? { status: 429, headers: { 'x-ratelimit-remaining': '250' } } : { body: { message_id: '1' } });
  start = b.env.clock.now();
  b.chatwork.send('1', 'x');
  assert.ok(b.env.clock.now() - start >= 10000 && b.env.clock.now() - start < 10500);
});

test('memberCount：ルームの人数だけを返す。形が違えばエラーにする（0 人とは返さない）', () => {
  const { calls, chatwork } = setup((c, n) => ({ body: [[{ account_id: 1, name: '名前' }, { account_id: 2, name: '名前' }], [], { x: 1 }][n - 1] }));
  assert.equal(chatwork.memberCount('123'), 2);
  assert.deepEqual([calls[0].method, calls[0].url], ['get', 'https://api.chatwork.com/v2/rooms/123/members']);
  assert.throws(() => chatwork.memberCount('123'), { name: 'ChatworkResponseError' });
  assert.throws(() => chatwork.memberCount('123'), { name: 'ChatworkResponseError' });
  assert.throws(() => chatwork.memberCount('rid1'), { name: 'TypeError' });
});

test('newMessages：前回より後の投稿だけを、古い順に返す（桁の多い ID を丸めない）', () => {
  const { calls, chatwork } = setup(() => ({
    body: [message('2078123456789012347', 'c'), message('2078123456789012345', 'a'), message('2078123456789012346', 'b')]
  }));
  const r = chatwork.newMessages('1', '2078123456789012345');
  assert.deepEqual(plain(r.messages.map((m) => m.body)), ['b', 'c']);
  assert.equal(r.messages[0].sentAt.getTime(), 1767225600000);
  assert.equal(r.mayHaveMissed, false);
  assert.ok(calls[0].url.endsWith('?force=1'));
  assert.equal(chatwork.newMessages('1', null).messages.length, 3);
});

test('newMessages：100 件より多くたまっていて、読めない投稿がありうるときは知らせる', () => {
  const many = Array.from({ length: 100 }, (_, i) => message(String(1000 + i)));
  const { chatwork } = setup(() => ({ body: many }));
  assert.equal(chatwork.newMessages('1', '999').mayHaveMissed, true);
  assert.equal(chatwork.newMessages('1', '1000').mayHaveMissed, false);
  assert.equal(chatwork.newMessages('1', null).mayHaveMissed, false);
});

test('newMessages：0 件（204）と、契約の閲覧制限', () => {
  const a = setup(() => ({ status: 204 }));
  assert.deepEqual(plain(a.chatwork.newMessages('1', '5')), { messages: [], mayHaveMissed: false, restricted: false });
  const b = setup(() => ({ body: [], headers: { 'chatwork-message-limitation': 'true' } }));
  assert.equal(b.chatwork.newMessages('1', '5').restricted, true);
});

test('plain：記法を働かなくする。compareIds：文字のまま比べる', () => {
  const { plain: p, compareIds } = createGasEnv().WitGas.chatwork;
  assert.equal(p('[To:1] [info]'), '［To:1］ ［info］');
  assert.equal(p(null), '');
  assert.equal(compareIds('9', '10'), -1);
  assert.equal(compareIds('010', '10'), 0);
});

test('引数の確かめ', () => {
  const { env, chatwork } = setup(() => ({}));
  assert.throws(() => chatwork.send('abc', 'x'), /roomId must be digits/);
  assert.throws(() => chatwork.send('1', ' '), /non-empty/);
  assert.throws(() => chatwork.send('1', 'x'.repeat(65536)), /longer/);
  assert.throws(() => chatwork.newMessages('1', 5), /afterId/);
  assert.throws(() => chatwork.newMessages('1'), /afterId/);
  assert.throws(() => env.WitGas.chatwork.client({ token: '' }), /opts\.token/);
});
