// Settings stored in chrome.storage.sync, falling back to DEFAULT_CONFIG.
import { DEFAULT_CONFIG, SYNCABLE_QUEUES } from "./sync-core.js";

export async function loadConfig() {
  const { config = {} } = await chrome.storage.sync.get("config");
  return {
    calendarUrl: config.calendarUrl ?? DEFAULT_CONFIG.calendarUrl,
    queueIds: Object.fromEntries(
      SYNCABLE_QUEUES.map((q) => [q, config.queueIds?.[q] ?? DEFAULT_CONFIG.queueIds[q]]),
    ),
  };
}

export async function saveConfig(config) {
  await chrome.storage.sync.set({ config });
}

export async function resetConfig() {
  await chrome.storage.sync.remove("config");
}

/** Host-permission pattern needed to fetch the calendar URL. */
export function calendarOrigin(url) {
  return `${new URL(url).origin}/*`;
}
