// Capture times are stored as UTC instants plus the photo's capture time zone
// (an IANA name such as Asia/Taipei, or an offset such as +08:00). These
// helpers turn them into the camera's local wall clock and back.

function formatter(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

// { year, month, day, hour, minute, second } as zero-padded strings, or null.
export function localCaptureParts(instant, timeZone) {
  const date = instant instanceof Date ? instant : new Date(instant ?? '');
  if (instant === null || instant === undefined || instant === '' || Number.isNaN(date.getTime())) return null;
  let parts;
  try {
    parts = formatter(timeZone || undefined).formatToParts(date);
  } catch {
    parts = formatter(undefined).formatToParts(date);
  }
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: values.year, month: values.month, day: values.day,
    hour: values.hour, minute: values.minute, second: values.second,
  };
}

// EXIF DateTimeOriginal form, "YYYY:MM:DD HH:MM:SS", on the capture clock.
export function exifLocalTimestamp(instant, timeZone) {
  const p = localCaptureParts(instant, timeZone);
  return p ? `${p.year}:${p.month}:${p.day} ${p.hour}:${p.minute}:${p.second}` : null;
}

// "YYYY-MM-DDTHH:MM:SS" (an <input type="datetime-local"> value) on the
// capture clock.
export function inputLocalTimestamp(instant, timeZone) {
  const p = localCaptureParts(instant, timeZone);
  return p ? `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}` : null;
}

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/u;

// A wall-clock time read off a clock in `timeZone`, as a UTC Date. Two passes
// settle the zone offset, so DST edges resolve to a real instant.
export function wallClockToUtc(value, timeZone) {
  const match = String(value ?? '').match(LOCAL_INPUT);
  if (!match) throw new TypeError('時間格式須為 YYYY-MM-DDTHH:MM:SS');
  const [year, month, day, hour, minute, second = '0'] = match.slice(1).map((part) => part ?? '0');
  const target = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second);
  const check = new Date(target);
  if (check.getUTCMonth() !== +month - 1 || check.getUTCDate() !== +day || +hour > 23 || +minute > 59 || +second > 59) {
    throw new TypeError('時間不是有效的日期');
  }
  let guess = target;
  for (let pass = 0; pass < 2; pass += 1) {
    const p = localCaptureParts(new Date(guess), timeZone);
    const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    guess += target - shown;
  }
  return new Date(guess);
}
