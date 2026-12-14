const format = new Intl.DateTimeFormat('it', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const longFormat = new Intl.DateTimeFormat('it-IT', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** The day is always shown: comparing with today would read the clock during render. Unparsable dates show nothing. */
export function mailDate(date: string | null) {
  const parsed = date ? new Date(date) : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? format.format(parsed) : '';
}

/** Readable Italian date with year for assistant answers; preserves missing or invalid dates as null. */
export function mailDateLong(date: string | null): string | null {
  const parsed = date ? new Date(date) : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? longFormat.format(parsed) : null;
}
