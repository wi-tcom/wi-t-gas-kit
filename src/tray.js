/**
 * WitGas.tray — 承認トレイ
 *
 * AI や自動処理が作った案を 1 件 1 行で置き、人が「承認」を選んだ行だけを登録する。
 *   状態：案 → 登録中 → 登録済み／却下
 * 登録する前に「登録中」と書くので、途中で止まっても、次の回に登録先を探してから続けられる（二度登録しない）。
 *
 * どこに登録するかは呼び出し側が関数で渡す（Notion でも、ほかの表でもよい）。
 * ロックは取らない。add と apply は、それぞれ WitGas.guard（WitGas.lock）の中で呼ぶこと。
 *
 * © 2026 wi-t.com Inc.
 */
var WitGas = WitGas || {};

WitGas.tray = (function () {
  'use strict';

  var DEFAULT_SHEET_NAME = '承認トレイ';
  var DEFAULT_ARCHIVE_NAME = '過去の案';
  var PROP_PREFIX = 'WitGas.tray:';
  var DEFAULT_BUDGET_MS = 270000;
  var DEFAULT_MAX_FAILURES = 3; // 続けて失敗したら止める数
  var DEFAULT_LOCK_WAIT_MS = 10000;
  var FIELD_TYPES = ['text', 'number', 'date'];
  var DATE_TIME_FORMAT = 'yyyy-mm-dd hh:mm';

  var STATE = { draft: '案', registering: '登録中', registered: '登録済み', rejected: '却下' };
  var DECISION = { approve: '承認', revise: '修正', reject: '却下' };

  var COL = {
    number: '番号', kind: '種類', title: '案の題名', detail: '詳細',
    quote: '元の文', source: '元の場所', parent: '親の番号', placedAt: '置いた日時', decision: '判断', state: '状態', problem: '直す所',
    url: '登録先', registeredAt: '登録した日時', id: '登録先の ID', first: '最初の案'
  };
  var HIDDEN = [COL.id, COL.first];
  var WIDTHS = {};
  WIDTHS[COL.number] = 90;
  WIDTHS[COL.title] = 260;
  WIDTHS[COL.detail] = 320;
  WIDTHS[COL.quote] = 260;
  WIDTHS[COL.problem] = 260;
  WIDTHS[COL.placedAt] = 130;
  WIDTHS[COL.registeredAt] = 130;

  /**
   * @param {Object} opts
   * @param {Object} [opts.spreadsheet] 置くスプレッドシート（省略時は開いているもの）
   * @param {string} [opts.sheetName='承認トレイ']
   * @param {string} [opts.archiveName='過去の案']
   * @param {string[]} opts.kinds 案の種類（例：['要望', 'タスク', '課題']）
   * @param {Array<{key: string, type?: string, choices?: string[], suggest?: string[]}>} [opts.fields]
   *     案ごとの欄。type は 'text'（既定）・'number'・'date'。choices は選べる値。suggest はプルダウンに出すだけの候補
   *     （ほかの値も書ける。後で候補が変わっても、置いた案は読めなくならない）
   * @param {Object} [opts.properties] 番号の控えを置く場所（省略時はスクリプトのプロパティ）
   */
  function open(opts) {
    var cfg = validate_(opts);

    // ---- シート ----

    /** シートを用意する。なければ作り、足りない列だけを右に足す。何度呼んでも同じ。 */
    function ensure() {
      return { added: ensureSheet_(cfg.sheetName).concat(ensureSheet_(cfg.archiveName)) };
    }

    function ensureSheet_(name) {
      var sheet = cfg.spreadsheet.getSheetByName(name) || cfg.spreadsheet.insertSheet(name);
      var fresh = sheet.getLastRow() === 0;
      var header = fresh ? [] : headerOf_(sheet);
      var missing = cfg.columns.filter(function (c) { return header.indexOf(c) < 0; });
      if (missing.length) {
        sheet.getRange(1, header.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
        sheet.setFrozenRows(1);
        missing.forEach(function (c, i) {
          var at = header.length + 1 + i;
          if (WIDTHS[c]) sheet.setColumnWidth(at, WIDTHS[c]);
          if (HIDDEN.indexOf(c) >= 0) sheet.hideColumns(at);
        });
      }
      return fresh ? [name] : missing.map(function (c) { return name + '：' + c; });
    }

    function headerOf_(sheet) {
      return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(function (v) { return String(v).trim(); });
    }

    /** シートと、列の名前 → 位置。人が列を並べ替えていても読める。 */
    function table_(name) {
      var sheet = cfg.spreadsheet.getSheetByName(name);
      if (!sheet) throw error_('TrayLayoutError', 'no sheet "' + name + '" (call ensure first)');
      var header = headerOf_(sheet);
      var at = {};
      cfg.columns.forEach(function (c) {
        var i = header.indexOf(c);
        if (i < 0) throw error_('TrayLayoutError', 'the sheet "' + name + '" has no column "' + c + '"');
        at[c] = i;
      });
      return { sheet: sheet, at: at, width: header.length };
    }

    function readAll_(t) {
      var last = t.sheet.getLastRow();
      if (last < 2) return [];
      return t.sheet.getRange(2, 1, last - 1, t.width).getValues()
        .map(function (v, i) { return toRow_(t, v, i + 2); })
        .filter(function (r) { return r.number !== ''; });
    }

    function toRow_(t, v, rowIndex) {
      function text(c) { return text_(v[t.at[c]]); }
      var row = {
        number: text(COL.number), kind: text(COL.kind), title: text(COL.title), detail: text(COL.detail),
        fields: {}, quote: text(COL.quote), source: text(COL.source), parent: text(COL.parent),
        decision: text(COL.decision), state: text(COL.state), problem: text(COL.problem), url: text(COL.url), id: text(COL.id),
        rowIndex: rowIndex, invalidField: null, first_: text(COL.first), values_: v, placedAt_: v[t.at[COL.placedAt]]
      };
      cfg.fields.forEach(function (f) {
        var r = readField_(v[t.at[f.key]], f, cfg.spreadsheet);
        if (!r.ok && row.invalidField === null) row.invalidField = f.key;
        row.fields[f.key] = r.ok ? r.value : null;
      });
      return row;
    }

    /** 番号の行を探して読み直す。人が並べ替えても、違う行に書かないため。 */
    function locate_(t, number, hint) {
      if (hint && hint <= t.sheet.getLastRow()) {
        var v = t.sheet.getRange(hint, 1, 1, t.width).getValues()[0];
        if (text_(v[t.at[COL.number]]) === number) return toRow_(t, v, hint);
      }
      var hits = readAll_(t).filter(function (r) { return r.number === number; });
      if (hits.length > 1) throw error_('TrayLayoutError', 'the number appears twice: ' + number);
      return hits.length ? hits[0] : null;
    }

    function write_(t, number, hint, values) {
      var row = locate_(t, number, hint);
      if (!row) throw error_('TrayRowMissingError', 'the row disappeared: ' + number);
      Object.keys(values).forEach(function (c) {
        var range = t.sheet.getRange(row.rowIndex, t.at[c] + 1);
        range.setValues([[values[c]]]);
        if (c === COL.registeredAt) range.setNumberFormat(DATE_TIME_FORMAT);
      });
      SpreadsheetApp.flush();
      return row.rowIndex;
    }

    /** トレイと過去の案を合わせたもの。移す途中で止まって両方にある行は、過去の案のほうを使う。 */
    function everything_() {
      var archived = readAll_(table_(cfg.archiveName));
      var seen = {};
      archived.forEach(function (r) { seen[r.number] = true; });
      return archived.concat(readAll_(table_(cfg.sheetName)).filter(function (r) { return !seen[r.number]; }));
    }

    // ---- 案を置く ----

    /**
     * 同じ元（議事録 1 件、投稿 1 件など）から作った案を、まとめて置く。
     * その元の案がもうあれば（過去の案も含む）、何も置かない。
     * @param {Object} a
     * @param {string} a.source 元の場所。ページの URL、投稿の番号など、元ごとに違う文字
     * @param {Object[]} a.drafts [{kind, title, detail?, fields?, quote?, parent?}]
     *     parent は、先に登録する案。この drafts の中の位置（数）か、もうある案の番号（文字）
     * @return {{numbers: string[], already: boolean}}
     */
    function add(a) {
      checkDrafts_(a);
      var known = everything_();
      if (known.some(function (r) { return r.source === a.source; })) return { numbers: [], already: true };
      if (a.drafts.length === 0) return { numbers: [], already: false };
      a.drafts.forEach(function (d) {
        if (typeof d.parent === 'string' && !known.some(function (r) { return r.number === d.parent; })) {
          throw new TypeError('WitGas.tray.add: no such parent: ' + d.parent);
        }
      });

      var t = table_(cfg.sheetName);
      var numbers = reserve_(known, a.drafts.length);
      var now = new Date();
      var rows = a.drafts.map(function (d, i) {
        var byName = {};
        byName[COL.number] = numbers[i];
        byName[COL.kind] = d.kind;
        byName[COL.title] = asText_(d.title);
        byName[COL.detail] = asText_(d.detail);
        byName[COL.quote] = asText_(d.quote);
        byName[COL.source] = asText_(a.source);
        byName[COL.parent] = typeof d.parent === 'number' ? numbers[d.parent] : (d.parent || '');
        byName[COL.placedAt] = now;
        byName[COL.state] = STATE.draft;
        byName[COL.first] = asText_(snapshot_(d.title, d.detail, normalFields_(d.fields)));
        cfg.fields.forEach(function (f) {
          var v = normalFields_(d.fields)[f.key];
          byName[f.key] = v === null ? '' : (f.type === 'text' ? asText_(v) : v);
        });
        return toValues_(t, byName);
      });
      var start = t.sheet.getLastRow() + 1;
      t.sheet.getRange(start, 1, rows.length, t.width).setValues(rows);
      t.sheet.getRange(start, t.at[COL.placedAt] + 1, rows.length, 1).setNumberFormat(DATE_TIME_FORMAT);
      choices_(t, start, rows.length, COL.decision, [DECISION.approve, DECISION.revise, DECISION.reject], false);
      cfg.fields.forEach(function (f) {
        if (f.choices || f.suggest) choices_(t, start, rows.length, f.key, f.choices || f.suggest, !f.choices);
        if (f.type === 'date') t.sheet.getRange(start, t.at[f.key] + 1, rows.length, 1).setNumberFormat('yyyy-mm-dd');
      });
      SpreadsheetApp.flush();
      return { numbers: numbers, already: false };
    }

    function choices_(t, start, count, column, list, allowOthers) {
      t.sheet.getRange(start, t.at[column] + 1, count, 1).setDataValidation(
        SpreadsheetApp.newDataValidation().requireValueInList(list, true).setAllowInvalid(allowOthers).build());
    }

    function toValues_(t, byName) {
      var out = [];
      for (var i = 0; i < t.width; i++) out.push('');
      Object.keys(byName).forEach(function (c) { out[t.at[c]] = byName[c]; });
      return out;
    }

    /** 番号を取る。行を書く前に控えを進めるので、途中で止まっても同じ番号を二度使わない（番号は飛ぶことがある）。 */
    function reserve_(known, count) {
      var key = PROP_PREFIX + cfg.sheetName;
      var max = Number(cfg.properties.getProperty(key)) || 0;
      known.forEach(function (r) {
        var m = /^T-(\d+)$/.exec(r.number);
        if (m) max = Math.max(max, Number(m[1]));
      });
      cfg.properties.setProperty(key, String(max + count));
      var out = [];
      for (var i = 1; i <= count; i++) out.push('T-' + ('000000' + (max + i)).slice(-Math.max(6, String(max + i).length)));
      return out;
    }

    function normalFields_(fields) {
      var out = {};
      cfg.fields.forEach(function (f) {
        var v = fields ? fields[f.key] : undefined;
        out[f.key] = readField_(v, f, cfg.spreadsheet).value; // checkDrafts_ で読めることを確かめてある
      });
      return out;
    }

    function checkDrafts_(a) {
      var where = 'WitGas.tray.add: ';
      if (!a || typeof a.source !== 'string' || a.source.trim() === '' || a.source !== a.source.trim()) {
        throw new TypeError(where + 'a.source must be a non-empty string without spaces around it');
      }
      if (!Array.isArray(a.drafts)) throw new TypeError(where + 'a.drafts must be an array');
      a.drafts.forEach(function (d, i) {
        var at = where + 'draft #' + (i + 1) + ' ';
        if (!d || cfg.kinds.indexOf(d.kind) < 0) throw new TypeError(at + 'has an unknown kind');
        if (typeof d.title !== 'string' || d.title.trim() === '') throw new TypeError(at + 'needs a title');
        if (typeof d.parent === 'number' && !(d.parent >= 0 && d.parent < i && Math.floor(d.parent) === d.parent)) {
          throw new RangeError(at + 'must come after its parent');
        }
        Object.keys(d.fields || {}).forEach(function (k) {
          var f = cfg.fields.filter(function (x) { return x.key === k; })[0];
          if (!f) throw new TypeError(at + 'has an unknown field "' + k + '"');
          if (!readField_(d.fields[k], f, cfg.spreadsheet).ok) throw new TypeError(at + 'has a bad value in "' + k + '"');
        });
      });
    }

    // ---- 判断を反映する ----

    /**
     * 「承認」の行を登録し、「却下」の行を閉じる。「修正」と空の行には触らない。
     * 親のある行は、親が登録済みになってから登録する。「登録中」で止まっていた行は、find で探してから続ける。
     *
     * 1 行の失敗では止めず、残りを進めてから、最後にエラーを投げる（e.trayResult に結果が入る）。
     * 失敗した行は「登録中」のまま残り、次の回にやり直す。やめるときは、人が判断を「修正」か「却下」に変える。
     * 人が直せば済む行（題名が空、欄の値が読めない、check が理由を返した）は失敗にせず、「案」のまま「直す所」に理由を書く。
     * 直されれば、次の回に登録する。
     *
     * @param {Object} a
     * @param {function(Object, ?Object): {url: string, id?: string}} a.register 1 行を登録する。
     *     引数は案 {number, kind, title, detail, fields, quote, source} と、親 {number, id, url}（なければ null）
     * @param {function(Object): ?{url: string, id?: string}} a.find 番号で登録先を探す。なければ null
     * @param {function(Object, ?Object): ?string} [a.check] 登録する前に確かめる。引数は register と同じ。
     *     登録できないなら、人に見せる理由の文を返す。よければ null
     * @param {number} [a.budgetMs=270000] 使う時間の上限。越える前に区切り、残りは次の回
     * @param {number} [a.maxFailures=3] 続けてこの数だけ失敗したら、残りは次の回にする（相手が止まっているとみなす。
     *     その行だけの失敗は数えない）
     * @return {{registered: number, rejected: number, waiting: number, blocked: number, stopped: boolean,
     *     failed: Array<{number: string, errorType: string}>, byKind: Object<string, number>,
     *     held: Array<{number: string, reason: string, isNew: boolean}>}}
     *     waiting は親の登録待ち、blocked は親が却下された（または見つからない）行。byKind は登録した数を種類ごとに。
     *     held は「直す所」のある行（isNew は、前の回と理由が違うもの）
     */
    function apply(a) {
      if (!a || typeof a.register !== 'function' || typeof a.find !== 'function') {
        throw new TypeError('WitGas.tray.apply: a.register and a.find must be functions');
      }
      if (a.check !== undefined && typeof a.check !== 'function') {
        throw new TypeError('WitGas.tray.apply: a.check must be a function');
      }
      var startedAt = Date.now();
      var budgetMs = a.budgetMs === undefined ? DEFAULT_BUDGET_MS : a.budgetMs;
      var maxFailures = a.maxFailures === undefined ? DEFAULT_MAX_FAILURES : a.maxFailures;
      var result = { registered: 0, rejected: 0, waiting: 0, blocked: 0, stopped: false, failed: [], byKind: {}, held: [] };
      var t = table_(cfg.sheetName);
      var firstError = null;
      var streak = 0;
      var longest = 0;

      var all = {};
      everything_().forEach(function (r) { all[r.number] = r; });
      var rows = readAll_(t);

      function parentOf(row) {
        if (row.parent === '') return { ready: true, info: null };
        var p = all[row.parent];
        if (!p || p.state === STATE.rejected) return { ready: false, blocked: true };
        if (p.state !== STATE.registered) return { ready: false, blocked: false };
        return { ready: true, info: { number: p.number, id: p.id, url: p.url } };
      }

      function finish(row, dest) {
        if (!dest || typeof dest.url !== 'string' || dest.url === '') {
          throw error_('TrayRegisterError', 'register and find must return {url}');
        }
        var values = {};
        values[COL.url] = asText_(dest.url);
        values[COL.id] = asText_(dest.id);
        values[COL.registeredAt] = new Date();
        values[COL.state] = STATE.registered; // 状態は最後に書く
        write_(t, row.number, row.rowIndex, values);
        all[row.number] = { number: row.number, state: STATE.registered, id: dest.id || '', url: dest.url, parent: row.parent };
        result.registered++;
        result.byKind[row.kind] = (result.byKind[row.kind] || 0) + 1;
      }

      function setState(row, state, problem) {
        var values = {};
        if (row.problem !== (problem || '')) values[COL.problem] = asText_(problem);
        if (row.state !== state) values[COL.state] = state;
        if (Object.keys(values).length === 0) return;
        row.rowIndex = write_(t, row.number, row.rowIndex, values);
        all[row.number].state = state;
      }

      /** 人が直せば済む所。なければ null */
      function problemOf(row, parent) {
        if (row.title === '') return '「' + COL.title + '」が空です。';
        if (row.invalidField) return '「' + row.invalidField + '」の値が読めません。';
        return (a.check && a.check(public_(row), parent)) || null;
      }

      /** 1 行を進める。読んでから人が変えたかもしれないので、書く前に読み直す。 */
      function step(listed, parent) {
        var row = locate_(t, listed.number, listed.rowIndex);
        if (!row) return;
        if (row.state === STATE.registering) {
          var found = a.find(public_(row));
          if (found) return finish(row, found);
          if (row.decision !== DECISION.approve) return setState(row, STATE.draft);
        } else if (row.state !== STATE.draft || row.decision !== DECISION.approve) {
          return;
        }
        var problem = problemOf(row, parent);
        if (problem !== null) {
          result.held.push({ number: row.number, reason: problem, isNew: row.problem !== text_(problem) });
          return setState(row, STATE.draft, problem);
        }
        setState(row, STATE.registering);
        finish(row, a.register(public_(row), parent));
      }

      rows.forEach(function (r) {
        if (r.state !== STATE.draft || r.decision !== DECISION.reject) return;
        var now = locate_(t, r.number, r.rowIndex);
        if (!now || now.state !== STATE.draft || now.decision !== DECISION.reject) return;
        setState(now, STATE.rejected);
        result.rejected++;
      });

      // 止まっていた行を先に。親が登録されると子が進めるので、進まなくなるまで回る
      var queue = rows.filter(function (r) { return r.state === STATE.registering; })
        .concat(rows.filter(function (r) { return r.state === STATE.draft && r.decision === DECISION.approve; }));
      var moved = true;
      while (moved && queue.length && !result.stopped) {
        moved = false;
        var rest = [];
        for (var i = 0; i < queue.length; i++) {
          var p = parentOf(queue[i]);
          if (!p.ready) { rest.push(queue[i]); continue; }
          var began = Date.now();
          if (began - startedAt + longest >= budgetMs || streak >= maxFailures) {
            result.stopped = true;
            break;
          }
          moved = true;
          try {
            step(queue[i], p.info);
            streak = 0;
          } catch (e) {
            if (!isRowError_(e)) streak++;
            firstError = firstError || e;
            result.failed.push({ number: queue[i].number, errorType: (e && e.name) || typeof e });
          }
          longest = Math.max(longest, Date.now() - began);
        }
        if (!result.stopped) queue = rest;
      }
      if (!result.stopped) {
        queue.forEach(function (r) { result[parentOf(r).blocked ? 'blocked' : 'waiting']++; });
      }

      if (firstError) {
        var e = new Error('WitGas.tray.apply: ' + result.failed.length + ' row(s) failed: ' +
          result.failed.slice(0, 10).map(function (f) { return f.number + ' ' + f.errorType; }).join(', '));
        e.name = (firstError && firstError.name) || 'Error';
        e.trayResult = result;
        e.cause = firstError;
        throw e;
      }
      return result;
    }

    // ---- 数える・片付ける ----

    /** トレイにある行の数を、状態ごとに返す（例：{案: 3, 登録中: 0, 登録済み: 12, 却下: 1}）。 */
    function counts() {
      var out = {};
      Object.keys(STATE).forEach(function (k) { out[STATE[k]] = 0; });
      readAll_(table_(cfg.sheetName)).forEach(function (r) {
        out[r.state] = (out[r.state] || 0) + 1;
      });
      return out;
    }

    /** まだ「案」のままの行のうち、一番古いものを置いた日時（Date）。案がなければ null。日時が空の行は数えない。 */
    function oldestDraftAt() {
      var t = table_(cfg.sheetName);
      return readAll_(t).reduce(function (oldest, r) {
        var at = r.values_[t.at[COL.placedAt]];
        if (r.state !== STATE.draft || !at || typeof at.getTime !== 'function') return oldest;
        return oldest === null || at.getTime() < oldest.getTime() ? at : oldest;
      }, null);
    }

    /** 元ごとの案の数と、終わった（登録済みか却下）数。過去の案も数える。 */
    function sources() {
      var out = {};
      everything_().forEach(function (r) {
        if (!has_(out, r.source)) out[r.source] = { total: 0, settled: 0 };
        out[r.source].total++;
        if (isSettled_(r)) out[r.source].settled++;
      });
      return out;
    }

    /** 登録した案のうち、人が書き直したものの数を、種類ごとに返す。過去の案も数える。 */
    function rewrites() {
      var out = {};
      everything_().forEach(function (r) {
        if (r.state !== STATE.registered) return;
        if (!has_(out, r.kind)) out[r.kind] = { registered: 0, rewritten: 0 };
        out[r.kind].registered++;
        if (isRewritten_(r)) out[r.kind].rewritten++;
      });
      return out;
    }

    /**
     * 置いた月と種類ごとに、登録した案と却下した案の数を返す。過去の案も数える。まだ「案」「登録中」の行は数えない。
     * 却下した日は記録していないので、月は「置いた日時」で分ける。日時が空か読めない行の月は ''。
     * @return {Object} {'2026-01': {タスク: {registered: 3, rejected: 1}}}
     */
    function monthly() {
      var out = {};
      everything_().forEach(function (r) {
        if (!isSettled_(r)) return;
        var at = r.placedAt_;
        var month = at && typeof at.getTime === 'function' && !isNaN(at.getTime())
          ? Utilities.formatDate(at, cfg.spreadsheet.getSpreadsheetTimeZone(), 'yyyy-MM-dd').slice(0, 7) : '';
        if (!has_(out, month)) out[month] = {};
        if (!has_(out[month], r.kind)) out[month][r.kind] = { registered: 0, rejected: 0 };
        out[month][r.kind][r.state === STATE.registered ? 'registered' : 'rejected']++;
      });
      return out;
    }

    /**
     * 登録済みと却下の行を「過去の案」へ移す。
     * 案を置く処理と登録する処理の両方が止まっている必要がある。
     * 片方のロック（スクリプトのロック）を取った WitGas.guard の中で呼ぶと、もう片方をここで取る。
     * @param {Object} [a]
     * @param {Object[]} [a.locks] ここで取るロック（省略時はスプレッドシートのロック）
     * @param {number} [a.waitMs=10000]
     * @return {{moved: number, locked: boolean}} ほかの処理が動いていて移せなかったら locked が true
     */
    function archive(a) {
      var locks = (a && a.locks) || [LockService.getDocumentLock()];
      var waitMs = a && a.waitMs !== undefined ? a.waitMs : DEFAULT_LOCK_WAIT_MS;
      var held = [];
      try {
        for (var i = 0; i < locks.length; i++) {
          if (!locks[i]) throw new Error('WitGas.tray.archive: no document lock here (pass a.locks)');
          if (!locks[i].tryLock(waitMs)) return { moved: 0, locked: true };
          held.push(locks[i]);
        }
        return { moved: move_(), locked: false };
      } finally {
        held.reverse().forEach(function (l) { l.releaseLock(); });
      }
    }

    function move_() {
      var from = table_(cfg.sheetName);
      var to = table_(cfg.archiveName);
      var done = {};
      readAll_(to).forEach(function (r) { done[r.number] = true; });
      var settled = readAll_(from).filter(isSettled_);
      // 先に写してから消す。間で止まっても、次の回は消すところから続く
      var copy = settled.filter(function (r) { return !done[r.number]; });
      if (copy.length) {
        var values = copy.map(function (r) {
          var byName = {};
          cfg.columns.forEach(function (c) {
            var v = r.values_[from.at[c]];
            byName[c] = typeof v === 'string' ? asText_(text_(v)) : v;
          });
          return toValues_(to, byName);
        });
        var start = to.sheet.getLastRow() + 1;
        to.sheet.getRange(start, 1, values.length, to.width).setValues(values);
        [COL.placedAt, COL.registeredAt].forEach(function (c) {
          to.sheet.getRange(start, to.at[c] + 1, values.length, 1).setNumberFormat(DATE_TIME_FORMAT);
        });
        SpreadsheetApp.flush();
      }
      settled.reverse().forEach(function (r) {
        var now = locate_(from, r.number, r.rowIndex);
        if (now) from.sheet.deleteRows(now.rowIndex, 1);
      });
      SpreadsheetApp.flush();
      return settled.length;
    }

    return {
      ensure: ensure,
      add: add,
      apply: apply,
      counts: counts,
      oldestDraftAt: oldestDraftAt,
      sources: sources,
      rewrites: rewrites, monthly: monthly,
      archive: archive
    };
  }

  // ---- 内部 ----

  function public_(row) {
    return {
      number: row.number, kind: row.kind, title: row.title, detail: row.detail,
      fields: row.fields, quote: row.quote, source: row.source
    };
  }

  /** その行の中身のせいの失敗か。ほかの行は進められるので、止める数に入れない。 */
  function isRowError_(e) {
    return !!e && [400, 404, 409, 413, 422].indexOf(e.status) >= 0;
  }

  function isSettled_(r) {
    return r.state === STATE.registered || r.state === STATE.rejected;
  }

  function snapshot_(title, detail, fields) {
    return JSON.stringify([text_(title), text_(detail), fields]);
  }

  /** 最初の案と違うか。案を置いた後に足した欄は、最初は空だったとみなす。 */
  function isRewritten_(r) {
    var first;
    try {
      first = JSON.parse(r.first_);
    } catch (e) {
      return true; // 控えが読めない
    }
    return first[0] !== r.title || first[1] !== r.detail || Object.keys(r.fields).some(function (k) {
      return (has_(first[2], k) ? first[2][k] : null) !== r.fields[k];
    });
  }

  /** 欄の値を読む。日付は 'yyyy-MM-dd' の文字、数は数、空は null にそろえる。 */
  function readField_(raw, f, ss) {
    if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
    var value;
    if (f.type === 'number') {
      value = typeof raw === 'number' ? raw : Number(text_(raw).replace(/[,，\s]/g, '') || NaN);
      if (!isFinite(value)) return { ok: false };
    } else if (f.type === 'date') {
      if (typeof raw.getTime === 'function') {
        value = Utilities.formatDate(raw, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
      } else {
        var m = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/.exec(text_(raw));
        if (!m) return { ok: false };
        value = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
        var d = new Date(value + 'T00:00:00Z');
        if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return { ok: false };
      }
    } else {
      value = text_(raw);
      if (value === '') return { ok: true, value: null };
    }
    if (f.choices && f.choices.indexOf(value) < 0) return { ok: false };
    return { ok: true, value: value };
  }

  /** 文字として書く。式・数・日付に読み替えられない（投稿の番号の下の桁が丸まる、など）よう、いつも ' を付ける。 */
  function asText_(v) {
    var s = v === undefined || v === null ? '' : String(v);
    return s === '' ? '' : "'" + s;
  }

  /** 改行は LF にそろえる（Windows で写した文は CR＋LF になる）。そろえないと、登録先に CR が残る。 */
  function text_(v) {
    return v === undefined || v === null ? '' : String(v).replace(/^'/, '').replace(/\r\n?/g, '\n').trim();
  }

  function validate_(opts) {
    var where = 'WitGas.tray.open: ';
    if (!opts || typeof opts !== 'object') throw new TypeError(where + 'opts is required');
    if (!Array.isArray(opts.kinds) || opts.kinds.length === 0 ||
        opts.kinds.some(function (k) { return typeof k !== 'string' || k.trim() === ''; })) {
      throw new TypeError(where + 'opts.kinds must be a non-empty array of strings');
    }
    var reserved = Object.keys(COL).map(function (k) { return COL[k]; });
    var seen = {};
    var fields = (opts.fields || []).map(function (f) {
      if (!f || typeof f.key !== 'string' || f.key.trim() === '') throw new TypeError(where + 'each field needs a key');
      if (reserved.indexOf(f.key) >= 0 || has_(seen, f.key)) throw new TypeError(where + 'the field "' + f.key + '" is already used');
      seen[f.key] = true;
      var type = f.type || 'text';
      if (FIELD_TYPES.indexOf(type) < 0) throw new TypeError(where + 'the field "' + f.key + '" has an unknown type');
      return { key: f.key, type: type, choices: f.choices || null, suggest: f.suggest && f.suggest.length ? f.suggest : null };
    });
    var sheetName = opts.sheetName || DEFAULT_SHEET_NAME;
    var archiveName = opts.archiveName || DEFAULT_ARCHIVE_NAME;
    if (sheetName === archiveName) throw new TypeError(where + 'the tray and the archive need different sheets');
    var ss = opts.spreadsheet || SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) throw new Error(where + 'no spreadsheet (pass opts.spreadsheet)');
    return {
      spreadsheet: ss,
      sheetName: sheetName,
      archiveName: archiveName,
      kinds: opts.kinds,
      fields: fields,
      columns: [COL.number, COL.kind, COL.title, COL.detail]
        .concat(fields.map(function (f) { return f.key; }))
        .concat([COL.quote, COL.source, COL.parent, COL.placedAt, COL.decision, COL.state, COL.problem, COL.url, COL.registeredAt, COL.id, COL.first]),
      properties: opts.properties || PropertiesService.getScriptProperties()
    };
  }

  function has_(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }

  function error_(name, message) {
    var e = new Error('WitGas.tray: ' + message);
    e.name = name;
    return e;
  }

  return {
    open: open,
    STATE: Object.freeze(STATE),
    DECISION: Object.freeze(DECISION),
    VERSION: '0.6.0',
    DEFAULT_SHEET_NAME: DEFAULT_SHEET_NAME,
    DEFAULT_ARCHIVE_NAME: DEFAULT_ARCHIVE_NAME
  };
})();
