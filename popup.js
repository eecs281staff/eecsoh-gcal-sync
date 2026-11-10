import { API_URL, SyncError, buildSchedules, describeChanges } from "./sync-core.js";
import { calendarOrigin, loadConfig } from "./config.js";

const SITE = "https://eecsoh.eecs.umich.edu";
const COOKIE_RULE_ID = 1;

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
        tabIds: [chrome.tabs.TAB_ID_NONE], // only requests from extension pages, not site tabs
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

async function fetchCalendar(calendarUrl) {
  if (!(await chrome.permissions.contains({ origins: [calendarOrigin(calendarUrl)] }))) {
    throw new SyncError(`No permission to read ${new URL(calendarUrl).origin}. Open Settings and click Save to grant it.`);
  }
  // Back off when Google rate-limits the feed (429).
  let response;
  for (const delay of [5, 15, 45, 0]) {
    response = await fetch(calendarUrl, { cache: "no-store" });
    if (response.status !== 429 || !delay) break;
    const wait = Number(response.headers.get("Retry-After")) || delay;
    log(`Calendar feed is rate-limited (429); retrying in ${wait}s...`);
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
  if (response.status === 429) throw new SyncError("Google is still rate-limiting the calendar feed (429); try again in a few minutes");
  if (!response.ok) throw new SyncError(`Calendar fetch failed: HTTP ${response.status}`);
  return response.text();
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

  const { calendarUrl, queueIds } = await loadConfig();
  if (!calendarUrl) throw new SyncError("No calendar URL is configured. Add it in Settings.");
  const queues = Object.keys(queueIds).filter((q) => queueIds[q]);
  if (!queues.length) throw new SyncError("No queue IDs are configured. Add them in Settings.");

  log("Fetching calendar...");
  const { schedules, unmatched } = buildSchedules(await fetchCalendar(calendarUrl), queues);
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
