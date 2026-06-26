/**
 * Audit logging for the trading pipeline.
 *
 * Every alert, decision, risk check and order is appended to an audit trail so
 * there is always a record of *why* the bot did (or didn't) place a trade —
 * the same "show your work" ethos as the rest of Zimm.
 *
 * Two sinks:
 *   - console (human readable, shows up in Railway logs)
 *   - audit-log.jsonl (one JSON object per line, easy to grep / import)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_LOG = path.join(__dirname, "..", "audit-log.jsonl");

// Append one structured event to the audit trail.
export function audit(event, data = {}) {
  const entry = { timestamp: new Date().toISOString(), event, ...data };
  try {
    fs.appendFileSync(AUDIT_LOG, JSON.stringify(entry) + "\n");
  } catch (err) {
    // Never let logging crash the pipeline.
    console.error(`[audit] failed to write log: ${err.message}`);
  }
  return entry;
}

// Lightweight leveled console logger with a consistent prefix.
export const log = {
  info: (...args) => console.log("[zimm]", ...args),
  warn: (...args) => console.warn("[zimm]", ...args),
  error: (...args) => console.error("[zimm]", ...args),
};

export const AUDIT_LOG_PATH = AUDIT_LOG;
