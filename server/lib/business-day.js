import { businessDay } from './time.js';

const HOUR = 60 * 60 * 1000;

/**
 * The cafe's business day, which can end after midnight (the day_ends_hour setting). With 4 AM, a bill at
 * 1:30 AM on 2 January belongs to 1 January. Use it wherever sales or expenses are grouped by day.
 */
export function createBusinessDay(settings) {
  const shift = () => Number(settings.get('day_ends_hour')) * HOUR;
  return {
    /** The business day (YYYY-MM-DD) of a Date or a stored UTC timestamp. */
    day: (at = new Date()) => businessDay(new Date(at).getTime() - shift()),
    /** UTC start (included) and end (not included) of a business day, for comparing with stored times. */
    range(day) {
      const start = new Date(`${day}T00:00:00+05:30`).getTime() + shift();
      return [new Date(start).toISOString(), new Date(start + 24 * HOUR).toISOString()];
    },
  };
}
