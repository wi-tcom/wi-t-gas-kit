'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gas-env');

const DS = '11111111-1111-1111-1111-111111111111';
const PAGE = '22222222-2222-2222-2222-222222222222';
const plain = (v) => JSON.parse(JSON.stringify(v));
const page = (id, properties) => ({ object: 'page', id, url: 'https://app.notion.com/p/' + id, properties: properties || {} });

function setup(respond) {
  const env = createGasEnv();
  env.UrlFetchApp.respond(respond);
  return { env, calls: env.UrlFetchApp.calls, notion: env.WitGas.notion.client({ token: 'ntn_KEY' }) };
}

test('query：100 件ずつ最後まで読み、同じページは 1 つにまとめる', () => {
  const { env, calls, notion } = setup((c) => c.json.start_cursor
    ? { body: { results: [page('b', { v: 2 }), page('c')], has_more: false, next_cursor: null } }
    : { body: { results: [page('a'), page('b', { v: 1 })], has_more: true, next_cursor: 'CUR' } });
  const start = env.clock.now();
  const pages = notion.query({ dataSourceId: DS, properties: ['題名', '状態'], filter: { a: 1 } });
  assert.deepEqual(plain(pages.map((p) => p.id)), ['a', 'b', 'c']);
  assert.equal(pages[1].properties.v, 2, '後に返ったほうを使う');
  assert.equal(calls[0].url, 'https://api.notion.com/v1/data_sources/' + DS + '/query?filter_properties=' +
    encodeURIComponent('題名') + '&filter_properties=' + encodeURIComponent('状態'));
  assert.deepEqual(calls[0].json, { page_size: 100, result_type: 'page', filter: { a: 1 } });
  assert.equal(calls[1].json.start_cursor, 'CUR');
  assert.equal(calls[0].headers['Notion-Version'], '2026-12-01');
  assert.equal(calls[0].headers.Authorization, 'Bearer ntn_KEY');
  assert.ok(env.clock.now() - start >= 350, '呼び出しの間を空ける');
});

test('query：上限で切れた結果は、黙って返さずエラーにする', () => {
  const { notion } = setup(() => ({ body: { results: [page('a')], has_more: false, request_status: { type: 'incomplete' } } }));
  assert.throws(() => notion.query({ dataSourceId: DS, properties: [] }), { name: 'NotionIncompleteError' });
});

test('query：続きの印が進まないときは、回り続けずにエラーにする', () => {
  const { calls, notion } = setup(() => ({ body: { results: [], has_more: true, next_cursor: 'SAME' } }));
  assert.throws(() => notion.query({ dataSourceId: DS, properties: [] }), { name: 'NotionResponseError' });
  assert.equal(calls.length, 2);
});

test('query：読み取りなので、503 のあとはやり直す', () => {
  const { calls, notion } = setup((c, n) => n === 1 ? { status: 503 } : { body: { results: [], has_more: false } });
  assert.equal(notion.query({ dataSourceId: DS, properties: [] }).length, 0);
  assert.equal(calls.length, 2);
});

test('changedSince：少し前から読み、次の回の since は読み始めた時刻', () => {
  const { env, calls, notion } = setup(() => ({ body: { results: [page('a')], has_more: false } }));
  const since = new Date(env.clock.now() - 900000);
  const before = env.clock.now();
  const r = notion.changedSince({ dataSourceId: DS, properties: ['x'], since, filter: { property: 'x' } });
  assert.equal(r.readAt.getTime(), before);
  assert.equal(r.pages.length, 1);
  assert.deepEqual(calls[0].json.filter.and[0], {
    timestamp: 'last_edited_time',
    last_edited_time: { on_or_after: new Date(since.getTime() - 120000).toISOString() }
  });
  assert.deepEqual(calls[0].json.filter.and[1], { property: 'x' });
  assert.throws(() => notion.changedSince({ dataSourceId: DS, properties: [], since: 'x' }), /must be a Date/);
});

test('createPage：503 でも保存できていれば、作り直さずにそのページを返す', () => {
  const { calls, notion } = setup((c) => c.method === 'post'
    ? { status: 503, body: { code: 'service_unavailable', additional_data: { committed_resource_id: PAGE } } }
    : { body: page(PAGE) });
  const p = notion.createPage({ dataSourceId: DS, properties: {}, markdown: '本文' });
  assert.equal(p.id, PAGE);
  assert.deepEqual(calls.map((c) => c.method), ['post', 'get']);
  assert.deepEqual(calls[0].json, { parent: { type: 'data_source_id', data_source_id: DS }, properties: {}, markdown: '本文' });
});

test('createPage：できたか分からない失敗はやり直さない。429 は待ってやり直す', () => {
  const a = setup(() => ({ status: 503 }));
  assert.throws(() => a.notion.createPage({ dataSourceId: DS, properties: {} }), { name: 'NotionError:503' });
  assert.equal(a.calls.length, 1);
  const b = setup((c, n) => n === 1 ? { status: 429, headers: { 'Retry-After': '1' } } : { body: page(PAGE) });
  assert.equal(b.notion.createPage({ dataSourceId: DS, properties: {} }).id, PAGE);
  const c = setup(() => ({ status: 429, body: { code: 'rate_limited', additional_data: { rate_limit_reason: 'public_api_request_blocked' } } }));
  assert.throws(() => c.notion.createPage({ dataSourceId: DS, properties: {} }));
  assert.equal(c.calls.length, 1, '接続が止められているときは、やり直さない');
});

test('createOnce：同じ番号で二度呼んでも、1 つしか作らない', () => {
  const store = [];
  const { calls, notion } = setup((c) => {
    if (c.url.includes('/query')) {
      const key = c.json.filter.rich_text.equals;
      return { body: { results: store.filter((p) => p.key === key), has_more: false } };
    }
    const p = { ...page(PAGE), key: c.json.properties['元の番号'].rich_text[0].text.content };
    store.push(p);
    return { body: p };
  });
  const arg = { dataSourceId: DS, keyProperty: '元の番号', key: 'T-000001', properties: {} };
  assert.equal(notion.createOnce(arg).created, true);
  assert.equal(notion.createOnce(arg).created, false);
  assert.equal(store.length, 1);
  assert.deepEqual(arg.properties, {}, '渡したものを書き換えない');
  store.push({ ...store[0], id: 'other' });
  assert.throws(() => notion.createOnce(arg), { name: 'NotionDuplicateKeyError' });
  assert.equal(calls.filter((c) => c.url.endsWith('/pages')).length, 1);
});

test('relationIds：25 件を越える関係を全部読む。value は、欠けた関係を黙って返さない', () => {
  const { env, calls, notion } = setup((c) => c.url.includes('start_cursor')
    ? { body: { results: [{ relation: { id: 'r2' } }], has_more: false } }
    : { body: { results: [{ relation: { id: 'r1' } }], has_more: true, next_cursor: 'N' } });
  const p = page(PAGE, { 案件: { id: 'a%3Ab', type: 'relation', relation: [{ id: 'r1' }], has_more: true } });
  assert.deepEqual(plain(notion.relationIds(p, '案件')), ['r1', 'r2']);
  assert.ok(calls[0].url.includes('/properties/a%3Ab?'));
  assert.throws(() => env.WitGas.notion.value(p, '案件'), { name: 'NotionTruncatedError' });
});

test('getMarkdown・updatePage・getPage', () => {
  const { calls, notion } = setup((c) => c.url.endsWith('/markdown') ? { body: { markdown: '# x', truncated: true } } : { body: page(PAGE) });
  assert.deepEqual(plain(notion.getMarkdown(PAGE)), { markdown: '# x', truncated: true });
  notion.updatePage(PAGE, { 状態: { select: { name: '確定' } } });
  assert.equal(calls[1].method, 'patch');
  assert.deepEqual(calls[1].json, { properties: { 状態: { select: { name: '確定' } } } });
  notion.getPage(PAGE, ['a']);
  assert.ok(calls[2].url.endsWith('?filter_properties=a'));
});

test('prop：長い文字は 2,000 字ずつ、絵文字の途中で切らずに分ける', () => {
  const { prop } = createGasEnv().WitGas.notion;
  const s = 'あ'.repeat(1999) + '😀' + 'い'.repeat(10);
  const parts = prop.text(s).rich_text.map((t) => t.text.content);
  assert.equal(parts.join(''), s);
  assert.equal(parts[0].length, 1999);
  assert.ok(parts.every((p) => p.length <= 2000));
  assert.throws(() => prop.text('x'.repeat(200001)), /too long/);
});

test('prop：それぞれの形。空なら項目を空にする', () => {
  const { prop } = createGasEnv().WitGas.notion;
  assert.deepEqual(plain(prop.title('')), { title: [] });
  assert.deepEqual(plain(prop.number(0)), { number: 0 });
  assert.deepEqual(plain(prop.number('')), { number: null });
  assert.deepEqual(plain(prop.select(null)), { select: null });
  assert.deepEqual(plain(prop.multiSelect(['a', 'b'])), { multi_select: [{ name: 'a' }, { name: 'b' }] });
  assert.deepEqual(plain(prop.date('2026-01-31')), { date: { start: '2026-01-31' } });
  assert.deepEqual(plain(prop.date('2026-01-31T09:00:00+09:00')), { date: { start: '2026-01-31T09:00:00+09:00' } });
  assert.deepEqual(plain(prop.relation(PAGE)), { relation: [{ id: PAGE }] });
  assert.deepEqual(plain(prop.relation(null)), { relation: [] });
  assert.throws(() => prop.date(new Date()), /needs "yyyy-MM-dd"/);
  assert.throws(() => prop.date('2026-01-31T09:00:00'), /offset/);
  assert.throws(() => prop.number('3'), /finite number/);
});

test('value：項目を扱いやすい値にする。読んでいない項目はエラー', () => {
  const { value } = createGasEnv().WitGas.notion;
  const p = page(PAGE, {
    題名: { type: 'title', title: [{ plain_text: 'A' }, { plain_text: 'B' }] },
    数: { type: 'number', number: 3 },
    選択: { type: 'select', select: null },
    複数: { type: 'multi_select', multi_select: [{ name: 'x' }] },
    日: { type: 'date', date: { start: '2026-01-01', end: null } },
    関係: { type: 'relation', relation: [{ id: 'r' }], has_more: false },
    式: { type: 'formula', formula: { type: 'number', number: 5 } },
    計: { type: 'rollup', rollup: { type: 'number', number: 9 } },
    済: { type: 'checkbox', checkbox: true }
  });
  assert.equal(value(p, '題名'), 'AB');
  assert.equal(value(p, '数'), 3);
  assert.equal(value(p, '選択'), null);
  assert.deepEqual(plain(value(p, '複数')), ['x']);
  assert.deepEqual(plain(value(p, '日')), { start: '2026-01-01', end: null });
  assert.deepEqual(plain(value(p, '関係')), ['r']);
  assert.equal(value(p, '式'), 5);
  assert.equal(value(p, '計'), 9);
  assert.equal(value(p, '済'), true);
  assert.throws(() => value(p, 'ない'), { name: 'NotionPropertyError' });
});

test('引数の確かめと、http.js がないとき', () => {
  const { notion, env } = setup(() => ({}));
  assert.throws(() => notion.query({ dataSourceId: 'x', properties: [] }), /needs a Notion ID/);
  assert.throws(() => notion.query({ dataSourceId: DS }), /q\.properties must be an array/);
  assert.throws(() => env.WitGas.notion.client({}), /opts\.token is required/);
  assert.throws(() => createGasEnv({ files: ['notion.js'] }).WitGas.notion.client({ token: 'x' }), /copy http\.js/);
});

test('optionNames：選べる名前を並び順に返す。選択肢のない項目・ない項目は NotionSchemaError', () => {
  const { calls, notion } = setup(() => ({ body: { properties: {
    工程: { type: 'select', select: { options: [{ name: '準備' }, { name: '作成' }] } },
    状態: { type: 'status', status: { options: [{ name: '未着手' }] } },
    期限: { type: 'date', date: {} }
  } } }));
  assert.deepEqual(plain(notion.optionNames(DS, '工程')), ['準備', '作成']);
  assert.deepEqual(plain(notion.optionNames(DS, '状態')), ['未着手']);
  assert.equal(calls[0].method, 'get');
  for (const name of ['期限', 'ない', 'toString']) {
    assert.throws(() => notion.optionNames(DS, name), (e) => e.name === 'NotionSchemaError' && e.problems[0] === name + '（選択肢がない）');
  }
  assert.throws(() => notion.optionNames(DS, ''), { name: 'TypeError' });
});

test('checkProperties：そろっていれば true。足りない・型が違うときは、項目の名前を並べて止まる', () => {
  const { calls, notion } = setup(() => ({ body: { properties: { 期限: { type: 'date' }, 状態: { type: 'status' } } } }));
  assert.equal(notion.checkProperties(DS, { 期限: 'date' }), true);
  assert.equal(calls[0].url, 'https://api.notion.com/v1/data_sources/' + DS);
  assert.equal(calls[0].method, 'get');
  assert.throws(() => notion.checkProperties(DS, { 期限: 'date', 担当: 'select', 状態: 'select' }), (e) => {
    assert.equal(e.name, 'NotionSchemaError');
    assert.deepEqual(plain(e.problems), ['担当（ない）', '状態（型が status。要るのは select）']);
    return true;
  });
  assert.throws(() => notion.checkProperties(DS, {}), { name: 'TypeError' });
});

test('setParagraph：段落の文を書き換える。url を付けたところはリンクになり、503 のあとはやり直す', () => {
  const { calls, notion } = setup((c, n) => n === 1 ? { status: 503 } : { body: { object: 'block' } });
  notion.setParagraph(PAGE, [{ text: '未承認の案 2 件 ' }, { text: '承認トレイ', url: 'https://example.com/tray' }]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'patch');
  assert.equal(calls[1].url, 'https://api.notion.com/v1/blocks/' + PAGE);
  assert.deepEqual(calls[1].json, { paragraph: { rich_text: [
    { type: 'text', text: { content: '未承認の案 2 件 ' } },
    { type: 'text', text: { content: '承認トレイ', link: { url: 'https://example.com/tray' } } }
  ] } });
  assert.throws(() => notion.setParagraph(PAGE, []), { name: 'TypeError' });
});
