/**
 * WitGas.http — 外の API の呼び出し
 *
 * UrlFetchApp で呼び、「待って」と言われたら（429・529）待ってからやり直す。
 * それ以外の失敗（500・502・503・504、通信の失敗）は、やり直しても困らない呼び出し（safeToRetry）だけやり直す。
 * WitGas.notion・WitGas.chatwork・WitGas.ai が中で使う。
 *
 * エラーのメッセージに書くのは、API の名前・メソッド・道筋・状態番号・エラーの符号まで。
 * 相手が返した文（業務データが混じることがある）は apiMessage に分け、ログにもメッセージにも書かない。
 *
 * © 2026 wi-t.com Inc.
 */
var WitGas = WitGas || {};

WitGas.http = (function () {
  'use strict';

  var DEFAULT_MAX_ATTEMPTS = 4;
  var DEFAULT_MAX_WAIT_MS = 90 * 1000; // 1 回の呼び出しで待つ合計の上限
  var MAX_BACKOFF_MS = 30 * 1000;
  var LOG_PREFIX = '[WitGas.http] ';

  /**
   * @param {Object} req
   * @param {string} req.api API の名前（'Notion' など。エラーの種別に使う）
   * @param {string} req.url https の URL
   * @param {string} [req.label] ログとエラーに出す道筋（省略時は URL の ? より前）。秘密や業務データを入れないこと
   * @param {string} [req.method='get']
   * @param {Object} [req.headers]
   * @param {Object} [req.json] JSON で送る中身
   * @param {Object} [req.form] フォームの形で送る中身（json とどちらか一方）
   * @param {boolean} [req.safeToRetry] 二度届いても困らない呼び出しか（省略時は get だけ true）
   * @param {number} [req.maxAttempts=4] 呼ぶ回数の上限
   * @param {number} [req.maxWaitMs=90000] 待つ合計の上限。越えるなら待たずにエラーにする
   * @param {function(Object): (number|null)} [req.retryAfterMs] 応答から待つミリ秒を読む（省略時は Retry-After）
   * @param {function(Object): (string|null)} [req.errorCode] 失敗の応答からエラーの符号を読む
   * @param {function(Object): boolean} [req.giveUp] 待っても直らない失敗か（true ならやり直さない）
   * @return {{status: number, headers: Object, text: string, json: *}} headers の名前は小文字
   * @throws {Error} name は '<api>Error:<状態番号>' か '<api>Error:network'。status・code・apiMessage・response を持つ
   */
  function request(req) {
    var cfg = validate_(req);
    var waited = 0;
    for (var attempt = 1; ; attempt++) {
      var res = null;
      var networkError = null;
      try {
        res = send_(cfg);
      } catch (e) {
        networkError = e;
      }
      if (res && res.status >= 200 && res.status < 300) return res;

      var busy = res !== null && (res.status === 429 || res.status === 529);
      var unsure = res === null || res.status >= 500;
      var error = res === null ? networkError_(cfg, networkError) : apiError_(cfg, res);
      if (!(busy || (unsure && cfg.safeToRetry)) || attempt >= cfg.maxAttempts) throw error;
      if (res !== null && cfg.giveUp && cfg.giveUp(res)) throw error;

      var wait = waitMs_(cfg, res, attempt);
      if (waited + wait > cfg.maxWaitMs) {
        error.retryAfterMs = wait;
        throw error;
      }
      console.log(LOG_PREFIX + 'retry in ' + wait + 'ms: ' + error.name + ' (' + cfg.method + ' ' + cfg.label + ')');
      Utilities.sleep(wait);
      waited += wait;
    }
  }

  // ---- 内部 ----

  function send_(cfg) {
    var params = {
      method: cfg.method,
      headers: cfg.headers,
      muteHttpExceptions: true,
      followRedirects: false // 鍵の入ったヘッダーを、よその URL に送らない
    };
    if (cfg.json !== undefined) {
      params.contentType = 'application/json';
      params.payload = JSON.stringify(cfg.json);
    } else if (cfg.form !== undefined) {
      params.payload = cfg.form;
    }
    var r = UrlFetchApp.fetch(cfg.url, params);
    var text = r.getContentText();
    return {
      status: r.getResponseCode(),
      headers: lowerKeys_(r.getAllHeaders()),
      text: text,
      json: parse_(text)
    };
  }

  function waitMs_(cfg, res, attempt) {
    var ms = res === null ? null : cfg.retryAfterMs(res);
    if (ms !== null && isFinite(ms) && ms >= 0) return Math.ceil(ms) + jitter_();
    return Math.min(1000 * Math.pow(2, attempt - 1), MAX_BACKOFF_MS) + jitter_();
  }

  function jitter_() {
    return Math.floor(Math.random() * 250);
  }

  function retryAfter_(res) {
    var v = res.headers['retry-after'];
    if (v === undefined || v === null || !/^\d+$/.test(String(v).trim())) return null;
    return Number(v) * 1000;
  }

  function apiError_(cfg, res) {
    var code = cfg.errorCode ? cfg.errorCode(res) : null;
    var e = new Error(cfg.api + ' API returned ' + res.status + (code ? ' ' + code : '') +
      ' (' + cfg.method + ' ' + cfg.label + ')');
    e.name = cfg.api + 'Error:' + res.status;
    e.status = res.status;
    e.code = code || null;
    e.apiMessage = res.text;
    e.response = res;
    return e;
  }

  function networkError_(cfg, cause) {
    var e = new Error(cfg.api + ' API could not be reached (' + cfg.method + ' ' + cfg.label + ')');
    e.name = cfg.api + 'Error:network';
    e.status = null;
    e.code = 'network';
    e.apiMessage = cause && cause.message ? String(cause.message) : '';
    e.response = null;
    return e;
  }

  function lowerKeys_(headers) {
    var out = {};
    Object.keys(headers || {}).forEach(function (k) { out[k.toLowerCase()] = headers[k]; });
    return out;
  }

  function parse_(text) {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (e) {
      return null;
    }
  }

  function validate_(req) {
    var where = 'WitGas.http.request: ';
    if (!req || typeof req !== 'object') throw new TypeError(where + 'req is required');
    if (typeof req.api !== 'string' || !/^[A-Za-z]+$/.test(req.api)) throw new TypeError(where + 'req.api must be letters');
    if (typeof req.url !== 'string' || !/^https:\/\//.test(req.url)) throw new TypeError(where + 'req.url must be an https URL');
    if (req.json !== undefined && req.form !== undefined) throw new TypeError(where + 'pass either req.json or req.form');
    var method = String(req.method || 'get').toLowerCase();
    var maxAttempts = req.maxAttempts === undefined ? DEFAULT_MAX_ATTEMPTS : req.maxAttempts;
    if (!isNonNegInt_(maxAttempts) || maxAttempts < 1) throw new RangeError(where + 'req.maxAttempts must be an integer >= 1');
    var maxWaitMs = req.maxWaitMs === undefined ? DEFAULT_MAX_WAIT_MS : req.maxWaitMs;
    if (!isNonNegInt_(maxWaitMs)) throw new RangeError(where + 'req.maxWaitMs must be an integer >= 0');
    return {
      api: req.api,
      url: req.url,
      label: req.label || req.url.split('?')[0],
      method: method,
      headers: req.headers || {},
      json: req.json,
      form: req.form,
      safeToRetry: req.safeToRetry === undefined ? method === 'get' : req.safeToRetry === true,
      maxAttempts: maxAttempts,
      maxWaitMs: maxWaitMs,
      retryAfterMs: req.retryAfterMs || retryAfter_,
      errorCode: req.errorCode || null,
      giveUp: req.giveUp || null
    };
  }

  function isNonNegInt_(n) {
    return typeof n === 'number' && isFinite(n) && n >= 0 && Math.floor(n) === n;
  }

  return {
    request: request,
    VERSION: '0.6.0',
    DEFAULT_MAX_ATTEMPTS: DEFAULT_MAX_ATTEMPTS,
    DEFAULT_MAX_WAIT_MS: DEFAULT_MAX_WAIT_MS
  };
})();
