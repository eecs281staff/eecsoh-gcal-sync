# Chrome extension

A browser port of `../sync.py`. Same matching rules and half-hour rounding; it
produces the same schedules as the script. Set `CALENDAR_URL` and `QUEUE_IDS`
in `sync-core.js` before use.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `extension/` folder.
3. Pin "EECSOH Calendar Sync" from the extensions menu.

## Use

- **(Re)authenticate** reads the `session` cookie from
  `https://eecsoh.eecs.umich.edu` (log in there as a course admin first) and
  saves it in the extension's local storage. Click it again after logging in
  again or if a sync is rejected with 401/403.
- **Sync** downloads the calendar, builds the next seven days of schedules
  (starting at midnight today, `America/Detroit`), compares them with each
  queue's current schedule, and `PUT`s every queue that changed. The log shows
  `+`/`-` ranges just like the script. If some timed events don't match any
  queue, they are listed and you can skip them and continue, or cancel.

Keep the popup open until the log says `Done.`; closing it stops the sync.

## Files

- `sync-core.js`: calendar expansion and schedule logic (no `chrome.*`, runs under Node).
- `popup.html` / `popup.js`: the UI, cookie handling, and API requests.
- `lib/ical.js`: vendored [ical.js](https://github.com/kewisch/ical.js) 2.1.0 (MPL-2.0) for ICS parsing and recurrence expansion.

`fetch` can't set a `Cookie` header, so during a sync the popup installs a
temporary `declarativeNetRequest` session rule that adds the saved cookie to
the extension's own `PUT`s to `/api/queues/` and removes it afterwards.
