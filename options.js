import { QUEUE_ID_PATTERN, QUEUE_TERMS, SYNCABLE_QUEUES } from "./sync-core.js";
import { calendarOrigin, loadConfig, resetConfig, saveConfig } from "./config.js";

const $ = (id) => document.getElementById(id);
const status = (text, cls = "") => { $("status").textContent = text; $("status").className = cls; };

for (const queue of SYNCABLE_QUEUES) {
  const label = document.createElement("label");
  label.htmlFor = `queue-${queue}`;
  label.textContent = `${queue} (events containing: ${QUEUE_TERMS[queue].join(", ")})`;
  const input = document.createElement("input");
  input.id = `queue-${queue}`;
  input.spellcheck = false;
  $("queues").append(label, input);
}

async function render() {
  const config = await loadConfig();
  $("calendarUrl").value = config.calendarUrl;
  for (const queue of SYNCABLE_QUEUES) $(`queue-${queue}`).value = config.queueIds[queue];
}

function readForm() {
  const errors = [];
  const urlInput = $("calendarUrl");
  const calendarUrl = urlInput.value.trim();
  let urlOk = false;
  try { urlOk = new URL(calendarUrl).protocol === "https:"; } catch { /* invalid */ }
  urlInput.classList.toggle("invalid", !urlOk);
  if (!urlOk) errors.push("Calendar URL must be an https:// URL.");

  const queueIds = {};
  for (const queue of SYNCABLE_QUEUES) {
    const input = $(`queue-${queue}`);
    const id = input.value.trim();
    const ok = id === "" || QUEUE_ID_PATTERN.test(id);
    input.classList.toggle("invalid", !ok);
    if (!ok) errors.push(`${queue}: queue IDs are 27 letters/digits.`);
    queueIds[queue] = id;
  }
  return { config: { calendarUrl, queueIds }, errors };
}

$("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const { config, errors } = readForm();
  if (errors.length) return status(errors.join(" "), "error");

  // Fetching the calendar needs host access to its site. This must run in the
  // click handler (a user gesture) for Chrome to show the permission prompt.
  const origins = [calendarOrigin(config.calendarUrl)];
  if (!(await chrome.permissions.contains({ origins })) && !(await chrome.permissions.request({ origins }))) {
    return status(`Not saved: the extension needs permission to read ${new URL(config.calendarUrl).origin}.`, "error");
  }
  await saveConfig(config);
  status("Saved.", "ok");
});

$("reset").addEventListener("click", async () => {
  await resetConfig();
  await render();
  readForm();
  status("Restored defaults.", "ok");
});

render();
