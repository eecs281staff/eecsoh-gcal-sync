import { API_URL, GCAL_API, SyncError, buildSchedules, buildSchedulesFromApi, compareVersions, describeChanges, syncWindow } from "./sync-core.js";
import { calendarOrigin, loadConfig } from "./config.js";

const SITE = "https://eecsoh.eecs.umich.edu";
const COOKIE_RULE_ID = 1;
const RELEASES_API = "https://api.github.com/repos/eecs281staff/eecsoh-gcal-sync/releases/latest";
const RELEASE_CHECK_MS = 6 * 60 * 60 * 1000; // GitHub allows 60 unauthenticated requests/hour

const $ = (id) => document.getElementById(id);
const log = (text, cls) => {
  const line = document.createElement("div");
  line.textContent = text;
  if (cls) line.className = cls;
  $("log").append(line);
  $("log").scrollTop = $("log").scrollHeight;
};
const setBusy = (busy) => { $("authenticate").disabled = $("sync").disabled = busy; };

// ---- Authentication ----------------------------------------------------------

async function showAuthStatus() {
  const { session, savedAt } = await chrome.storage.local.get(["session", "savedAt"]);
  const el = $("auth");
  if (session) {
    el.textContent = `Authenticated (cookie saved ${new Date(savedAt).toLocaleString()})`;
    el.className = "ok";
  } else {
    el.textContent = "Not authenticated. Log in to eecsoh, then click (Re)authenticate.";
    el.className = "bad";
  }
}

async function authenticate() {
  const cookie = await chrome.cookies.get({ url: SITE, name: "session" });
  if (!cookie) {
    await chrome.storage.local.remove(["session", "savedAt"]);
    log(`No session cookie found. Log in at ${SITE} first, then try again.`, "error");
    chrome.tabs.create({ url: SITE });
  } else {
    await chrome.storage.local.set({ session: cookie.value, savedAt: Date.now() });
    log("Saved the eecsoh session cookie.");
  }
  await showAuthStatus();
}

/**
 * fetch() cannot set a Cookie header, so a temporary declarativeNetRequest rule
 * attaches the saved session cookie to this extension's schedule PUTs.
 */
async function withSessionCookie(session, fn) {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [COOKIE_RULE_ID],
    addRules: [{
      id: COOKIE_RULE_ID,
      action: {
        type: "modifyHeaders",
        requestHeaders: [{ header: "Cookie", operation: "set", value: `session=${session}` }],
      },
      condition: {
        urlFilter: `|${SITE}/api/queues/`,
        requestMethods: ["put"],
        initiatorDomains: [chrome.runtime.id], // only requests this extension makes
        tabIds: [chrome.tabs.TAB_ID_NONE], // and not from site tabs
        resourceTypes: ["xmlhttprequest"],
      },
    }],
  });
  try {
    return await fn();
  } finally {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [COOKIE_RULE_ID] });
  }
}

// ---- Sync --------------------------------------------------------------------

/** fetch() that backs off when Google rate-limits the request (429). */
async function fetchWithBackoff(url, what) {
  let response;
  for (const delay of [5, 15, 45, 0]) {
    response = await fetch(url, { cache: "no-store" });
    if (response.status !== 429 || !delay) break;
    const wait = Number(response.headers.get("Retry-After")) || delay;
    log(`${what} is rate-limited (429); retrying in ${wait}s...`);
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
  if (response.status === 429) throw new SyncError(`Google is still rate-limiting the ${what.toLowerCase()} (429); try again in a few minutes`);
  return response;
}

async function checkPermission(config) {
  const origin = calendarOrigin(config);
  if (!(await chrome.permissions.contains({ origins: [origin] }))) {
    throw new SyncError(`No permission to read ${origin.slice(0, -2)}. Open Settings and click Save to grant it.`);
  }
}

/** Schedules from the public iCal feed. */
async function schedulesFromIcs(config, queues) {
  await checkPermission(config);
  const response = await fetchWithBackoff(config.calendarUrl, "Calendar feed");
  if (!response.ok) throw new SyncError(`Calendar fetch failed: HTTP ${response.status}`);
  return buildSchedules(await response.text(), queues);
}

/** Schedules from the Google Calendar API (events.list with an API key). */
async function schedulesFromApi(config, queues) {
  await checkPermission(config);
  const { startMs, endMs } = syncWindow();
  const items = [];
  let pageToken;
  do {
    const url = new URL(`${GCAL_API}/calendars/${encodeURIComponent(config.calendarId)}/events`);
    url.search = new URLSearchParams({
      key: config.apiKey,
      timeMin: new Date(startMs).toISOString(),
      timeMax: new Date(endMs).toISOString(),
      singleEvents: "true",
      maxResults: "2500",
      fields: "nextPageToken,items(status,summary,location,start,end)",
      ...(pageToken && { pageToken }),
    });
    const response = await fetchWithBackoff(url, "Calendar API");
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = body.error?.message ? `: ${body.error.message}` : "";
      const hint = response.status === 404 ? " Check the calendar ID, and make sure the calendar is public." : "";
      throw new SyncError(`Calendar API request failed (HTTP ${response.status})${reason}.${hint}`);
    }
    items.push(...(body.items ?? []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  return buildSchedulesFromApi(items, queues);
}

/** Resolve true if the user chooses to skip the unmatched events. */
function askSkip(unmatched) {
  const seen = new Set();
  $("unmatched").replaceChildren(...unmatched.flatMap(({ title, when }) => {
    const key = `${title} (${when})`;
    if (seen.has(key)) return [];
    seen.add(key);
    const li = document.createElement("li");
    li.textContent = key;
    return [li];
  }));
  $("prompt").hidden = false;
  return new Promise((resolve) => {
    const done = (answer) => { $("prompt").hidden = true; resolve(answer); };
    $("skip").onclick = () => done(true);
    $("cancel").onclick = () => done(false);
  });
}

async function sync() {
  const { session } = await chrome.storage.local.get("session");
  if (!session) throw new SyncError("Not authenticated. Click (Re)authenticate first.");

  const config = await loadConfig();
  const { queueIds } = config;
  if (config.source === "api") {
    if (!config.calendarId || !config.apiKey) throw new SyncError("The calendar ID or API key is missing. Add them in Settings.");
  } else if (!config.calendarUrl) {
    throw new SyncError("No calendar URL is configured. Add it in Settings.");
  }
  const queues = Object.keys(queueIds).filter((q) => queueIds[q]);
  if (!queues.length) throw new SyncError("No queue IDs are configured. Add them in Settings.");

  log(config.source === "api" ? "Fetching events from the Calendar API..." : "Fetching calendar...");
  const { schedules, unmatched } = config.source === "api"
    ? await schedulesFromApi(config, queues)
    : await schedulesFromIcs(config, queues);
  if (unmatched.length && !(await askSkip(unmatched))) {
    throw new SyncError(`Calendar event "${unmatched[0].title}" does not match any queue`);
  }

  await withSessionCookie(session, async () => {
    for (const [queue, desired] of Object.entries(schedules)) {
      const url = API_URL(queueIds[queue]);
      const current = await fetch(url, { credentials: "omit", cache: "no-store" });
      if (!current.ok) throw new SyncError(`GET ${url} failed: HTTP ${current.status}`);
      const changes = describeChanges(await current.json(), desired);
      if (!changes.length) {
        log(`UNCHANGED ${queue}`);
        continue;
      }
      log(`UPDATING ${queue}:\n${changes.map((c) => `  ${c}`).join("\n")}`);
      const put = await fetch(url, {
        method: "PUT",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(desired),
      });
      if (put.status === 401 || put.status === 403) {
        throw new SyncError(`PUT ${url} was rejected (HTTP ${put.status}). Log in to eecsoh as a course admin and click (Re)authenticate.`);
      }
      if (!put.ok) throw new SyncError(`PUT ${url} failed: HTTP ${put.status}`);
    }
  });
  log("Done.");
}

// ---- Update check ------------------------------------------------------------

/** The latest GitHub release as {version, url}, cached for RELEASE_CHECK_MS. */
async function latestRelease() {
  const { release } = await chrome.storage.local.get("release");
  if (release && Date.now() - release.checkedAt < RELEASE_CHECK_MS) return release;
  const response = await fetch(RELEASES_API, {
    cache: "no-store",
    credentials: "omit",
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error(`GitHub releases: HTTP ${response.status}`);
  const { tag_name, html_url } = await response.json();
  const fresh = { version: tag_name, url: html_url, checkedAt: Date.now() };
  await chrome.storage.local.set({ release: fresh });
  return fresh;
}

/** Show a banner when a newer release than the installed version exists. */
async function checkForUpdate() {
  try {
    const { version, url } = await latestRelease();
    const installed = chrome.runtime.getManifest().version;
    if (!version || compareVersions(version, installed) <= 0) return;
    $("update-text").textContent = `Version ${version.replace(/^v/i, "")} is available (you have ${installed}).`;
    $("update-link").onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url }); };
    $("update").hidden = false;
  } catch (e) {
    console.warn("Update check failed:", e); // offline, rate-limited, or no releases yet
  }
}

// ---- Wiring ------------------------------------------------------------------

function run(fn) {
  return async () => {
    setBusy(true);
    $("log").replaceChildren();
    try {
      await fn();
    } catch (e) {
      log(e instanceof SyncError ? e.message : `Error: ${e.message ?? e}`, "error");
      if (!(e instanceof SyncError)) console.error(e);
    } finally {
      setBusy(false);
    }
  };
}

$("authenticate").addEventListener("click", run(authenticate));
$("sync").addEventListener("click", run(sync));
$("settings").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
showAuthStatus();
checkForUpdate();
