import {
  station_report,
  distance_km,
  local_temperature,
} from "./pkg/truecast.js";
import { $, store, node, json } from "./api.js";
export async function nwsPoint(place, { signal } = {}) {
  if (place.country_code && place.country_code !== "US")
    return { supported: false };
  const key = `truecast-nws-point-${place.latitude.toFixed(4)}-${place.longitude.toFixed(4)}`,
    cached = store.get(key, null);
  if (
    cached &&
    Date.now() - cached.at <
      Math.min(
        21600000,
        cached.expiresAt ? Math.max(0, cached.expiresAt - cached.at) : 21600000,
      )
  )
    return cached.body;
  try {
    const result = await json(
      `https://api.weather.gov/points/${place.latitude.toFixed(4)},${place.longitude.toFixed(4)}`,
      { signal, metadata: true },
    );
    const body = { supported: true, ...result.body.properties };
    store.set(key, { at: Date.now(), expiresAt: result.expiresAt, body });
    return body;
  } catch (e) {
    if (e.status === 404) {
      const body = { supported: false };
      store.set(key, { at: Date.now(), body });
      return body;
    }
    throw e;
  }
}
const official = (url) =>
  typeof url === "string" && url.startsWith("https://api.weather.gov/");
export function sourceTools({
  getPlace,
  getModel,
  getStation,
  present,
  temp,
  wind,
  rain,
  pressure,
  measurements,
}) {
  let request = 0,
    controller;
  const cancel = () => {
    request++;
    controller?.abort();
  };
  $("detail-dialog").addEventListener("close", cancel);
  addEventListener("truecast:place", cancel);
  function begin(title) {
    cancel();
    controller = new AbortController();
    const token = request,
      content = node("div");
    content.append(node("p", "Checking the official source…", "muted"));
    present(title, content);
    return { token, content, signal: controller.signal };
  }
  function active(token, title) {
    return (
      token === request &&
      $("detail-dialog").open &&
      $("detail-title").textContent === title
    );
  }
  function facts(items) {
    const g = node("div", null, "detail-facts");
    for (const [label, value] of items) {
      const row = node("div");
      row.append(node("span", label), node("strong", value));
      g.append(row);
    }
    return g;
  }
  async function outlook() {
    const title = "Official US forecast",
      { token, content, signal } = begin(title),
      p = getPlace();
    try {
      const point = await nwsPoint(p, { signal });
      if (!active(token, title)) return;
      if (!point.supported || !official(point.forecast)) {
        content.replaceChildren(
          node(
            "p",
            "This location is outside the supported NWS point-forecast area. The global Open-Meteo forecast remains available.",
            "muted",
          ),
        );
        return;
      }
      const key = `truecast-nws-outlook-${p.latitude}-${p.longitude}`,
        cached = store.get(key, null);
      const result =
        cached && Date.now() - cached.at < 600000
          ? cached
          : { at: Date.now(), body: await json(point.forecast, { signal }) };
      if (!Array.isArray(result.body.properties?.periods))
        throw new Error("No forecast periods");
      store.set(key, result);
      if (!active(token, title)) return;
      content.replaceChildren();
      const props = result.body.properties;
      const stamp = (value) =>
        new Date(value).toLocaleString("en", {
          timeZone: point.timeZone || undefined,
          timeZoneName: "short",
        });
      const periods = props.periods
        .filter((period) => Date.parse(period.endTime) > Date.now())
        .slice(0, 8);
      if (!periods.length) throw new Error("No remaining forecast periods");
      content.append(
        node(
          "p",
          `National Weather Service · Updated ${props.updateTime || props.updated ? stamp(props.updateTime || props.updated) : "source issue time unavailable"}`,
          "fine",
        ),
      );
      for (const period of periods) {
        const card = node("article", null, "official-period");
        const c =
          period.temperatureUnit === "F"
            ? (period.temperature - 32) / 1.8
            : period.temperature;
        card.append(
          node(
            "h3",
            `${period.name} · ${Number.isFinite(period.temperature) ? temp(c) : "—"}`,
          ),
          node(
            "small",
            `${stamp(period.startTime)} – ${stamp(period.endTime)}`,
          ),
          node("p", period.detailedForecast || period.shortForecast),
        );
        content.append(card);
      }
      content.append(
        node(
          "p",
          `Retrieved ${stamp(result.at)}. This independent NWS narrative covers different periods from the global hourly forecast; values are not silently blended.`,
          "fine",
        ),
      );
    } catch (e) {
      if (active(token, title))
        content.replaceChildren(
          node(
            "p",
            "The official local forecast is unavailable. Your global forecast remains available.",
            "muted",
          ),
        );
    }
  }
  async function observation() {
    const title = "Nearby station observation",
      { token, content, signal } = begin(title),
      p = getPlace();
    try {
      const point = await nwsPoint(p, { signal });
      if (!active(token, title)) return;
      if (!point.supported || !official(point.observationStations)) {
        content.replaceChildren(
          node(
            "p",
            "Nearby-station integration currently covers supported US locations only. Model conditions remain available worldwide.",
            "muted",
          ),
        );
        return;
      }
      const key = stationKey(p);
      const cache = store.get(key, null);
      const obs =
        cache?.body && (Date.now() - cache.at < 180000 || !navigator.onLine)
          ? cache.body
          : await nearbyReading(p, { signal, point });
      if (!active(token, title)) return;
      if (!Number.isFinite(obs?.temperature) || Date.now() - obs.at > 5400000) {
        content.replaceChildren(
          node(
            "p",
            "No recent, quality-verified NWS temperature or matching airport report was found within 50 km. Try again later.",
            "muted",
          ),
        );
        return;
      }
      const metric = measurements() === "metric";
      const fmt = (at) =>
        new Date(at).toLocaleString("en-US", {
          timeZone: point.timeZone || undefined,
          weekday: "short",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        });
      const model = getModel();
      const station = getStation?.();
      const local =
        local_temperature(obs.id, obs.km, obs.at, Date.now()) &&
        (!station || (station.id === obs.id && station.at === obs.at));
      const used = station?.fields.join(", ") || "temperature";
      content.replaceChildren(
        node(
          "small",
          (obs.source === "iem"
            ? "Airport METAR via Iowa State IEM"
            : "Verified NWS temperature") +
            (navigator.onLine ? "" : " · Offline copy"),
          "eyebrow",
        ),
        node("p", temp(obs.temperature), "detail-summary"),
        node("h3", [obs.name, obs.id].filter(Boolean).join(" · ")),
        facts([
          ["Observed", fmt(obs.at)],
          [
            "Distance",
            (obs.km / (metric ? 1 : 1.609344)).toFixed(1) +
              (metric ? " km" : " mi"),
          ],
          ["Wind", wind(obs.wind)],
          ["Dew point", temp(obs.dew)],
          [
            "Humidity",
            Number.isFinite(obs.humidity)
              ? Math.round(obs.humidity) + "%"
              : "—",
          ],
          [
            "Visibility",
            Number.isFinite(obs.visibility)
              ? (obs.visibility / (metric ? 1000 : 1609.344)).toFixed(1) +
                (metric ? " km" : " mi")
              : "—",
          ],
          ["Sea-level pressure", pressure(obs.pressure)],
          [
            "Past hour precipitation",
            Number.isFinite(obs.precipitation)
              ? rain(obs.precipitation)
              : "No gauge report",
          ],
          ...(model
            ? [
                [
                  "Model estimate · " + fmt(model.time * 1000),
                  temp(model.temperature_2m),
                ],
              ]
            : []),
        ]),
        node(
          "p",
          local
            ? "TrueCast uses " +
                obs.id +
                " for " +
                used +
                ". Other current readings and the forecast use model data. Feels like is a calculated estimate."
            : "This station is shown for comparison. TrueCast uses only identified stations within 15 km that reported in the past 40 minutes for the main temperature.",
          "fine",
        ),
        node(
          "p",
          "Terrain and elevation can make weather at the airport different from your location. A missing precipitation report tells us nothing about whether it rained.",
          "fine",
        ),
      );
    } catch (e) {
      if (active(token, title))
        content.replaceChildren(
          node(
            "p",
            "Nearby observations could not be checked. Try again when you have a connection.",
            "muted",
          ),
        );
    }
  }
  return { outlook, observation, cancel };
}

export const stationKey = (p) =>
  "truecast-observation-v6-" + p.latitude + "-" + p.longitude;

async function stationList(place, point, signal) {
  const key = "truecast-stations-" + point.observationStations;
  const cached = store.get(key, null);
  let rows =
    cached?.at <= Date.now() && Date.now() - cached.at < 21600000
      ? cached.body
      : null;
  if (!Array.isArray(rows)) {
    const stations = await json(point.observationStations, {
      signal,
      timeoutMs: 8000,
    });
    if (!Array.isArray(stations.features))
      throw new Error("Missing station list");
    rows = stations.features.flatMap((s) => {
      if (
        s.geometry?.type !== "Point" ||
        !/^https:\/\/api\.weather\.gov\/stations\/[A-Za-z0-9_-]+$/.test(s.id)
      )
        return [];
      const [lon, lat] = s.geometry.coordinates || [];
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
      const id = s.properties?.stationIdentifier || "";
      const state =
        /\/([A-Z]{2})Z\d+$/.exec(s.properties?.forecast)?.[1] ||
        point.relativeLocation?.properties?.state;
      return [
        {
          url: s.id,
          id,
          name: s.properties?.name || id || "Nearby station",
          lat,
          lon,
          state,
        },
      ];
    });
    if (rows.length) store.set(key, { at: Date.now(), body: rows });
  }
  return rows
    .filter((s) => official(s?.url))
    .map((s) => ({
      ...s,
      km: distance_km(place.latitude, place.longitude, s.lat, s.lon),
    }))
    .filter((s) => s.km <= 50)
    .sort((a, b) => a.km - b.km)
    .slice(0, 3);
}

async function readReport(site, source, signal) {
  const network = site.state + "_ASOS";
  const url =
    source === "nws"
      ? site.url + "/observations/latest?require_qc=true"
      : "https://mesonet.agron.iastate.edu/api/1/currents.json?network=" +
        network +
        "&station=" +
        site.id.slice(1);
  const response = await json(url, {
    signal,
    cache: "no-cache",
    timeoutMs: 7500,
  });
  const report =
    source === "nws"
      ? response.properties
      : response.data?.find((o) => o.station === site.id.slice(1));
  const at = Date.parse(
    source === "nws" ? report?.timestamp : report?.utc_valid,
  );
  if (!Number.isFinite(at)) return null;
  const metarTime =
    new Date(at).toISOString().slice(8, 16).replace(/\D/g, "") + "Z";
  const raw = station_report(
    JSON.stringify({
      ...site,
      at,
      source,
      network,
      report,
      metarTime,
      name: report?.stationName || site.name,
    }),
    Date.now(),
  );
  return raw ? JSON.parse(raw) : null;
}

export async function nearbyReading(place, { signal, point }) {
  if (!point.supported || !official(point.observationStations))
    return { unsupported: true };
  const sites = await stationList(place, point, signal);
  if (!sites.length) return { missing: true };
  const lookups = sites.map((site) => readReport(site, "nws", signal));
  // IEM receives some ASOS/AWOS reports earlier. Only query by public
  // station ID, and never substitute a farther airport with a newer report.
  const closest = sites[0];
  if (
    closest.km <= 15 &&
    /^K[A-Z0-9]{3}$/.test(closest.id) &&
    /^[A-Z]{2}$/.test(closest.state)
  )
    lookups.push(readReport(closest, "iem", signal));
  const results = await Promise.allSettled(lookups);
  if (signal?.aborted) throw signal.reason;
  const usable = results.map((r) => r.value).filter(Boolean);
  if (!usable.length && results.every((r) => r.status === "rejected"))
    throw results[0].reason;
  const rank = (o) => Number(local_temperature(o.id, o.km, o.at, Date.now()));
  return (
    usable.sort(
      (a, b) => rank(b) - rank(a) || a.km - b.km || b.at - a.at,
    )[0] || { missing: true }
  );
}
