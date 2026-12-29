import { json, node } from "./api.js";
import { stamp } from "./clock.js";
import { parseMapMetadata } from "./weather-maps.js";
import { model_name, normalize_nws, normalize_rrfs } from "./pkg/truecast.js";

const isHourly = (url) =>
  typeof url === "string" &&
  /^https:\/\/api\.weather\.gov\/gridpoints\/[A-Z0-9]+\/\d+,\d+\/forecast\/hourly$/.test(
    url,
  );
export const contiguousUS = (p) =>
  (!p.country_code || p.country_code === "US") &&
  p.latitude >= 24 &&
  p.latitude <= 50 &&
  p.longitude >= -125 &&
  p.longitude <= -66;

export async function nationalHours(point, signal) {
  if (!point.supported || !isHourly(point.forecastHourly))
    return { unsupported: true };
  const { properties } = await json(point.forecastHourly, {
    signal,
    cache: "no-cache",
    timeoutMs: 12000,
  });
  const dates = {
    issued: Date.parse(properties.updateTime || properties.updated) / 1000,
    periods: properties.periods.map((p) => ({
      start: Date.parse(p.startTime) / 1000,
      end: Date.parse(p.endTime) / 1000,
      probability: p.probabilityOfPrecipitation?.value,
      unit: p.probabilityOfPrecipitation?.unitCode,
      description: p.shortForecast,
    })),
  };
  return JSON.parse(normalize_nws(JSON.stringify(dates), Date.now() / 1000));
}

export async function nearTerm(p, point, signal) {
  if (!point.supported || !isHourly(point.forecastHourly) || !contiguousUS(p))
    return { unsupported: true };
  const params = new URLSearchParams({
    latitude: p.latitude,
    longitude: p.longitude,
    minutely_15: "precipitation,snowfall",
    forecast_minutely_15: "20",
    timezone: "auto",
    timeformat: "unixtime",
    models: "ncep_rrfs_conus_15min",
  });
  const forecast = await json(
    "https://api.open-meteo.com/v1/forecast?" + params,
    { signal, cache: "no-cache", timeoutMs: 12000 },
  );
  return JSON.parse(
    normalize_rrfs(JSON.stringify(forecast), Date.now() / 1000),
  );
}

const RADAR = "https://nowcoast.noaa.gov/geoserver/weather_radar/wms";
const layer = "conus_base_reflectivity_mosaic";
export async function radarReturn(p, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(abort, 12000);
  try {
    const res = await fetch(
      RADAR + "?service=WMS&version=1.3.0&request=GetCapabilities",
      { signal: controller.signal, cache: "no-cache" },
    );
    if (!res.ok) throw new Error("Radar source unavailable");
    const times = parseMapMetadata(await res.text(), { layer }).times;
    const at = times
      .filter((t) => t <= Date.now() && Date.now() - t < 1200000)
      .at(-1);
    if (!at) throw new Error("No recent radar frame");
    const x = p.longitude,
      y = p.latitude;
    const params = new URLSearchParams({
      service: "WMS",
      request: "GetFeatureInfo",
      version: "1.1.1",
      layers: layer,
      query_layers: layer,
      srs: "EPSG:4326",
      bbox: [x - 0.05, y - 0.05, x + 0.05, y + 0.05].join(","),
      width: "101",
      height: "101",
      x: "50",
      y: "50",
      info_format: "application/json",
      time: new Date(at).toISOString(),
    });
    const result = await json(RADAR + "?" + params, {
      signal: controller.signal,
    });
    const value = result?.features?.[0]?.properties?.Band1;
    if (!Number.isFinite(value) || value < 0 || value > 254)
      throw new Error("No radar sample for this location");
    return { at, echo: value > 0 };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

export function radarLabel(state, time) {
  if (!state?.data)
    return state?.refreshing
      ? "Checking NOAA radar…"
      : "Radar sample unavailable";
  const { echo, at } = state.data;
  if (Date.now() - at > 1200000) return "Radar reading delayed";
  return (
    (state.fresh ? "" : "Saved · ") +
    (echo ? "Radar echo at pin" : "No echo returned at pin") +
    " · " +
    time(at / 1000)
  );
}

// Quarter-hour values are interval totals. Draw only the actual samples,
// including an explicit gap for an unknown step.
export function quarters(state, now = Date.now() / 1000) {
  if (!state?.data?.rows || state.delayed) return [];
  const future = state.data.rows.filter((r) => r.end > now).slice(0, 8);
  if (!future.length || future[0].end > now + 900) return [];
  return future;
}

// Match the whole quarter to its UTC hour. A model amount and a chance
// answer different questions. Show the tension without averaging them.
export function shortOutlook(hours, steps, time) {
  const wet = steps.find((r) => r.mm > 0);
  if (!wet) return null;
  const interval = time(wet.end - 900) + " – " + time(wet.end);
  const hour = hours.find((h) => h.start <= wet.end - 900 && wet.end <= h.end);
  const snow = wet.snow ? "Snow" : "Precipitation";
  const possible = snow + " possible " + interval;
  if (!Number.isFinite(hour?.chance)) {
    return {
      brief: possible + " · RRFS",
      note:
        "RRFS shows " +
        snow.toLowerCase() +
        " during " +
        interval +
        ". The hourly chance is unavailable.",
    };
  }
  if (hour.chance < 30) {
    return {
      brief: "Mixed precipitation signals · " + interval,
      note:
        "RRFS shows " +
        snow.toLowerCase() +
        " during " +
        interval +
        ". " +
        hour.source +
        " gives just " +
        Math.round(hour.chance) +
        "% for " +
        hour.time +
        ". Check radar before heading out.",
      mixed: true,
    };
  }
  const hint =
    hour === hours[0] ? " · " + Math.round(hour.chance) + "% this hour" : "";
  return {
    brief: possible + hint,
    note: "RRFS shows " + snow.toLowerCase() + " during " + interval + ".",
  };
}

// Group by the start of the precipitation interval in the selected city.
// A day can contain 23 or 25 hours. Never split after a fixed row count.
function rainTable(hours, zone, today, tomorrow, openHour) {
  const list = node("div", null, "rain-list");
  const groups = new Map();
  hours.forEach((h, index) => {
    const key = stamp(h.start, zone, "key");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...h, index });
  });
  const shortName = (name) => name.replace(/^NOAA |^ECMWF /, "");
  for (const [key, rows] of groups) {
    const day = node("section", null, "rain-day");
    const heading = node("h3", null, "rain-columns");
    const date = stamp(rows[0].start, zone, "date");
    const sources = new Set(rows.map((h) => h.source));
    const models = new Set(rows.map((h) => h.model));
    function column(title, caption) {
      const label = node("span", title);
      label.append(node("small", caption));
      heading.append(label);
    }
    column(
      key === today ? "Today" : key === tomorrow ? "Tomorrow" : "Hour",
      date,
    );
    column(
      "Chance",
      sources.size === 1 ? shortName(rows[0].source) : "By source",
    );
    column("Amount", models.size === 1 ? shortName(rows[0].model) : "By model");
    const body = node("div");
    for (const h of rows) {
      const b = node("button", null, "rain-row");
      const percent = Number.isFinite(h.chance)
        ? Math.round(h.chance) + "%"
        : "—";
      const chance = node("b", percent);
      const amount = node("small", h.amount);
      if (sources.size > 1) chance.append(node("small", shortName(h.source)));
      if (models.size > 1) amount.append(node("small", shortName(h.model)));
      const bar = node("i");
      bar.style.setProperty("--chance", (h.chance || 0) + "%");
      bar.setAttribute("aria-hidden", "true");
      if (h.chance == null) bar.className = "unknown";
      b.append(node("span", h.time), chance, bar, amount);
      b.dataset.start = String(h.start);
      b.title =
        h.kind + " · Chance from " + h.source + " · Amount from " + h.model;
      b.setAttribute(
        "aria-label",
        [
          date,
          h.time,
          h.kind,
          (percent === "—" ? "Chance unavailable" : percent + " chance") +
            " from " +
            h.source,
          (h.amount === "—" ? "Amount unavailable" : h.amount) +
            " from " +
            h.model,
        ].join(", "),
      );
      b.onclick = () => openHour(h.index);
      body.append(b);
    }
    day.append(heading, body);
    list.append(day);
  }
  return list;
}

export function rainDetails({
  engine,
  data,
  base,
  states,
  units,
  today,
  time,
  openRadar,
  openHour,
}) {
  const content = node("div", null, "rain-details");
  const { hours, summary } = JSON.parse(engine.rain_outlook());
  const at = stamp(Date.now() / 1000, data.timezone, "key");
  const first = hours[0],
    outlook = states.national;
  const title = first?.chance == null ? "—" : Math.round(first.chance) + "%";
  content.append(
    node("p", title, "detail-summary"),
    node("h3", first ? "Precipitation · " + first.time : "No upcoming hours"),
    node("p", summary, "muted"),
  );
  const observed = node("button", null, "radar-callout");
  if (states.echo) {
    const sample = node("b", radarLabel(states.echo, time));
    sample.id = "point-radar";
    observed.append(sample);
  }
  observed.append(node("span", "View observed radar →"));
  observed.onclick = openRadar;
  content.append(observed);
  if (states.echo)
    content.append(
      node(
        "small",
        "NOAA MRMS scans above the ground. Echoes may miss drizzle or come from clutter. Gaps in coverage can also give no return.",
        "fine",
      ),
    );
  const steps = quarters(states.short);
  if (steps.length) {
    const section = node("section", null, "short-range");
    const start = steps[0].end - 900;
    const end = steps.at(-1).end;
    section.append(
      node("h3", "15-minute forecast"),
      node(
        "small",
        time(start) +
          " – " +
          time(end) +
          " · NOAA RRFS" +
          (states.short.fresh ? "" : " · Saved"),
        "muted",
      ),
    );
    const bars = node("div", null, "quarter-bars");
    const limits = Math.max(0.5, ...steps.map((r) => r.mm || 0));
    const amounts = steps.map((r) => r.mm);
    const short = shortOutlook(hours, steps, time);
    for (const { end, mm } of steps) {
      const cell = node("div", null, "quarter");
      const label =
        time(end - 900) +
        " – " +
        time(end) +
        ", " +
        (Number.isFinite(mm) ? units.rain(mm) : "Amount unavailable");
      cell.title = label;
      cell.setAttribute("aria-label", label);
      cell.setAttribute("role", "img");
      const bar = node("i");
      if (mm == null) bar.className = "unknown";
      else
        bar.style.height =
          mm === 0 ? "2px" : Math.max(8, Math.round((mm / limits) * 100)) + "%";
      cell.append(bar);
      bars.append(cell);
    }
    const axis = node("div", null, "quarter-labels");
    axis.append(node("span", time(start)));
    if (steps.length === 8) axis.append(node("span", time(start + 3600)));
    axis.append(node("span", time(end)));
    const missing = amounts.some((a) => a == null);
    const message = short
      ? short.note
      : missing
        ? "Some short-range amounts are missing."
        : "RRFS shows no measurable precipitation in these intervals.";
    const total = missing
      ? ""
      : units.rain(amounts.reduce((a, b) => a + b, 0)) + " total";
    section.append(
      bars,
      axis,
      node(
        "p",
        message,
        short?.mixed ? "short-hint source-warning" : "short-hint",
      ),
      node(
        "small",
        [total, "Model estimate", "Timing can shift"]
          .filter(Boolean)
          .join(" · "),
        "fine",
      ),
    );
    const details = node("details");
    details.append(node("summary", "Amounts by interval"));
    for (const step of steps) {
      const row = node("p", null, "quarter-labels");
      row.append(
        node("span", time(step.end - 900) + " – " + time(step.end)),
        node("strong", units.rain(step.mm)),
      );
      details.append(row);
    }
    section.append(details);
    content.append(section);
  } else if (states.short && !states.short.data?.unsupported) {
    content.append(
      node(
        "p",
        states.short.refreshing
          ? "Checking 15-minute guidance…"
          : "15-minute amounts are unavailable. Hourly guidance is shown below.",
        "fine",
      ),
    );
  }
  const hasNws = hours.some((h) => h.source === "NWS");
  content.append(
    node("h3", "Hourly chances"),
    node(
      "p",
      "Each chance covers one hour. The amount is a model estimate of rain and melted snow. A zero estimate can still come with a chance of rain.",
      "fine",
    ),
  );
  if (hasNws) {
    content.append(
      node(
        "p",
        "NWS guidance issued " +
          stamp(data.national.issued, data.timezone, "selected") +
          (outlook?.fresh ? "" : " · Saved"),
        "fine",
      ),
    );
    const diff = hours.find((h) => {
      const other =
        base.hourly.precipitation_probability[base.hourly.time.indexOf(h.end)];
      return (
        h.source === "NWS" &&
        Number.isFinite(other) &&
        Math.abs(h.chance - other) >= 25
      );
    });
    if (diff) {
      const other =
        base.hourly.precipitation_probability[
          base.hourly.time.indexOf(diff.end)
        ];
      content.append(
        node(
          "p",
          "Guidance differs for " +
            stamp(diff.start, data.timezone, "date") +
            ", " +
            diff.time +
            ". NWS gives " +
            diff.chance +
            "% and " +
            diff.model +
            " gives " +
            Math.round(other) +
            "%. Check radar closer to the time.",
          "source-warning",
        ),
      );
    }
  }
  const daily = data.daily;
  const tomorrow = stamp(daily.time[today + 1] + 43200, data.timezone, "key");
  content.append(rainTable(hours, data.timezone, at, tomorrow, openHour));
  // This summary belongs to the current calendar day. The table above
  // usually ends on the following day, after the local midnight boundary.
  const chance = daily.precipitation_probability_max[today];
  const amount = daily.precipitation_sum[today];
  const model = model_name(data.daily_models[today]);
  if (Number.isFinite(chance) || Number.isFinite(amount)) {
    const lines = [];
    if (Number.isFinite(chance)) {
      lines.push(dailyChance(data, today) + " · " + Math.round(chance) + "%");
    }
    if (Number.isFinite(amount))
      lines.push("Full-day amount · " + model + " · " + units.rain(amount));
    content.append(
      node(
        "h3",
        "Today · " + stamp(daily.time[today] + 43200, data.timezone, "date"),
      ),
      node("p", lines.join("\n"), "fine rain-summary"),
    );
  }
  const names = [...new Set(hours.map((h) => h.source))];
  const models = [...new Set(hours.map((h) => h.model))];
  content.append(
    node(
      "small",
      "Chances from " +
        names.join(" and ") +
        ". Amounts from " +
        models.join(" and ") +
        " via Open-Meteo. Tap an hour to inspect its sources.",
      "fine",
    ),
  );
  return content;
}
export function dailyChance(data, i) {
  return data.nws_days?.[i]
    ? stamp(data.daily.time[i] + 43200, data.timezone, "key") ===
      stamp(Date.now() / 1000, data.timezone, "key")
      ? "Peak through midnight · NWS"
      : "Peak hourly chance · NWS"
    : "Peak hourly chance · " + model_name(data.daily_models[i]);
}
