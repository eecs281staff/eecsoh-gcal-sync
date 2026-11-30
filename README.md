# EECSOH GCal Sync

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

> [!IMPORTANT]
> Any event whose title or location contains "proffice" are ignored.

Keep the popup open until the log says `Done.`; closing it stops the sync.

## Settings

Click **Settings** in the popup (or right-click the icon → Options):

- **Calendar source**: where the extension reads events from. The default is
  the public iCal URL. You can use a Google Calendar API key instead (see
  below).
- **Calendar iCal URL**: the calendar's public `.ics` address (not the embed
  URL). Calendars outside `calendar.google.com` trigger a one-time permission
  prompt on Save.
- **Queue IDs** for virtual, BBB, UGLI, and Leinweber: the 27-character ID from
  `eecsoh.eecs.umich.edu/queues/<ID>`. A blank ID means that queue isn't synced;
  its events are ignored, like proffice.

Settings are saved with `chrome.storage.sync`. This includes the API key, if
you set one.

### Use a Google Calendar API key (optional)

The iCal URL is the default and needs no setup. If Google rate-limits the iCal
feed (HTTP 429), you can read the calendar through the Google Calendar API
instead. The calendar must still be public, because an API key can only read
public calendars.

1. Open the [Google Cloud console](https://console.cloud.google.com/). Create a
   project, or select one.
2. Go to **APIs & Services → Library**. Find **Google Calendar API** and click
   **Enable**.
3. Go to **APIs & Services → Credentials**. Click **Create credentials → API
   key**.
4. Click the new key to edit it. Under **API restrictions**, select **Restrict
   key** and choose **Google Calendar API**. Click **Save**.
5. In Google Calendar, open **Settings** and select the calendar. Under
   **Integrate calendar**, copy the **Calendar ID**.
6. On the same page, under **Access permissions for events**, make sure
   **Make available to public** is on.
7. In the extension's settings, select **Google Calendar API key**. Paste the
   calendar ID and the API key, then click **Save**. Chrome asks one time for
   permission to read `www.googleapis.com`.

The sync then calls `events.list` with `singleEvents=true`, so Google expands
recurring events. The schedule rules are the same as for the iCal feed.

## Files

- `sync-core.js`: calendar expansion and schedule logic (no `chrome.*`, runs under Node).
- `popup.html` / `popup.js`: the UI, cookie handling, the calendar fetch (iCal
  or Calendar API), and the eecsoh API requests.
- `options.html` / `options.js` / `config.js`: the settings page and stored config.
- `lib/ical.js`: vendored [ical.js](https://github.com/kewisch/ical.js) 2.1.0 (MPL-2.0) for ICS parsing and recurrence expansion.

`fetch` can't set a `Cookie` header, so during a sync the popup installs a
temporary `declarativeNetRequest` session rule that adds the saved cookie to
the extension's own `PUT`s to `/api/queues/` and removes it afterwards.

When the popup opens, it checks the repository's latest GitHub release (at
most every 6 hours) and shows a banner if the release's tag is a newer version
than `version` in `manifest.json`. To publish an update, raise `version` in
`manifest.json` and create a GitHub release with a matching tag (for example
`v1.1.0`).
