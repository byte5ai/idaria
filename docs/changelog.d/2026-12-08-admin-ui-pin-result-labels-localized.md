### Admin UI: workflow result labels in the reader's language, proxy relay errors

The admin UI pin moves to idaria-admin `ac8a25c8` (idaria-admin#76, #78). Workflow run views resolve the labels of typed action results (summary figures, fields, links) in the reader's language and fall back to English, so a plugin that sends `{ en, de }` labels (ADR 0434) no longer drops the figure or shows a German label in an English UI. The admin proxy drops the `Expect` header and answers a failed relay with a 502 error envelope instead of hanging (idaria-admin#76).
