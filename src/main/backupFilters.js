'use strict';

// Which scanned files a backup takes: the Media Types filter and the "only
// files from" date (iOS 0.4.1, issue #32). Applied to folder scans and to
// Re-upload a Folder, as iOS does; files picked or dropped one by one are an
// explicit choice and are never filtered.

const { isVideoFile } = require('./mediaScanner');
const { captureDate } = require('./filenameDate');

const MEDIA_FILTERS = ['all', 'photos', 'videos'];

// 'YYYY-MM-DD' -> local midnight of that day, or null when it is not a real
// date. Local, because "files from 3 March" means the user's own calendar.
function parseFromDate(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const [year, month, day] = [m[1], m[2], m[3]].map(Number);
  const date = new Date(year, month - 1, day);
  // Date rolls 2025-02-31 into March; a day that does not survive the round
  // trip was never a date.
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

// The filter settings in force, or null when nothing is filtered.
function filtersFrom(settings) {
  const mediaFilter = MEDIA_FILTERS.includes(settings.get('mediaFilter')) ? settings.get('mediaFilter') : 'all';
  const fromDate = settings.get('fromDateEnabled') ? parseFromDate(settings.get('fromDate')) : null;
  if (mediaFilter === 'all' && !fromDate) return null;
  return { mediaFilter, fromDate, dateFromFilename: !!settings.get('dateFromFilename') };
}

// A Live Photo row (a still carrying its motion) is a photo, as it is in the
// iOS library; so is any file that is not a video.
const isVideoItem = (item) => !item.motion && isVideoFile(item.path);

// The date the upload will carry, so the cutoff agrees with the date Google
// Photos shows: the filename's when Date from filename is on, else mtime.
const itemDate = (item, dateFromFilename) => (dateFromFilename
  ? captureDate(item.filename, item.mtimeMs)
  : new Date(item.mtimeMs));

function passesDate(item, filters) {
  return !filters?.fromDate || itemDate(item, filters.dateFromFilename) >= filters.fromDate;
}

function passesMedia(item, filters) {
  if (!filters || filters.mediaFilter === 'all') return true;
  return filters.mediaFilter === 'videos' ? isVideoItem(item) : !isVideoItem(item);
}

// Split files into those kept and a count of those left out. The date runs
// before Live Photo pairing (it only drops files, and spares reading old
// ones); the media type after it, since a photo's motion video is only known
// to be part of a photo once paired.
function byDate(items, filters) {
  const kept = items.filter((item) => passesDate(item, filters));
  return { kept, excluded: items.length - kept.length };
}

// Counted in files: a Live Photo row left out is its still and its video.
function byMediaType(items, filters) {
  const kept = [];
  let excluded = 0;
  for (const item of items) {
    if (passesMedia(item, filters)) kept.push(item);
    else excluded += item.motion ? 2 : 1;
  }
  return { kept, excluded };
}

module.exports = { MEDIA_FILTERS, parseFromDate, filtersFrom, byDate, byMediaType, isVideoItem };
