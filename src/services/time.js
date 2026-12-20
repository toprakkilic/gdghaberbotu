const DEFAULT_TIME_ZONE = 'Europe/Istanbul';

/**
 * Verilen tarih nesnesinin belirtilen saat dilimindeki yerel gününü döndürür.
 *
 * @param {Date | number | string} [date=new Date()]
 * @param {string} [timeZone='Europe/Istanbul']
 * @returns {string} YYYY-MM-DD biçiminde yerel tarih
 */
export function getLocalDay(date = new Date(), timeZone = DEFAULT_TIME_ZONE) {
  const value = date instanceof Date ? date : new Date(date);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(value);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

/**
 * Verilen tarih nesnesinin belirtilen saat dilimindeki yerel saatini döndürür.
 *
 * @param {Date | number | string} [date=new Date()]
 * @param {string} [timeZone='Europe/Istanbul']
 * @returns {string} HH:MM biçiminde yerel saat (24 saat, 00:00–23:59)
 */
export function getLocalTime(date = new Date(), timeZone = DEFAULT_TIME_ZONE) {
  const value = date instanceof Date ? date : new Date(date);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(value);
  const hour = parts.find((p) => p.type === 'hour')?.value;
  const minute = parts.find((p) => p.type === 'minute')?.value;
  return `${hour}:${minute}`;
}
