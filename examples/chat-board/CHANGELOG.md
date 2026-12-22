# CHANGELOG — 見本：チャット → ToDo の表 → カレンダー（chat-board）

版の番号は `main.js` の `CHAT_BOARD_VERSION`。スキーマの版は `CHAT_BOARD_STEPS` の最後の段の番号。

## 0.1.0（未公開）

- 最初の版。偽物のサービスでのテストだけで、実機（GAS・Chatwork・Claude API）ではまだ確かめていない。
- Chatwork の 1 つのグループを 15 分ごとに読み、AI が ToDo の案を作る。人が「反映」を選ぶと表に入る。
- 期限を専用の Google カレンダーに入れる。カレンダー側で日を動かすと、表の期限が直る。
- 「状況」「推移」シートを、画面（Data Studio など）から読む表として書く。
