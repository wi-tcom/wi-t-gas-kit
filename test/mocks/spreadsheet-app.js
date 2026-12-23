'use strict';

/**
 * SpreadsheetApp の偽物（実行記録に使う分だけ）。
 * シートの中身は 2 次元配列で持つ。値は書いたものをそのまま持つ（式の評価はしない）。
 *
 * 列は本物と同じく初めは 26 列で、越えて触ると失敗する（insertColumnsAfter で増やす）。
 * 行は getRange では止めない（getMaxRows と insertRowsAfter だけを本物に合わせる）。
 *
 * テスト用の操作：
 *   addSpreadsheet(id, {active})  スプレッドシートを作る
 *   failNextAppend(err)           次の appendRow を失敗させる
 */
function createSheet(name) {
  const rows = [];
  const meta = { frozenRows: 0, frozenColumns: 0, maxColumns: 26, maxRows: 1000, formats: [], fontWeights: [], deleteCalls: [], backgrounds: [], protections: [] };

  const sheet = {
    _rows: rows,
    _meta: meta,
    _appendError: null,
    getName: () => name,
    getLastRow() {
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].some((v) => v !== '' && v !== null && v !== undefined)) return i + 1;
      }
      return 0;
    },
    getMaxRows: () => Math.max(meta.maxRows, rows.length),
    getMaxColumns: () => meta.maxColumns,
    insertRowsAfter(after, howMany) {
      if (after !== sheet.getMaxRows()) throw new Error('fake: insertRowsAfter is supported only at the end');
      meta.maxRows = after + howMany;
      return sheet;
    },
    insertColumnsAfter(after, howMany) {
      if (after !== meta.maxColumns) throw new Error('fake: insertColumnsAfter is supported only at the end');
      meta.maxColumns += howMany;
      return sheet;
    },
    getLastColumn() {
      let n = 0;
      for (const r of rows) {
        for (let c = r.length - 1; c >= 0; c--) {
          if (r[c] !== '' && r[c] !== null && r[c] !== undefined) { n = Math.max(n, c + 1); break; }
        }
      }
      return n;
    },
    getDataRange() {
      return sheet.getRange(1, 1, Math.max(1, sheet.getLastRow()), Math.max(1, sheet.getLastColumn()));
    },
    appendRow(values) {
      if (sheet._appendError) {
        const err = sheet._appendError;
        sheet._appendError = null;
        throw err;
      }
      const at = sheet.getLastRow();
      rows.length = at;
      rows.push(values.slice());
      return sheet;
    },
    getRange(row, col, numRows, numCols) {
      if (!(row >= 1 && col >= 1)) throw new Error('Range out of bounds');
      numRows = numRows || 1;
      numCols = numCols || 1;
      if (col + numCols - 1 > meta.maxColumns) throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
      function eachCell(grid, put) {
        if (grid.length !== numRows || grid.some((r) => r.length !== numCols)) {
          throw new Error('The number of rows or columns in the data does not match the range');
        }
        grid.forEach((line, r) => line.forEach((v, c) => put(row + r, col + c, v)));
        return range;
      }
      const range = {
        getSheet: () => sheet,
        getRow: () => row,
        getColumn: () => col,
        getLastRow: () => row + numRows - 1,
        getLastColumn: () => col + numCols - 1,
        getValue: () => range.getValues()[0][0],
        setValue: (v) => range.setValues([[v]]),
        setBackgrounds: (grid) => eachCell(grid, (r, c, v) => {
          (meta.backgrounds[r - 1] = meta.backgrounds[r - 1] || [])[c - 1] = v;
        }),
        setNumberFormats(grid) {
          meta.formats = meta.formats.filter((f) => !(f.row >= row && f.col >= col &&
            f.row + f.numRows <= row + numRows && f.col + f.numCols <= col + numCols)); // 覆う前の書式は残さない
          return eachCell(grid, (r, c, fmt) => meta.formats.push({ row: r, col: c, numRows: 1, numCols: 1, fmt }));
        },
        setHorizontalAlignment: () => range,
        setVerticalAlignment: () => range,
        setWrap(on) {
          (meta.wraps = meta.wraps || []).push({ row, col, numRows, numCols, on });
          return range;
        },
        setNote(note) {
          (meta.notes = meta.notes || []).push({ row, col, note });
          return range;
        },
        setValues(values) {
          if (values.length !== numRows || values.some((r) => r.length !== numCols)) {
            throw new Error('The number of rows or columns in the data does not match the range');
          }
          for (let r = 0; r < numRows; r++) {
            while (rows.length < row + r) rows.push([]);
            const target = rows[row - 1 + r];
            for (let c = 0; c < numCols; c++) target[col - 1 + c] = values[r][c];
          }
          return range;
        },
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const src = rows[row - 1 + r] || [];
            const line = [];
            for (let c = 0; c < numCols; c++) {
              const v = src[col - 1 + c];
              line.push(v === undefined ? '' : v);
            }
            out.push(line);
          }
          return out;
        },
        setNumberFormat(fmt) {
          meta.formats.push({ row, col, numRows, numCols, fmt });
          return range;
        },
        setFontWeight(w) {
          meta.fontWeights.push({ row, col, numRows, numCols, w });
          return range;
        },
        clearFormat() {
          meta.formats = meta.formats.filter((f) =>
            f.row + f.numRows - 1 < row || f.row > row + numRows - 1 || f.col + f.numCols - 1 < col || f.col > col + numCols - 1);
          meta.clearFormatCalls = (meta.clearFormatCalls || 0) + 1;
          return range;
        },
        setDataValidation(rule) {
          meta.validations = meta.validations || [];
          meta.validations.push({ row, col, numRows, numCols, rule });
          return range;
        }
      };
      return range;
    },
    clearContents() {
      meta.clearCalls = (meta.clearCalls || 0) + 1;
      rows.length = 0;
      return sheet;
    },
    deleteRows(start, howMany) {
      meta.deleteCalls.push([start, howMany]);
      rows.splice(start - 1, howMany);
    },
    setFrozenRows(n) {
      meta.frozenRows = n;
    },
    setColumnWidth(column, width) {
      meta.columnWidths = meta.columnWidths || {};
      meta.columnWidths[column] = width;
      return sheet;
    },
    setColumnWidths(start, howMany, width) {
      for (let c = start; c < start + howMany; c++) sheet.setColumnWidth(c, width);
      return sheet;
    },
    setFrozenColumns(n) { meta.frozenColumns = n; },
    protect() {
      const p = { warningOnly: false, description: '', unprotected: [] };
      p.setWarningOnly = (v) => { p.warningOnly = v; return p; };
      p.setDescription = (v) => { p.description = v; return p; };
      p.setUnprotectedRanges = (list) => { p.unprotected = list.slice(); return p; };
      meta.protections.push(p);
      return p;
    },
    hideColumns(column) {
      meta.hiddenColumns = (meta.hiddenColumns || []).concat(column);
    },
    getFrozenRows: () => meta.frozenRows,
    // --- テスト用 ---
    /** そのセルに今ついている表示形式（なければ null） */
    formatAt(r, c) {
      const hit = meta.formats.filter((f) => r >= f.row && r < f.row + f.numRows && c >= f.col && c < f.col + f.numCols);
      return hit.length ? hit[hit.length - 1].fmt : null;
    },
    /** そのセルに今ついている背景の色（なければ null） */
    backgroundAt(r, c) {
      return (meta.backgrounds[r - 1] || [])[c - 1] || null;
    },
    values() {
      return rows.map((r) => r.slice());
    }
  };
  return sheet;
}

function createSpreadsheet(id, timeZone, name) {
  const sheets = new Map();
  const toasts = [];
  let tz = timeZone || 'Asia/Tokyo';
  const ss = {
    getId: () => id,
    getName: () => name || id,
    getSpreadsheetTimeZone: () => tz,
    setSpreadsheetTimeZone(z) { tz = z; },
    getUrl: () => 'https://docs.google.com/spreadsheets/d/' + id + '/edit',
    getSheetByName: (name) => sheets.get(name) || null,
    insertSheet(name) {
      if (sheets.has(name)) throw new Error('A sheet with the name "' + name + '" already exists.');
      const s = createSheet(name);
      sheets.set(name, s);
      return s;
    },
    getSheets: () => Array.from(sheets.values()),
    toast(message, title, timeoutSeconds) {
      toasts.push({ message, title, timeoutSeconds });
    },
    // --- テスト用 ---
    toasts
  };
  return ss;
}

/**
 * getUi() の偽物。メニューとアラートを記録する。
 * withoutUi() にすると、エディタやトリガーから動かしたときと同じく getUi() が失敗する。
 */
function createUi(state) {
  return {
    createMenu(title) {
      const menu = { title, items: [] };
      const builder = {
        addItem(caption, functionName) { menu.items.push({ caption, functionName }); return builder; },
        addSeparator() { menu.items.push({ separator: true }); return builder; },
        addToUi() { state.menus.push(menu); }
      };
      return builder;
    },
    alert(message) {
      state.alerts.push(message);
      return 'OK';
    }
  };
}

function createSpreadsheetApp() {
  const books = new Map();
  let active = null;
  const calls = [];
  const uiState = { menus: [], alerts: [], available: true };
  return {
    getUi() {
      if (!uiState.available) throw new Error('Cannot call SpreadsheetApp.getUi() from this context.');
      return createUi(uiState);
    },
    getActive() {
      calls.push({ method: 'getActive' });
      return active;
    },
    openById(id) {
      calls.push({ method: 'openById', id });
      const ss = books.get(id);
      if (!ss) throw new Error('Unexpected error while getting the method or property openById on object SpreadsheetApp.');
      return ss;
    },
    getActiveSpreadsheet() {
      calls.push({ method: 'getActiveSpreadsheet' });
      return active;
    },
    flush() {
      calls.push({ method: 'flush' });
    },
    newDataValidation() {
      const rule = { list: null, allowInvalid: true };
      const b = {
        requireValueInList(list, showDropdown) { rule.list = list.slice(); rule.dropdown = showDropdown !== false; return b; },
        setAllowInvalid(v) { rule.allowInvalid = v; return b; },
        build() { return rule; }
      };
      return b;
    },
    // --- テスト用 ---
    addSpreadsheet(id, options) {
      const ss = createSpreadsheet(id, options && options.timeZone, options && options.name);
      books.set(id, ss);
      if (options && options.active) active = ss;
      return ss;
    },
    get calls() {
      return calls;
    },
    ui: uiState,
    withoutUi() {
      uiState.available = false;
    }
  };
}

module.exports = { createSpreadsheetApp };
