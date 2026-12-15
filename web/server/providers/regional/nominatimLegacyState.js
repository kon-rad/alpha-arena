import fs from 'node:fs';
import path from 'node:path';

/** Read a stopped installation's state. Never change or delete the source. */
export function readLegacyNominatimState(file, now = Date.now()) {
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  const number = (v) => Number.isSafeInteger(v) && v >= 0;
  const day = value?.day;
  const validDay =
    day === '' ||
    (typeof day === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      !Number.isNaN(Date.parse(day)) &&
      new Date(day).toISOString().startsWith(day));
  if (
    !value ||
    Array.isArray(value) ||
    !validDay ||
    !number(value.count) ||
    (day === '' && value.count !== 0) ||
    !number(value.pausedUntil) ||
    !number(value.nextStartAt ?? 0) ||
    !number(now)
  )
    throw Error('Invalid legacy Nominatim state');
  let pausedUntil = value.pausedUntil;
  let dispatchSince = null;
  let markerCount = 0;
  const basename = path.basename(file);
  for (const name of fs.readdirSync(path.dirname(file))) {
    if (name.startsWith(basename + '.pause.')) {
      const match = /^([0-9]+)\./.exec(
        name.slice((basename + '.pause.').length),
      );
      if (!match || !number(Number(match[1])))
        throw Error('Invalid legacy pause marker');
      pausedUntil = Math.max(pausedUntil, Number(match[1]));
    } else if (name.startsWith(basename + '.dispatch.')) {
      const match = /^since-([0-9]+)\./.exec(
        name.slice((basename + '.dispatch.').length),
      );
      if (!match || !number(Number(match[1])))
        throw Error('Invalid legacy dispatch marker');
      dispatchSince = Math.max(dispatchSince ?? 0, Number(match[1]));
      markerCount++;
    }
  }
  const count = value.count + markerCount;
  if (!number(count)) throw Error('Invalid legacy usage count');
  // Counting every unfinished marker is conservative if its update already
  // made it to the JSON file. Carry the count forward after a date change.
  return {
    day: [day, new Date(now).toISOString().slice(0, 10)].sort().at(-1),
    count,
    pausedUntil,
    nextStartAt: value.nextStartAt ?? 0,
    dispatchToken: markerCount ? 'legacy-transfer' : null,
    dispatchSince,
  };
}
