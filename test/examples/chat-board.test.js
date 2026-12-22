'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createGasEnv } = require('../helpers/gas-env');

const EXAMPLE = 'examples/chat-board';
const DIR = path.join(__dirname, '..', '..', EXAMPLE);
const PARTS = JSON.parse(fs.readFileSync(path.join(DIR, 'parts.json'), 'utf8'));
const NOW = Date.parse('2026-12-22T13:00:00+09:00');
const at = (t) => Date.parse(t + '+09:00') / 1000;

function setup() {
  const env = createGasEnv({ files: PARTS, extra: [EXAMPLE + '/main.js'], startMs: NOW });
  const ss = env.SpreadsheetApp.addSpreadsheet('BOOK', { active: true });
  const chat = { messages: [], code: 200 };
  const ai = { items: [], code: 200, stop: 'end_turn', calls: [] };
  env.context.UrlFetchApp = {
    fetch(url, o) {
      const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
      if (url.startsWith('https://api.chatwork.com/')) {
        assert.equal(url, 'https://api.chatwork.com/v2/rooms/111/messages?force=1');
        assert.equal(o.headers['x-chatworktoken'], 'chat-key');
        return reply(chat.code, chat.messages.slice(-100));
      }
      assert.equal(url, 'https://api.anthropic.com/v1/messages');
      assert.equal(o.headers['x-api-key'], 'ai-key');
      const p = JSON.parse(o.payload);
      ai.calls.push({ payload: p, data: JSON.parse(p.messages[0].content) });
      return reply(ai.code, { stop_reason: ai.stop, content: [{ type: 'text', text: JSON.stringify({ items: ai.items }) }] });
    }
  };
  const events = new Map();
  const cal = {
    createAllDayEvent(title, date) {
      const id = 'ev' + (events.size + 1);
      const ev = {
        title, date, getId: () => id, getAllDayStartDate: () => ev.date,
        setTitle(t) { ev.title = t; }, setAllDayDate(d) { ev.date = d; }, setDescription(d) { ev.text = d; }, setColor(c) { ev.color = c; }, removeAllReminders() { ev.popups = []; }, addPopupReminder(m) { ev.popups.push(m); }, deleteEvent() { events.delete(id); }
      };
      events.set(id, ev);
      return ev;
    },
    getEventById: (id) => events.get(id) || null
  };
  const calendars = {};
  env.context.CalendarApp = {
    getOwnedCalendarsByName: (n) => (calendars[n] ? [calendars[n]] : []),
    createCalendar: (n) => (calendars[n] = cal)
  };
  env.PropertiesService.getScriptProperties().setProperty('CHATWORK_TOKEN', 'chat-key');
  env.PropertiesService.getScriptProperties().setProperty('CLAUDE_API_KEY', 'ai-key');
  env.context.migrateChatBoard();
  const rows = (name) => {
    const sh = ss.getSheetByName(name);
    const v = sh.values().slice(0, sh.getLastRow()); // 空にした行は、実機と同じく数えない
    return v.slice(1).map((r) => Object.fromEntries(v[0].map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
  };
  const put = (name, i, col, value) => {
    const sh = ss.getSheetByName(name);
    sh.getRange(i + 2, sh.values()[0].indexOf(col) + 1, 1, 1).setValues([[value]]);
  };
  const set = (key, value) => put('設定', rows('設定').findIndex((r) => r['項目'] === key), '値', value);
  set('グループの番号', '111');
  set('読み始める日', '2026-12-22');
  set('失敗の通知先', 'admin@example.org');
  return { env, ss, chat, ai, events, calendars, rows, put, set, run: () => env.context.runChatBoard() };
}

const msg = (id, time, name, body, update) => ({ message_id: String(id), account: { account_id: 1, name }, body, send_time: at(time), update_time: update || 0 });
const item = (o) => ({ kind: '追加', todo_id: '', project: 'A', subject: '12本目', requester: '進行さん', request: '12本目の初稿を出してほしい', start: '', stage: '編集', person: '編集さん', task: '初稿を出す', due: '2026-12-23', status: '進行中', confidence: '高', ready: [], message_id: '1', ...o });
const day = (d) => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10);

test('読む → 案ができる → 「反映」を選ぶまで ToDo は変わらない → 反映', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', '[To:9]編集さん 初稿は明日までにお願いします')];
  t.ai.items = [item()];
  assert.equal(t.run().status, 'success');
  assert.equal(t.rows('ToDo').length, 0);
  const p = t.rows('AIの案')[0];
  assert.deepEqual([p['案の番号'], p['種類'], p['状態'], p['元のメッセージ']], ['P-0001', '追加', '未判断', 'https://www.chatwork.com/#!rid111-1']);
  t.put('AIの案', 0, '判断', '反映');
  t.env.context.applyChatBoard();
  const todo = t.rows('ToDo')[0];
  assert.deepEqual([todo['番号'], todo['次に動く人'], day(todo['完了予定日(期限)']), day(todo['番が回った日']), todo['ステータス']], ['T-0001', '編集さん', '2026-12-23', '2026-12-22', '進行中']);
  assert.equal(t.rows('AIの案')[0]['状態'], '反映済み');
  assert.equal(t.rows('状況')[0]['目印'], '明日まで');
  t.env.context.applyChatBoard();
  assert.equal(t.rows('ToDo').length, 1);
});

test('同じメッセージは 2 度読まない。直されたメッセージと新しいメッセージだけを読む。始める日より前は読まない', () => {
  const t = setup();
  t.chat.messages = [msg(0, '2026-12-21T23:00:00', '進行さん', '前の日の話'), msg(1, '2026-12-22T09:00:00', '進行さん', '一つ目')];
  t.run();
  assert.deepEqual(t.ai.calls[0].data.messages.map((m) => m.message_id), ['1']);
  t.run();
  assert.equal(t.ai.calls.length, 1);
  t.chat.messages[1] = msg(1, '2026-12-22T09:00:00', '進行さん', '直した', at('2026-12-22T10:00:00'));
  t.chat.messages.push(msg(2, '2026-12-22T11:00:00', '編集さん', '二つ目'));
  t.run();
  assert.deepEqual(t.ai.calls[1].data.messages.map((m) => [m.message_id, m.text]), [['1', '直した'], ['2', '二つ目']]);
});

test('AI に渡す前に、お金などのメッセージを外し、連絡先と URL を伏せる。本文と鍵はどこにも残さない', () => {
  const t = setup();
  t.chat.messages = [
    msg(1, '2026-12-22T09:00:00', '進行さん', 'お見積もりは30万円です'),
    msg(2, '2026-12-22T09:01:00', '進行さん', '連絡先は taro@example.com か 090-1234-5678、0312345678。見本 https://example.com/x?id=1 12月23日 0:03〜0:05'),
    msg(3, '2026-12-22T09:02:00', '進行さん', '[qt][qtmeta aid=1 time=2]引用の中身[/qt][rp aid=1 to=111-2]ひみつの本文')
  ];
  t.ai.items = [item({ message_id: '3' })];
  t.run();
  const sent = JSON.stringify(t.ai.calls[0].payload);
  for (const x of ['30万円', 'taro@', '090-1234', '0312345678', 'example.com', '引用の中身', 'chat-key', 'ai-key']) assert.ok(!sent.includes(x), x);
  assert.ok(sent.includes('12月23日 0:03〜0:05'));
  const saved = JSON.stringify(t.ss.getSheets().map((s) => s.values())) + JSON.stringify(t.env.logs) + JSON.stringify(t.env.PropertiesService.dump()['chatBoard.seen:111']);
  for (const x of ['ひみつの本文', '30万円です', 'chat-key', 'ai-key']) assert.ok(!saved.includes(x), x);
  assert.match(t.rows('実行記録').at(-1)['メッセージ'], /渡さない 1/);
});

test('AI の答えのうち、知らない番号・ない日付・式は通さない', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'お願いします')];
  t.ai.items = [item({ message_id: '999' }), item({ kind: '完了', todo_id: 'T-0099' }), item({ due: '2026-02-30', project: 'Z', task: '=IMPORTXML("x")' })];
  t.run();
  const p = t.rows('AIの案');
  assert.equal(p.length, 1);
  assert.deepEqual([p[0]['完了予定日(期限)'], p[0]['案件'], p[0]['やる事'][0]], ['', '', "'"]);
  assert.match(t.rows('実行記録').at(-1)['メッセージ'], /使えない案 2/);
});

test('更新は書かれた所だけを直し、人が変わったら番が回った日も直す。完了で状況から消える', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item()];
  t.run(); t.put('AIの案', 0, '判断', '反映');
  t.env.clock.advance(24 * 3600000);
  t.chat.messages.push(msg(2, '2026-12-23T09:00:00', '編集さん', 'b'));
  t.ai.items = [item({ kind: '更新', todo_id: 'T-0001', person: '確認さん', task: '', due: '', stage: '社内の確認', message_id: '2' })];
  t.run();
  assert.equal(t.ai.calls[1].data.open_todos[0].todo_id, 'T-0001');
  t.put('AIの案', 1, '判断', '反映'); t.env.context.applyChatBoard();
  let todo = t.rows('ToDo')[0];
  assert.deepEqual([todo['次に動く人'], todo['やる事'], day(todo['完了予定日(期限)']), day(todo['番が回った日'])], ['確認さん', '初稿を出す', '2026-12-23', '2026-12-23']);
  t.chat.messages.push(msg(3, '2026-12-23T10:00:00', '確認さん', 'c'));
  t.ai.items = [item({ kind: '完了', todo_id: 'T-0001', message_id: '3' })];
  t.run(); t.put('AIの案', 2, '判断', '反映'); t.env.context.applyChatBoard();
  assert.equal(t.rows('ToDo')[0]['ステータス'], '完了');
  assert.equal(t.rows('状況').length, 0);
  const trend = t.rows('推移');
  assert.deepEqual(trend.map((r) => [day(r['日付']), r['未完了'], r['完了（累計）']]), [['2026-12-22', 0, 0], ['2026-12-23', 0, 1]]);
});

test('AI が失敗したら、読んだ印を付けず、通知して、次の回にもう一度読む', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.code = 529;
  assert.equal(t.run().status, 'failure');
  assert.equal(t.env.MailApp.sent.length, 1);
  t.ai.code = 200;
  t.ai.stop = 'end_turn'; t.ai.items = [item()];
  t.run();
  assert.equal(t.rows('AIの案').length, 1);
});

test('案を書いた直後に止まっても、同じ案を 2 度作らない', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item()];
  t.run();
  t.env.PropertiesService.getScriptProperties().deleteProperty('chatBoard.seen:111');
  t.run();
  assert.equal(t.rows('AIの案').length, 1);
  assert.equal(t.ai.calls.length, 1);
});

test('100 件を越えて間が空いたら、読み漏れの恐れを残す', () => {
  const t = setup();
  const many = (from) => Array.from({ length: 100 }, (_, i) => msg(from + i, '2026-12-22T09:00:00', '進行さん', 'x'));
  t.chat.messages = many(1); t.run();
  t.chat.messages = many(500); t.run();
  assert.match(t.rows('実行記録').at(-1)['メッセージ'], /読み漏れの恐れ/);
  assert.ok(t.env.PropertiesService.dump()['chatBoard.seen:111'].length < 9000);
});

test('カレンダー：入れる・表に合わせて直す・カレンダー側の移動を期限に戻す・完了で消す', () => {
  const t = setup();
  t.set('カレンダーに入れる', 'はい');
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item()];
  t.run(); t.put('AIの案', 0, '判断', '反映'); t.run();
  assert.equal(t.events.size, 1);
  const ev = [...t.events.values()][0];
  assert.deepEqual([ev.title, day(ev.date)], ['【A】初稿を出す（編集さん）', '2026-12-23']);
  t.run();
  assert.equal(t.events.size, 1);
  t.put('ToDo', 0, '完了予定日(期限)', new Date('2026-12-25T00:00:00+09:00')); t.run();
  assert.equal(day(ev.date), '2026-12-25');
  ev.date = new Date('2026-12-26T00:00:00+09:00'); t.run();
  assert.equal(day(t.rows('ToDo')[0]['完了予定日(期限)']), '2026-12-26');
  assert.equal(day(ev.date), '2026-12-26');
  assert.deepEqual([ev.color, ev.popups[0]], ['9', 2340]); // 2 日前の朝 9 時
  assert.match(ev.text, /依頼した人：進行さん[\s\S]*元のやり取り：https/);
  t.put('ToDo', 0, 'ステータス', '完了'); t.run();
  assert.deepEqual([t.events.size, ev.title, ev.color, ev.popups.length], [1, '✓ 【A】初稿を出す（編集さん）', '8', 0]);
  t.put('ToDo', 0, 'ステータス', '進行中'); t.run();
  assert.deepEqual([ev.title, ev.color], ['【A】初稿を出す（編集さん）', '9']);
  t.set('終わった予定を残す', 'いいえ');
  t.put('ToDo', 0, 'ステータス', '完了'); t.run();
  assert.equal(t.events.size, 0);
  assert.equal(t.rows('ToDo')[0]['予定'], '');
});

test('目印の順番', () => {
  const t = setup();
  const m = (due, who, since) => t.env.context.chatBoardMark_({ '完了予定日(期限)': due, '次に動く人': who, '最後に動いた日': since }, '2026-12-22', 2).mark;
  assert.deepEqual([
    m('2026-12-21', '', ''), m('2026-12-22', 'x', ''), m('2026-12-23', 'x', ''), m('', 'x', '2026-12-20'), m('', '', '2026-12-21'), m('', 'x', '2026-12-21'), m('2026-12-30', 'x', '2026-12-21')
  ], ['期限切れ', '今日まで', '明日まで', '声かけ', '人を入れる', '期限を入れる', '予定どおり']);
});

test('残り日数・超過日数・動いていない日数・注目の点数と理由', () => {
  const t = setup();
  const m = (due, who, since) => {
    const x = t.env.context.chatBoardMark_({ '完了予定日(期限)': due, '次に動く人': who, '最後に動いた日': since }, '2026-12-22', 2);
    return [x.left, x.over, x.still, x.score, x.why];
  };
  assert.deepEqual(m('2026-12-19', 'x', '2026-12-17'), ['', 3, 5, 85, '3日超過、5日動きなし']);
  assert.deepEqual(m('2026-12-22', 'x', '2026-12-22'), [0, 0, 0, 40, '今日まで']);
  assert.deepEqual(m('2026-12-25', 'x', '2026-12-21'), [3, 0, 1, 15, 'あと3日']);
  assert.deepEqual(m('', '', '2026-12-22'), ['', 0, 0, 30, '担当が未定、期限が未定']);
  assert.deepEqual(m('2026-12-30', 'x', '2026-12-22'), [8, 0, 0, 0, '']);
});

test('最後に動いた日：AI の更新はメッセージの日、手で直したら今日。期限だけの変更では動いたことにしない', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item({ due: '2026-12-31' })];
  t.run(); t.put('AIの案', 0, '判断', '反映'); t.env.context.applyChatBoard();
  t.env.clock.advance(3 * 86400000); // 12-25
  t.env.context.applyChatBoard();
  assert.deepEqual([t.rows('状況')[0]['動いていない日数'], t.rows('状況')[0]['残り日数']], [3, 6]);
  t.put('ToDo', 0, '完了予定日(期限)', new Date('2026-12-24T00:00:00+09:00')); t.env.context.applyChatBoard();
  assert.deepEqual([t.rows('状況')[0]['動いていない日数'], t.rows('状況')[0]['超過日数']], [3, 1]);
  t.chat.messages.push(msg(2, '2026-12-24T10:00:00', '編集さん', 'b'));
  t.ai.items = [item({ kind: '更新', todo_id: 'T-0001', status: '確認待ち', due: '', message_id: '2' })];
  t.run(); t.put('AIの案', 1, '判断', '反映'); t.env.context.applyChatBoard();
  assert.equal(day(t.rows('ToDo')[0]['最後に動いた日']), '2026-12-24');
  t.put('ToDo', 0, '次に動く人', '別の人'); t.env.context.applyChatBoard();
  assert.equal(day(t.rows('ToDo')[0]['最後に動いた日']), '2026-12-25');
});

test('注目トップ10：点の高い順に 10 件まで。減ったら余りを消す', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = Array.from({ length: 12 }, (_, i) => item({ subject: 's' + i, due: '2026-12-' + String(10 + i).padStart(2, '0') }));
  t.run(); for (let i = 0; i < 12; i++) t.put('AIの案', i, '判断', '反映');
  t.env.context.applyChatBoard();
  let top = t.rows('注目トップ10');
  assert.equal(top.length, 10);
  assert.deepEqual([top[0]['順位'], top[9]['順位']], [1, 10]);
  assert.ok(top.every((x, i) => i === 0 || top[i - 1]['点数'] >= x['点数']));
  assert.equal(top[0]['注目の理由'], '12日超過');
  for (let i = 0; i < 11; i++) t.put('ToDo', i, 'ステータス', '完了');
  t.env.context.applyChatBoard();
  top = t.rows('注目トップ10');
  assert.equal(top.length, 1);
});

test('鍵がない・設定が空なら、日本語で知らせる。架空の会話は Chatwork の鍵なしで動く', () => {
  const t = setup();
  t.env.PropertiesService.getScriptProperties().deleteProperty('CHATWORK_TOKEN');
  t.env.SpreadsheetApp.ui.alerts.length = 0;
  t.run();
  assert.match(t.env.SpreadsheetApp.ui.alerts[0], /CHATWORK_TOKEN がありません/);
  t.ai.items = [item({ message_id: 'sample-1' })];
  assert.equal(t.env.context.tryChatBoardSample().status, 'success');
  assert.equal(t.rows('AIの案')[0]['元のメッセージ'], 'sample-1');
  assert.ok(!t.ai.calls[0].data.messages.some((x) => x.text.includes('30万円')));
});

test('定時は 1 つだけ。権限の一覧は appsscript.json と同じ。メニューの関数がある', () => {
  const t = setup();
  t.env.context.startChatBoard(); t.env.context.startChatBoard();
  assert.equal(t.env.ScriptApp.getProjectTriggers().length, 1);
  assert.equal(t.env.context.checkChatBoard().ok, true);
  t.env.context.stopChatBoard();
  assert.equal(t.env.ScriptApp.getProjectTriggers().length, 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'appsscript.json'), 'utf8'));
  assert.deepEqual(Array.from(t.env.context.CHAT_BOARD_SCOPES, (x) => x.scope), manifest.oauthScopes);
  t.env.context.onOpen();
  for (const i of t.env.SpreadsheetApp.ui.menus[0].items) if (i.functionName) assert.equal(typeof t.env.context[i.functionName], 'function');
  t.env.context.writeChatBoardHandover();
  assert.ok(!JSON.stringify(t.ss.getSheets().map((s) => s.values())).includes('chat-key'));
});

test('文中の [A] は残し、Chatwork の記号だけを外す。行が足りなければ足す', () => {
  const t = setup();
  assert.equal(t.env.context.chatBoardClean_('[info][title]お知らせ[/title][A] 12本目[/info][hr]'), 'お知らせ[A] 12本目');
  const added = [];
  t.env.context.chatBoardRoom_({ getMaxRows: () => 1000, insertRowsAfter: (a, n) => added.push([a, n]) }, 1003);
  t.env.context.chatBoardRoom_({ getMaxRows: () => 1000, insertRowsAfter: (a, n) => added.push([a, n]) }, 1000);
  assert.deepEqual(added, [[1000, 203]]);
});

test('除外の記録：1 メッセージ 1 行で、結果・理由・伏せた数を残す。本文は残さない。やり直しても増えない', () => {
  const t = setup();
  t.chat.messages = [
    msg(1, '2026-12-22T09:00:00', '進行さん', 'お見積もりは30万円です'),
    msg(2, '2026-12-22T09:01:00', '進行さん', '連絡は taro@example.com か 090-1234-5678 へ https://example.com/x https://example.com/y'),
    msg(3, '2026-12-22T09:02:00', '進行さん', 'よろしくお願いします'),
    msg(4, '2026-12-22T09:03:00', '進行さん', '[qt]引用だけ[/qt]'),
    msg(5, '2026-12-22T09:04:00', '進行さん', '[deleted]')
  ];
  t.ai.code = 500; // AI が失敗しても、確かめの記録は残る
  t.run();
  const rows = () => t.rows('除外の記録').map((r) => [r['結果'], r['外した理由'], r['メール'], r['番号'], r['URL'], r['引用']]);
  const want = [
    ['丸ごと外した', '言葉：円、万円、見積', '', '', '', ''],
    ['一部を伏せて渡した', 'メール、番号、URL', 1, 1, 2, 0],
    ['そのまま渡した', '', 0, 0, 0, 0],
    ['渡す中身なし', '引用', 0, 0, 0, 1],
    ['渡す中身なし', '消されたメッセージ', '', '', '', '']
  ];
  assert.deepEqual(rows(), want);
  assert.equal(t.rows('除外の記録')[0]['元のメッセージ'], 'https://www.chatwork.com/#!rid111-1');
  const saved = JSON.stringify(t.ss.getSheetByName('除外の記録').values());
  for (const x of ['taro', '090', '30万円', 'よろしく', '引用だけ']) assert.ok(!saved.includes(x), x);
  t.ai.code = 200;
  t.run();
  assert.equal(t.rows('除外の記録').length, 5);
});

test('依頼者・依頼日・依頼内容・開始日・完了日：反映・更新・完了', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item({ due: '2026-12-24' })];
  t.run(); t.put('AIの案', 0, '判断', '反映'); t.env.context.applyChatBoard();
  let todo = t.rows('ToDo')[0];
  assert.deepEqual([todo['依頼者'], day(todo['依頼日']), todo['依頼内容'], todo['開始日'], day(todo['完了予定日(期限)']), todo['完了日']],
    ['進行さん', '2026-12-22', '12本目の初稿を出してほしい', '', '2026-12-24', '']);
  assert.equal(t.rows('状況')[0]['目印'], '予定どおり');
  assert.equal(t.rows('状況')[0]['依頼者'], '進行さん');

  t.env.clock.advance(24 * 3600000);
  t.chat.messages.push(msg(2, '2026-12-23T09:00:00', '編集さん', 'b'));
  t.ai.items = [item({ kind: '更新', todo_id: 'T-0001', requester: '別の人', request: '別の話', start: '2026-12-23', due: '2026-12-25', message_id: '2' })];
  t.run(); t.put('AIの案', 1, '判断', '反映'); t.env.context.applyChatBoard();
  todo = t.rows('ToDo')[0];
  assert.deepEqual([todo['依頼者'], day(todo['依頼日']), day(todo['開始日']), day(todo['完了予定日(期限)'])], ['進行さん', '2026-12-22', '2026-12-23', '2026-12-25']);

  t.chat.messages.push(msg(3, '2026-12-23T10:00:00', '編集さん', 'c'));
  t.ai.items = [item({ kind: '完了', todo_id: 'T-0001', message_id: '3' })];
  t.run(); t.put('AIの案', 2, '判断', '反映');
  t.env.clock.advance(24 * 3600000);
  t.env.context.applyChatBoard();
  assert.equal(day(t.rows('ToDo')[0]['完了日']), '2026-12-23'); // 反映した日ではなく、終わったと分かった日
  t.put('ToDo', 0, 'ステータス', '進行中'); t.env.context.applyChatBoard();
  assert.equal(t.rows('ToDo')[0]['完了日'], '');
  t.put('ToDo', 0, 'ステータス', '完了'); t.env.context.applyChatBoard();
  assert.equal(day(t.rows('ToDo')[0]['完了日']), '2026-12-24'); // 手で完了にした日
});

test('前の版の表に列を足しても、今ある中身は変わらない。何度動かしても同じ', () => {
  const t = setup();
  const C = t.env.context.CHAT_BOARD;
  const added = ['依頼者', '依頼日', '依頼内容', '開始日', '完了日', 'そろったもの'];
  const now = Array.from(C.todo).filter((h) => !added.includes(h));
  const old = now.map((h) => (h === '完了予定日(期限)' ? '期限' : h === 'ステータス' ? '状態' : h));
  const sh = t.ss.getSheetByName('ToDo');
  sh.clearContents();
  sh.appendRow(old);
  sh.appendRow(old.map((h) => '値:' + h));
  t.env.PropertiesService.getScriptProperties().setProperty('WitGas.schema:chatBoard', '2');
  t.env.context.migrateChatBoard();
  assert.deepEqual(Array.from(sh.values()[0]), Array.from(C.todo));
  const row = t.rows('ToDo')[0];
  now.forEach((h, i) => assert.equal(row[h], '値:' + old[i]));
  for (const h of added) assert.equal(row[h], '');
  t.env.context.chatBoardAddColumns_(t.ss, 'todo');
  assert.equal(sh.values()[0].length, C.todo.length);
});

test('ステータス：AI の案から入り、更新で空なら変えない。休止と完了は状況に出さない。確認待ちは出す', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item({ status: '' }), item({ status: '確認待ち', subject: 'x' }), item({ status: '変な値', subject: 'y' })];
  t.run(); [0, 1, 2].forEach((i) => t.put('AIの案', i, '判断', '反映')); t.env.context.applyChatBoard();
  assert.deepEqual(t.rows('ToDo').map((r) => r['ステータス']), ['未着手', '確認待ち', '未着手']);
  assert.deepEqual(t.rows('状況').map((r) => r['ステータス']).sort(), ['未着手', '未着手', '確認待ち'].sort());
  t.chat.messages.push(msg(2, '2026-12-22T10:00:00', '編集さん', 'b'));
  t.ai.items = [item({ kind: '更新', todo_id: 'T-0002', status: '', message_id: '2' })];
  t.run(); t.put('AIの案', 3, '判断', '反映'); t.env.context.applyChatBoard();
  assert.equal(t.rows('ToDo')[1]['ステータス'], '確認待ち');
  t.put('ToDo', 1, 'ステータス', '休止'); t.env.context.applyChatBoard();
  assert.equal(t.rows('状況').length, 2);
  const v = t.ss.getSheetByName('ToDo')._meta.validations.at(-1);
  assert.deepEqual(Array.from(v.rule.list), ['未着手', '進行中', '確認待ち', '休止', '完了']);
});

test('ToDo に空の行が挟まっていても、状況・AI に渡す ToDo・カレンダーに混ざらない', () => {
  const t = setup();
  t.set('カレンダーに入れる', 'はい');
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item(), item({ subject: 'x' })];
  t.run(); [0, 1].forEach((i) => t.put('AIの案', i, '判断', '反映')); t.env.context.applyChatBoard();
  const sh = t.ss.getSheetByName('ToDo');
  sh.getRange(2, 1, 1, sh.getLastColumn()).setValues([Array(sh.getLastColumn()).fill('')]);
  t.chat.messages.push(msg(2, '2026-12-22T10:00:00', '進行さん', 'b'));
  t.run();
  assert.equal(t.rows('状況').length, 1);
  assert.equal(t.ai.calls.at(-1).data.open_todos.length, 1);
});

// ---- 0.5.0：難しい文・絵文字 ----

test('お金の抜け道：絵文字・別の書き方・全角・空白入りも外す。回数や「円滑」は外さない', () => {
  const t = setup();
  const w = ['円', '万円', '契約', '請求', '見積', '単価', '報酬', '仮払い', '振込', 'パスワード'];
  const hits = (x) => t.env.context.chatBoardHits_(t.env.context.chatBoardBare_(x).text, w, ['円滑', '円グラフ']).length > 0;
  for (const x of ['💰30でお願いします', '今回は30マンで', '３０万でどうでしょう', '¥300,000', '三十万で決まりました', 'みつもり送ります', '見 積 も り です', '5000えん', '30k円', '💸の件です', 'ふりこみました', 'PASSWORDは後で', '見\u200B積です']) assert.ok(hits(x), x);
  for (const x of ['再生が3万回を越えました', '円滑に進めたいです', '円グラフを直してください', '12月25日の18時まで', '視聴 10万PV でした', '1万人に届きました', 'えんぴつで直します', '来週に延期します', 'かんたんか教えてください']) assert.ok(!hits(x), x);
});

test('入れ子の引用・閉じていない引用・全角の番号は渡さない。引用の中のお金では本文を外さない', () => {
  const t = setup();
  const m = (x) => t.env.context.chatBoardMask_(x);
  assert.equal(m('[qt]外[qt]内[/qt]まだ外[/qt]本文').text, '本文');
  assert.equal(m('本文[qt]閉じていない引用').text, '本文');
  for (const x of ['０９０−１２３４−５６７８', '090 1234 5678', '(03) 1234-5678', '+81 90 1234 5678']) assert.ok(!/1234/.test(m('電話は' + x + 'です').text), x);
  assert.equal(m('ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ').text, '〔メール〕');
  assert.equal(m('2026-12-25 の 18:00、再生 10000 回').text, '2026-12-25 の 18:00、再生 10000 回');
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', '[qt]お見積もりは30万円です[/qt]承知しました。明日までに出します')];
  t.run();
  assert.equal(t.rows('除外の記録')[0]['結果'], '一部を伏せて渡した');
  assert.ok(!JSON.stringify(t.ai.calls[0].payload).includes('30万円です'));
});

test('絵文字だけの返事：意味を添えて渡す。新しい件・完了は作らず、更新は確かさ「低」', () => {
  const t = setup();
  const m = (x) => { const r = t.env.context.chatBoardMask_(x); return [r.text, r.icon]; };
  assert.deepEqual(m('(roger)'), ['〔絵文字：了解〕', true]);
  assert.deepEqual(m('👍🏻'), ['👍🏻', true]);
  assert.deepEqual(m('[To:1](bow)！'), ['宛先:〔絵文字：おじぎ〕!', true]);
  assert.deepEqual(m(':)'), ['〔絵文字：笑顔〕', true]);
  assert.deepEqual(m('担当：D'), ['担当:D', false]);
  assert.deepEqual(m('OKです(y)'), ['OKです〔絵文字：いいね〕', false]);
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item()];
  t.run(); t.put('AIの案', 0, '判断', '反映');
  t.chat.messages.push(msg(2, '2026-12-22T10:00:00', '確認さん', '👌'));
  t.ai.items = [item({ message_id: '2' }), item({ kind: '完了', todo_id: 'T-0001', message_id: '2' }), item({ kind: '更新', todo_id: 'T-0001', message_id: '2', confidence: '高' })];
  t.run();
  assert.equal(t.ai.calls[1].data.messages[0].icon_only, true);
  assert.deepEqual(t.rows('AIの案').slice(1).map((p) => [p['種類'], p['確かさ']]), [['更新', '低']]);
  assert.equal(t.rows('除外の記録')[1]['外した理由'], '絵文字だけ');
});

test('まだ判断していない案に続きの話が来たら、案を増やさず書き直す', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item()];
  t.run();
  t.chat.messages.push(msg(2, '2026-12-22T10:00:00', '編集さん', 'b'));
  t.ai.items = [item({ kind: '更新', todo_id: 'P-0001', due: '2026-12-28', task: '', message_id: '2' })];
  t.run();
  assert.equal(t.ai.calls[1].data.open_todos[0].todo_id, 'P-0001');
  const p = t.rows('AIの案');
  assert.deepEqual([p.length, p[0]['種類'], day(p[0]['完了予定日(期限)']), p[0]['やる事'], p[0]['元のメッセージ']], [1, '追加', '2026-12-28', '初稿を出す', 'https://www.chatwork.com/#!rid111-2']);
  assert.match(t.rows('実行記録').at(-1)['メッセージ'], /案の書き直し 1/);
});

test('件数が多い・長いときは分けて渡す。答えきれなければ半分にし、1 件でもだめなら残して先へ進む', () => {
  const t = setup();
  t.chat.messages = Array.from({ length: 35 }, (_, i) => msg(i + 1, '2026-12-22T09:00:00', '進行さん', 'x' + i));
  t.run();
  assert.deepEqual(t.ai.calls.map((c) => c.data.messages.length), [30, 5]);
  t.ai.calls.length = 0; t.ai.stop = 'max_tokens';
  t.chat.messages = [msg(101, '2026-12-22T10:00:00', '進行さん', 'あ'.repeat(13000)), msg(102, '2026-12-22T10:01:00', '進行さん', 'い')];
  assert.equal(t.run().status, 'success');
  assert.deepEqual(t.rows('除外の記録').slice(-2).map((r) => [r['結果'], r['外した理由']]), [['AIが読めなかった', '長いので途中まで'], ['AIが読めなかった', '']]);
  assert.match(t.rows('実行記録').at(-1)['メッセージ'], /AIが読めない 2/);
  const n = t.ai.calls.length; t.run();
  assert.equal(t.ai.calls.length, n); // 同じ所で止まり続けない
});

test('名前は一覧の書き方にそろえる。メールアドレスは AI に渡さない', () => {
  const t = setup();
  t.ss.getSheetByName('連絡先').appendRow(['編集さん', 'hen@example.org', 'はい', '']);
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item({ person: '編集' })];
  t.run();
  assert.equal(t.rows('AIの案')[0]['次に動く人'], '編集さん');
  assert.ok(!JSON.stringify(t.ai.calls[0].payload).includes('hen@'));
});

// ---- 0.5.0：お知らせメール ----

/** 12-21（月）に頼まれた作業を直接 ToDo に置く */
function withTodos(list) {
  const t = setup();
  t.set('リマインドを送る', 'はい');
  const sh = t.ss.getSheetByName('ToDo');
  const head = sh.values()[0];
  const d = (x) => (x ? new Date(x + 'T00:00:00+09:00') : '');
  list.forEach((o, i) => {
    const row = { '番号': 'T-000' + (i + 1), '案件': 'A', '何の件': '件' + i, 'やる事': '作業' + i, '次に動く人': '編集さん', '依頼日': d('2026-12-21'), 'ステータス': '進行中', '元のメッセージ': 'https://www.chatwork.com/#!rid111-' + i, ...o };
    row['完了予定日(期限)'] = d(o.due); row['完了日'] = d(o.done);
    sh.appendRow(head.map((h) => (row[h] === undefined ? '' : row[h])));
  });
  t.ss.getSheetByName('連絡先').appendRow(['編集さん', 'hen@example.org', 'はい', '']);
  t.goto = (x) => t.env.clock.advance(Date.parse(x + '+09:00') - t.env.clock.now());
  t.mails = () => t.env.MailApp.sent;
  return t;
}

test('2 日前に、担当ごとに 1 通。同じお知らせは 2 度送らない。時刻の前と夜は送らない', () => {
  const t = withTodos([{ due: '2026-12-24' }, { due: '2026-12-24' }, { due: '2026-12-25' }, { due: '2026-12-24', '次に動く人': '知らない人' }, { due: '2026-12-24', 'ステータス': '休止' }]);
  t.set('知らせる時刻', 14); t.run();
  assert.equal(t.mails().length, 0);
  t.goto('2026-12-22T19:05:00'); t.run();
  assert.equal(t.mails().length, 0);
  t.set('知らせる時刻', 9);
  t.goto('2026-12-23T09:05:00'); t.run(); t.run();
  assert.equal(t.mails().length, 1);
  const m = t.mails()[0];
  assert.deepEqual([m.to, m.subject], ['hen@example.org', '近い予定のお知らせ（3件）']);
  assert.match(m.body, /編集さん\n[\s\S]*もうすぐ予定日です[\s\S]*あと1日|予定日を迎えます/);
  assert.match(m.body, /dates=20261224\/20261225/);
  assert.ok(!/知らない人|遅れ|至急|督促/.test(m.body));
  assert.deepEqual(t.rows('送った記録').map((r) => [r['届け先'], r['ToDoの番号'], r['結果']]), [['編集さん', 'T-0001', '送った'], ['編集さん', 'T-0002', '送った'], ['編集さん', 'T-0003', '送った']]);
  assert.ok(!JSON.stringify(t.ss.getSheetByName('送った記録').values()).includes('hen@'));
});

test('いつ知らせるか：2 日前・休みにかかる分は前の平日・当日・過ぎたあと 1 回', () => {
  const t = setup();
  const k = (today, due, off) => t.env.context.chatBoardDueKind_({ '番号': 'T-1', 'ステータス': '進行中', '次に動く人': 'x', '依頼日': '2026-12-01', '完了予定日(期限)': due }, today, { '期限の何日前に知らせるか': 2, '休みの日': off || '' });
  assert.equal(k('2026-12-22', '2026-12-24'), 'before'); // 火 → 木
  assert.equal(k('2026-12-21', '2026-12-24'), '');
  assert.equal(k('2026-12-25', '2026-12-28'), 'before'); // 2 日前が土曜なので、金曜に
  assert.equal(k('2026-12-25', '2026-12-26'), 'day'); // 土曜が予定日なら、金曜に
  assert.equal(k('2026-12-29', '2027-01-04', '2026-12-30, 2026-12-31, 2027-01-01'), 'before'); // 年末の休みをまたぐ
  assert.equal(k('2026-12-28', '2026-12-25'), 'after');
});

test('予定日が変わったら、新しい日でもう一度知らせる。「いいえ」の人には送らない', () => {
  const t = withTodos([{ due: '2026-12-24' }]);
  t.run();
  assert.equal(t.mails().length, 1);
  t.put('ToDo', 0, '完了予定日(期限)', new Date('2026-12-25T00:00:00+09:00'));
  t.goto('2026-12-23T10:00:00'); t.run();
  assert.equal(t.mails().length, 2);
  t.put('連絡先', 0, '知らせる', 'いいえ');
  t.goto('2026-12-25T10:00:00'); t.run();
  assert.equal(t.mails().length, 2);
});

test('試しの宛先：本人には送らず、だれあてだったかを書く。送れなかったら次の回にもう一度', () => {
  const t = withTodos([{ due: '2026-12-24' }]);
  t.set('試しの宛先', 'me@example.org');
  t.env.MailApp.failNextSend(new Error('x'));
  assert.equal(t.run().status, 'failure');
  assert.equal(t.rows('送った記録')[0]['結果'], '失敗');
  t.run();
  const m = t.mails().filter((x) => /近い予定/.test(x.subject));
  assert.deepEqual([m.length, m[0].to], [1, 'me@example.org']);
  assert.match(m[0].body, /本番では「編集さん」に届く/);
});

test('まとめ役：朝のまとめは 1 日 1 通。週の最後の平日の夕方に、できたことをまとめる', () => {
  const t = withTodos([{ due: '2026-12-21' }, { due: '2026-12-24', 'ステータス': '完了', done: '2026-12-22', '何の件': '2章の写真' }, { due: '2026-12-30', '何の件': '日程表' }]);
  t.set('リマインドを送る', 'いいえ'); t.set('まとめ役のメール', 'pm@example.org');
  t.run(); t.run();
  assert.equal(t.mails().length, 1);
  assert.match(t.mails()[0].body, /1日超過[\s\S]*声かけの文：編集さん、「件0」のご様子はいかがでしょうか/);
  t.goto('2026-12-25T16:00:00'); t.run();
  t.goto('2026-12-25T17:10:00'); t.run(); t.run();
  const w = t.mails().filter((x) => /今週できたこと/.test(x.subject));
  assert.equal(w.length, 1);
  assert.match(w[0].body, /次の1件が終わりました[\s\S]*✓ 【A】2章の写真[\s\S]*12\/30（水）　日程表/);
});

test('見本のメールは自分にだけ送り、記録に残さない。文の中の記号はそのまま出さない', () => {
  const t = withTodos([{ due: '2026-12-23', 'やる事': '<b>A</b> & B' }]);
  assert.ok(t.env.context.tryChatBoardMail().sent >= 1);
  assert.ok(t.mails().every((m) => m.to === 'admin@example.org' && m.subject.startsWith('【試し】')));
  assert.ok(t.mails()[0].htmlBody.includes('&lt;b&gt;A&lt;/b&gt; &amp; B'));
  assert.equal(t.rows('送った記録').length, 0);
});

test('チャットが読めなくても、一覧とお知らせは止めない', () => {
  const t = withTodos([{ due: '2026-12-24' }]);
  t.chat.code = 500;
  assert.equal(t.run().status, 'failure');
  assert.equal(t.rows('状況').length, 1);
  assert.equal(t.mails().filter((m) => m.to === 'hen@example.org').length, 1);
});

test('期限を決めずに待つと決まったら、期限が消えて、超過にもお知らせにもならない', () => {
  const t = withTodos([{ due: '2026-12-20' }]);
  t.set('リマインドを送る', 'いいえ');
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', '急がず待ちます')];
  t.ai.items = [item({ kind: '更新', todo_id: 'T-0001', due: 'なし', status: '確認待ち' })];
  t.run();
  assert.equal(t.rows('AIの案')[0]['完了予定日(期限)'], 'なし');
  t.put('AIの案', 0, '判断', '反映'); t.set('リマインドを送る', 'はい'); t.run();
  assert.equal(t.rows('ToDo')[0]['完了予定日(期限)'], '');
  assert.equal(t.rows('状況')[0]['超過日数'], 0);
  assert.equal(t.mails().length, 0);
});

// ---- 0.6.0：受け渡しの決まり ----

test('受け渡し：そろったものを足していき、次の段階に進んだら数え直す。まだのものを一覧・お知らせに出す', () => {
  const t = setup();
  assert.equal(t.env.context.fillChatBoardFlow().added, 5);
  assert.equal(t.env.context.fillChatBoardFlow().added, 0);
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '作る人', 'a')];
  t.ai.items = [item({ stage: '確認のお返事', due: '', ready: ['進めるか直すかが決まっている', '決まりにない文'] })];
  t.run(); t.put('AIの案', 0, '判断', '反映'); t.env.context.applyChatBoard();
  const d = t.ai.calls[0].data;
  assert.deepEqual(d.stages, ['初稿の提出', '確認のお返事', '修正版の提出', 'お客様の確認', '公開']);
  assert.deepEqual(d.stage_details[1].checks, ['進めるか直すかが決まっている', '直しの内容が1回にまとまっている']);
  let n = t.rows('状況')[0];
  assert.deepEqual([n['進み'], n['まだのもの'], day(n['目安の日'])], ['2/5', '直しの内容が1回にまとまっている', '2026-12-24']);
  t.chat.messages.push(msg(2, '2026-12-22T10:00:00', '確認する人', 'b'));
  t.ai.items = [item({ kind: '更新', todo_id: 'T-0001', stage: '', due: '', ready: ['直しの内容が1回にまとまっている'], message_id: '2' })];
  t.run(); t.put('AIの案', 1, '判断', '反映'); t.env.context.applyChatBoard();
  assert.equal(t.rows('状況')[0]['まだのもの'], '');
  assert.deepEqual(t.ai.calls[1].data.open_todos[0].ready, ['進めるか直すかが決まっている']);
  t.chat.messages.push(msg(3, '2026-12-22T11:00:00', '確認する人', 'c'));
  t.ai.items = [item({ kind: '更新', todo_id: 'T-0001', stage: '修正版の提出', due: '', ready: [], message_id: '3' })];
  t.run(); t.put('AIの案', 2, '判断', '反映'); t.env.context.applyChatBoard();
  n = t.rows('状況')[0];
  assert.deepEqual([n['進み'], n['まだのもの']], ['3/5', 'お願いした分がすべて入っている']);
  t.env.clock.advance(4 * 86400000);
  t.env.context.applyChatBoard();
  assert.match(t.rows('注目トップ10')[0]['注目の理由'], /目安を2日過ぎた/);
  const body = t.env.context.chatBoardLetter_('編集さん', [{ t: t.rows('ToDo')[0], kind: 'before', day: '2026-12-28', rest: ['x', 'y'] }], '2026-12-26').lines.join('');
  assert.match(body, /次へ進むために：x／y/);
});

test('受け渡しの表が空なら、前と同じ動き', () => {
  const t = setup();
  t.chat.messages = [msg(1, '2026-12-22T09:00:00', '進行さん', 'a')];
  t.ai.items = [item({ ready: ['x'] })];
  t.run();
  assert.deepEqual([t.ai.calls[0].data.stage_details.length, t.rows('AIの案')[0]['今の段階'], t.rows('AIの案')[0]['そろったもの']], [0, '編集', '']);
});

test('名前の書き方の違いは表の中でもそろえ、動いたとは数えない', () => {
  const t = withTodos([{ due: '2026-12-30', '次に動く人': '編集', '動きの控え': '進行中||編集', '最後に動いた日': new Date('2026-12-20T00:00:00+09:00') }]);
  t.run();
  const r = t.rows('ToDo')[0];
  assert.deepEqual([r['次に動く人'], day(r['最後に動いた日'])], ['編集さん', '2026-12-20']);
});
