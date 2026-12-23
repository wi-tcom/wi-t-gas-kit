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
  var KINDS = { url: 'URL', mail: 'メール', phone: '電話番号', number: '番号', id: 'ID', address: '住所', room: '部屋番号', birth: '生年月日', name: '名前' };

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
  var MAIL_RE = /[A-Za-z0-9._%+\\-]+(?:\s?@\s?|\(at\)|\[at\])[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
  var DIGITS_RE = /\+?\(?\d(?:[\s().\-\u2010-\u2015\u2212ー]{0,2}\d)*/g;

  // ---- ID・鍵：見出しの後ろの英数字だけを伏せる ----

  var SEP = '\\s*(?:は|が|を|[:=])?\\s*[「"\']?';
  var ID_RES = [
    // 「案件ID」のような仕事の番号は、前に漢字が付くので当てない
    { re: new RegExp('((?:LINE|ライン|ログイン|ユーザー?|アカウント|会員)\\s*(?:ID|アイディー?)|ID|アイディー?)(' + SEP + ')([!-~]{4,})', 'gi'), alone: true },
    { re: new RegExp('(パスワード|パスコード|パス|暗証番号|PASSWORD|PASSCODE|PASS|PW|PIN)(' + SEP + ')([!-~]{3,})', 'gi'), alone: true },
    { re: new RegExp('(アカウント名?|ユーザー?名)(\\s*[:=]\\s*)([!-~]{3,})', 'gi') },
    { re: /()()(@[A-Za-z0-9_.]*[A-Za-z][A-Za-z0-9_.]{2,})/g, alone: true }
  ];

  // ---- 住所 ----

  var HAN = '\\p{Script=Han}々ヶ';
  var DASH = '[\\-\\u2010-\\u2015\\u2212ー]';
  var NUM = '(?:\\d{1,4}|[一二三四五六七八九十]{1,3})';
  var ZIP_RE = new RegExp('(〒\\s*|郵便番号\\s*[は:]?\\s*)?(\\d{3}' + DASH + '?\\d{4})(?!\\d|' + DASH + ')(?=(\\s*[' + HAN + ']{1,6}[都道府県市区郡])?)', 'gu');
  var ADDRESS_RE = new RegExp(
    '(?:(?:東京都|北海道|(?:京都|大阪)府|[' + HAN + ']{2,3}県)\\s?)?[' + HAN + 'ァ-ヶー]{1,6}[市区郡町村][' + HAN + 'ぁ-んァ-ヶー]{0,14}\\s?' +
    '(?:' + NUM + '丁目\\s?(?:' + NUM + '(?:番地?|' + DASH + ')?\\s?(?:' + NUM + '号?)?)?|' + NUM + '番地?\\s?(?:' + NUM + '号?)?|\\d{1,4}(?:' + DASH + '\\d{1,4}){1,3}(?:号)?)' +
    '(?:\\s?[' + HAN + 'ァ-ヶーA-Za-z]{1,15}(?:ビル|マンション|ハイツ|コーポ|タワー|荘|館|棟))?(?:\\s?\\d{1,4}\\s?(?:号室|階|F))?', 'gu');
  var ADDRESS_LABEL_RE = /((?:ご?住所|お?送り先|送付先|お?届け先)\s*(?:は|:)\s*)([^\n。]*?[都道府県市区郡町村][^\n。]*?)(?=です|でございます|になります|まで|[。\n]|$)/g;

  // ---- 部屋番号：建物の名前や「号室」と一緒に書かれた番号 ----

  var HOMES = 'マンション|ハイツ|コーポ|アパート|メゾン|レジデンス|寮|荘';
  var ROOM = '(?:[A-Z]' + DASH + '?)?\\d{1,4}(?:' + DASH + '\\d{1,4})?[A-Z]?';
  var ROOM_END = '(?![\\dA-Za-z]|\\s*(?:(?:[年月日時分秒円人個枚件本部階回歳点冊台棟戸世室平万千つm㎡%:/.]|名(?!前)|番目)|' + DASH + '))';
  var ROOM_RES = [
    new RegExp('(^|[^\\dA-Za-z])()(' + ROOM + '\\s?号室)', 'g'),
    new RegExp('((?:部屋|室)番号?)(\\s*(?:は|が|:)?\\s*)(' + ROOM + '(?:号室?)?)(?![\\dA-Za-z])', 'g'),
    new RegExp('(部屋)(\\s*(?:は|が|:)\\s*)((?:[A-Z]' + DASH + '?)?\\d{3,4}(?:号)?)' + ROOM_END, 'g'),
    new RegExp('((?:' + HOMES + ')[' + HAN + 'ァ-ヶーA-Za-z]{0,12})(\\s?の?\\s?)(' + ROOM + '号?)' + ROOM_END, 'gu')
  ];
  /** 会社の建物などは、部屋番号とほかの数を区別できないので、伏せずに知らせる */
  var ROOM_SUSPECT_RE = new RegExp('(?:ビル|タワー|ハウス|会館|[A-Z\\d]棟)\\s?(?:[A-Z]' + DASH + '?)?\\d{3,4}(?:号)?' + ROOM_END, 'g');

  // ---- 生年月日：「生年月日」「生まれ」などと一緒に書かれた日付 ----

  var YEAR = '(?:(?:19|20)\\d\\d|(?:明治|大正|昭和|平成|令和|[MTSHR])\\s?\\.?(?:\\d{1,2}|元))';
  var FULL_DATE = YEAR + '\\s*[年/.\\-]\\s*\\d{1,2}\\s*[月/.\\-]\\s*\\d{1,2}(?:\\s*日)?(?!\\d)';
  var ANY_DATE = '(?:' + FULL_DATE + '|(?:19|20)\\d{6}(?!\\d)|' + YEAR + '\\s*年(?:\\s*\\d{1,2}\\s*月)?|\\d{1,2}\\s*[月/]\\s*\\d{1,2}(?:\\s*日)?(?!\\d))';
  var BIRTH_RES = [
    new RegExp('((?:生年月日|誕生日|(?:お)?生まれ|birthday|date of birth|DOB)(?:\\s*[(「][^)」\\n]{0,10}[)」])?)(\\s*(?:は|が|:)?\\s*)(' + ANY_DATE + ')', 'gi'),
    new RegExp('()()(' + ANY_DATE + ')(?=\\s*(?:\\([^)\\n]{1,8}\\))?\\s*(?:生まれ|うまれ|生(?![' + HAN + 'ぁ-ん])|[がは]?(?:お)?誕生日))', 'gu')
  ];
  var BIRTH_SUSPECT_RE = new RegExp('(^|[^\\dA-Za-z])(' + FULL_DATE + ')', 'g');

  // ---- 人の名前：それらしい所から見つけ、見つけた名前は文の全体で伏せる ----

  /** よくある名字。「◯◯です」「「◯◯」」のように、敬称がない所で使う */
  var SURNAMES = ('佐藤 鈴木 高橋 田中 伊藤 渡辺 渡邊 渡邉 山本 中村 小林 加藤 吉田 山田 佐々木 山口 松本 井上 木村 斎藤 斉藤 齋藤 齊藤 清水 山崎 ' +
    '阿部 池田 橋本 山下 石川 中島 前田 藤田 後藤 小川 岡田 村上 長谷川 近藤 石井 坂本 遠藤 藤井 青木 福田 三浦 西村 藤原 太田 松田 原田 岡本 中野 ' +
    '中川 小野 田村 竹内 金子 中山 和田 石田 工藤 上田 森田 酒井 柴田 宮崎 横山 高木 安藤 宮本 大野 小島 谷口 今井 工藤 高田 増田 丸山 杉山 村田 ' +
    '大塚 新井 小山 平野 藤本 河野 上野 野口 武田 松井 千葉 菅原 岩崎 久保 木下 佐野 野村 松尾 市川 菊地 菊池 杉本 古川 大西 島田 水野 桜井 高野 渡部 ' +
    '吉川 山内 西田 飯田 西川 小松 北村 安田 五十嵐 川口 平田 関口 中田 久保田 服部 東 岩田 土屋 川崎 福島 本田 辻 樋口 秋山 田口 永井 中西 吉村 川上 ' +
    '石原 大橋 松岡 馬場 浜田 森本 星野 矢野 浅野 大島 吉岡 小池 野田 荒木 大久保 熊谷 松浦 内田 山中 松村 黒田 堀 尾崎 望月 永田 内藤 西山 大谷 早川 ' +
    '荒井 大沢 平井 白石 桑原 片山 富田 本間 小田 北川 飯塚 栗原 関 萩原 榎本 須藤 高島 小沢 成田 松下 今村 石橋 緒方 椎名 三宅 篠原 西川 根本 横田 ' +
    '林 森 原').split(' ');
  var READINGS = ('さとう すずき たかはし たなか いとう わたなべ やまもと なかむら こばやし かとう よしだ やまだ ささき やまぐち まつもと いのうえ きむら ' +
    'さいとう しみず やまざき やまさき あべ いけだ はしもと やました いしかわ なかじま まえだ ふじた ごとう おがわ おかだ むらかみ はせがわ こんどう いしい ' +
    'さかもと えんどう ふじい あおき ふくだ みうら にしむら ふじわら おおた まつだ はらだ おかもと なかの なかがわ おの たむら たけうち かねこ なかやま わだ').split(' ');

  // ---- チャットから写した形（「10:32（タブ）名前（タブ）本文」「10:32 名前 本文」「名前（改行）本文」） ----

  var CLOCK = '\\[?(?:(?:午前|午後|AM|PM) ?)?\\d{1,2}:\\d{2}(?::\\d{2})?(?: ?(?:AM|PM))?\\]?';
  var WORD = '(?:[' + HAN + ']{1,5}|[ァ-ヶー]{2,10}|[A-Za-z]{2,15}|[ぁ-んー]{2,8})';
  var CHAT_TAB_RE = new RegExp('^([ ]*' + CLOCK + ' *\\t *)([^\\t\\n]{1,30}?) *(?=\\t)', 'gim');
  var CHAT_TITLE_RE = /^(\[LINE\] ?)([^\n]{1,30}?)(?=とのトーク|のトーク)/gim;
  var CHAT_LINE_RE = new RegExp('^([ ]*' + CLOCK + '[ \\t]+)(' + WORD + ')(?: +([' + HAN + 'ぁ-んァ-ヶー]{1,5}))?(?= ?:|[ \\t]+\\S|[ \\t]*$)', 'gimu');
  var CHAT_HEAD_RE = new RegExp('^([ ]*)(' + WORD + '(?: ' + WORD + ')?)(?=[ \\t]*(?:\\n[ \\t]*)?' + CLOCK + '[ \\t]*$)', 'gimu');
  var ALONE_RE = new RegExp('^([ ]*)(' + WORD + '(?: ' + WORD + ')?)[ \\t]*$', 'gmu');
  /** これがあれば、時刻の後ろの言葉は、動画の時間の説明ではなく送った人の名前とみる */
  var CHAT_SIGN_RE = new RegExp('^[ ]*(?:20\\d\\d[./年]\\s?\\d{1,2}[./月]\\s?\\d{1,2}日?\\s?\\(?[月火水木金土日](?:曜日?)?\\)?[ ]*$|(?:午前|午後|\\[).{0,9}\\d:\\d\\d|' +
    '(?:^|\\n)[ ]*' + WORD + '(?: ' + WORD + ')?[ ]*\\n[ ]*' + CLOCK + '[ ]*$|' +
    CLOCK + '\\s.*(?:\\[(?:写真|画像|動画|スタンプ|ボイスメッセージ|ファイル|アルバム)\\]|メッセージの送信を取り消しました))', 'imu');
  var NOT_SENDER = ('既読 未読 今日 昨日 明日 本日 写真 画像 動画 音声 通話 不在着信 スタンプ ファイル アルバム 修正 追加 質問 確認 変更 依頼 要望 表紙 裏表紙 目次 本文 冒頭 最後 最初 全体 全部 ' +
    '以上 以下 追伸 補足 参考 注意 件名 宛先 日時 期限 背景 文字 字幕 色 音 了解 了解です 承知 承知しました はい いいえ ありがとう ありがとうございます すみません おはよう おはようございます こんにちは こんばんは ' +
    'おねがいします よろしく OK NG BGM SE PDF URL TEL FAX MAIL PS LINE テロップ ロゴ タイトル ページ シーン カット メモ サイズ フォント デザイン オープニング エンディング ナレーション').split(' ');
  /** 名字の後ろに続くとき、下の名前とみる終わりの字 */
  var GIVEN_RE = new RegExp('^[' + HAN + ']{0,2}[子美恵香奈菜代江枝乃里郎太介助之也哉樹輝斗雄夫彦平司志史治哲誠健翔蓮湊葵凛陽結愛莉希未紀幸和]$', 'u');

  var CALLS = '様|さま|さん|氏(?!名)|殿|先生|君(?=[はがもをにとのへ、。])';
  var TITLES = '部長|課長|係長|社長|会長|専務|常務|店長|所長|主任|リーダー|マネージャー';
  var CALLED_RE = new RegExp('(?:様|殿|氏|君|先生|' + TITLES + ')$');
  /** 敬称の前にあっても、名前ではないもの。ENDS は終わりが合えば、WHOLE は全体が合えば名前としない */
  var NOT_ENDS = /(?:仕|模|同|客|社|者|員|店|那|課|校|先|師|役|業者|担当|家族|団体|法人|企業|商店)$/;
  var NOT_WHOLE = ('一 多 有 異 同 両 各 皆 何 左 今 神 王 外 奥 子 母 父 兄 姉 弟 妹 孫 娘 嬢 姫 婆 爺 人 名 方 上 屋 部 御 宮 本 前 新 元 現 当 弊 貴 副 陰 隣 町 村 ' +
    '何名 数名 先方 貴方 主人 夫婦 夫妻 親子 一行 得意 苦労 馳走 生徒 学生 職人 芸人 大工 農家 選手 歌手 助手 運転手 花屋 本屋 魚屋 肉屋 床屋 八百屋 校長 園長 院長 担任 代表 ' +
    '営業 総務 人事 経理 財務 法務 開発 製造 技術 企画 広報 制作 販売 事業 管理 情報 購買 品質 製品 商品 支店 本店 工場 副部 前部 新部 ' +
    'スタッフ メーカー ユーザー デザイナー モデル パートナー オーナー ナレーター クライアント ライター エンジニア ゲスト メンバー ファン ドライバー カメラマン ' +
    '社長 部長 課長 係長 会長 専務 常務 店長 所長 主任 リーダー マネージャー ' +
    'プロジェクト チーム グループ サブ フロア エリア').split(' ');
  /** 物の名前の話なら、「」の中を人の名前としない */
  var THINGS = /(?:商品|製品|会社|お店|部署|ファイル|資料|書類|作品|サービス|部品|項目|コース|プラン|フォルダ|ページ|シート|題)の?$/;
  var CALL_RE = new RegExp('((?:[' + HAN + ']{1,4}[ \\u3000])?[' + HAN + ']{1,4}|[ァ-ヶー]{2,8}|[A-Za-z]{2,15}) ?(?:' + CALLS + ')(?![子式々相態])', 'gu');
  var TITLE_RE = new RegExp('([' + HAN + ']{1,4}|[ァ-ヶー]{2,8}) ?(?:' + TITLES + ')', 'gu');
  var INTRO_RE = new RegExp('((?:[' + HAN + ']{1,4} )?[' + HAN + ']{1,5}|[ァ-ヶー]{2,10}|[ぁ-ん]{2,8})(?=と申し|と申す)|([' + HAN + ']{2,5})(?=と(?:いい|言い)ます)', 'gu');
  var LABEL_RE = new RegExp('(?:担当者?|氏名|お?名前|宛名|署名|代表者?)[ \\t]*:[ \\t]*([' + HAN + ']{1,4} ?[' + HAN + ']{1,4}|[ァ-ヶー・]{2,12})', 'gu');
  var QUOTE_RE = new RegExp('((?:氏名|名前|名字|苗字|宛名)[^「\\n。]{0,20}[\\n。]?[^「\\n。]{0,5}「)([' + HAN + 'ぁ-んァ-ヶー ]{1,8})」', 'gu');
  var PLACE_END = /[都道府県市区町村駅店]$/; // 名字と同じ地名
  var LONG_SURNAMES = SURNAMES.filter(function (x) { return x.length > 1; }).sort(longer_).join('|');
  // 「林です」のような 1 字の名字は、ふつうの言葉と重なるので、文の頭だけ
  var SURNAME_RE = new RegExp('((?:' + LONG_SURNAMES + ')(?: ?[' + HAN + ']{1,3})?|(?:^|[\\n。、 ])[ ]*(?:' +
    SURNAMES.filter(function (x) { return x.length === 1; }).join('|') + '))(?=です|でございます|より(?=[\\s。、]|$))|(?:^|\\n)[ \\t]*(' +
    LONG_SURNAMES + ')[ \\t]*(?=\\n|$)', 'gu');
  var SUSPECT_RE = new RegExp(LONG_SURNAMES, 'g');
  var READING_RE = new RegExp('(' + READINGS.slice().sort(longer_).join('|') + ')(?=さん|さま|様|と申)', 'g');

  /**
   * @param {string} text 渡す前の文
   * @param {Object} [opts]
   * @param {string[]} [opts.words] この言葉を含むものを外す（既定は WitGas.mask.WORDS。[] なら言葉では外さない）
   * @param {string[]} [opts.allow] 上の言葉が中に入っていても外さない言葉。人の名前と間違えられる言葉も、ここに入れると残る
   * @param {boolean} [opts.money=true] 言葉がなくても、金額の形があれば外す
   * @param {string} [opts.unit='line'] 外す単位。'line' は行ごと、'sentence' は文ごと、'text' は 1 つでも当たれば全体
   * @param {boolean} [opts.people=false] 人の名前らしいもの（敬称・役職の前、「と申します」の前など）を伏せる
   * @param {string[]} [opts.names] 伏せる名前と別名。渡すと people も true になる
   * @return {{text: string, kept: number, dropped: number, reasons: Object, hidden: Object, suspects: {name: string[], birth: string[], room: string[]}}}
   *     kept・dropped は、空のものを除いた行（文）の数（'text' なら全体で 1）。reasons は当たった言葉ごとの数。
   *     hidden は {url, mail, phone, number, id, address, room, birth, name} の数。ここまでは文の中身を含まない。
   *     suspects は、伏せなかったが、名前（people のとき）・生年月日・部屋番号かもしれない所。
   *     人に確かめてもらうためのもので、中身なので記録に残さない
   */
  function clean(text, opts) {
    if (typeof text !== 'string') throw new TypeError('WitGas.mask.clean: text must be a string');
    var cfg = validate_(opts);
    var out = { text: '', kept: 0, dropped: 0, reasons: {}, hidden: { url: 0, mail: 0, phone: 0, number: 0, id: 0, address: 0, room: 0, birth: 0, name: 0 }, suspects: { name: [], birth: [], room: [] } };
    var original = text.replace(/\r\n?/g, '\n');
    var map = normalize_(original);
    var spans = spans_(map.text, cfg);
    out.text = units_(map.text, cfg.unit, spans).map(function (u) {
      var part = map.text.slice(u.start, u.end);
      if (part.trim() === '') return hide_(original, map, u, [], null);
      var hits = hits_(part, cfg);
      if (hits.length === 0) {
        out.kept++;
        suspects_(map.text, u, spans, cfg, out.suspects);
        return hide_(original, map, u, spans, out.hidden);
      }
      out.dropped++;
      hits.forEach(function (w) { out.reasons[w] = (out.reasons[w] || 0) + 1; });
      return DROPPED + (cfg.unit !== 'text' && /\n$/.test(part) ? '\n' : '');
    }).join('');
    return out;
  }

  function longer_(a, b) { return b.length - a.length; }

  function validate_(opts) {
    opts = opts || {};
    ['words', 'allow', 'names'].forEach(function (k) {
      if (opts[k] === undefined) return;
      if (!Array.isArray(opts[k]) || opts[k].some(function (w) { return typeof w !== 'string' || w.trim() === ''; })) {
        throw new TypeError('WitGas.mask.clean: ' + k + ' must be an array of non-empty strings');
      }
    });
    if (opts.unit !== undefined && ['line', 'sentence', 'text'].indexOf(opts.unit) < 0) {
      throw new RangeError("WitGas.mask.clean: unit must be 'line', 'sentence' or 'text'");
    }
    ['money', 'people'].forEach(function (k) {
      if (opts[k] !== undefined && typeof opts[k] !== 'boolean') throw new TypeError('WitGas.mask.clean: ' + k + ' must be a boolean');
    });
    return {
      unit: opts.unit || 'line',
      money: opts.money !== false,
      people: opts.people === true || (opts.people === undefined && opts.names !== undefined),
      names: (opts.names || []).map(function (w) { return normalize_(w.trim()).text; }).sort(longer_),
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

  /** 外すかどうかを決める単位。続けてつなぐと、元の文になる。 */
  function units_(t, unit, spans) {
    if (unit === 'text' || t === '') return [{ start: 0, end: t.length }];
    var ends = [];
    // 文の終わり。後ろに何が続いても分ける。URL やパスワードなど、伏せる所の中では分けない
    var re = unit === 'line' ? /\n/g : /\n|[。！？!?]+[」』）)"]*/g;
    var m;
    while ((m = re.exec(t)) !== null) {
      var at = m.index;
      if (m[0] === '\n' || !spans.some(function (x) { return x.start <= at && at < x.end; })) ends.push(at + m[0].length);
    }
    var start = 0;
    return ends.concat(t.length).map(function (end) {
      var u = { start: start, end: end };
      start = end;
      return u;
    }).filter(function (u) { return u.end > u.start; });
  }

  /** fn(当たった文, 位置, 組…)。from は、行の始まり */
  function each_(text, re, fn, from) {
    re.lastIndex = 0;
    var m;
    while ((m = re.exec(text)) !== null) {
      if (m[0] === '') re.lastIndex++;
      fn(m[0], (from || 0) + m.index, m);
    }
  }

  /** 伏せる所。{kind, start, end}（そろえた文での位置）。先に見つけたものを優先する。 */
  function spans_(t, cfg) {
    var spans = [];
    function add(kind, start, end) {
      if (spans.some(function (x) { return start < x.end && end > x.start; })) return;
      spans.push({ kind: kind, start: start, end: end });
    }
    function before(at) { return t.charAt(at - 1); }

    // 数字や URL は、行をまたいでつなげない
    var from = 0;
    t.split('\n').forEach(function (line) {
      each_(line, URL_RE, function (m, at) { add('url', at, at + m.replace(/[.,;:!?]+$/, '').length); }, from);
      each_(line, MAIL_RE, function (m, at) { add('mail', at, at + m.length); }, from);
      from += line.length + 1;
    });
    ID_RES.forEach(function (x) {
      each_(t, x.re, function (m, at, g) {
        if (x.alone && /[A-Za-z0-9_\p{Script=Han}]/u.test(before(at))) return;
        var value = g[3].replace(/["'.,;:)\]]+$/, '');
        if (value.length >= 3) add('id', at + g[1].length + g[2].length, at + g[1].length + g[2].length + value.length);
      });
    });
    BIRTH_RES.forEach(function (re) {
      each_(t, re, function (m, at, g) { add('birth', at + g[1].length + g[2].length, at + g[1].length + g[2].length + g[3].length); });
    });
    from = 0;
    t.split('\n').forEach(function (line) {
      each_(line, DIGITS_RE, function (m, at) {
        if (/[A-Za-z0-9_]/.test(before(at))) return; // 英数字の途中（型番など）
        var kind = numberKind_(m);
        if (kind) add(kind, at, at + m.length);
      }, from);
      each_(line, ZIP_RE, function (m, at, g) {
        if ((!g[1] && !g[3]) || /[\dA-Za-z\-]/.test(before(at))) return; // 「100-2000 字」のような範囲
        add('address', at + (g[1] || '').length, at + m.length);
      }, from);
      each_(line, ADDRESS_LABEL_RE, function (m, at, g) { add('address', at + g[1].length, at + m.length); }, from);
      each_(line, ADDRESS_RE, function (m, at) { if (isAddress_(m)) add('address', at, at + m.length); }, from);
      from += line.length + 1;
    });
    // 住所の中の部屋番号は、住所として伏せてある
    ROOM_RES.forEach(function (re) {
      each_(t, re, function (m, at, g) { add('room', at + g[1].length + g[2].length, at + g[1].length + g[2].length + g[3].length); });
    });
    if (cfg.people) people_(t, cfg, add);
    return spans;
  }

  /** 番地だけでは「地区別 1-2」のようなものと分からない。都道府県・丁目・番地か、3 つ以上の数があるときだけ。 */
  function isAddress_(m) {
    return /^(?:東京都|北海道|京都府|大阪府|.{2,3}県)/.test(m) || /丁目|番地|番.{1,3}号|号室/.test(m) ||
      new RegExp('\\d' + DASH + '\\d+' + DASH + '\\d').test(m) || new RegExp('[町村]\\s?\\d{1,4}' + DASH).test(m);
  }

  function people_(t, cfg, add) {
    var found = [];
    cfg.names.forEach(remember);
    /** 名前と、その中の名字・下の名前を覚える */
    function remember(name) {
      parts_(name).forEach(function (x) {
        if (found.indexOf(x) < 0 && (x === name || cfg.allow.indexOf(x.toLowerCase()) < 0)) found.push(x);
      });
    }
    function see(name) {
      name = name.trim();
      if (name === '' || NOT_WHOLE.indexOf(name) >= 0 || NOT_ENDS.test(name) || cfg.allow.indexOf(name.toLowerCase()) >= 0) return false;
      remember(name);
      return true;
    }
    function mark(at, name) { if (see(name)) add('name', at + (name.length - name.replace(/^\s+/, '').length), at + name.replace(/\s+$/, '').length); }

    chat_(t, cfg, found, function (at, name) {
      remember(name);
      add('name', at, at + name.length);
    });
    each_(t, LABEL_RE, function (m, at, g) { mark(at + m.lastIndexOf(g[1]), g[1]); });
    each_(t, QUOTE_RE, function (m, at, g) {
      if (!THINGS.test(t.slice(Math.max(0, at - 8), at))) mark(at + g[1].length, g[2]);
    });
    each_(t, INTRO_RE, function (m, at) {
      if (/^[ぁ-ん]/.test(m) && !/^[\s。、]?$/.test(t.charAt(at - 1))) return; // 「お願いしますと申し…」
      mark(at, m);
    });
    [CALL_RE, TITLE_RE].forEach(function (re) {
      each_(t, re, function (m, at, g) {
        if (/[おご御]/.test(t.charAt(at - 1)) && g[1].length < 2) return; // お子様・ご主人様
        mark(at, g[1]);
      });
    });
    each_(t, SURNAME_RE, function (m, at, g) {
      var name = (g[1] || g[2]).replace(/^[\n。、 ]+/, '');
      if (PLACE_END.test(name)) return;
      mark(at + m.lastIndexOf(name), name);
    });
    each_(t, READING_RE, function (m, at) { mark(at, m); });

    cfg.single = found.filter(function (x) { return new RegExp('^[' + HAN + ']$', 'u').test(x); });
    // 見つけた名前は、敬称のない所でも伏せる。短い名前は、ふつうの言葉と重なるので敬称などがある所だけ
    found.sort(longer_).forEach(function (name) {
      var kana = /^[ぁ-んー]+$/.test(name);
      if (name.length < (kana ? 3 : 2)) return;
      var edge = /^[ァ-ヶー]+$/.test(name) ? /[ァ-ヶー]/ : (/^[A-Za-z .]+$/.test(name) ? /[A-Za-z]/ : null);
      var re = new RegExp(Array.from(name.replace(/\s/g, '')).map(function (c) { return c.replace(/[\\^$.*+?()[\]{}|\/\-]/g, '\\$&'); }).join(' ?'), 'gi');
      each_(t, re, function (m, at) {
        if (edge && (edge.test(t.charAt(at - 1)) || edge.test(t.charAt(at + m.length)))) return;
        add('name', at, at + m.length);
      });
    });
  }

  /** 名前そのものと、名字・下の名前・絵文字などを除いた形。 */
  function parts_(name) {
    var core = name.replace(/[^\p{L}\p{N}ー々 ]/gu, ' ').replace(/ +/g, ' ').trim();
    var list = [name];
    if (core.length > 1) list.push(core);
    var two = core.split(' ');
    var han = new RegExp('^[' + HAN + ']{1,4}$', 'u');
    if (two.length === 2 && two.every(function (x) { return han.test(x); })) {
      list = list.concat(two.filter(function (x) { return x.length > 1 && NOT_WHOLE.indexOf(x) < 0 && !NOT_ENDS.test(x) && !/[部課係室]$/.test(x) && NOT_SENDER.indexOf(x) < 0; }));
    } else if (two.length === 1) {
      var m = new RegExp('^(' + LONG_SURNAMES + ')([' + HAN + ']{1,3})$', 'u').exec(core);
      if (m && !PLACE_END.test(core) && !CALLED_RE.test(core)) list = list.concat(m[2].length > 1 ? [m[1], m[2]] : [m[1]]);
    }
    return list.filter(function (x, i) { return list.indexOf(x) === i; });
  }

  /** 名字で始まる言葉か。1 字の名字は、下の名前が続くときと、時刻の後ろだけ。 */
  function surname_(word, short) {
    if (PLACE_END.test(word) || CALLED_RE.test(word)) return false;
    if (new RegExp('^(?:' + LONG_SURNAMES + ')(?: ?[' + HAN + ']{1,3}| [ぁ-んァ-ヶー]{2,5})?$', 'u').test(word)) return true;
    var two = word.split(' ');
    return SURNAMES.indexOf(two[0]) >= 0 && (two.length === 2 ? GIVEN_RE.test(two[1]) : short === true);
  }

  /** 送った人の名前を見つける。確かでないものは suspects_ で知らせる。 */
  function chat_(t, cfg, found, hide) {
    function allowed(x) { return cfg.allow.indexOf(x.toLowerCase()) >= 0; }
    var tab = false;
    [CHAT_TAB_RE, CHAT_TITLE_RE].forEach(function (re) {
      each_(t, re, function (m, at, g) {
        var name = g[2].trim();
        if (name === '' || /^〔/.test(name) || allowed(name) || NOT_SENDER.indexOf(name) >= 0) return;
        tab = true;
        hide(at + g[1].length, name);
      });
    });
    function sure(x) { return found.indexOf(x) >= 0 || surname_(x, true) || READINGS.indexOf(x) >= 0; }
    var lines = senders_(t, cfg);
    var chat = tab || CHAT_SIGN_RE.test(t) || lines.some(function (x) { return sure(x.first) || sure(x.name); });
    lines.forEach(function (x) {
      if (chat) hide(x.at, x.given && (GIVEN_RE.test(x.given) || found.indexOf(x.given) >= 0) ? x.name : x.first);
    });
    each_(t, ALONE_RE, function (m, at, g) {
      if (!allowed(g[2]) && (surname_(g[2]) || READINGS.indexOf(g[2]) >= 0)) hide(at + g[1].length, g[2]);
    });
  }

  /** 時刻の後ろ・前にある言葉。動画の時間の説明（「0:40 字幕 …」）のこともある。 */
  function senders_(t, cfg) {
    var list = [];
    function put(at, first, given) {
      if ([first, first + ' ' + given].some(function (x) { return NOT_SENDER.indexOf(x) >= 0 || cfg.allow.indexOf(x.toLowerCase()) >= 0; })) return;
      list.push({ at: at, first: first, given: given, name: given ? t.slice(at).match(/^\S+ +\S+/)[0] : first });
    }
    each_(t, CHAT_LINE_RE, function (m, at, g) { put(at + g[1].length, g[2], g[3]); });
    each_(t, CHAT_HEAD_RE, function (m, at, g) {
      var two = g[2].split(' ');
      put(at + g[1].length, two[0], two[1]);
    });
    return list;
  }

  /** 伏せずに残る所にある、名前・生年月日・部屋番号かもしれない所を集める。 */
  function suspects_(t, unit, spans, cfg, out) {
    function put(kind, at, word) {
      if (at < unit.start || at + word.length > unit.end || out[kind].indexOf(word) >= 0 || cfg.allow.indexOf(word.toLowerCase()) >= 0) return;
      if (!spans.some(function (x) { return at < x.end && at + word.length > x.start; })) out[kind].push(word);
    }
    each_(t, BIRTH_SUSPECT_RE, function (m, at, g) {
      // 新しい日付は、予定や締切とみる
      var year = /^(?:19|20)\d\d/.exec(g[2]);
      if (year ? Number(year[0]) <= 2015 : !/^(?:令和|R)/.test(g[2])) put('birth', at + g[1].length, g[2]);
    });
    // 生年月日の話をしている文では、年だけの書き方も知らせる（「1991 年が正しい」）
    if (spans.some(function (x) { return x.kind === 'birth'; })) {
      each_(t, /(?:(?:19\d\d|200\d|201[0-5])|(?:昭和|平成)\s?\d{1,2})\s?年/g, function (m, at) { put('birth', at, m); });
    }
    each_(t, ROOM_SUSPECT_RE, function (m, at) { put('room', at, m); });
    if (!cfg.people) return;
    each_(t, SUSPECT_RE, function (m, at) { put('name', at, m); });
    senders_(t, cfg).forEach(function (x) {
      put('name', x.at, x.first);
      if (x.given && surname_(x.first, true) && NOT_SENDER.indexOf(x.given) < 0) put('name', x.at + x.name.length - x.given.length, x.given);
    });
    // 1 字の名前は、ふつうの言葉と重なるので、敬称などのない所は知らせるだけにする
    cfg.single.forEach(function (name) {
      each_(t, new RegExp('(^|[^' + HAN + '])(' + name + ')(?![' + HAN + '])', 'gu'), function (m, at, g) { put('name', at + g[1].length, name); });
    });
    each_(t, ALONE_RE, function (m, at, g) {
      // ひらがなだけの行は、あいさつが多いので入れない
      if (t.slice(at + m.length).trim() !== '' && NOT_SENDER.indexOf(g[2]) < 0 && !/^[ぁ-んー ]+$/.test(g[2]) && !NOT_ENDS.test(g[2]) && NOT_WHOLE.indexOf(g[2]) < 0) put('name', at + g[1].length, g[2]);
    });
  }

  /** 1 つの単位の中の、伏せる所だけを印に変える。 */
  function hide_(original, map, unit, spans, count) {
    var at = place_(map, unit.start);
    var out = '';
    spans.filter(function (x) { return x.start >= unit.start && x.end <= unit.end; }).sort(function (a, b) { return a.start - b.start; }).forEach(function (x) {
      count[x.kind]++;
      out += original.slice(at, Math.max(at, map.from[x.start])) + '〔' + KINDS[x.kind] + '〕';
      at = map.to[x.end - 1];
    });
    return out + original.slice(at, unit.end === map.text.length ? original.length : place_(map, unit.end));
  }

  /** そろえた文での境目に当たる、元の文の位置。 */
  function place_(map, i) { return i === 0 ? 0 : map.to[i - 1]; }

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
