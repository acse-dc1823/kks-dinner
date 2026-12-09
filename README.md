# KKS Fitness

Small private site for our fitness challenge: 4 sessions a week, or €10 to the pot.

- **Season 2** (`#week`, `#log`): everyone logs a session with a photo and the sport; the site keeps the weekly tally and the fines. Runs, rides and swims can also carry a distance and a time (`km`, `min` on the session), which feed the leaderboard and stats at the bottom of `#week`. Each session also keeps when its photos were taken (`shots`, read by `exif.js` before the photo is shrunk; nothing else from the metadata is kept). A photo from another day than the session's shows up for admins only, in the account dialog ("Fotos a revisar"); "Visto" sets `shotsOk`.
- **Season 1** (`#s1`): the dinner pot that the first season's fines paid for, plus the weekly log from the spreadsheet.

Everything is encrypted in the browser before it is saved, so this public repo only holds unreadable files:

| What | Where | Opened by |
|---|---|---|
| Logins (one box per person) | `users.enc.json` on `main` | that person's name + password |
| Season 2 log | `s2.enc.json` on `data` | the Season 2 key (inside every login box) |
| Photos | `s2/*.bin` on `photos`: `<id>.bin` + `<id>.t.bin` (thumbnail), extra photos of the same session `<id>-1.bin` … `<id>-3.bin` | the Season 2 key |
| Dinner pot, Season 1 log, GitHub token | `data.enc.json`, `s1log.enc.json` on `data`; `config.enc.json` on `main` | the Season 1 key (old group password, also inside every login box) |

`vendor/heic-to-1.6.7.js` is the unmodified [heic-to](https://www.npmjs.com/package/heic-to) 1.6.7 build (LGPL-3.0, licence next to it). It only loads when someone picks an iPhone HEIC photo in a browser that can't open HEIC itself (Chrome, Firefox, Edge); Safari and the iPhone picker don't need it.
