'use strict';

// Renderer state + IPC glue. No framework — the whole UI is a few lists that
// re-render from the snapshots the main process pushes.

const els = {
  warningBanner: document.getElementById('warningBanner'),
  onboarding: document.getElementById('onboarding'),
  dashboard: document.getElementById('dashboard'),
  accountBadge: document.getElementById('accountBadge'),
  connectButton: document.getElementById('connectButton'),
  connectError: document.getElementById('connectError'),
  folderList: document.getElementById('folderList'),
  noFolders: document.getElementById('noFolders'),
  addFolderButton: document.getElementById('addFolderButton'),
  uploadPhotosButton: document.getElementById('uploadPhotosButton'),
  albumsFromFoldersToggle: document.getElementById('albumsFromFoldersToggle'),
  dropOverlay: document.getElementById('dropOverlay'),
  backupButton: document.getElementById('backupButton'),
  recheckButton: document.getElementById('recheckButton'),
  pauseButton: document.getElementById('pauseButton'),
  cancelButton: document.getElementById('cancelButton'),
  retryButton: document.getElementById('retryButton'),
  storageSaverToggle: document.getElementById('storageSaverToggle'),
  useQuotaToggle: document.getElementById('useQuotaToggle'),
  dateFromFilenameToggle: document.getElementById('dateFromFilenameToggle'),
  allowReuploadToggle: document.getElementById('allowReuploadToggle'),
  livePhotosToggle: document.getElementById('livePhotosToggle'),
  reuploadButton: document.getElementById('reuploadButton'),
  reuploadFilesButton: document.getElementById('reuploadFilesButton'),
  moreRows: document.getElementById('moreRows'),
  concurrencySelect: document.getElementById('concurrencySelect'),
  mediaFilterSelect: document.getElementById('mediaFilterSelect'),
  fromDateToggle: document.getElementById('fromDateToggle'),
  fromDateInput: document.getElementById('fromDateInput'),
  dailyLimitSelect: document.getElementById('dailyLimitSelect'),
  onlyWhileChargingToggle: document.getElementById('onlyWhileChargingToggle'),
  keepAwakeToggle: document.getElementById('keepAwakeToggle'),
  dailyUsage: document.getElementById('dailyUsage'),
  summary: document.getElementById('summary'),
  scanNote: document.getElementById('scanNote'),
  uploadList: document.getElementById('uploadList'),
  emptyQueue: document.getElementById('emptyQueue'),
  disconnectButton: document.getElementById('disconnectButton'),
  copyDiagnosticsButton: document.getElementById('copyDiagnosticsButton'),
  filters: [...document.querySelectorAll('.filter')],
};

const state = {
  account: { status: 'disconnected' },
  settings: {
    folders: [], storageSaver: false, useQuota: false, dateFromFilename: true, albumsFromFolders: true,
    allowReupload: false, livePhotos: true, concurrency: 2, mediaFilter: 'all', fromDateEnabled: false,
    fromDate: null, dailyUploadLimitBytes: 0, onlyWhileCharging: false, keepAwake: true,
  },
  uploadedToday: 0,
  snapshot: null,
  filter: 'all',
};

const STATUS_LABELS = {
  waiting: 'Waiting',
  exporting: 'Preparing',
  hashing: 'Hashing',
  checkingDuplicate: 'Checking duplicates',
  preparing: 'Preparing',
  sending: 'Uploading',
  finalizing: 'Finalizing',
  addingToAlbum: 'Adding to album',
  uploaded: 'Uploaded',
  alreadyBackedUp: 'Already in Google Photos',
  failed: 'Failed',
  cancelled: 'Cancelled',
};
const ACTIVE = new Set(['hashing', 'checkingDuplicate', 'preparing', 'sending', 'finalizing', 'addingToAlbum']);

// Decimal units, matching the limit choices (1 GB = 1,000,000,000 bytes).
function formatDecimal(n) {
  const value = Math.max(0, Number(n) || 0);
  if (value >= 1e9) return `${+(value / 1e9).toFixed(value >= 10e9 ? 0 : 1)} GB`;
  if (value >= 1e6) return `${Math.round(value / 1e6)} MB`;
  if (value >= 1e3) return `${Math.round(value / 1e3)} KB`;
  return `${Math.round(value)} B`;
}

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function render() {
  const connected = state.account.status === 'connected';
  els.onboarding.classList.toggle('hidden', connected);
  els.dashboard.classList.toggle('hidden', !connected);
  els.disconnectButton.classList.toggle('hidden', !connected);

  els.accountBadge.classList.toggle('hidden', !connected);
  if (connected) {
    els.accountBadge.innerHTML =
      `<span class="dot ${state.account.validated ? 'ok' : 'warn'}"></span>${state.account.email || 'Connected'}`;
  }

  // Folders
  const folders = state.settings.folders || [];
  els.noFolders.classList.toggle('hidden', folders.length > 0);
  els.folderList.innerHTML = '';
  for (const folder of folders) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = folder;
    name.title = folder;
    const remove = document.createElement('button');
    remove.className = 'secondary remove';
    remove.textContent = 'Remove';
    remove.onclick = async () => {
      state.settings = await window.photosBackup.removeFolder(folder);
      render();
    };
    li.append(name, remove);
    els.folderList.append(li);
  }

  els.storageSaverToggle.checked = !!state.settings.storageSaver;
  els.useQuotaToggle.checked = !!state.settings.useQuota;
  els.dateFromFilenameToggle.checked = !!state.settings.dateFromFilename;
  els.albumsFromFoldersToggle.checked = !!state.settings.albumsFromFolders;
  els.allowReuploadToggle.checked = !!state.settings.allowReupload;
  els.livePhotosToggle.checked = !!state.settings.livePhotos;
  // Re-upload only helps uploads that go up under the quota-free profile.
  for (const [button, what] of [[els.reuploadFilesButton, 'photos and videos'], [els.reuploadButton, 'a folder']]) {
    button.classList.toggle('hidden', !state.settings.allowReupload);
    button.disabled = !!state.settings.useQuota;
    button.title = state.settings.useQuota
      ? 'Turn off Count against storage quota first: re-uploading under it would still use your storage.'
      : `Upload ${what} again, including files already in Google Photos.`;
  }
  els.concurrencySelect.value = String(state.settings.concurrency || 2);

  // What to back up and when
  els.mediaFilterSelect.value = state.settings.mediaFilter || 'all';
  els.fromDateToggle.checked = !!state.settings.fromDateEnabled;
  els.fromDateInput.disabled = !state.settings.fromDateEnabled;
  els.fromDateInput.max = todayKey();
  if (document.activeElement !== els.fromDateInput) els.fromDateInput.value = state.settings.fromDate || '';
  els.dailyLimitSelect.value = String(state.settings.dailyUploadLimitBytes || 0);
  els.onlyWhileChargingToggle.checked = !!state.settings.onlyWhileCharging;
  els.keepAwakeToggle.checked = !!state.settings.keepAwake;
  const limit = Number(state.settings.dailyUploadLimitBytes) || 0;
  const used = Number(state.uploadedToday) || 0;
  els.dailyUsage.classList.toggle('hidden', !limit && !used);
  els.dailyUsage.textContent = limit
    ? `Uploaded today: ${formatDecimal(used)} of ${formatDecimal(limit)}.`
    : `Uploaded today: ${formatDecimal(used)}.`;

  // Queue controls
  const snapshot = state.snapshot;
  const counts = snapshot?.counts;
  const hasActive = !!counts && (counts.active > 0 || counts.waiting > 0);
  const hasFailed = !!counts && counts.failed > 0;
  const hasCancelled = !!counts && counts.cancelled > 0;
  const paused = !!snapshot?.paused;
  const halted = !!snapshot?.halted;
  const cooling = !!snapshot && snapshot.cooldownRemainingMs > 0;
  els.backupButton.disabled = hasActive;
  els.pauseButton.disabled = !hasActive || paused;
  els.cancelButton.disabled = !hasActive && !(counts && counts.waiting > 0);
  // Retry re-queues both failed and cancelled rows.
  els.retryButton.disabled = !hasFailed && !hasCancelled && !halted;
  els.pauseButton.textContent = paused ? 'Resume' : 'Pause';

  // Halt / cooldown notes
  const queueHasWork = !!counts && (counts.active > 0 || counts.waiting > 0);
  if (halted) {
    showNote(`Stopped: ${snapshot.halted} — free up space or reconnect the account, then press Retry failed.`);
  } else if (snapshot?.waitReason && queueHasWork) {
    showNote(`${snapshot.waitReason}.`, true);
  } else if (cooling && queueHasWork) {
    showNote(`${snapshot.cooldownReason} (resuming in ${Math.ceil(snapshot.cooldownRemainingMs / 1000)}s).`, true);
  }

  // Summary chips — cancelled included so the numbers always add up.
  els.summary.innerHTML = '';
  if (counts) {
    const defs = [
      ['Total', counts.total],
      ['In progress', counts.active],
      ['Uploaded', counts.uploaded],
      ['Already backed up', counts.alreadyBackedUp],
      ['Waiting', counts.waiting],
      ['Failed', counts.failed],
      ['Cancelled', counts.cancelled],
    ];
    for (const [label, value] of defs) {
      if (label === 'Cancelled' && value === 0) continue;
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = `${value} ${label.toLowerCase()}`;
      els.summary.append(chip);
    }
  }

  // Upload list
  const items = snapshot?.items || [];
  const filtered = state.filter === 'all' ? items
    : state.filter === 'active' ? items.filter((i) => ACTIVE.has(i.status) || i.status === 'waiting')
    : state.filter === 'uploaded' ? items.filter((i) => i.status === 'uploaded' || i.status === 'alreadyBackedUp')
    : items.filter((i) => i.status === 'failed' || i.status === 'cancelled');
  els.emptyQueue.classList.toggle('hidden', filtered.length > 0);
  els.uploadList.innerHTML = '';
  const shown = filtered.slice(0, 400);
  for (const item of shown) {
    els.uploadList.append(renderItem(item));
  }
  // A large queue arrives as a window of rows; say how many are left out.
  const inFilter = !counts ? 0
    : state.filter === 'all' ? counts.total
    : state.filter === 'active' ? counts.active + counts.waiting
    : state.filter === 'uploaded' ? counts.uploaded + counts.alreadyBackedUp
    : counts.failed + counts.cancelled;
  const hidden = Math.max(0, inFilter - shown.length);
  els.moreRows.classList.toggle('hidden', hidden === 0);
  els.moreRows.textContent = hidden
    ? `${hidden.toLocaleString()} more not shown: running files, the next ones waiting and the latest finished are listed.`
    : '';
}

function showNote(text, sticky = false) {
  els.scanNote.textContent = text;
  els.scanNote.classList.remove('hidden');
  if (sticky) {
    els.scanNote.dataset.sticky = '1';
    clearTimeout(showNote.timer);
  } else {
    delete els.scanNote.dataset.sticky;
    clearTimeout(showNote.timer);
    showNote.timer = setTimeout(() => {
      if (els.scanNote.dataset.sticky !== '1') els.scanNote.classList.add('hidden');
    }, 12000);
  }
}

function renderItem(item) {
  const li = document.createElement('li');

  const row1 = document.createElement('div');
  row1.className = 'row1';
  const name = document.createElement('span');
  name.className = 'filename';
  // A Live Photo row stands for its photo and its video.
  name.textContent = item.motionFilename ? `${item.filename} + ${item.motionFilename} (Live Photo)` : item.filename;
  name.title = item.path;
  const status = document.createElement('span');
  status.className = `status ${item.status}`;
  status.textContent = STATUS_LABELS[item.status] || item.status;
  row1.append(name, status);

  const dirname = document.createElement('div');
  dirname.className = 'dirname';
  dirname.textContent = `${item.path} · ${formatBytes(item.size)}`;

  li.append(row1, dirname);

  if (item.status === 'sending') {
    const match = /([\d.]+ [KMG]?B) \/ ([\d.]+ [KMG]?B)/.exec(item.detail || '');
    const sent = match ? match[1] : '';
    const track = document.createElement('div');
    track.className = 'progress';
    const bar = document.createElement('div');
    let fraction = 0;
    if (match) {
      const parse = (s) => { const [v, u] = s.split(' '); const m = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }; return parseFloat(v) * (m[u] || 1); };
      fraction = parse(match[1]) / Math.max(1, parse(match[2]));
    }
    bar.style.width = `${Math.round(fraction * 100)}%`;
    track.append(bar);
    li.append(track);
  } else if (item.status === 'hashing') {
    const track = document.createElement('div');
    track.className = 'progress';
    const bar = document.createElement('div');
    const pct = parseInt(item.detail || '0', 10) || 0;
    bar.style.width = `${pct}%`;
    track.append(bar);
    li.append(track);
  }

  if (item.detail && (item.status === 'hashing' || item.status === 'sending')) {
    const detail = document.createElement('div');
    detail.className = 'detail';
    detail.textContent = item.detail;
    li.append(detail);
  } else if (item.detail) {
    const detail = document.createElement('div');
    detail.className = 'detail';
    detail.textContent = item.detail;
    li.append(detail);
  }

  if (item.error) {
    const error = document.createElement('div');
    error.className = 'error-text';
    error.textContent = item.error;
    li.append(error);
  }

  return li;
}

// Wire IPC events
window.photosBackup.on('account-state', (account) => { state.account = account; render(); });
window.photosBackup.on('settings', (settings) => {
  state.settings = { ...state.settings, ...settings };
  render();
});
window.photosBackup.on('account-warning', (message) => {
  els.warningBanner.textContent = message;
  els.warningBanner.classList.remove('hidden');
});
window.photosBackup.on('queue-snapshot', (snapshot) => {
  // A hold that has just lifted leaves its note behind; clear it.
  if (state.snapshot?.waitReason && !snapshot.waitReason && els.scanNote.textContent === `${state.snapshot.waitReason}.`) {
    els.scanNote.classList.add('hidden');
  }
  state.snapshot = snapshot;
  render();
});
window.photosBackup.on('daily-usage', ({ uploadedToday }) => {
  if (uploadedToday === state.uploadedToday) return;
  state.uploadedToday = uploadedToday;
  render();
});
window.photosBackup.on('scan-started', () => showNote('Scanning folders…', true));
window.photosBackup.on('scan-finished', ({ count }) => showNote(`Found ${count} media file${count === 1 ? '' : 's'}.`));

// Wire controls
els.connectButton.onclick = async () => {
  els.connectError.classList.add('hidden');
  els.connectButton.disabled = true;
  els.connectButton.textContent = 'Connecting…';
  const result = await window.photosBackup.connectAccount();
  els.connectButton.disabled = false;
  els.connectButton.textContent = 'Connect Google Account';
  if (result.error) {
    els.connectError.textContent = result.error;
    els.connectError.classList.remove('hidden');
  } else if (result.warning) {
    els.connectError.textContent = result.warning;
    els.connectError.classList.remove('hidden');
  }
};

els.addFolderButton.onclick = async () => {
  const { folders } = await window.photosBackup.selectFolders();
  state.settings = { ...state.settings, folders };
  render();
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// One sentence for what an upload or drop did.
function describeAdded(result) {
  if (result?.error === 'reupload-off') return 'Turn on Allow re-upload first.';
  if (result?.error === 'reupload-quota') return 'Turn off Count against storage quota before re-uploading.';
  if (result?.error) return 'Could not add them: connect an account first.';
  const bits = [];
  if (result.foldersAdded) bits.push(`added ${plural(result.foldersAdded, 'folder')} to back up`);
  if (result.queued) bits.push(`queued ${plural(result.queued, 'file')} to upload`);
  if (result.alreadyDone) bits.push(`${plural(result.alreadyDone, 'file')} already uploaded or queued`);
  if (result.filtered) bits.push(`${plural(result.filtered, 'file')} left out by your backup filters`);
  if (result.skipped) bits.push(`skipped ${plural(result.skipped, 'item')} that ${result.skipped === 1 ? "isn't a photo or video" : "aren't photos or videos"}`);
  if (!bits.length) return 'Nothing new to add.';
  const text = bits.join('; ');
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

async function reuploadFlow(start) {
  const result = await start();
  if (result?.canceled) return;
  showNote(describeAdded(result), true);
  render();
}
els.reuploadButton.onclick = () => reuploadFlow(window.photosBackup.reuploadFolder);
els.reuploadFilesButton.onclick = () => reuploadFlow(window.photosBackup.reuploadFiles);

els.uploadPhotosButton.onclick = async () => {
  const result = await window.photosBackup.selectFiles();
  if (result?.canceled) return;
  showNote(describeAdded(result), true);
  render();
};

async function runBackupFlow(recheck) {
  const result = await (recheck ? window.photosBackup.recheckBackup() : window.photosBackup.runBackup());
  if (result?.error) {
    showNote(`Could not start: ${result.error === 'no-folders' ? 'add a folder first.' : 'connect an account first.'}`, true);
    return;
  }
  if (!result) return;
  const bits = [];
  if (result.released > 0) bits.push(`${result.released} previously failed file${result.released === 1 ? '' : 's'} released for retry`);
  bits.push(result.queued > 0
    ? `queued ${result.queued} of ${result.found} file${result.found === 1 ? '' : 's'}`
    : result.filtered > 0
      ? 'nothing new to back up'
      : 'everything in these folders is already backed up');
  if (result.filtered > 0) bits.push(`${plural(result.filtered, 'file')} left out by your backup filters`);
  if (result.recheck) bits.unshift('re-checking the cloud — files still present come back as "already backed up"');
  showNote(`${bits.join('; ')}.`, true);
  render();
}

els.backupButton.onclick = () => runBackupFlow(false);
els.recheckButton.onclick = () => runBackupFlow(true);
els.pauseButton.onclick = () => (state.snapshot?.paused ? window.photosBackup.resume() : window.photosBackup.pause());
els.cancelButton.onclick = () => window.photosBackup.cancelAll();
els.retryButton.onclick = () => window.photosBackup.retryFailed();
els.disconnectButton.onclick = async () => {
  await window.photosBackup.disconnectAccount();
  state.snapshot = null;
};

els.copyDiagnosticsButton.onclick = async () => {
  els.copyDiagnosticsButton.disabled = true;
  const result = await window.photosBackup.copyDiagnostics();
  els.copyDiagnosticsButton.disabled = false;
  if (result?.ok) {
    showNote(result.findings && result.findings.length && result.findings[0] !== 'Nothing unusual was detected.'
      ? `Diagnostic report copied. Worth checking: ${result.findings[0]}`
      : 'Diagnostic report copied to the clipboard.', true);
  }
};

els.storageSaverToggle.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ storageSaver: els.storageSaverToggle.checked });
  render();
};
els.useQuotaToggle.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ useQuota: els.useQuotaToggle.checked });
  render();
};
els.dateFromFilenameToggle.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ dateFromFilename: els.dateFromFilenameToggle.checked });
  render();
};
els.livePhotosToggle.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ livePhotos: els.livePhotosToggle.checked });
  render();
};
els.allowReuploadToggle.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ allowReupload: els.allowReuploadToggle.checked });
  render();
};
els.albumsFromFoldersToggle.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ albumsFromFolders: els.albumsFromFoldersToggle.checked });
  render();
};
els.mediaFilterSelect.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ mediaFilter: els.mediaFilterSelect.value });
  render();
};
els.fromDateToggle.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ fromDateEnabled: els.fromDateToggle.checked });
  render();
};
// Saved once a full date is entered; a half-typed or cleared field is not
// sent, and the stored date comes back on blur.
els.fromDateInput.onchange = async () => {
  if (!els.fromDateInput.value) return;
  state.settings = await window.photosBackup.updateSettings({ fromDate: els.fromDateInput.value });
  render();
};
els.fromDateInput.onblur = () => render();
els.dailyLimitSelect.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ dailyUploadLimitBytes: Number(els.dailyLimitSelect.value) });
  render();
};
els.onlyWhileChargingToggle.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ onlyWhileCharging: els.onlyWhileChargingToggle.checked });
  render();
};
els.keepAwakeToggle.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ keepAwake: els.keepAwakeToggle.checked });
  render();
};
els.concurrencySelect.onchange = async () => {
  state.settings = await window.photosBackup.updateSettings({ concurrency: Number(els.concurrencySelect.value) });
  render();
};

for (const chip of els.filters) {
  chip.onclick = () => {
    els.filters.forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    state.filter = chip.dataset.filter;
    render();
  };
}

// Initial state
(async () => {
  const initial = await window.photosBackup.getState();
  state.account = initial.account;
  state.settings = { ...state.settings, ...initial.settings };
  state.uploadedToday = initial.uploadedToday || 0;
  render();
})();

// Drag and drop. Every drop is handled here, so a file dropped on the window
// is never opened in place of the app. Drops only count once an account is
// connected, since the dashboard they add to is hidden until then.
const dragHasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
let dragDepth = 0;
window.addEventListener('dragenter', (event) => {
  if (!dragHasFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  if (state.account.status === 'connected') els.dropOverlay.classList.remove('hidden');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) els.dropOverlay.classList.add('hidden');
});
window.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = state.account.status === 'connected' ? 'copy' : 'none';
});
window.addEventListener('drop', async (event) => {
  event.preventDefault();
  dragDepth = 0;
  els.dropOverlay.classList.add('hidden');
  if (state.account.status !== 'connected') return;
  const paths = [...(event.dataTransfer?.files || [])]
    .map((file) => window.photosBackup.pathForFile(file))
    .filter(Boolean);
  if (!paths.length) return;
  showNote(describeAdded(await window.photosBackup.addPaths(paths)), true);
  render();
});
