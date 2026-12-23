'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gas-env');

const { mask } = createGasEnv().WitGas;
const plain = (v) => JSON.parse(JSON.stringify(v));
const text = (s, opts) => mask.clean(s, opts).text;
const dropped = (s, opts) => mask.clean(s, opts).dropped === 1;

test('決めた言葉の行だけを外し、ほかの行は残す。数と言葉だけを返す', () => {
  const r = mask.clean('来週までに案を出します。\n\n見積は 30 万円です。\r\n連絡は taro@example.com へ。');
  assert.equal(r.text, '来週までに案を出します。\n\n（外した行）\n連絡は 〔メール〕 へ。');
  assert.deepEqual(plain({ ...r, text: undefined }), {
    kept: 2, dropped: 1, reasons: { 見積: 1, 金額の形: 1 }, hidden: { url: 0, mail: 1, phone: 0, number: 0, id: 0, address: 0, room: 0, birth: 0, name: 0 }, suspects: { name: [], birth: [], room: [] }
  });
});

test("unit: 'text' は、1 行でも当たれば全体を外す", () => {
  const r = mask.clean('了解です\n報酬の件です', { unit: 'text' });
  assert.deepEqual([r.text, r.kept, r.dropped], ['（外した行）', 0, 1]);
});

test('書き方のゆれも外す', () => {
  for (const x of ['おみつもりです', '見 積 も り です', '見**積**です', '見\u200B積です', 'ＰＡＳＳＷＯＲＤは後で', '予算は四十五で', '税込で 45 まで',
    'ｷﾞｬﾗの件', '３０万でどうですか', '30マンで', '¥300,000', '300,000円', '三十万で', '五千円', '5000えん', '30k円', '100 USD', '\u{1F4B0}30で']) assert.ok(dropped(x), x);
});

test('数え方・ふつうの言葉は外さない', () => {
  for (const x of ['3万回を越えました', '10万PV でした', '1 万人に届きました', '円陣を組みます', '半円の形にします', '円滑に進めます', '来週に延期します',
    '12月25日の18時まで', '0:03〜0:05', 'かんたんか教えてください', '3 本目']) assert.ok(!dropped(x), x);
});

test('言葉を変えられる。外さない言葉を決められる。言葉をなくせる', () => {
  assert.ok(dropped('新製品の名前です', { words: ['新製品'] }));
  assert.ok(!dropped('見積です', { words: ['新製品'] }));
  assert.ok(!dropped('契約社員の方です', { allow: ['契約社員'] }));
  assert.ok(dropped('契約社員の契約です', { allow: ['契約社員'] }));
  assert.ok(!dropped('見積は 30 万円', { words: [], money: false }));
  assert.ok(dropped('見積は 30 万円', { words: [] }));
});

test('URL：リンクの書き方の中でも、後ろの文を消さない', () => {
  assert.equal(text('[資料](https://example.com/a?b=1)を見る'), '[資料](〔URL〕)を見る');
  assert.equal(text('https://example.com/a_(b)を見る。'), '〔URL〕を見る。');
  assert.equal(text('ここ（https://example.com/a）です'), 'ここ（〔URL〕）です');
  assert.equal(text('<a href="https://example.com/x">資料</a>'), '<a href="〔URL〕">資料</a>');
  assert.equal(text('www.example.com と https://example.com/090-1234-5678.'), '〔URL〕 と 〔URL〕.');
});

test('メール・電話番号・長い番号を伏せる', () => {
  for (const x of ['ta.ro+1@mail.example.co.jp', 'ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ', 'ta\\_ro@example.com']) assert.equal(text('宛先 ' + x + ' です'), '宛先 〔メール〕 です', x);
  for (const x of ['090-1234-5678', '０９０−１２３４−５６７８', '09012345678', '(03) 1234-5678', '03-1234-5678', '0120-123-456', '090 1234 5678', '+81 90 1234 5678', '+81-3-1234-5678'])
    assert.equal(text('電話は' + x + 'です'), '電話は〔電話番号〕です', x);
  for (const x of ['1234-5678-9012-3456', '1234 5678 9012 3456', '1234567890123456', '3782-822463-10005', '1234 5678 9012']) assert.equal(text('番号は' + x + 'です'), '番号は〔番号〕です', x);
});

test('日付・時刻・数の範囲・型番は伏せない', () => {
  for (const x of ['2026-12-25 18:00', '2026-12-18 2026-12-20', '2027/01/15 と 2027.1.15', '14:00-15:00', '1200-1500 フレーム', '再生 10000 回', '12 25 100',
    '2024 2025 2026', '01 02 03 04 05', 'AB0901234567', '00:10-00:20', '第 3-12-100 号']) assert.equal(text(x), x);
});

test('伏せない所の書き方は、元のまま残す（元の文と突き合わせられる）', () => {
  const s = '①（全角）ＡＢＣ：ｶﾞｷﾞ㈱…　𠮷野👍🏻';
  assert.equal(text(s), s);
  assert.equal(text('㈱あ：ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ　㈱'), '㈱あ：〔メール〕　㈱');
});

test('空の文・形の違う引数', () => {
  assert.deepEqual([mask.clean('').text, mask.clean('').kept], ['', 0]);
  assert.throws(() => mask.clean(null), { name: 'TypeError' });
  assert.throws(() => mask.clean('a', { words: '見積' }), { name: 'TypeError' });
  assert.throws(() => mask.clean('a', { allow: [''] }), { name: 'TypeError' });
  assert.throws(() => mask.clean('a', { unit: 'page' }), { name: 'RangeError' });
  assert.throws(() => mask.clean('a', { money: 1 }), { name: 'TypeError' });
});

test('長い文でも時間がかからない', () => {
  const s = ('1234 5678 '.repeat(500) + '0'.repeat(5000) + 'a.'.repeat(5000) + '\n').repeat(3);
  const at = Date.now();
  mask.clean(s);
  assert.ok(Date.now() - at < 3000);
});
