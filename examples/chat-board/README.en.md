# Example: chat → to-do sheet → calendar

[日本語](README.md)

Reads one Chatwork room every 15 minutes. Claude drafts "who acts next, what, by when". Nothing changes in the to-do sheet until a person picks 「反映」 (apply). Due dates then go to a dedicated Google Calendar.

**Status: 0.4.0. Verified on real GAS on 2026-12-22: setup, migration, sample chat via the Claude API, the exclusion log, applying drafts, the day counts in 状況 and 注目トップ10, the Data Studio pages, and creating and removing calendar events. Reading from Chatwork and the scheduled run are not yet verified.**

- Setup: build with `npm run example:build -- chat-board`, add the files to a sheet-bound script, and put `CLAUDE_API_KEY` and `CHATWORK_TOKEN` in Script Properties. Then run the menu items in order: prepare, try the sample chat, fill in the settings sheet, start.
- Sent to the AI: display names and text of messages after the start date, and open to-dos. Not sent: messages containing the blocked words, quotes, attachments. E-mail addresses, phone numbers and URLs are masked. Filtering is by fixed words, so get the room members' consent first.
- Message text is never stored in the sheet or the run log.
- The 「除外の記録」 sheet logs, per message, whether it was blocked, masked or passed as is, with the reason and counts, but no text.
- Limits: the latest 100 messages per read. A possible gap is noted in the run log. Drafts can be wrong; open the linked message before applying.
- Scopes and reasons are listed in `main.js` (`CHAT_BOARD_SCOPES`).

© 2026 wi-t.com Inc.
