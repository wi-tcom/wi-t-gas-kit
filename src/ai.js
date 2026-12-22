/**
 * WitGas.ai — AI に下書きを頼む（Claude・ChatGPT）
 *
 * 決めた形（JSON スキーマ）で返させ、GAS の側でも形を確かめてから返す。
 * 形が合わないときは 1 回だけ頼み直す。それでも合わない・断られた・途中で切れたときは、中身を返さずエラーにする。
 * ChatGPT（OpenAI）には、応答を保存しない指定（store: false）を必ず付ける。
 * 送った文と返った文は、ログにもエラーのメッセージにも書かない。
 * WitGas.http を使う。
 *
 * © 2026 wi-t.com Inc.
 */
var WitGas = WitGas || {};

WitGas.ai = (function () {
  'use strict';

  var CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
  var CLAUDE_VERSION = '2026-10-21';
  var OPENAI_URL = 'https://api.openai.com/v1/responses';
  var DEFAULT_MAX_TOKENS = 16000; // 考える分も含む
  var DEFAULT_MAX_ATTEMPTS = 2;
  var DEFAULT_FORMAT_RETRIES = 1;

  /**
   * @param {Object} q
   * @param {string} q.provider 'claude' か 'openai'
   * @param {string} q.apiKey 鍵（スクリプトのプロパティから読んで渡す）
   * @param {string} q.model モデルの ID（「設定」シートに置くと、コードを直さずに変えられる）
   * @param {string} q.instructions 頼むこと。議事録などの中身は混ぜず、input に入れる
   * @param {string} q.input 読ませる文
   * @param {Object} q.schema 返させる形（JSON スキーマ）。object には additionalProperties: false と、
   *     すべての項目を並べた required が要る。ないことがある項目は type を ['string', 'null'] のようにする
   * @param {string} [q.schemaName='result'] 形の名前（英数字と _ -）
   * @param {number} [q.maxTokens=16000] 返す長さの上限（考える分も含む）
   * @param {string} [q.effort] 考える深さ（'low'・'medium'・'high' など。モデルが受けるもの）
   * @param {number} [q.formatRetries=1] 形が合わないときに頼み直す回数
   * @param {number} [q.maxAttempts=2] API の失敗（混雑・通信）で、1 回の頼みにつき呼ぶ回数の上限
   * @param {number} [q.maxWaitMs] 「待って」と言われたときに待つ合計の上限（WitGas.http）
   * @return {{data: *, model: string, usage: {input: number, output: number}, asks: number}}
   *     usage は頼み直した分も足した量（トークン）、asks は頼んだ回数。エラーのときも e.usage に入る
   * @throws {Error} name は AiRefusalError（断られた）・AiTruncatedError（途中で切れた）・
   *     AiFormatError（形が合わない）・ClaudeError:… / OpenAIError:…（API の失敗）
   */
  function ask(q) {
    var cfg = validate_(q);
    var usage = { input: 0, output: 0 };
    for (var asks = 1; ; asks++) {
      try {
        var res = cfg.provider === 'claude' ? askClaude_(cfg, usage) : askOpenAi_(cfg, usage);
        return { data: read_(res.text, cfg.schema), model: res.model, usage: usage, asks: asks };
      } catch (e) {
        if (e.name !== 'AiFormatError' || asks > cfg.formatRetries) {
          e.usage = usage;
          throw e;
        }
        console.log('[WitGas.ai] ask again: ' + e.message);
      }
    }
  }

  // ---- 内部 ----

  function read_(text, schema) {
    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw error_('AiFormatError', 'the reply is not JSON'); // e.message には返った文の一部が入るので使わない
    }
    var bad = mismatch_(data, schema, '$');
    if (bad) throw error_('AiFormatError', 'the reply does not match the schema at ' + bad);
    return data;
  }

  function askClaude_(cfg, usage) {
    var output = { format: { type: 'json_schema', schema: cfg.schema } };
    if (cfg.effort) output.effort = cfg.effort;
    var json = post_(cfg, 'Claude', CLAUDE_URL, { 'x-api-key': cfg.apiKey, 'anthropic-version': CLAUDE_VERSION }, {
      model: cfg.model,
      max_tokens: cfg.maxTokens,
      system: cfg.instructions,
      messages: [{ role: 'user', content: cfg.input }],
      output_config: output
    });
    count_(usage, json.usage);
    switch (json.stop_reason) {
      case 'end_turn': break;
      case 'refusal': throw error_('AiRefusalError', 'the model declined the request');
      case 'max_tokens':
      case 'model_context_window_exceeded': throw error_('AiTruncatedError', 'the reply was cut off (' + json.stop_reason + ')');
      default: throw error_('AiFormatError', 'unexpected stop_reason: ' + json.stop_reason);
    }
    var texts = (json.content || []).filter(function (b) { return b.type === 'text'; });
    return {
      text: texts.length ? texts[texts.length - 1].text : '',
      model: json.model || cfg.model
    };
  }

  function askOpenAi_(cfg, usage) {
    var body = {
      model: cfg.model,
      instructions: cfg.instructions,
      input: cfg.input,
      max_output_tokens: cfg.maxTokens,
      store: false,
      text: { format: { type: 'json_schema', name: cfg.schemaName, schema: cfg.schema, strict: true } }
    };
    if (cfg.effort) body.reasoning = { effort: cfg.effort };
    var json = post_(cfg, 'OpenAI', OPENAI_URL, { Authorization: 'Bearer ' + cfg.apiKey }, body);
    count_(usage, json.usage);
    if (json.status === 'incomplete') {
      var reason = (json.incomplete_details && json.incomplete_details.reason) || 'unknown';
      if (reason === 'content_filter') throw error_('AiRefusalError', 'the reply was stopped by the content filter');
      throw error_('AiTruncatedError', 'the reply was cut off (' + reason + ')');
    }
    if (json.status !== 'completed') throw error_('AiFormatError', 'unexpected status: ' + json.status);
    var parts = [];
    (json.output || []).forEach(function (item) {
      if (item.type === 'message') parts = parts.concat(item.content || []);
    });
    if (parts.some(function (p) { return p.type === 'refusal'; })) {
      throw error_('AiRefusalError', 'the model declined the request');
    }
    return {
      text: parts.filter(function (p) { return p.type === 'output_text'; }).map(function (p) { return p.text; }).join(''),
      model: json.model || cfg.model
    };
  }

  function post_(cfg, api, url, headers, body) {
    var json = WitGas.http.request({
      api: api,
      url: url,
      method: 'post',
      headers: headers,
      json: body,
      safeToRetry: true, // 二度届いても、費用がかかるだけで何も書き換わらない
      maxAttempts: cfg.maxAttempts,
      maxWaitMs: cfg.maxWaitMs,
      errorCode: function (res) {
        var e = res.json && res.json.error;
        return e ? String(e.code || e.type || '') || null : null;
      },
      giveUp: function (res) { // 残高や枠を使い切った。待っても直らない
        return !!(res.json && res.json.error && res.json.error.code === 'insufficient_quota');
      }
    }).json;
    if (!json || typeof json !== 'object') throw error_('AiFormatError', 'the API returned an unexpected shape');
    return json;
  }

  function count_(total, u) {
    total.input += (u && u.input_tokens) || 0;
    total.output += (u && u.output_tokens) || 0;
  }

  /** 値が形に合わない場所を返す（値は書かない）。合っていれば null。anyOf などは確かめない。 */
  function mismatch_(v, schema, at) {
    if (schema.type !== undefined) {
      var ok = [].concat(schema.type).some(function (t) { return isType_(v, t); });
      if (!ok) return at;
    }
    if (schema.enum && schema.enum.indexOf(v) < 0) return at;
    if (Array.isArray(v) && schema.items) {
      for (var i = 0; i < v.length; i++) {
        var badItem = mismatch_(v[i], schema.items, at + '[' + i + ']');
        if (badItem) return badItem;
      }
    }
    if (isType_(v, 'object') && schema.properties) {
      var names = Object.keys(schema.properties);
      for (var j = 0; j < names.length; j++) {
        var k = names[j];
        if (!has_(v, k)) return at + '.' + k;
        var bad = mismatch_(v[k], schema.properties[k], at + '.' + k);
        if (bad) return bad;
      }
      if (Object.keys(v).some(function (key) { return !has_(schema.properties, key); })) return at + ' (extra key)';
    }
    return null;
  }

  function isType_(v, t) {
    switch (t) {
      case 'null': return v === null;
      case 'array': return Array.isArray(v);
      case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
      case 'integer': return typeof v === 'number' && Math.floor(v) === v;
      default: return typeof v === t;
    }
  }

  /** どちらの AI でも通る形か。object は、余分な項目を許さず、すべての項目を required に入れる。 */
  function checkSchema_(s, at) {
    if (!s || typeof s !== 'object') throw new TypeError('WitGas.ai.ask: q.schema is broken at ' + at);
    if (s.properties || [].concat(s.type).indexOf('object') >= 0) {
      var names = Object.keys(s.properties || {});
      var required = s.required || [];
      if (s.additionalProperties !== false || names.some(function (n) { return required.indexOf(n) < 0; })) {
        throw new TypeError('WitGas.ai.ask: q.schema needs additionalProperties: false and every property in required, at ' + at);
      }
      names.forEach(function (n) { checkSchema_(s.properties[n], at + '.' + n); });
    }
    if (s.items) checkSchema_(s.items, at + '[]');
  }

  function validate_(q) {
    if (!WitGas.http) throw new Error('WitGas.ai: copy http.js together with ai.js');
    if (!q || typeof q !== 'object') throw new TypeError('WitGas.ai.ask: q is required');
    if (q.provider !== 'claude' && q.provider !== 'openai') {
      throw new TypeError("WitGas.ai.ask: q.provider must be 'claude' or 'openai'");
    }
    ['apiKey', 'model', 'instructions', 'input'].forEach(function (k) {
      if (typeof q[k] !== 'string' || q[k].trim() === '') {
        throw new TypeError('WitGas.ai.ask: q.' + k + ' must be a non-empty string');
      }
    });
    checkSchema_(q.schema, '$');
    var schemaName = q.schemaName === undefined ? 'result' : q.schemaName;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(schemaName)) throw new TypeError('WitGas.ai.ask: q.schemaName is invalid');
    var maxTokens = q.maxTokens === undefined ? DEFAULT_MAX_TOKENS : q.maxTokens;
    if (typeof maxTokens !== 'number' || !(maxTokens >= 1) || Math.floor(maxTokens) !== maxTokens) {
      throw new RangeError('WitGas.ai.ask: q.maxTokens must be an integer >= 1');
    }
    var formatRetries = q.formatRetries === undefined ? DEFAULT_FORMAT_RETRIES : q.formatRetries;
    if (typeof formatRetries !== 'number' || !(formatRetries >= 0) || Math.floor(formatRetries) !== formatRetries) {
      throw new RangeError('WitGas.ai.ask: q.formatRetries must be an integer >= 0');
    }
    return {
      provider: q.provider,
      apiKey: q.apiKey,
      model: q.model,
      instructions: q.instructions,
      input: q.input,
      schema: q.schema,
      schemaName: schemaName,
      maxTokens: maxTokens,
      effort: q.effort || null,
      formatRetries: formatRetries,
      maxAttempts: q.maxAttempts === undefined ? DEFAULT_MAX_ATTEMPTS : q.maxAttempts,
      maxWaitMs: q.maxWaitMs
    };
  }

  function has_(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }

  function error_(name, message) {
    var e = new Error('WitGas.ai: ' + message);
    e.name = name;
    return e;
  }

  return {
    ask: ask,
    VERSION: '0.6.0',
    DEFAULT_MAX_TOKENS: DEFAULT_MAX_TOKENS
  };
})();
