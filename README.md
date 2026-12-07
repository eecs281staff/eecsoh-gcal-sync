# EECSOH GCal Sync

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `extension/` folder.
3. Pin "EECSOH Calendar Sync" from the extensions menu.

## Use

- Click **(Re)authenticate** to copy the `session` cookie from
  `https://eecsoh.eecs.umich.edu` into local storage. Log in there as a course
  admin first. Click it again after you log back in, or if a sync is rejected
  with 401/403.
- Click **Sync** to download the calendar, build the next seven days of
  schedules (starting at midnight today, `America/Detroit`), compare them with
  the current schedule of each queue, and `PUT` every queue that changed.
  Changes are logged as `+`/`-` ranges, just like the script. If some timed
  events don't match any queue, they are listed, and you can skip them and
  continue, or cancel.

> [!IMPORTANT]
> Events with "proffice" in the title or location are ignored.

Keep the popup open until `Done.` appears in the log. If you close it earlier,
you cancel the sync.

## Settings

Click **Settings** in the popup (or right-click the icon → Options):

- **Calendar source**: where events are read from. The default is the public
  iCal URL. You can use a Google Calendar API key instead (see below).
- **Calendar iCal URL**: the public `.ics` address of the calendar (not the
  embed URL). For a calendar outside `calendar.google.com`, you are asked one
  time for permission when you click Save.
- **Queue IDs** for virtual, BBB, UGLI, and Leinweber: the 27-character ID from
  `eecsoh.eecs.umich.edu/queues/<ID>`. If an ID is blank, that queue isn't
  synced and its events are ignored, like proffice events.

Settings are saved with `chrome.storage.sync`. This includes the API key, if
you set one.

### Use a Google Calendar API key (optional)

The iCal URL is the default and needs no setup. If the iCal feed is
rate-limited (HTTP 429), you can read the calendar through the Google Calendar
API instead. The calendar must still be public, because only public calendars
can be read with an API key.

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
7. In the extension settings, select **Google Calendar API key**. Paste the
   calendar ID and the API key, then click **Save**. You are asked one time for
   permission to read `www.googleapis.com`.

Events are then read with `events.list` and `singleEvents=true`, so recurring
events are expanded by Google. The schedule rules are the same as for the iCal
feed.

## Files

- `sync-core.js`: calendar expansion and schedule logic (no `chrome.*`, runs under Node).
- `popup.html` / `popup.js`: the UI, cookie handling, the calendar fetch (iCal
  or Calendar API), and the eecsoh API requests.
- `options.html` / `options.js` / `config.js`: the settings page and stored config.
- `lib/ical.js`: vendored [ical.js](https://github.com/kewisch/ical.js) 2.1.0 (MPL-2.0) for ICS parsing and recurrence expansion.

A `Cookie` header can't be set with `fetch`. During a sync, a temporary
`declarativeNetRequest` session rule is installed to add the saved cookie to
the `PUT` requests to `/api/queues/`. The rule is removed afterwards.

When you open the popup, the latest GitHub release of the repository is
checked, at most once every 6 hours. If its tag is a newer version than
`version` in `manifest.json`, a banner is shown. To publish an update, raise
`version` in `manifest.json` and create a GitHub release with a matching tag
(for example `v1.1.0`).
