// Settings stored in chrome.storage.sync, falling back to DEFAULT_CONFIG.
import { DEFAULT_CONFIG, GCAL_API, SYNCABLE_QUEUES } from "./sync-core.js";

export async function loadConfig() {
  const { config = {} } = await chrome.storage.sync.get("config");
  return {
    source: config.source === "api" ? "api" : DEFAULT_CONFIG.source,
    calendarUrl: config.calendarUrl ?? DEFAULT_CONFIG.calendarUrl,
    calendarId: config.calendarId ?? DEFAULT_CONFIG.calendarId,
    apiKey: config.apiKey ?? DEFAULT_CONFIG.apiKey,
    queueIds: Object.fromEntries(
      SYNCABLE_QUEUES.map((q) => [q, config.queueIds?.[q] ?? DEFAULT_CONFIG.queueIds[q]]),
    ),
  };
}

export async function saveConfig(config) {
  await chrome.storage.sync.set({ config });
}

/** Host-permission pattern needed to read the calendar for this config. */
export function calendarOrigin(config) {
  return `${new URL(config.source === "api" ? GCAL_API : config.calendarUrl).origin}/*`;
}
