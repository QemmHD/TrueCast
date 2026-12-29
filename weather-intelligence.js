// Calendar files are downloaded by the browser after the Rust planner selects a window.
const escapeICS = (text) =>
  String(text)
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
const stamp = (seconds) =>
  new Date(seconds * 1000)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
function fold(line) {
  let result = "",
    size = 0;
  for (const char of line) {
    const bytes = new TextEncoder().encode(char).length;
    if (size + bytes > 74) {
      result += "\r\n ";
      size = 1;
    }
    result += char;
    size += bytes;
  }
  return result;
}
export function windowCalendar(
  window,
  place,
  description = "",
  now = Date.now(),
) {
  if (
    !Number.isFinite(window.start) ||
    !Number.isFinite(window.end) ||
    window.end <= window.start
  )
    throw new Error("Invalid calendar window");
  const event = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TrueCast//Weather Windows//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:truecast-${window.start}-${place.latitude}-${place.longitude}@truecast.local`,
    `DTSTAMP:${stamp(now / 1000)}`,
    `DTSTART:${stamp(window.start)}`,
    `DTEND:${stamp(window.end)}`,
    `SUMMARY:${escapeICS("TrueCast · " + window.activity + " in " + place.name)}`,
    `LOCATION:${escapeICS(place.name)}`,
    `DESCRIPTION:${escapeICS(description + "\nModel-based comfort window. Review current official warnings before heading out.")}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return event.map(fold).join("\r\n") + "\r\n";
}
