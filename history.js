import { $, json, node, store } from "./api.js";
import { stamp } from "./clock.js";
import { archive_check, model_name } from "./pkg/truecast.js";
import { sheet } from "./ui.js";

// NOAA's raw getSamples raster and its styled legend have different scales.
// Use only presence or absence in a valid, exact one-hour sample. A null,
// negative sentinel, missing tile or delayed product is never a dry hour.
export async function radarEstimate(p, point, signal) {
  if (!point.supported || !point.forecastHourly) return { unsupported: true };
  const params = new URLSearchParams({
    geometry: JSON.stringify({
      x: p.longitude,
      y: p.latitude,
      spatialReference: { wkid: 4326 },
    }),
    geometryType: "esriGeometryPoint",
    returnFirstValueOnly: "false",
    outFields: "name,idp_validendtime",
    f: "json",
  });
  const result = await json(
    "https://mapservices.weather.noaa.gov/raster/rest/services/obs/mrms_qpe/ImageServer/getSamples?" +
      params,
    { signal, timeoutMs: 10000, cache: "no-cache" },
  );
  const sample = result?.samples?.find(
    (s) => s.attributes?.name === "conus_QPE_01H",
  );
  const at = sample?.attributes?.idp_validendtime;
  const value =
    typeof sample?.value === "string" && /^\d+(\.\d+)?$/.test(sample.value)
      ? Number(sample.value)
      : sample?.value;
  if (
    !Number.isFinite(at) ||
    at % 3600000 !== 0 ||
    at > Date.now() ||
    Date.now() - at > 7200000 ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 500
  )
    throw new Error("Missing hourly analysis");
  return { at, detected: value > 0 };
}

async function previousWeek(place, id, signal) {
  if (!/^K[A-Z0-9]{3}$/.test(id)) throw new Error("Unsupported station");
  const key =
    "truecast-past-v1-" + place.latitude + "-" + place.longitude + "-" + id;
  const cached = store.get(key, null);
  if (
    cached?.at <= Date.now() &&
    Date.now() - cached.at < 21600000 &&
    cached.results?.length
  )
    return cached.results;
  const params = new URLSearchParams({
    latitude: place.latitude,
    longitude: place.longitude,
    hourly: "temperature_2m_previous_day1",
    past_days: "7",
    forecast_days: "1",
    timeformat: "unixtime",
    timezone: "auto",
    models: "ecmwf_ifs,gfs_seamless",
  });
  const [past, observations] = await Promise.all([
    json("https://previous-runs-api.open-meteo.com/v1/forecast?" + params, {
      signal,
    }),
    json("https://api.weather.gov/stations/" + id + "/observations?limit=500", {
      signal,
    }),
  ]);
  const reports = observations.features.flatMap((f) => {
    const p = f.properties;
    const t = p?.temperature;
    const at = Date.parse(p?.timestamp) / 1000;
    if (
      !t ||
      (p.stationId || p.station?.split("/").at(-1)) !== id ||
      t.qualityControl !== "V" ||
      !Number.isFinite(t.value) ||
      !Number.isFinite(at)
    )
      return [];
    const temp =
      t.unitCode === "wmoUnit:degC"
        ? t.value
        : t.unitCode === "wmoUnit:degF"
          ? (t.value - 32) / 1.8
          : null;
    return [{ at, temp, verified: true }];
  });
  const models = ["gfs_seamless", "ecmwf_ifs"];
  const h = past.hourly;
  const keys = models.map((m) => "temperature_2m_previous_day1_" + m);
  if (
    !h?.time?.length ||
    keys.some(
      (k) => past.hourly_units[k] !== "°C" || h[k]?.length !== h.time.length,
    )
  )
    throw new Error("Missing past model coverage");
  // Restrict both comparisons to the same verified hours.
  const valid = h.time.map((t, i) =>
    keys.every((k) => Number.isFinite(h[k][i])),
  );
  const results = models.map((model, index) => {
    const field = {
      time: h.time,
      temperature_2m_previous_day1: h[keys[index]].map((t, i) =>
        valid[i] ? t : null,
      ),
    };
    const comparison = JSON.parse(
      archive_check(
        JSON.stringify(field),
        JSON.stringify(reports),
        Date.now() / 1000,
      ),
    );
    return { model, ...comparison };
  });
  store.set(key, { at: Date.now(), results });
  return results;
}

export function createHistory(getState) {
  let current, key, signature, controller;
  function reset() {
    current = key = signature = null;
    controller?.abort();
    $("forecast-changes").hidden = true;
    $("history-link").hidden = true;
  }
  $("detail-dialog").addEventListener("close", () => controller?.abort());
  function capture() {
    const { engine, states, place, data, preference } = getState();
    if (!engine || !data || !states.forecast?.checkedAt) return;
    const reference =
      "truecast-history-v1-" +
      [place.latitude, place.longitude, preference, data.model].join("-");
    const station = states.station?.data;
    const check = states.analysis?.data;
    const checkedAt = Math.max(
      states.forecast.checkedAt,
      data.national?.issued ? states.national?.checkedAt || 0 : 0,
    );
    const next = [
      reference,
      checkedAt,
      data.national?.issued,
      station?.at,
      station?.id,
      check?.at,
      Math.floor(Date.now() / 3600000),
    ].join("/");
    if (signature === next) return;
    if (key !== reference) reset();
    key = reference;
    const book = current?.book || store.get(key, {});
    current = JSON.parse(
      engine.history(
        JSON.stringify(book),
        checkedAt / 1000,
        JSON.stringify(station || {}),
        JSON.stringify(check || {}),
      ),
    );
    if (!current) return;
    signature = next;
    current.persisted = store.set(key, current.book);
    $("forecast-changes").hidden = false;
    $("history-link").hidden = false;
    $("forecast-changes").classList.toggle(
      "has-changes",
      !!current.changes?.rows.length,
    );
    if (
      $("detail-dialog").open &&
      $("detail-content").querySelector(".forecast-history")
    )
      open(true);
  }
  function open(updating = false) {
    if (updating !== true) capture();
    const dialog = $("detail-dialog");
    const scroll = updating === true ? dialog.scrollTop : 0;
    const previous =
      updating === true
        ? $("detail-content").querySelector(".archive-container")
        : null;
    const restore =
      updating === true && dialog.contains(document.activeElement)
        ? document.activeElement.id
        : null;
    const { data, states, place, units } = getState();
    if (!current || !data) return;
    const { book, changes } = current;
    const content = node("div", null, "forecast-history");
    const at = (t) => stamp(t, data.timezone, "selected");
    const word = (t) =>
      stamp(t, data.timezone, "day") + " " + stamp(t, data.timezone, "short");
    const sub = (text) => content.append(node("p", text, "fine"));
    const metric = (label, value, extra, context = content) => {
      const row = node("div", null, "history-row");
      const group = node("span");
      group.append(node("b", label), node("small", extra, "muted"));
      row.append(group, node("strong", value));
      context.append(row);
    };
    if (changes?.compared) {
      const rows = changes.rows;
      const title = rows.length
        ? rows.length + " updated hour" + (rows.length === 1 ? "" : "s")
        : "No large changes";
      content.append(node("h3", title));
      sub(
        "Compared with " +
          at(changes.since) +
          " for the next 24 hours. Changes below are at least 10 percentage points or " +
          (units.fahrenheit ? "3.6°F" : "2°C") +
          ".",
      );
      for (const r of rows) {
        const change =
          r.oldChance != null && Math.abs(r.newChance - r.oldChance) >= 10;
        if (change)
          metric(
            word(r.time),
            r.oldChance + "% → " + r.newChance + "%",
            (r.nws ? "NWS" : model_name(data.model)) + " · Precipitation",
          );
        if (
          r.before != null &&
          r.after != null &&
          Math.abs(r.after - r.before) >= 2
        )
          metric(
            word(r.time),
            units.temp(r.before) + " → " + units.temp(r.after),
            model_name(data.model) + " · Temperature",
          );
      }
      if (!rows.length && changes.largest != null)
        sub(
          "Largest shift in precipitation chance was " +
            Math.round(changes.largest) +
            " percentage points.",
        );
    } else {
      content.append(node("h3", "Your starting forecast"));
      sub(
        book.editions.length
          ? "Saved " +
              at(book.editions.at(-1).at) +
              ". Come back after the next forecast check to see what changed for the same hours."
          : "We’ll save a comparison when a fresh forecast arrives.",
      );
    }
    content.append(node("h3", "Forecast vs. observations"));
    if (book.recent.length) {
      for (const r of book.recent.slice(0, 12)) {
        const rain = r.kind === "rain";
        const label = rain
          ? (r.nws ? "NWS" : model_name(data.model)) +
            " " +
            Math.round(r.value) +
            "%"
          : units.temp(r.value) + " forecast";
        const result = rain
          ? r.result
            ? "Radar estimated precipitation"
            : "No precipitation on radar"
          : units.temp(r.result) + " at " + r.source;
        metric(
          word(r.time) + " · " + label,
          result,
          "Saved " +
            word(r.saved) +
            " · " +
            (rain ? "MRMS hour ending " : "Observed ") +
            stamp(r.observed, data.timezone, "minute"),
        );
      }
      sub(
        "These predictions were saved 1–24 hours ahead. Station readings are within 15 minutes of the forecast hour. Radar estimates can miss light rain and snow. One outcome alone can’t validate a probability.",
      );
    } else {
      sub(
        "Future visits can match saved predictions against nearby temperatures or NOAA’s hourly radar estimate. Each check needs a forecast saved at least one hour in advance.",
      );
    }
    const sample = states.analysis?.data;
    if (sample?.at && !states.analysis.delayed) {
      const t = sample.at / 1000;
      metric(
        "Latest radar estimate",
        sample.detected ? "Precipitation detected" : "None detected",
        "NOAA MRMS · " +
          word(t - 3600) +
          " – " +
          stamp(t, data.timezone, "short"),
      );
    }
    const site = states.station?.data;
    if (site?.km <= 15 && /^K[A-Z0-9]{3}$/.test(site.id)) {
      if (previous?.dataset.site === site.id) {
        // The open comparison can be loading or finished. Preserve both the
        // result and any in-flight request across automatic station checks.
        content.append(previous);
      } else {
        const container = node("div", null, "archive-container");
        container.dataset.site = site.id;
        content.append(container);
        const check = node(
          "button",
          "Compare the past week at " + site.id,
          "full-button",
        );
        check.id = "archive-check";
        const archive = node("section", null, "archive-check");
        container.append(check, archive);
        check.onclick = async () => {
          controller?.abort();
          const request = new AbortController();
          controller = request;
          check.disabled = true;
          check.textContent = "Matching past forecasts…";
          try {
            const results = await previousWeek(place, site.id, request.signal);
            if (request.signal.aborted || !archive.isConnected) return;
            const first = results[0];
            archive.replaceChildren(
              node("h3", "Day-ahead temperature error"),
              node(
                "p",
                first.count +
                  " hours at " +
                  site.id +
                  " · " +
                  stamp(first.from, data.timezone, "date") +
                  " – " +
                  stamp(first.to, data.timezone, "date"),
                "fine",
              ),
            );
            for (const row of results) {
              const value =
                (row.mae * (units.fahrenheit ? 1.8 : 1)).toFixed(1) +
                (units.fahrenheit ? "°F" : "°C");
              metric(
                model_name(row.model),
                value,
                "Average absolute error",
                archive,
              );
            }
            archive.append(
              node(
                "p",
                "Compared earlier Open-Meteo model runs with verified NWS station temperatures within 15 minutes of each hour. A single week at one airport says little about long-term performance or rain timing.",
                "fine",
              ),
            );
            check.remove();
          } catch {
            if (request.signal.aborted) return;
            archive.replaceChildren(
              node(
                "p",
                "The matched history is unavailable. Retry when both the archive and station are reporting.",
                "fine",
              ),
            );
            check.disabled = false;
            check.textContent = "Try again";
          } finally {
            if (request === controller) controller = null;
          }
        };
      }
    }
    sub(
      current.persisted
        ? "This history stays on this device. TrueCast keeps up to 48 hours of forecast snapshots and the latest 48 matches from the past week. Only hours covered by the same source are compared."
        : "Device storage is unavailable. New comparisons will last only for this session.",
    );
    const clean = node("button", "Clear comparison history", "full-button");
    clean.id = "clear-comparison";
    clean.onclick = () => {
      store.set(key, {});
      reset();
      $("detail-dialog").close();
    };
    content.append(clean);
    sheet("Forecast changes", content, place.name);
    if (restore) $(restore)?.focus({ preventScroll: true });
    dialog.scrollTop = scroll;
  }
  return { reset, capture, open };
}
