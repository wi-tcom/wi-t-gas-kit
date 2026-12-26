/**
 * WitGas.chatwork — Chatwork に送る・前回から後の投稿を読む
 *
 * WitGas.http を使う。返事を待つあいだに切れて、送れたかどうか分からないときは、送り直さずエラーにする
 * （同じ知らせが二度届くのを防ぐ）。
 *
 * © 2026 wi-t.com Inc.
 */
var WitGas = WitGas || {};

WitGas.chatwork = (function () {
  'use strict';

  var BASE_URL = 'https://api.chatwork.com/v2';
  var MAX_BODY_LENGTH = 65535;
  var MAX_MESSAGES = 100; // 1 回に読める投稿の数
  var ROOM_LIMIT_WAIT_MS = 10 * 1000;

  /**
   * @param {Object} opts
   * @param {string} opts.token Chatwork の鍵（スクリプトのプロパティから読んで渡す）
   * @param {number} [opts.maxWaitMs] 「待って」と言われたときに待つ合計の上限（WitGas.http）
   */
  function client(opts) {
    if (!WitGas.http) throw new Error('WitGas.chatwork: copy http.js together with chatwork.js');
    if (!opts || typeof opts.token !== 'string' || opts.token.trim() === '') {
      throw new TypeError('WitGas.chatwork.client: opts.token is required');
    }

    function call(method, path, query, form) {
      return WitGas.http.request({
        api: 'Chatwork',
        url: BASE_URL + path + (query || ''),
        label: path,
        method: method,
        headers: { 'x-chatworktoken': opts.token },
        form: form,
        maxWaitMs: opts.maxWaitMs,
        retryAfterMs: retryAfterMs_
      });
    }

    /**
     * 送る。
     * @param {string|number} roomId ルームの ID
     * @param {string} body 本文。人やAIが書いた文を入れるときは WitGas.chatwork.plain を通す
     * @param {Object} [o]
     * @param {boolean} [o.selfUnread=false] 自分から見て未読にする
     * @return {string} メッセージの ID
     */
    function send(roomId, body, o) {
      if (typeof body !== 'string' || body.trim() === '') {
        throw new TypeError('WitGas.chatwork.send: body must be a non-empty string');
      }
      if (body.length > MAX_BODY_LENGTH) {
        throw new RangeError('WitGas.chatwork.send: body is longer than ' + MAX_BODY_LENGTH);
      }
      var res = call('post', '/rooms/' + room_(roomId) + '/messages', '',
        { body: body, self_unread: o && o.selfUnread ? '1' : '0' });
      return String(res.json.message_id);
    }

    /**
     * afterId より後の投稿を、古い順に読む。
     * 読めるのは新しい 100 件まで。その間に 100 件を越えて投稿があると、古いものが読めない（mayHaveMissed が true）。
     * 次の回の afterId は、取り込み終えた投稿の ID にする（取り込めた分だけ進める）。
     * @param {string|number} roomId
     * @param {?string} afterId 最後に取り込んだ投稿の ID。初めてなら null（読めるもの全部を返す）
     * @return {{messages: Array<{id: string, accountId: number, body: string, sentAt: Date}>, mayHaveMissed: boolean,
     *     restricted: boolean}} restricted は、Chatwork の契約の閲覧制限で読めない投稿があるとき true
     */
    function newMessages(roomId, afterId) {
      if (afterId !== null && !isMessageId_(afterId)) {
        throw new TypeError('WitGas.chatwork.newMessages: afterId must be a message ID (string) or null');
      }
      var res = call('get', '/rooms/' + room_(roomId) + '/messages', '?force=1');
      var restricted = String(res.headers['chatwork-message-limitation']) === 'true';
      if (res.status === 204) return { messages: [], mayHaveMissed: false, restricted: restricted };
      if (!Array.isArray(res.json)) throw error_('ChatworkResponseError', 'messages returned an unexpected shape');
      var all = res.json.map(function (m) {
        return {
          id: String(m.message_id),
          accountId: m.account ? m.account.account_id : null,
          body: String(m.body || ''),
          sentAt: new Date(m.send_time * 1000)
        };
      }).sort(function (a, b) { return compareIds(a.id, b.id); });
      return {
        messages: afterId === null ? all : all.filter(function (m) { return compareIds(m.id, afterId) > 0; }),
        mayHaveMissed: afterId !== null && all.length >= MAX_MESSAGES && compareIds(all[0].id, afterId) > 0,
        restricted: restricted
      };
    }

    /**
     * ルームに入っている人の数（自分を含む）。自分だけのルームかを、送る前に確かめるときに使う。名前は返さない。
     * @param {string|number} roomId
     * @return {number}
     */
    function memberCount(roomId) {
      var res = call('get', '/rooms/' + room_(roomId) + '/members');
      if (!Array.isArray(res.json) || res.json.length === 0) throw error_('ChatworkResponseError', 'members returned an unexpected shape');
      return res.json.length;
    }

    return { send: send, newMessages: newMessages, memberCount: memberCount };
  }

  /**
   * Chatwork の記法（[To:…]・[info] など）として読まれないように、角括弧を全角にする。
   * フォームの回答や AI の文を、そのまま知らせに入れるときに使う（知らない人に通知が飛ぶのを防ぐ）。
   */
  function plain(s) {
    return String(s === undefined || s === null ? '' : s).replace(/\[/g, '［').replace(/\]/g, '］');
  }

  /** メッセージの ID を比べる（桁が多く、数にすると下の桁が丸まるので、文字のまま比べる）。 */
  function compareIds(a, b) {
    var x = String(a).replace(/^0+/, '');
    var y = String(b).replace(/^0+/, '');
    if (x.length !== y.length) return x.length < y.length ? -1 : 1;
    return x === y ? 0 : (x < y ? -1 : 1);
  }

  // ---- 内部 ----

  /** 5 分に 300 回の上限なら、戻る時刻まで。ルームごとの投稿の上限なら、10 秒。 */
  function retryAfterMs_(res) {
    if (res.status !== 429) return null;
    if (String(res.headers['x-ratelimit-remaining']) !== '0') return ROOM_LIMIT_WAIT_MS;
    var reset = Number(res.headers['x-ratelimit-reset']);
    return isFinite(reset) && reset > 0 ? Math.max(1000, reset * 1000 - Date.now()) : ROOM_LIMIT_WAIT_MS;
  }

  function room_(roomId) {
    var s = String(roomId === undefined || roomId === null ? '' : roomId);
    if (!/^\d+$/.test(s)) throw new TypeError('WitGas.chatwork: roomId must be digits');
    return s;
  }

  function isMessageId_(v) {
    return typeof v === 'string' && /^\d+$/.test(v);
  }

  function error_(name, message) {
    var e = new Error('WitGas.chatwork: ' + message);
    e.name = name;
    return e;
  }

  return {
    client: client,
    plain: plain,
    compareIds: compareIds,
    VERSION: '0.6.0'
  };
})();
