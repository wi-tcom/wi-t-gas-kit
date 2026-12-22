# Example: chat → to-do sheet → calendar

[日本語](README.md)

Reads one Chatwork room every 15 minutes. Claude drafts "who acts next, what, by when". Nothing changes in the to-do sheet until a person picks 「反映」 (apply). Due dates then go to a dedicated Google Calendar.

**Status: 0.6.0. Verified on real GAS on 2026-12-22: setup, migration, reading from Chatwork, the 15-minute scheduled run (once), long messages and emoji-only replies, the exclusion log, applying drafts, adding calendar events, sending sample reminder mails, reading handover stages and what is still missing, and the Data Studio pages. Reminder mails sent automatically at the set time, and moving an event on the calendar side, are not yet verified on real GAS.**

- Setup: build with `npm run example:build -- chat-board`, add the files to a sheet-bound script, and put `CLAUDE_API_KEY` and `CHATWORK_TOKEN` in Script Properties. Then run the menu items in order: prepare, try the sample chat, fill in the settings sheet, start.
- Sent to the AI: display names and text of messages after the start date, and open to-dos. Not sent: messages containing the blocked words, quotes, attachments. E-mail addresses, phone numbers and URLs are masked. Filtering is by fixed words, so get the room members' consent first.
- Message text is never stored in the sheet or the run log.
- The 「除外の記録」 sheet logs, per message, whether it was blocked, masked or passed as is, with the reason and counts, but no text.
- Limits: the latest 100 messages per read. A possible gap is noted in the run log. Drafts can be wrong; open the linked message before applying.
- Scopes and reasons are listed in `main.js` (`CHAT_BOARD_SCOPES`).

## Handover rules

Write the workflow in the "受け渡し" sheet, one stage per row: who hands over, who receives, what, a guide in days, and what must be ready before moving on (one item per line). The board then shows progress (e.g. 2/5) and what is still missing. The AI only marks an item as ready when the chat clearly says so.

## Reminder mails (off by default)

Set "リマインドを送る" to はい and fill in the "連絡先" sheet. Each person gets at most one friendly mail per working day: two days before the due date (configurable), on the day, and once after it. Mail is sent only on working days between the set hour and 19:00. While "試しの宛先" is filled in, every mail goes only to that address. Message reactions are not read; emoji-only messages never complete a task.

© 2026 wi-t.com Inc.
