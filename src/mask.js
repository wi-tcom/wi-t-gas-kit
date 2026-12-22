/**
 * WitGas.mask — 外へ渡す前に、決めた話題の行を外し、連絡先などを伏せる
 *
 * AI などに文を渡す前に通す。言葉と形で見分けるので、言い方が違えば残る。
 * 「絶対に渡らない」ための部品ではなく、渡る量を減らすための部品。
 *
 * © 2026 wi-t.com Inc.
 */
var WitGas = WitGas || {};

WitGas.mask = (function () {
  'use strict';

  var VERSION = '0.6.0';
  var DROPPED = '（外した行）';
  var KINDS = { url: 'URL', mail: 'メール', phone: '電話番号', number: '番号' };

  /** 外す言葉の例。使う側で足したり減らしたりする。 */
  var WORDS = [
    '見積', '請求', '契約', '単価', '報酬', '予算', '税込', '税抜', '金額', '費用', '支払', '振込', '口座', 'パスワード', '暗証番号'
  ];

  /** 左の言葉を外すとき、一緒に外す別の書き方 */
  var ALIASES = {
    '見積': ['見つも', 'みつも', 'ミツモ'], '請求': ['せいきゅう', 'インボイス'], '契約': ['けいやく'],
    '報酬': ['ほうしゅう', 'ギャラ'], '支払': ['しはらい'], '振込': ['振り込', 'ふりこみ'],
    'パスワード': ['password', 'パスコード']
  };

  /** 言葉がなくても金額と見る形。「3 万回」「1 万人」のような数え方は除く。 */
  var MONEY = new RegExp([
    '[¥$€£]\\s*\\d',
    '\\d\\s*(?:円|えん|usd|jpy|yen|ドル|ユーロ|[kｋ]円)',
    '[一二三四五六七八九十百千万億]\\s*円',
    '(?:\\d|[一二三四五六七八九十百千])\\s*(?:万|マン)(?!\\s*(?:回|人|件|再|字|文|本|部|語|歩|時|年|個|枚|台|票|冊|歳|キロ|km|m|pv|view|フォロ|イン|ション|ガ|が))',
    '[\\u{1F4B0}\\u{1F4B3}-\\u{1F4B9}\\u{1FA99}\\u{1F9FE}]'
  ].join('|'), 'u');

  var URL_CHAR = "[A-Za-z0-9\\-._~:/?#@!$&*+,;=%]";
  var URL_RE = new RegExp('(?:https?://|www\\.)(?:' + URL_CHAR + '|\\(' + URL_CHAR + '*\\))+', 'gi');
  var MAIL_RE = /[A-Za-z0-9._%+\\-]+\s?@\s?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
  var DIGITS_RE = /\+?\(?\d(?:[\s().\-\u2010-\u2015\u2212ー]{0,2}\d)*/g;

  /**
   * @param {string} text 渡す前の文
   * @param {Object} [opts]
   * @param {string[]} [opts.words] この言葉を含むものを外す（既定は WitGas.mask.WORDS。[] なら言葉では外さない）
   * @param {string[]} [opts.allow] 上の言葉が中に入っていても、外さなくてよい言葉
   * @param {boolean} [opts.money=true] 言葉がなくても、金額の形があれば外す
   * @param {string} [opts.unit='line'] 外す単位。'line' は行ごと、'text' は 1 行でも当たれば全体
   * @return {{text: string, kept: number, dropped: number, reasons: Object, hidden: {url: number, mail: number, phone: number, number: number}}}
   *     kept・dropped は、空の行を除いた行の数（'text' なら全体で 1）。reasons は当たった言葉ごとの数。文の中身は含まない
   */
  function clean(text, opts) {
    if (typeof text !== 'string') throw new TypeError('WitGas.mask.clean: text must be a string');
    var cfg = validate_(opts);
    var out = { text: '', kept: 0, dropped: 0, reasons: {}, hidden: { url: 0, mail: 0, phone: 0, number: 0 } };
    var parts = cfg.unit === 'text' ? [text] : text.split(/\r\n|\r|\n/);
    out.text = parts.map(function (part) {
      if (part.trim() === '') return part;
      var map = normalize_(part);
      var hits = hits_(map.text, cfg);
      if (hits.length === 0) {
        out.kept++;
        return hide_(part, map, out.hidden);
      }
      out.dropped++;
      hits.forEach(function (w) { out.reasons[w] = (out.reasons[w] || 0) + 1; });
      return DROPPED;
    }).join('\n');
    return out;
  }

  function validate_(opts) {
    opts = opts || {};
    ['words', 'allow'].forEach(function (k) {
      if (opts[k] === undefined) return;
      if (!Array.isArray(opts[k]) || opts[k].some(function (w) { return typeof w !== 'string' || w.trim() === ''; })) {
        throw new TypeError('WitGas.mask.clean: ' + k + ' must be an array of non-empty strings');
      }
    });
    if (opts.unit !== undefined && opts.unit !== 'line' && opts.unit !== 'text') {
      throw new RangeError("WitGas.mask.clean: unit must be 'line' or 'text'");
    }
    if (opts.money !== undefined && typeof opts.money !== 'boolean') throw new TypeError('WitGas.mask.clean: money must be a boolean');
    return {
      unit: opts.unit || 'line',
      money: opts.money !== false,
      words: (opts.words || WORDS).map(function (w) {
        return { name: w.trim(), forms: [w.trim()].concat(ALIASES[w.trim()] || []).map(fold_) };
      }),
      allow: (opts.allow || []).map(fold_)
    };
  }

  function fold_(s) { return normalize_(s.trim()).text.toLowerCase(); }

  /**
   * 全角・半角などの違いをそろえた文と、元の文での位置。
   * 伏せるときに元の文を直すため、渡す文の書き方は変わらない（元の文と突き合わせられる）。
   */
  function normalize_(s) {
    var text = '';
    var from = [];
    var to = [];
    // 半角カナの濁点は、前の字と一緒に見る
    var re = /[\s\S](?:[\uDC00-\uDFFF]|[\uFF9E\uFF9F]|\p{M})*/gu;
    var m;
    while ((m = re.exec(s)) !== null) {
      var n = m[0].normalize('NFKC').replace(/[\u00AD\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
      for (var i = 0; i < n.length; i++) {
        from.push(m.index);
        to.push(m.index + m[0].length);
      }
      text += n;
    }
    return { text: text, from: from, to: to };
  }

  /** 当たった言葉。間に空白や記号を挟んだ書き方も見る。 */
  function hits_(normalized, cfg) {
    var t = normalized.toLowerCase();
    cfg.allow.forEach(function (w) { t = t.split(w).join(' \u0000 '); });
    var tight = t.replace(/[\s・.．_\-*~`/|]/g, '');
    var hits = cfg.words.filter(function (w) {
      return w.forms.some(function (f) { return t.indexOf(f) >= 0 || (f.length > 1 && tight.indexOf(f) >= 0); });
    }).map(function (w) { return w.name; });
    if (cfg.money && MONEY.test(t)) hits.push('金額の形');
    return hits;
  }

  function hide_(original, map, count) {
    var spans = [];
    function add(kind, start, end) {
      if (spans.some(function (x) { return start < x.end && end > x.start; })) return;
      spans.push({ kind: kind, start: start, end: end });
    }
    function each(re, fn) {
      map.text.replace(re, function (m) { fn(m, arguments[arguments.length - 2]); return m; });
    }
    each(URL_RE, function (m, at) { add('url', at, at + m.replace(/[.,;:!?]+$/, '').length); });
    each(MAIL_RE, function (m, at) { add('mail', at, at + m.length); });
    each(DIGITS_RE, function (m, at) {
      if (/[A-Za-z0-9_]/.test(map.text.charAt(at - 1))) return; // 英数字の途中（型番など）
      var kind = numberKind_(m);
      if (kind) add(kind, at, at + m.length);
    });
    var out = original;
    spans.sort(function (a, b) { return b.start - a.start; }).forEach(function (x) {
      count[x.kind]++;
      out = out.slice(0, map.from[x.start]) + '〔' + KINDS[x.kind] + '〕' + out.slice(map.to[x.end - 1]);
    });
    return out;
  }

  /** 電話番号か、カードなどの長い番号か。日付・時刻・数の範囲は、どちらでもない。 */
  function numberKind_(m) {
    var digits = m.replace(/\D/g, '');
    var groups = m.match(/\d+/g);
    if (m.charAt(0) === '+') return digits.length >= 9 && digits.length <= 15 ? 'phone' : null;
    if (digits.charAt(0) === '0' && (digits.length === 10 || digits.length === 11) && groups.length <= 3 &&
      (groups.length === 1 || groups[groups.length - 1].length >= 3)) return 'phone';
    if (digits.length < 12) return null;
    if (groups.length === 1) return 'number';
    var years = groups.every(function (g) { return /^(?:19|20)\d\d$/.test(g); });
    return !years && groups.length <= 5 && groups.every(function (g) { return g.length >= 4; }) ? 'number' : null;
  }

  return { VERSION: VERSION, WORDS: WORDS, DROPPED: DROPPED, clean: clean };
})();
