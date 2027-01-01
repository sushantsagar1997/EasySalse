export const CAFE_TIME_ZONE = 'Asia/Kolkata';

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: CAFE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

/** The cafe's calendar day (YYYY-MM-DD, India time) for a Date or a stored UTC timestamp. */
export function businessDay(at = new Date()) {
  const parts = Object.fromEntries(dayFormat.formatToParts(new Date(at)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
