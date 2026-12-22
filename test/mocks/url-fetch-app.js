'use strict';

/**
 * UrlFetchApp の偽物。respond(fn) で返すものを決める。
 *   fn({url, method, headers, payload, json, form}) → { status, body（オブジェクトか文字）, headers } 。投げれば通信の失敗になる
 * 呼び出しは calls に残る。muteHttpExceptions がなければ、GAS と同じく 4xx・5xx で投げる。
 */
function createUrlFetchApp() {
  const calls = [];
  let handler = () => { throw new Error('UrlFetchApp mock: no response set'); };
  return {
    fetch(url, params) {
      const p = params || {};
      const call = {
        url,
        method: String(p.method || 'get').toLowerCase(),
        headers: { ...(p.headers || {}) },
        contentType: p.contentType || null,
        payload: p.payload,
        json: typeof p.payload === 'string' ? JSON.parse(p.payload) : null,
        form: p.payload && typeof p.payload === 'object' ? { ...p.payload } : null
      };
      calls.push(call);
      const r = handler(call, calls.length) || {};
      const status = r.status || 200;
      if (status >= 400 && !p.muteHttpExceptions) {
        throw new Error('Request failed for ' + url + ' returned code ' + status);
      }
      const text = r.body === undefined || r.body === null ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      return {
        getResponseCode: () => status,
        getContentText: () => text,
        getAllHeaders: () => ({ ...(r.headers || {}) })
      };
    },
    // --- テスト用 ---
    respond(fn) { handler = fn; },
    calls
  };
}

module.exports = { createUrlFetchApp };
