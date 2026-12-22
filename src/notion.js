/**
 * WitGas.notion — Notion の読み書き
 *
 * - 100 件ずつの続き読みをまとめる。1 回の問い合わせの上限（10,000 件）で切れたら、黙って返さずエラーにする。
 * - 「前回から変わった分だけ」を読む（changedSince）。
 * - 「元の番号」で探してから作る（createOnce）。途中で止まっても、同じものを二度作らない。
 * WitGas.http を使う。Notion の API の版は 2026-12-01。
 *
 * © 2026 wi-t.com Inc.
 */
var WitGas = WitGas || {};

WitGas.notion = (function () {
  'use strict';

  var BASE_URL = 'https://api.notion.com/v1';
  var API_VERSION = '2026-12-01';
  var PAGE_SIZE = 100;
  var DEFAULT_MIN_INTERVAL_MS = 350; // 1 秒に平均 3 回まで
  var DEFAULT_OVERLAP_MS = 2 * 60 * 1000;
  var TEXT_CHUNK = 2000;  // 1 つの文字のかたまりの上限
  var TEXT_CHUNKS = 100;  // 1 つの項目に入るかたまりの数の上限

  /**
   * @param {Object} opts
   * @param {string} opts.token Notion の鍵（スクリプトのプロパティから読んで渡す）
   * @param {number} [opts.minIntervalMs=350] 呼び出しの間隔
   * @param {number} [opts.maxWaitMs] 「待って」と言われたときに待つ合計の上限（WitGas.http）
   */
  function client(opts) {
    if (!WitGas.http) throw new Error('WitGas.notion: copy http.js together with notion.js');
    if (!opts || typeof opts.token !== 'string' || opts.token.trim() === '') {
      throw new TypeError('WitGas.notion.client: opts.token is required');
    }
    var minInterval = opts.minIntervalMs === undefined ? DEFAULT_MIN_INTERVAL_MS : opts.minIntervalMs;
    if (typeof minInterval !== 'number' || !(minInterval >= 0)) {
      throw new RangeError('WitGas.notion.client: opts.minIntervalMs must be >= 0');
    }
    var lastCallAt = null;

    function call(method, path, query, body, safeToRetry) {
      if (lastCallAt !== null) {
        var rest = minInterval - (Date.now() - lastCallAt);
        if (rest > 0) Utilities.sleep(rest);
      }
      try {
        return WitGas.http.request({
          api: 'Notion',
          url: BASE_URL + path + queryString_(query),
          label: path,
          method: method,
          headers: { Authorization: 'Bearer ' + opts.token, 'Notion-Version': API_VERSION },
          json: body,
          safeToRetry: safeToRetry,
          maxWaitMs: opts.maxWaitMs,
          errorCode: function (res) { return res.json && typeof res.json.code === 'string' ? res.json.code : null; },
          giveUp: function (res) { // 接続そのものが止められている。待っても直らない
            var data = res.json && res.json.additional_data;
            return !!data && data.rate_limit_reason === 'public_api_request_blocked';
          }
        }).json;
      } finally {
        lastCallAt = Date.now();
      }
    }

    /**
     * 1 ページ分（100 件まで）を読む。件数が多く、WitGas.resume で区切るときに使う。
     * @param {Object} q query と同じ。q.cursor に前の回の nextCursor
     * @return {{pages: Object[], nextCursor: ?string}}
     */
    function queryPage(q) {
      checkQuery_(q, 'queryPage');
      var body = { page_size: PAGE_SIZE, result_type: 'page' };
      if (q.filter) body.filter = q.filter;
      if (q.sorts) body.sorts = q.sorts;
      if (q.cursor) body.start_cursor = q.cursor;
      var res = call('post', '/data_sources/' + encodeURIComponent(q.dataSourceId) + '/query',
        { filter_properties: q.properties.length ? q.properties : ['title'] }, body, true);
      if (!res || !Array.isArray(res.results)) throw error_('NotionResponseError', 'query returned an unexpected shape');
      if (res.request_status && res.request_status.type === 'incomplete') {
        throw error_('NotionIncompleteError',
          'the query was cut off at the result limit; narrow the filter (data source ' + q.dataSourceId + ')');
      }
      return { pages: res.results, nextCursor: res.has_more ? res.next_cursor : null };
    }

    /**
     * 条件に合うページを最後まで読む。
     * @param {Object} q
     * @param {string} q.dataSourceId データソースの ID
     * @param {string[]} q.properties 読む項目の名前（今の版は、書かない項目を返さない。空なら題名だけ）
     * @param {Object} [q.filter] Notion の filter
     * @param {Object[]} [q.sorts] Notion の sorts
     * @return {Object[]} ページ（同じページが 2 回返ったら、後のものだけ）
     */
    function query(q) {
      checkQuery_(q, 'query');
      var byId = {};
      var order = [];
      var cursor = null;
      do {
        var r = queryPage({
          dataSourceId: q.dataSourceId, properties: q.properties, filter: q.filter, sorts: q.sorts, cursor: cursor
        });
        r.pages.forEach(function (p) {
          if (!has_(byId, p.id)) order.push(p.id);
          byId[p.id] = p;
        });
        if (r.nextCursor !== null && r.nextCursor === cursor) {
          throw error_('NotionResponseError', 'the cursor did not move');
        }
        cursor = r.nextCursor;
      } while (cursor);
      return order.map(function (id) { return byId[id]; });
    }

    /**
     * since より後に変わったページを読む。境目の取りこぼしを防ぐため、少し前（既定 2 分）から読む。
     * 同じページが次の回にも返ることがあるので、受け取る側は「ID で上書き」にすること。
     * ごみ箱に入れたページは返らない（消えたことは、全部を読む回で見つける）。
     * @param {Object} q query と同じ（sorts は使えない）。q.since は Date、q.overlapMs は重ねる時間
     * @return {{pages: Object[], readAt: Date}} readAt を次の回の since にする
     */
    function changedSince(q) {
      checkQuery_(q, 'changedSince');
      if (!isDate_(q.since)) throw new TypeError('WitGas.notion.changedSince: q.since must be a Date');
      if (q.sorts) throw new TypeError('WitGas.notion.changedSince: q.sorts cannot be used');
      var overlap = q.overlapMs === undefined ? DEFAULT_OVERLAP_MS : q.overlapMs;
      var readAt = new Date();
      var changed = {
        timestamp: 'last_edited_time',
        last_edited_time: { on_or_after: new Date(q.since.getTime() - overlap).toISOString() }
      };
      var pages = query({
        dataSourceId: q.dataSourceId,
        properties: q.properties,
        filter: q.filter ? { and: [changed, q.filter] } : changed,
        sorts: [{ timestamp: 'last_edited_time', direction: 'ascending' }]
      });
      return { pages: pages, readAt: readAt };
    }

    /** ページの項目を読む。properties は読む項目の名前（省略時は全部） */
    function getPage(pageId, properties) {
      checkId_(pageId, 'getPage');
      return call('get', '/pages/' + encodeURIComponent(pageId),
        properties && properties.length ? { filter_properties: properties } : null);
    }

    /**
     * ページの本文を Markdown で読む。
     * 読めない部分があった（長すぎる、共有されていないなど）ときは truncated が true になる。
     * @return {{markdown: string, truncated: boolean}}
     */
    function getMarkdown(pageId) {
      checkId_(pageId, 'getMarkdown');
      var r = call('get', '/pages/' + encodeURIComponent(pageId) + '/markdown', null);
      return { markdown: String((r && r.markdown) || ''), truncated: !!(r && r.truncated) };
    }

    /** 1 つの関係の項目につながるページの ID を、25 件を越えても全部読む。 */
    function relationIds(page, name) {
      var p = property_(page, name);
      if (p.type !== 'relation') throw new TypeError('WitGas.notion.relationIds: not a relation: ' + name);
      if (!p.has_more) return p.relation.map(function (r) { return r.id; });
      var ids = [];
      var cursor = null;
      do {
        var query = { page_size: PAGE_SIZE };
        if (cursor) query.start_cursor = cursor;
        // p.id は、Notion が URL に入れられる形にして返す
        var r = call('get', '/pages/' + encodeURIComponent(page.id) + '/properties/' + p.id, query);
        r.results.forEach(function (x) { ids.push(x.relation.id); });
        cursor = r.has_more ? r.next_cursor : null;
      } while (cursor);
      return ids;
    }

    /**
     * ページを作る。通信の失敗などで、できたかどうか分からないときは、やり直さずエラーにする。
     * 二度作らないためには createOnce を使う。
     * @param {Object} c
     * @param {string} c.dataSourceId
     * @param {Object} c.properties WitGas.notion.prop で作る
     * @param {string} [c.markdown] 本文
     * @return {Object} 作ったページ（id・url など）
     */
    function createPage(c) {
      if (!c || typeof c !== 'object') throw new TypeError('WitGas.notion.createPage: c is required');
      checkId_(c.dataSourceId, 'createPage');
      if (!c.properties || typeof c.properties !== 'object') {
        throw new TypeError('WitGas.notion.createPage: c.properties is required');
      }
      var body = { parent: { type: 'data_source_id', data_source_id: c.dataSourceId }, properties: c.properties };
      if (c.markdown) body.markdown = String(c.markdown);
      try {
        return call('post', '/pages', null, body, false);
      } catch (e) {
        // 保存はできたが、応答が間に合わなかった 503。作ったページの ID が付いてくる
        var data = e.response && e.response.json && e.response.json.additional_data;
        if (e.status === 503 && data && typeof data.committed_resource_id === 'string') {
          return getPage(data.committed_resource_id);
        }
        throw e;
      }
    }

    /**
     * 「元の番号」で探し、なければ作る。途中で止まったあとに同じ番号で呼んでも、二度作らない。
     * 同時に 2 つ動くと防げないので、WitGas.guard（ロック）の中で呼ぶこと。
     * @param {Object} c createPage と同じもの
     * @param {string} c.keyProperty 番号を入れるテキストの項目の名前（例：'元の番号'）
     * @param {string} c.key 番号
     * @return {{page: Object, created: boolean}}
     */
    function createOnce(c) {
      if (!c || typeof c.key !== 'string' || c.key.trim() === '' || typeof c.keyProperty !== 'string' || c.keyProperty === '') {
        throw new TypeError('WitGas.notion.createOnce: c.keyProperty and c.key are required');
      }
      var found = findByKey(c);
      if (found) return { page: found, created: false };
      var props = {};
      Object.keys(c.properties || {}).forEach(function (k) { props[k] = c.properties[k]; });
      props[c.keyProperty] = prop.text(c.key);
      return { page: createPage({ dataSourceId: c.dataSourceId, properties: props, markdown: c.markdown }), created: true };
    }

    /** 番号の項目が key と同じページを探す。なければ null、2 つ以上あればエラー。 */
    function findByKey(c) {
      checkId_(c && c.dataSourceId, 'findByKey');
      var pages = query({
        dataSourceId: c.dataSourceId,
        properties: [c.keyProperty],
        filter: { property: c.keyProperty, rich_text: { equals: c.key } }
      });
      if (pages.length > 1) throw error_('NotionDuplicateKeyError', pages.length + ' pages have the same key: ' + c.key);
      return pages.length ? pages[0] : null;
    }

    /** ページの項目を書き換える（同じ中身で二度呼んでも結果は同じ）。 */
    function updatePage(pageId, properties) {
      checkId_(pageId, 'updatePage');
      if (!properties || typeof properties !== 'object') throw new TypeError('WitGas.notion.updatePage: properties is required');
      return call('patch', '/pages/' + encodeURIComponent(pageId), null, { properties: properties }, true);
    }

    /**
     * データソースに、要る項目が要る型でそろっているかを確かめる（人が項目名を変えたときに、書く前に気づくため）。
     * 足りないものがあれば NotionSchemaError を投げる。e.problems に「期限（ない）」のような一覧が入る（値は入らない）。
     * @param {string} dataSourceId
     * @param {Object<string, string>} types 項目の名前 → 型（'title'・'rich_text'・'select'・'date'・'relation' など）
     * @return {boolean} そろっていれば true
     */
    function checkProperties(dataSourceId, types) {
      checkId_(dataSourceId, 'checkProperties');
      if (!types || typeof types !== 'object' || Object.keys(types).length === 0) {
        throw new TypeError('WitGas.notion.checkProperties: types is required ({name: type})');
      }
      var res = call('get', '/data_sources/' + encodeURIComponent(dataSourceId), null);
      if (!res || !res.properties || typeof res.properties !== 'object') {
        throw error_('NotionResponseError', 'data source returned an unexpected shape');
      }
      var problems = [];
      Object.keys(types).forEach(function (name) {
        if (!has_(res.properties, name)) {
          problems.push(name + '（ない）');
        } else if (res.properties[name].type !== types[name]) {
          problems.push(name + '（型が ' + res.properties[name].type + '。要るのは ' + types[name] + '）');
        }
      });
      if (problems.length) {
        var e = error_('NotionSchemaError', 'properties do not match: ' + problems.join(', ') + ' (data source ' + dataSourceId + ')');
        e.problems = problems;
        throw e;
      }
      return true;
    }

    /**
     * セレクトなどの項目で選べる名前を、並び順に返す（人が選択肢を足した・名前を変えたことに気づくため）。
     * @param {string} dataSourceId
     * @param {string} name 項目の名前（型が select・multi_select・status のもの）
     * @return {string[]}
     */
    function optionNames(dataSourceId, name) {
      checkId_(dataSourceId, 'optionNames');
      if (typeof name !== 'string' || name === '') throw new TypeError('WitGas.notion.optionNames: name is required');
      var res = call('get', '/data_sources/' + encodeURIComponent(dataSourceId), null);
      if (!res || !res.properties || typeof res.properties !== 'object') {
        throw error_('NotionResponseError', 'data source returned an unexpected shape');
      }
      var p = has_(res.properties, name) ? res.properties[name] : null;
      var config = p && ['select', 'multi_select', 'status'].indexOf(p.type) >= 0 ? p[p.type] : null;
      if (!config || !Array.isArray(config.options)) {
        var e = error_('NotionSchemaError', name + ' is not a select, multi_select or status property (data source ' + dataSourceId + ')');
        e.problems = [name + '（選択肢がない）'];
        throw e;
      }
      return config.options.map(function (o) { return o.name; });
    }

    /**
     * 段落のブロック 1 つの文を書き換える（同じ中身で二度呼んでも結果は同じ）。
     * @param {string} blockId ブロックの ID（Notion の「ブロックへのリンクをコピー」の # の後ろ）
     * @param {Array<{text: string, url?: string}>} parts 文のかたまり。url を付けるとリンクになる
     */
    function setParagraph(blockId, parts) {
      checkId_(blockId, 'setParagraph');
      if (!Array.isArray(parts) || parts.length === 0) {
        throw new TypeError('WitGas.notion.setParagraph: parts must be a non-empty array');
      }
      var rich = [];
      parts.forEach(function (p) {
        richText_(p.text).forEach(function (t) {
          if (p.url) t.text.link = { url: String(p.url) };
          rich.push(t);
        });
      });
      return call('patch', '/blocks/' + encodeURIComponent(blockId), null, { paragraph: { rich_text: rich } }, true);
    }

    return {
      checkProperties: checkProperties,
      optionNames: optionNames,
      setParagraph: setParagraph,
      query: query,
      queryPage: queryPage,
      changedSince: changedSince,
      getPage: getPage,
      getMarkdown: getMarkdown,
      relationIds: relationIds,
      createPage: createPage,
      createOnce: createOnce,
      findByKey: findByKey,
      updatePage: updatePage
    };
  }

  /** 項目に書く値を作る。空（null・undefined・''）を渡すと、その項目を空にする。 */
  var prop = {
    title: function (s) { return { title: richText_(s) }; },
    text: function (s) { return { rich_text: richText_(s) }; },
    number: function (n) {
      if (isEmpty_(n)) return { number: null };
      if (typeof n !== 'number' || !isFinite(n)) throw new TypeError('WitGas.notion.prop.number: needs a finite number');
      return { number: n };
    },
    select: function (name) { return { select: isEmpty_(name) ? null : { name: String(name) } }; },
    multiSelect: function (names) {
      return { multi_select: (names || []).map(function (n) { return { name: String(n) }; }) };
    },
    checkbox: function (b) { return { checkbox: b === true }; },
    url: function (s) { return { url: isEmpty_(s) ? null : String(s) }; },
    /** 日付。'2026-01-31' の形か、時差まで書いた日時の文字。Date は日付が 1 日ずれることがあるので受けない */
    date: function (start, end) {
      if (isEmpty_(start)) return { date: null };
      checkDateText_(start);
      if (!isEmpty_(end)) checkDateText_(end);
      return { date: isEmpty_(end) ? { start: start } : { start: start, end: end } };
    },
    /** 関係。ページの ID（1 つか配列）。書くと、前の関係はすべて置き換わる */
    relation: function (ids) {
      var list = isEmpty_(ids) ? [] : [].concat(ids);
      if (list.length > 100) throw new RangeError('WitGas.notion.prop.relation: at most 100 pages');
      return { relation: list.map(function (id) { return { id: id }; }) };
    }
  };

  /**
   * ページの項目を、扱いやすい値にして返す。
   * 題名・テキスト → 文字、数値 → 数か null、選択 → 名前か null、複数選択 → 名前の配列、日付 → {start, end} か null、
   * チェック → 真偽、関係 → ID の配列（25 件を越えていたらエラー。client の relationIds を使う）、
   * 数式・ロールアップ（数・日付）→ その値、ほか → Notion が返したまま。
   */
  function value(page, name) {
    var p = property_(page, name);
    switch (p.type) {
      case 'title': return plain_(p.title);
      case 'rich_text': return plain_(p.rich_text);
      case 'select': return p.select ? p.select.name : null;
      case 'status': return p.status ? p.status.name : null;
      case 'multi_select': return p.multi_select.map(function (o) { return o.name; });
      case 'date': return p.date ? { start: p.date.start, end: p.date.end || null } : null;
      case 'relation':
        if (p.has_more) throw error_('NotionTruncatedError', 'the relation has more than 25 pages; use relationIds: ' + name);
        return p.relation.map(function (r) { return r.id; });
      case 'formula': return p.formula[p.formula.type];
      case 'rollup': return p.rollup.type === 'array' ? p.rollup.array : p.rollup[p.rollup.type];
      default: return p[p.type];
    }
  }

  // ---- 内部 ----

  function property_(page, name) {
    if (!page || !page.properties || !has_(page.properties, name)) {
      throw error_('NotionPropertyError', 'the page has no property "' + name + '" (name it in properties when reading)');
    }
    return page.properties[name];
  }

  function richText_(s) {
    var text = isEmpty_(s) ? '' : String(s);
    var out = [];
    var i = 0;
    while (i < text.length) {
      var end = Math.min(i + TEXT_CHUNK, text.length);
      // 絵文字など、2 つで 1 文字の組の途中で切らない
      if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
      out.push({ type: 'text', text: { content: text.slice(i, end) } });
      i = end;
    }
    if (out.length > TEXT_CHUNKS) {
      throw new RangeError('WitGas.notion.prop: the text is too long for one property (put it in the page body)');
    }
    return out;
  }

  function plain_(list) {
    return list.map(function (t) { return t.plain_text; }).join('');
  }

  function checkDateText_(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.test(s)) {
      throw new TypeError('WitGas.notion.prop.date: needs "yyyy-MM-dd" or a date-time with an offset');
    }
  }

  function queryString_(query) {
    if (!query) return '';
    var parts = [];
    Object.keys(query).forEach(function (k) {
      [].concat(query[k]).forEach(function (v) { parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v)); });
    });
    return parts.length ? '?' + parts.join('&') : '';
  }

  function checkQuery_(q, fnName) {
    var where = 'WitGas.notion.' + fnName + ': ';
    if (!q || typeof q !== 'object') throw new TypeError(where + 'q is required');
    checkId_(q.dataSourceId, fnName);
    if (!Array.isArray(q.properties)) throw new TypeError(where + 'q.properties must be an array of property names');
  }

  function checkId_(id, fnName) {
    if (typeof id !== 'string' || !/^[0-9a-fA-F-]{32,36}$/.test(id)) {
      throw new TypeError('WitGas.notion.' + fnName + ': needs a Notion ID');
    }
  }

  function error_(name, message) {
    var e = new Error('WitGas.notion: ' + message);
    e.name = name;
    return e;
  }

  function isEmpty_(v) {
    return v === undefined || v === null || v === '';
  }

  function isDate_(d) {
    return !!d && typeof d.getTime === 'function' && !isNaN(d.getTime());
  }

  function has_(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }

  return {
    client: client,
    prop: prop,
    value: value,
    VERSION: '0.6.0',
    API_VERSION: API_VERSION
  };
})();
