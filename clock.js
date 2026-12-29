// The browser supplies the IANA time-zone database, including local DST rules.
// Reuse formatters: a 16-day strip can contain 384 different hourly stamps.
const formatters = new Map();
const styles = {
  short: { hour: "numeric" },
  zoned: { hour: "numeric", timeZoneName: "short" },
  minute: { hour: "numeric", minute: "2-digit" },
  minuteZoned: { hour: "numeric", minute: "2-digit", timeZoneName: "short" },
  day: { weekday: "short" },
  date: { weekday: "short", month: "short", day: "numeric" },
  key: { year: "numeric", month: "2-digit", day: "2-digit" },
  selected: {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  },
  full: { weekday: "long", month: "long", day: "numeric" },
};
function formatterFor(timeZone, style) {
  const key = timeZone + "/" + style;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      ...styles[style],
      timeZone,
    });
    if (formatters.size > 128) formatters.clear();
    formatters.set(key, formatter);
  }
  return formatter;
}
export function stamp(seconds, timeZone, style = "minute") {
  if (!Number.isFinite(seconds)) return "—";
  return formatterFor(timeZone, style).format(seconds * 1000);
}

// Show zones consistently across the two-hour precipitation chart and brief.
// The extra hour at either end also catches a repeated local hour when the
// actual clock change falls just outside the chart.
export function nearTermClock(timeZone, now = Date.now() / 1000) {
  const start = Math.floor(now / 900) * 900;
  const formatter = formatterFor(timeZone, "minuteZoned");
  const zoneAt = (t) =>
    formatter.formatToParts(t * 1000).find((p) => p.type === "timeZoneName")
      ?.value;
  const style =
    zoneAt(start - 3600) === zoneAt(start + 3 * 3600)
      ? "minute"
      : "minuteZoned";
  return (t) => stamp(t, timeZone, style);
}

// Use noon as the calendar anchor. A fixed-offset series can put a UTC
// midnight sample at 11 pm on the previous local day across a DST change.
export function localDayIndex(data, now = Date.now()) {
  const key = stamp(now / 1000, data.timezone, "key");
  return Math.max(
    0,
    data.daily.time.findIndex(
      (t) => stamp(t + 43200, data.timezone, "key") === key,
    ),
  );
}
