'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gas-env');

const plain = (v) => JSON.parse(JSON.stringify(v));
const KINDS = ['顧客', '案件', 'タスク'];
const FIELDS = [
  { key: '期限', type: 'date' }, { key: '優先度', choices: ['高', '中', '低'] }, { key: '時間', type: 'number' }
];

function setup(opts) {
  const env = createGasEnv();
  const ss = env.SpreadsheetApp.addSpreadsheet('SS', { active: true });
  const tray = env.WitGas.tray.open({ kinds: KINDS, fields: FIELDS, ...opts });
  tray.ensure();
  const sheet = ss.getSheetByName('承認トレイ');
  const col = (name) => sheet.values()[0].indexOf(name) + 1;
  const rowOf = (number) => sheet.values().findIndex((r) => String(r[0]).replace(/^'/, '') === number) + 1;
  const get = (number, name) => {
    const v = sheet.getRange(rowOf(number), col(name)).getValues()[0][0];
    return typeof v === 'string' ? v.replace(/^'/, '') : v;
  };
  const set = (number, name, v) => sheet.getRange(rowOf(number), col(name)).setValues([[v]]);
  /** 登録先の偽物。番号ごとに 1 つ持つ */
  const store = new Map();
  const dest = {
    store,
    calls: [],
    register(row, parent) {
      dest.calls.push({ row, parent });
      if (store.has(row.number)) throw new Error('registered twice: ' + row.number);
      const d = { id: 'id-' + row.number, url: 'https://example.com/' + row.number };
      store.set(row.number, d);
      return d;
    },
    find: (row) => store.get(row.number) || null
  };
  return { env, ss, tray, sheet, col, get, set, rowOf, dest };
}

const task = (title, o) => ({ kind: 'タスク', title, ...o });

test('ensure：なければ作り、二度呼んでも同じ。人が列を並べ替えても、足りない列だけを足す', () => {
  const { env, ss, tray, sheet } = setup();
  const header = sheet.values()[0];
  assert.deepEqual(header, ['番号', '種類', '案の題名', '詳細', '期限', '優先度', '時間', '元の文', '元の場所', '親の番号',
    '置いた日時', '判断', '状態', '直す所', '登録先', '登録した日時', '登録先の ID', '最初の案']);
  assert.deepEqual(sheet._meta.hiddenColumns, [17, 18]);
  assert.deepEqual(plain(tray.ensure()), { added: [] });
  assert.deepEqual(sheet.values()[0], header);
  assert.ok(ss.getSheetByName('過去の案'));

  const wider = env.WitGas.tray.open({ kinds: KINDS, fields: FIELDS.concat({ key: '担当' }) });
  assert.throws(() => wider.counts(), { name: 'TrayLayoutError' });
  assert.deepEqual(plain(wider.ensure()), { added: ['承認トレイ：担当', '過去の案：担当'] });
  assert.equal(sheet.values()[0][18], '担当');
});

test('add：番号を振って「案」で置き、プルダウンを付ける。同じ元からは二度置かない', () => {
  const { tray, sheet, get, col } = setup();
  const a = { source: 'https://example.com/minutes/1', drafts: [task('見積を送る', { detail: '=1+1', fields: { 期限: '2026-1-5', 優先度: '高', 時間: 2 }, quote: '明日までに' }), task('B')] };
  assert.deepEqual(plain(tray.add(a)), { numbers: ['T-000001', 'T-000002'], already: false });
  assert.equal(get('T-000001', '状態'), '案');
  assert.equal(get('T-000001', '判断'), '');
  assert.equal(sheet.getRange(2, col('詳細')).getValues()[0][0], "'=1+1", '式として読まれない');
  assert.equal(get('T-000001', '時間'), 2);
  const v = sheet._meta.validations.find((x) => x.col === col('判断'));
  assert.deepEqual(plain(v.rule.list), ['承認', '修正', '却下']);
  assert.equal(v.numRows, 2);
  assert.deepEqual(plain(tray.add(a)), { numbers: [], already: true });
  assert.equal(sheet.getLastRow(), 3);
  assert.deepEqual(plain(tray.add({ source: 's2', drafts: [task('C')] }).numbers), ['T-000003']);
});

test('add：1 つでも形の違う案があれば、何も置かない', () => {
  const { tray, sheet } = setup();
  const bad = (d) => () => tray.add({ source: 's', drafts: [task('ok'), d] });
  assert.throws(bad({ kind: 'ほか', title: 'x' }), /draft #2 has an unknown kind/);
  assert.throws(bad(task(' ')), /needs a title/);
  assert.throws(bad(task('x', { fields: { 期限: '2026-02-30' } })), /bad value in "期限"/);
  assert.throws(bad(task('x', { fields: { 優先度: '最高' } })), /bad value/);
  assert.throws(bad(task('x', { fields: { なぞ: 1 } })), /unknown field/);
  assert.throws(bad(task('x', { parent: 1 })), /after its parent/);
  assert.throws(bad(task('x', { parent: 'T-999999' })), /no such parent/);
  assert.throws(() => tray.add({ source: ' s', drafts: [] }), /a\.source/);
  assert.equal(sheet.getLastRow(), 1);
});

test('番号は、行が消えても使い回さない', () => {
  const { tray, sheet } = setup();
  tray.add({ source: 's1', drafts: [task('A'), task('B')] });
  sheet.deleteRows(2, 2);
  assert.deepEqual(plain(tray.add({ source: 's2', drafts: [task('C')] }).numbers), ['T-000003']);
});

test('apply：「承認」だけを登録し、「却下」は閉じ、「修正」と空は残す', () => {
  const { env, tray, get, set, dest } = setup();
  tray.add({ source: 's', drafts: ['A', 'B', 'C', 'D'].map((t) => task(t, { fields: { 期限: '2026-01-05', 時間: 1.5 } })) });
  set('T-000001', '判断', '承認');
  set('T-000002', '判断', '修正');
  set('T-000003', '判断', '却下');
  const r = tray.apply(dest);
  assert.deepEqual(plain(r), { registered: 1, rejected: 1, waiting: 0, blocked: 0, stopped: false, failed: [], byKind: { タスク: 1 }, held: [] });
  assert.deepEqual(['1', '2', '3', '4'].map((n) => get('T-00000' + n, '状態')), ['登録済み', '案', '却下', '案']);
  assert.equal(get('T-000001', '登録先'), 'https://example.com/T-000001');
  assert.equal(get('T-000001', '登録した日時').getTime(), env.clock.now());
  assert.deepEqual(plain(dest.calls[0].row), {
    number: 'T-000001', kind: 'タスク', title: 'A', detail: '', fields: { 期限: '2026-01-05', 優先度: null, 時間: 1.5 }, quote: '', source: 's'
  });
  tray.apply(dest);
  assert.equal(dest.calls.length, 1, 'もう一度動かしても登録しない');
});

test('apply：親を先に登録し、親の登録先を渡す。親が未承認なら待ち、却下なら登録しない', () => {
  const { tray, set, dest } = setup();
  tray.add({ source: 's', drafts: [{ kind: '顧客', title: '客' }, { kind: '案件', title: '件', parent: 0 }, task('仕事', { parent: 1 })] });
  set('T-000003', '判断', '承認');
  set('T-000002', '判断', '承認');
  assert.equal(tray.apply(dest).waiting, 2);
  set('T-000001', '判断', '承認');
  assert.equal(tray.apply(dest).registered, 3);
  assert.deepEqual(dest.calls.map((c) => c.row.number), ['T-000001', 'T-000002', 'T-000003']);
  assert.deepEqual(plain(dest.calls[2].parent), { number: 'T-000002', id: 'id-T-000002', url: 'https://example.com/T-000002' });
  assert.equal(dest.calls[0].parent, null);

  tray.add({ source: 's2', drafts: [{ kind: '顧客', title: '客2' }, { kind: '案件', title: '件2', parent: 0 }] });
  set('T-000004', '判断', '却下');
  set('T-000005', '判断', '承認');
  const r = tray.apply(dest);
  assert.equal(r.blocked, 1);
  assert.equal(r.registered, 0);
});

test('登録先に書いたあとで止まっても、次の回は探して印だけを直す（二度登録しない）', () => {
  const { tray, get, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('A')] });
  set('T-000001', '判断', '承認');
  const crash = { find: dest.find, register(row, parent) { dest.register(row, parent); throw new Error('stopped'); } };
  assert.throws(() => tray.apply(crash), /1 row\(s\) failed: T-000001 Error/);
  assert.equal(get('T-000001', '状態'), '登録中');
  assert.equal(tray.apply(dest).registered, 1);
  assert.equal(get('T-000001', '状態'), '登録済み');
  assert.equal(dest.calls.length, 1);
});

test('登録先に書く前に止まった行は、次の回に登録する。人が判断を変えていれば「案」に戻す', () => {
  const { tray, get, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('A'), task('B')] });
  set('T-000001', '判断', '承認');
  set('T-000002', '判断', '承認');
  assert.throws(() => tray.apply({ find: () => null, register() { throw new Error('down'); } }));
  set('T-000002', '判断', '却下');
  assert.equal(tray.apply(dest).registered, 1);
  assert.equal(get('T-000002', '状態'), '案');
  assert.equal(tray.apply(dest).rejected, 1);
  assert.equal(dest.store.size, 1);
});

test('「登録中」と書いてから登録する', () => {
  const { env, tray, get, set } = setup();
  tray.add({ source: 's', drafts: [task('A')] });
  set('T-000001', '判断', '承認');
  tray.apply({ find: () => null, register(row) {
    assert.equal(get('T-000001', '状態'), '登録中');
    assert.equal(env.SpreadsheetApp.calls[env.SpreadsheetApp.calls.length - 1].method, 'flush');
    return { url: 'https://example.com/' + row.number };
  } });
  assert.equal(get('T-000001', '状態'), '登録済み');
});

test('1 行の失敗では止めず、残りを登録してからエラーにする。エラーに中身を書かない', () => {
  const { tray, get, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('秘密の件'), task('B'), task('C')] });
  ['1', '2', '3'].forEach((n) => set('T-00000' + n, '判断', '承認'));
  set('T-000002', '期限', 'あした');
  let error;
  try {
    tray.apply({ find: dest.find, register(row, p) {
      if (row.number === 'T-000001') { const e = new Error('秘密の件'); e.name = 'NotionError:400'; e.status = 400; throw e; }
      return dest.register(row, p);
    } });
  } catch (e) { error = e; }
  assert.equal(error.name, 'NotionError:400');
  assert.ok(!/秘密/.test(error.message));
  assert.deepEqual(plain(error.trayResult.failed), [{ number: 'T-000001', errorType: 'NotionError:400' }]);
  assert.deepEqual(plain(error.trayResult.held), [{ number: 'T-000002', reason: '「期限」の値が読めません。', isNew: true }]);
  assert.equal(error.trayResult.registered, 1);
  assert.equal(get('T-000002', '状態'), '案', '読めない値の行は「登録中」にしない');
});

test('相手が止まっているときは 3 回続けて失敗したら止める。行のせいの失敗は、ほかの行を止めない', () => {
  const { tray, set, dest } = setup();
  tray.add({ source: 's', drafts: Array.from({ length: 6 }, (_, i) => task('t' + i)) });
  for (let i = 1; i <= 6; i++) set('T-00000' + i, '判断', '承認');
  let tries = 0;
  assert.throws(() => tray.apply({ find: () => null, register() { tries++; throw new Error('down'); } }),
    (e) => e.trayResult.stopped === true && e.trayResult.failed.length === 3);
  assert.equal(tries, 3);
  const rowError = (row, p) => {
    if (row.number <= 'T-000004') { const e = new Error('bad'); e.status = 400; throw e; }
    return dest.register(row, p);
  };
  assert.throws(() => tray.apply({ find: dest.find, register: rowError }), (e) => e.trayResult.registered === 2);
});

test('時間の上限の前で区切り、残りは次の回に登録する', () => {
  const { env, tray, set, dest } = setup();
  tray.add({ source: 's', drafts: Array.from({ length: 5 }, (_, i) => task('t' + i)) });
  for (let i = 1; i <= 5; i++) set('T-00000' + i, '判断', '承認');
  const slow = { find: dest.find, budgetMs: 100000, register(row, p) { env.clock.advance(30000); return dest.register(row, p); } };
  const start = env.clock.now();
  const r = tray.apply(slow);
  assert.equal(r.stopped, true);
  assert.equal(r.registered, 3);
  assert.ok(env.clock.now() - start <= 100000);
  assert.equal(tray.apply(slow).registered, 2);
});

test('動いているあいだに人が行を並べ替えても、違う行に書かない', () => {
  const { tray, sheet, get, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('A'), task('B')] });
  set('T-000001', '判断', '承認');
  tray.apply({ find: dest.find, register(row, p) {
    const [a, b] = [sheet._rows[1], sheet._rows[2]];
    sheet._rows[1] = b;
    sheet._rows[2] = a;
    return dest.register(row, p);
  } });
  assert.equal(get('T-000001', '状態'), '登録済み');
  assert.equal(get('T-000002', '状態'), '案');
  assert.equal(get('T-000002', '登録先'), '');
});

test('counts・sources・rewrites：過去の案に移しても、元ごとの数と書き直しの数は変わらない', () => {
  const { tray, set, dest } = setup();
  const f = { fields: { 期限: '2026-01-05', 時間: 2 } };
  tray.add({ source: 's1', drafts: [task(' A\n', f), task('B', f), task('C')] });
  tray.add({ source: 's2', drafts: [task('D')] });
  set('T-000001', '判断', '承認');
  set('T-000002', '判断', '承認');
  set('T-000003', '判断', '却下');
  tray.apply(dest);
  assert.deepEqual(plain(tray.counts()), { 案: 1, 登録中: 0, 登録済み: 2, 却下: 1 });
  const before = [plain(tray.sources()), plain(tray.rewrites())];
  assert.deepEqual(before[0], { s1: { total: 3, settled: 3 }, s2: { total: 1, settled: 0 } });
  assert.deepEqual(plain(tray.archive()), { moved: 3, locked: false });
  assert.deepEqual(plain(tray.counts()), { 案: 1, 登録中: 0, 登録済み: 0, 却下: 0 });
  assert.deepEqual([plain(tray.sources()), plain(tray.rewrites())], before);
  assert.equal(tray.add({ source: 's1', drafts: [task('A')] }).already, true, '過去の案にある元からも、二度置かない');
});

test('monthly：置いた月と種類ごとに、登録と却下を数える。過去の案に移しても変わらない', () => {
  const { env, tray, sheet, ss, col, set, dest, rowOf } = setup();
  assert.deepEqual(plain(tray.monthly()), {});
  tray.add({ source: 's1', drafts: [task('A'), task('B'), task('C'), { kind: '案件', title: 'D' }, task('E')] });
  // 日本の時刻で月を分ける（UTC ではまだ 1 月）
  set('T-000002', '置いた日時', new env.context.Date(Date.parse('2026-02-01T00:30:00+09:00')));
  set('T-000003', '置いた日時', new env.context.Date(Date.parse('2026-01-31T23:30:00+09:00')));
  set('T-000004', '置いた日時', new env.context.Date(Date.parse('2026-02-10T00:30:00+09:00')));
  set('T-000001', '置いた日時', 'メモ');
  ['T-000001', 'T-000002', 'T-000004'].forEach((n) => set(n, '判断', '承認'));
  set('T-000003', '判断', '却下');
  tray.apply(dest);
  const want = { '': { タスク: { registered: 1, rejected: 0 } }, '2026-01': { タスク: { registered: 0, rejected: 1 } },
    '2026-02': { タスク: { registered: 1, rejected: 0 }, 案件: { registered: 1, rejected: 0 } } };
  assert.deepEqual(plain(tray.monthly()), want);
  assert.equal(tray.archive().moved, 4);
  assert.deepEqual(plain(tray.monthly()), want);
  // 「過去の案」だけ、列を並べ替えても読める
  const old = ss.getSheetByName('過去の案');
  const values = old.getDataRange().getValues().map((r) => [...r].reverse());
  old.getRange(1, 1, values.length, values[0].length).setValues(values);
  assert.deepEqual(plain(tray.monthly()), want);
});

test('oldestDraftAt：まだ「案」の行のうち、一番古い日時を返す。列のない古い表は ensure で足せる', () => {
  const { env, tray, sheet, col, get, set, dest } = setup();
  assert.equal(tray.oldestDraftAt(), null);
  const days = [];
  for (const s of ['s1', 's2', 's3']) {
    days.push(env.clock.now());
    tray.add({ source: s, drafts: [task(s)] });
    env.clock.advance(24 * 60 * 60 * 1000);
  }
  assert.equal(get('T-000001', '置いた日時').getTime(), days[0]);
  assert.equal(tray.oldestDraftAt().getTime(), days[0]);
  set('T-000001', '判断', '承認');
  set('T-000002', '判断', '修正');
  tray.apply(dest);
  assert.equal(tray.oldestDraftAt().getTime(), days[1], '登録した行は数えず、「修正」の行は数える');
  assert.equal(tray.archive().moved, 1);
  assert.equal(tray.oldestDraftAt().getTime(), days[1]);

  sheet.getRange(1, col('置いた日時')).setValues([['メモ']]); // 列を足す前の表
  assert.throws(() => tray.oldestDraftAt(), { name: 'TrayLayoutError' });
  assert.deepEqual(plain(tray.ensure()), { added: ['承認トレイ：置いた日時'] });
  assert.equal(tray.oldestDraftAt(), null, '日時が空の行は数えない');
});

test('直す所：人が直せば済む行は失敗にせず、理由を書いて「案」のまま待つ。直したら登録し、理由を消す', () => {
  const { tray, get, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('A'), task('B'), task('C', { parent: 0 })] });
  ['1', '2', '3'].forEach((n) => set('T-00000' + n, '判断', '承認'));
  set('T-000002', '案の題名', '');
  const seen = [];
  const check = (row, parent) => { seen.push([row.number, parent && parent.id]); return row.fields.優先度 ? null : '「優先度」が空です。'; };
  const first = tray.apply({ ...dest, check });
  assert.deepEqual(plain(first.held), [
    { number: 'T-000001', reason: '「優先度」が空です。', isNew: true }, { number: 'T-000002', reason: '「案の題名」が空です。', isNew: true }]);
  assert.deepEqual([first.registered, first.waiting, first.failed.length, dest.calls.length], [0, 1, 0, 0]);
  assert.deepEqual([get('T-000001', '状態'), get('T-000001', '直す所'), get('T-000003', '直す所')], ['案', '「優先度」が空です。', '']);
  assert.deepEqual(plain(tray.apply({ ...dest, check }).held.map((h) => h.isNew)), [false, false], '同じ理由は、新しいものとして返さない');

  ['1', '2', '3'].forEach((n) => set('T-00000' + n, '優先度', '高'));
  set('T-000002', '判断', '却下');
  const last = tray.apply({ ...dest, check });
  assert.deepEqual([last.registered, last.rejected, plain(last.held), plain(last.byKind)], [2, 1, [], { タスク: 2 }]);
  assert.deepEqual(['1', '2', '3'].map((n) => get('T-00000' + n, '直す所')), ['', '', '']);
  assert.deepEqual(seen.at(-1), ['T-000003', 'id-T-000001'], '親も渡す');
});

test('直す所：「登録中」で止まった行は、先に登録先を探す。なければ「案」に戻して理由を書く', () => {
  const { tray, get, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('A'), task('B')] });
  ['1', '2'].forEach((n) => { set('T-00000' + n, '判断', '承認'); set('T-00000' + n, '状態', '登録中'); });
  dest.store.set('T-000001', { id: 'x', url: 'https://example.com/x' });
  const r = tray.apply({ ...dest, check: () => 'だめです。' });
  assert.deepEqual([r.registered, r.held.length], [1, 1]);
  assert.deepEqual([get('T-000001', '状態'), get('T-000002', '状態'), get('T-000002', '直す所')], ['登録済み', '案', 'だめです。']);
});

test('check が投げたエラーは、その行の失敗にする。行は「案」のまま', () => {
  const { tray, get, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('A')] });
  set('T-000001', '判断', '承認');
  assert.throws(() => tray.apply({ ...dest, check() { throw new RangeError('x'); } }), { name: 'RangeError' });
  assert.equal(get('T-000001', '状態'), '案');
  assert.throws(() => tray.apply({ ...dest, check: 'x' }), { name: 'TypeError' });
});

test('suggest：候補をプルダウンに出すが、ほかの値も使える', () => {
  const { sheet, tray, col, set, dest } = setup({ fields: [{ key: '工程', suggest: ['準備', '作成'] }, { key: '担当', suggest: [] }] });
  tray.add({ source: 's', drafts: [task('A', { fields: { 工程: '仕上げ' } })] });
  const v = sheet._meta.validations.filter((x) => x.col === col('工程'));
  assert.equal(v.length, 1);
  assert.deepEqual([plain(v[0].rule.list), v[0].rule.allowInvalid], [['準備', '作成'], true]);
  assert.equal(sheet._meta.validations.length, 2, '候補が空の欄には付けない');
  set('T-000001', '判断', '承認');
  tray.apply(dest);
  assert.equal(dest.calls[0].row.fields.工程, '仕上げ');
});

test('rewrites：案を置いた後に欄を足しても、直していない案は数えない', () => {
  const { env, tray, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('A'), task('B')] });
  const wider = env.WitGas.tray.open({ kinds: KINDS, fields: [{ key: '担当' }].concat(FIELDS) });
  wider.ensure();
  set('T-000002', '担当', '山田');
  ['1', '2'].forEach((n) => set('T-00000' + n, '判断', '承認'));
  wider.apply(dest);
  assert.deepEqual(plain(wider.rewrites()), { タスク: { registered: 2, rewritten: 1 } });
});

test('Windows で写した文（改行が CR＋LF）を貼っても、LF で登録する。同じ文なら、書き直しに数えない', () => {
  const { tray, set, dest } = setup();
  tray.add({ source: 's', drafts: [{ kind: 'タスク', title: 'A', detail: '1 行目\n2 行目' }, { kind: 'タスク', title: 'B', detail: 'x' }] });
  set('T-000001', '詳細', '1 行目\r\n2 行目');
  set('T-000002', '詳細', '直した\r\n文\rです');
  ['T-000001', 'T-000002'].forEach((n) => set(n, '判断', '承認'));
  tray.apply(dest);
  assert.deepEqual(dest.calls.map((c) => c.row.detail), ['1 行目\n2 行目', '直した\n文\nです']);
  assert.deepEqual(plain(tray.rewrites()), { タスク: { registered: 2, rewritten: 1 } });
});

test('rewrites：人が書き直して登録した案だけを数える', () => {
  const { tray, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('A', { fields: { 期限: '2026-01-05' } }), task('B'), task('C')] });
  set('T-000001', '期限', new Date(Date.UTC(2026, 0, 4, 15))); // シートが日付に読み替えた、同じ日（東京）
  set('T-000002', '案の題名', 'B を直した');
  set('T-000003', '優先度', '低');
  ['1', '2', '3'].forEach((n) => set('T-00000' + n, '判断', '承認'));
  tray.apply(dest);
  assert.deepEqual(plain(tray.rewrites()), { タスク: { registered: 3, rewritten: 2 } });
});

test('archive：ほかの処理が動いていれば移さない。写したあとで止まっても、二重にならない', () => {
  const { env, ss, tray, sheet, set, dest } = setup();
  tray.add({ source: 's', drafts: [task('A'), task('B')] });
  set('T-000001', '判断', '承認');
  tray.apply(dest);
  env.LockService.holdDocumentByOther();
  assert.deepEqual(plain(tray.archive()), { moved: 0, locked: true });
  env.LockService.holdDocumentByOther(false);

  const realDelete = sheet.deleteRows;
  sheet.deleteRows = () => { throw new Error('stopped'); };
  assert.throws(() => tray.archive(), /stopped/);
  assert.equal(env.LockService.isDocumentHeld(), false, '失敗してもロックを外す');
  sheet.deleteRows = realDelete;
  assert.deepEqual(plain(tray.sources()), { s: { total: 2, settled: 1 } });
  assert.equal(tray.archive().moved, 1);
  assert.equal(ss.getSheetByName('過去の案').getLastRow(), 2);
  assert.equal(sheet.getLastRow(), 2);
});

test('open の引数の確かめ', () => {
  const { env } = setup();
  const open = (o) => () => env.WitGas.tray.open(o);
  assert.throws(open({ kinds: [] }), /opts\.kinds/);
  assert.throws(open({ kinds: ['a'], fields: [{ key: '状態' }] }), /already used/);
  assert.throws(open({ kinds: ['a'], fields: [{ key: 'x', type: 'y' }] }), /unknown type/);
  assert.throws(open({ kinds: ['a'], sheetName: 'x', archiveName: 'x' }), /different sheets/);
  assert.throws(() => env.WitGas.tray.open({ kinds: ['a'] }).apply({}), /must be functions/);
});
