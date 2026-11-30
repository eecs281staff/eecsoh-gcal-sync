import { QUEUE_ID_PATTERN, QUEUE_TERMS, SYNCABLE_QUEUES } from "./sync-core.js";
import { calendarOrigin, loadConfig, saveConfig } from "./config.js";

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

const selectedSource = () => document.querySelector('input[name="source"]:checked')?.value ?? "ics";
function showSource() {
  const source = selectedSource();
  $("ics-fields").hidden = source !== "ics";
  $("api-fields").hidden = source !== "api";
}
for (const radio of document.querySelectorAll('input[name="source"]')) radio.addEventListener("change", showSource);

async function render() {
  const config = await loadConfig();
  document.querySelector(`input[name="source"][value="${config.source}"]`).checked = true;
  showSource();
  $("calendarUrl").value = config.calendarUrl;
  $("calendarId").value = config.calendarId;
  $("apiKey").value = config.apiKey;
  for (const queue of SYNCABLE_QUEUES) $(`queue-${queue}`).value = config.queueIds[queue];
}

function readForm() {
  const errors = [];
  const source = selectedSource();
  const check = (input, ok, message) => {
    input.classList.toggle("invalid", !ok);
    if (!ok) errors.push(message);
  };
  // Only the selected source's fields are required; the others are kept as typed.
  const calendarUrl = $("calendarUrl").value.trim();
  const calendarId = $("calendarId").value.trim();
  const apiKey = $("apiKey").value.trim();
  let urlOk = false;
  try { urlOk = new URL(calendarUrl).protocol === "https:"; } catch { /* invalid */ }
  check($("calendarUrl"), source !== "ics" || urlOk, "Calendar URL must be an https:// URL.");
  check($("calendarId"), source !== "api" || calendarId !== "", "Enter the calendar ID.");
  check($("apiKey"), source !== "api" || /^\S+$/.test(apiKey), "Enter the API key.");

  const queueIds = {};
  for (const queue of SYNCABLE_QUEUES) {
    const input = $(`queue-${queue}`);
    const id = input.value.trim();
    const ok = id === "" || QUEUE_ID_PATTERN.test(id);
    input.classList.toggle("invalid", !ok);
    if (!ok) errors.push(`${queue}: queue IDs are 27 letters/digits.`);
    queueIds[queue] = id;
  }
  return { config: { source, calendarUrl, calendarId, apiKey, queueIds }, errors };
}

$("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const { config, errors } = readForm();
  if (errors.length) return status(errors.join(" "), "error");

  // Fetching the calendar needs host access to its site. This must run in the
  // click handler (a user gesture) for Chrome to show the permission prompt.
  const origins = [calendarOrigin(config)];
  if (!(await chrome.permissions.contains({ origins })) && !(await chrome.permissions.request({ origins }))) {
    return status(`Not saved: the extension needs permission to read ${origins[0].slice(0, -2)}.`, "error");
  }
  await saveConfig(config);
  status("Saved.", "ok");
});

render();
