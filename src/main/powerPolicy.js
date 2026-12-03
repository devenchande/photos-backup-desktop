'use strict';

// Power-aware backup on laptops (iOS 0.4.1, issue #14):
//
// - "Only while charging": no new upload starts while the computer runs on
//   battery. Uploads already running finish.
// - Keep awake: while uploads run or wait to run, the system is kept from
//   sleeping (the screen may still turn off), the desktop's answer to the iOS
//   app's background keep-alive. Released as soon as nothing can run.
//
// Kept free of Electron so it can be tested; main.js feeds it powerMonitor.

// Why uploads wait for power, or null when they may run. A desktop with no
// battery always reports mains power, so it is never held back.
function chargingReason({ onlyWhileCharging, onBattery }) {
  return onlyWhileCharging && onBattery ? 'Waiting for a charger: Only while charging is on' : null;
}

// Whether the computer should be kept awake for this queue snapshot: some
// upload is running, or one is waiting with nothing but time in its way (a
// rate-limit cooldown or a retry backoff). Paused, stopped or held for the
// daily limit or a charger, the system is free to sleep.
function shouldKeepAwake(snapshot) {
  const counts = snapshot?.counts;
  if (!counts) return false;
  if (counts.active > 0) return true;
  return counts.waiting > 0 && !snapshot.paused && !snapshot.halted && !snapshot.waitReason;
}

module.exports = { chargingReason, shouldKeepAwake };
