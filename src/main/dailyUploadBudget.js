'use strict';

// The daily upload limit (iOS 0.4.1, issue #14): once this many bytes have
// gone up on the current local calendar day, no new upload starts until
// tomorrow. Uploads already running finish.
//
// Unlike iOS, which adds a file's size when it finishes, this counts the
// bytes actually sent, as they are sent: an upload that fails half way still
// used that data. Files Google already had send nothing and cost nothing.

const fs = require('fs');
const path = require('path');

// Settings choices; 0 turns the limit off. Decimal units, as file sizes are
// shown in Explorer / Finder ("1 GB" = 1,000,000,000 bytes).
const LIMIT_CHOICES = [0, 500e6, 1e9, 2e9, 5e9, 10e9];
// Usage is written at most this often while bytes stream, and on quit.
const SAVE_DELAY_MS = 2000;

function dayKey(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatDecimalBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value >= 1e9) return `${+(value / 1e9).toFixed(value >= 10e9 ? 0 : 1)} GB`;
  if (value >= 1e6) return `${Math.round(value / 1e6)} MB`;
  if (value >= 1e3) return `${Math.round(value / 1e3)} KB`;
  return `${Math.round(value)} B`;
}

const limitLabel = (bytes) => (bytes > 0 ? formatDecimalBytes(bytes) : 'Off');

// Why uploads wait, or null when the limit allows them.
function limitReason(limitBytes, usedBytes) {
  if (!(limitBytes > 0) || usedBytes < limitBytes) return null;
  return `Daily upload limit reached (${formatDecimalBytes(limitBytes)}); uploads continue tomorrow`;
}

class DailyUploadTracker {
  constructor(filePath, { now = () => new Date() } = {}) {
    this.filePath = filePath;
    this.now = now;
    this.saveTimer = null;
    this.day = dayKey(now());
    this.bytes = 0;
    try {
      const stored = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (stored.day === this.day && Number.isFinite(stored.bytes) && stored.bytes > 0) this.bytes = stored.bytes;
    } catch { /* none yet, or unreadable: today starts at zero */ }
  }

  // A new local day starts the count again.
  rollOver() {
    const today = dayKey(this.now());
    if (today === this.day) return;
    this.day = today;
    this.bytes = 0;
    this.scheduleSave();
  }

  usedToday() {
    this.rollOver();
    return this.bytes;
  }

  record(bytes) {
    if (!(bytes > 0)) return;
    this.rollOver();
    this.bytes += bytes;
    this.scheduleSave();
  }

  // Milliseconds until the next local midnight, when the count resets.
  msUntilNextDay() {
    const now = this.now();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return Math.max(0, midnight - now);
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  // Written atomically, so a crash mid-write cannot leave a torn file.
  flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const temp = `${this.filePath}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ day: this.day, bytes: this.bytes }));
      fs.renameSync(temp, this.filePath);
    } catch { /* the in-memory count still holds for this session */ }
  }
}

module.exports = { DailyUploadTracker, LIMIT_CHOICES, dayKey, formatDecimalBytes, limitLabel, limitReason };
