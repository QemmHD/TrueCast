import { drawForecastChart } from "./forecast-chart.js";
import init, {
  TrueCast,
  Units,
  condition,
  normalize_forecast,
  choose_model,
  model_name,
  forecast_url,
  compare_hour,
  uv_label,
  compass,
} from "./pkg/truecast.js";
import {
  current_url,
  normalize_current,
  local_temperature,
  local_current,
  with_nws,
  valid_saved_forecast,
  valid_saved_current,
} from "./pkg/truecast.js";
import {
  nationalHours,
  nearTerm,
  contiguousUS,
  rainDetails,
  dailyChance,
  radarReturn,
  radarLabel,
  quarters,
  shortOutlook,
} from "./precipitation.js";
import { stamp, localDayIndex, nearTermClock } from "./clock.js";
import { linkedPlace, placeSearch, validPlace } from "./places.js";
import { createHistory, radarEstimate } from "./history.js";
import { createSky } from "./sky.js";
import { windowCalendar } from "./weather-intelligence.js";
import { createConditions } from "./conditions.js";
import { createForecastStrip } from "./forecast-strip.js";
import { createEnvironment } from "./environment.js";
import { $, store, node, json, reducedMotion } from "./api.js";
import { initUI, sheet } from "./ui.js";
import { createRadar } from "./radar.js";
import { RefreshResource, freshnessText } from "./refresh.js";
import {
  activeHourIndex,
  selectionAfterRefresh,
  validForecast,
} from "./forecast-time.js";
import { nwsPoint, sourceTools, nearbyReading, stationKey } from "./sources.js";
initUI();
try {
  await init();
} catch (error) {
  $("service-banner").hidden = false;
  $("service-message").textContent =
    "TrueCast could not start. Reconnect and reload to download the weather engine.";
  $("retry").onclick = () => location.reload();
  $("condition").textContent = "Unable to start";
  $("change-brief").textContent = "Reload when online.";
  throw error;
}
const sky = createSky();
let engine,
  previewMetric = "temperature",
  modelPreference = store.get("truecast-model", "auto");
if (
  !["auto", "ecmwf_ifs", "gfs_seamless", "best_match"].includes(modelPreference)
)
  modelPreference = "auto";
function chosenModel() {
  return choose_model(
    modelPreference,
    place.country_code || "",
    place.latitude,
    place.longitude,
  );
}

let unit = store.get("truecast-unit", "F"),
  measurements = store.get("truecast-measurements", "imperial");
if (!store.get("truecast-fahrenheit-v3", false)) {
  unit = "F";
  store.set("truecast-unit", "F");
  store.set("truecast-fahrenheit-v3", true);
}
const defaultPlace = {
  name: "London",
  country: "United Kingdom",
  country_code: "GB",
  latitude: 51.5072,
  longitude: -0.1276,
};
let place = store.get("truecast-last", defaultPlace);
if (!validPlace(place)) place = defaultPlace;

let saved = store.get("truecast-places", []);
saved = Array.isArray(saved) ? saved.filter(validPlace) : [];
let data,
  air,
  airStatus = "loading",
  alerts = { status: "loading", features: [] },
  generation = 0,
  resources = {},
  sourceStates = {},
  renderedStart = null,
  renderedDay = null,
  selectedTime = null,
  metric = "temperature",
  selected = 0,
  detailType = "",
  alertViewSignature = "",
  forecastPlot;
const units = new Units(unit === "F", measurements === "imperial");
const temp = (v) => units.temp(v);
const wind = (v) => units.wind(v);
const rain = (v) => units.rain(v);
const number = (n, s = "") =>
  Number.isFinite(n) ? `${Math.round(n)}${s}` : "—";
const time = (t) =>
  stamp(t, data?.timezone || place?.timezone || "UTC", "minute");
const day = (t) => stamp(t, data?.timezone || place?.timezone || "UTC", "date");
const pressure = (n) => units.pressure(n);
function start() {
  if (!data) return 0;
  return activeHourIndex(data.hourly.time);
}
function todayIndex() {
  return data ? localDayIndex(data) : 0;
}
function metricValue(i) {
  const h = data.hourly;
  return metric === "rain"
    ? h.precipitation_probability[i + 1]
    : metric === "wind"
      ? h.wind_speed_10m[i]
      : h.temperature_2m[i];
}
function formatMetric(n) {
  return metric === "rain"
    ? number(n, "%")
    : metric === "wind"
      ? wind(n)
      : temp(n);
}
function savedPlaces() {
  $("favorites").replaceChildren();
  $("favorites-empty").hidden = saved.length > 0;
  saved.forEach((p) => {
    const row = node("div", null, "saved-place"),
      b = node("button", p.name),
      remove = node("button", "✕", "icon-button");
    b.append(
      node(
        "small",
        `${p.latitude.toFixed(2)}°, ${p.longitude.toFixed(2)}°`,
        "saved-place-meta",
      ),
    );
    b.setAttribute(
      "aria-pressed",
      String(p.latitude === place.latitude && p.longitude === place.longitude),
    );
    b.onclick = () => load(p);
    remove.setAttribute("aria-label", `Remove ${p.name}`);
    remove.onclick = () => {
      saved = saved.filter((x) => x !== p);
      store.set("truecast-places", saved);
      savedPlaces();
    };
    row.append(b, remove);
    $("favorites").append(row);
  });
  window.dispatchEvent(new Event("truecast:saved"));
  const isSaved = saved.some(
    (p) => p.latitude === place.latitude && p.longitude === place.longitude,
  );

  $("save").setAttribute(
    "aria-label",
    isSaved ? "Remove current place from favorites" : "Save current place",
  );
  $("save").setAttribute("aria-pressed", String(isSaved));
}
function syncUnits() {
  units.fahrenheit = unit === "F";
  units.imperial = measurements === "imperial";
  $("units").textContent = unit === "F" ? "°F / °C" : "°C / °F";
  $("measurements").value = measurements;
  for (const b of document.querySelectorAll("[data-unit]")) {
    b.setAttribute("aria-pressed", String(b.dataset.unit === unit));
  }
  $("model").value = modelPreference;
  const id = chosenModel();
  $("model-note").textContent =
    (modelPreference === "auto"
      ? "Automatic uses NOAA for U.S. cities and ECMWF elsewhere. Pins without a country use a regional estimate. "
      : "") +
    "Current choice for " +
    place.name +
    " is " +
    model_name(id) +
    "." +
    (id === "ecmwf_ifs"
      ? " NOAA GFS supplies UV and extends the forecast beyond ECMWF coverage."
      : "");
}
function updateSun() {
  if (!data) return;
  const k = todayIndex(),
    d = data.daily,
    now = Date.now() / 1000;
  const rise = d.sunrise[k],
    set = d.sunset[k];
  const available = Number.isFinite(rise) && Number.isFinite(set) && rise < set;
  const progress = available
    ? Math.max(0, Math.min(1, (now - rise) / (set - rise)))
    : 0;
  const next = d.sunrise
    .flatMap((r, i) => [
      [r, "Sunrise"],
      [d.sunset[i], "Sunset"],
    ])
    .filter(([t]) => Number.isFinite(t) && t > now)
    .sort((a, b) => a[0] - b[0])[0];
  const mins = (t) => {
    const n = Math.max(0, Math.round(t / 60));
    return Math.floor(n / 60) + "h " + (n % 60) + "m";
  };
  $("today-sunset").textContent = time(next?.[0]);
  document.querySelector(".sun-strip small").textContent =
    next?.[1] || "Sun times unavailable";
  $("home-rise").textContent = time(rise);
  $("home-set").textContent = time(set);
  $("sun-span").textContent = available
    ? mins(set - rise) + " daylight"
    : "No sun times";
  $("sun-dot").style.display =
    !available || now < rise || now > set ? "none" : "";
  $("sun-dot").setAttribute("cx", String(18 + 264 * progress));
  $("sun-dot").setAttribute("cy", String(57 - 188 * progress * (1 - progress)));
  $("sun-past").style.strokeDasharray = progress * 100 + " 100";
  $("daylight-progress").style.width = 100 * progress + "%";
  $("daylight-label").textContent = !available
    ? "—"
    : now >= rise && now < set
      ? mins(set - now) + " left"
      : "Night";
}
function updateClock() {
  if (!data) return;
  const now = Date.now() / 1000;
  $("date").textContent = stamp(now, data.timezone, "full") + " · " + time(now);
  $("date").dateTime = new Date().toISOString();
  updateSun();
}
function setReading(id, value) {
  const el = $(id);
  if (el.textContent === value) return;
  el.textContent = value;
  if (el.getClientRects().length && !reducedMotion()) {
    el.animate(
      [
        { transform: "translateY(5px)", opacity: 0.3 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 320, easing: "cubic-bezier(.22,.75,.2,1)" },
    );
  }
}
function setMeter(key, percent) {
  const meter = document.querySelector(".instrument." + key + " .meter");
  meter.classList.toggle("missing", !Number.isFinite(percent));
  meter.style.setProperty(
    "--value",
    Math.min(100, Math.max(0, percent || 0)) + "%",
  );
}
function renderCurrent() {
  const c = data.current,
    d = data.daily,
    k = todayIndex();
  engine.update(Date.now() / 1000, k, units.fahrenheit, units.imperial);
  const now = JSON.parse(engine.current());
  document.body.dataset.night = String(c.is_day === 0);
  sky.show(engine.scene(), c);
  updateClock();
  renderStation();
  $("condition").textContent = now.condition;
  $("feels").textContent = now.feels;
  $("range").textContent = "H: " + now.high + "   L: " + now.low;
  $("weather-art").innerHTML = now.icon;
  renderRainBrief();
  $("forecast-story").textContent = now.brief;
  $("today-rain").textContent = now.chance;
  $("rain-caption").textContent =
    [
      d.precipitation_probability_max[k] != null
        ? data.nws_days?.[k]
          ? "Peak ahead"
          : "Hourly peak"
        : null,
      d.precipitation_sum[k] != null ? now.accumulation + " today" : null,
    ]
      .filter(Boolean)
      .join(" · ") || "No daily estimate";
  $("wind").textContent = now.wind;
  const localWind = data.station?.fields.includes("wind");
  $("wind-caption").textContent =
    [
      c.wind_speed_10m === 0 ? "Calm" : now.direction,
      c.wind_gusts_10m != null ? "Gusts " + now.gust : null,
      localWind ? data.station.id : null,
    ]
      .filter(Boolean)
      .join(" · ") || "Gusts unavailable";
  $("needle").hidden = !Number.isFinite(c.wind_direction_10m);
  $("needle").style.transform =
    "rotate(" + (c.wind_direction_10m || 0) + "deg)";
  $("humidity").textContent = now.humidity;
  $("humidity-caption").textContent = "Dew point " + now.dew;
  setMeter("humidity", c.relative_humidity_2m);
  $("uv").textContent = now.uv.endsWith(".0") ? now.uv.slice(0, -2) : now.uv;
  $("uv-caption").textContent = now.uvLabel + " · Max " + now.uvMax;
  setMeter(
    "uv",
    Number.isFinite(now.uvLevel) ? (now.uvLevel / 11) * 100 : null,
  );
  $("pressure").textContent = now.pressure;
  $("pressure-caption").textContent = "Sea level";
  $("visibility").textContent = now.visibility;
  $("visibility-caption").textContent = Number.isFinite(c.cloud_cover)
    ? "Cloud cover " + now.cloud
    : "Hourly estimate";
  $("attribution-model").textContent =
    "· " +
    now.model +
    (data.national?.issued ? " · Hourly chances from NWS where available" : "");
}
function render() {
  syncUnits();
  if (!data || !engine) return;
  const d = data.daily,
    k = todayIndex();
  renderCurrent();
  document.querySelector('[data-forecast-view="daily"]').textContent =
    d.time.length - k + " days";
  $("outlook-title").textContent = d.time.length - k + "-day forecast";
  $("outlook-summary").textContent =
    day(d.time[k] + 43200) +
    " – " +
    day(d.time.at(-1) + 43200) +
    " · " +
    data.timezone.replaceAll("_", " ");
  $("week-title").textContent =
    Math.min(d.time.length - k, 7) + "-day forecast";
  $("week-rows").innerHTML = engine.days(true);
  $("days").innerHTML = engine.days(false);
  renderPreview();
  renderSignals();
  syncHomeFocus();
  renderForecast();
  renderPlan();
  renderAir();
  if ($("detail-dialog").open && detailType && detailType !== "alerts") {
    if (detailType === "rain") updateRainDetails();
    else {
      const scroll = $("detail-dialog").scrollTop;
      if (detailType.startsWith("day:"))
        showDay(Number(detailType.split(":")[1]));
      else showDetail(detailType);
      $("detail-dialog").scrollTop = scroll;
    }
  }
  renderedStart = start();
  renderedDay = k;
}
function syncHomeFocus() {
  const storm = document.body.dataset.homeFocus === "storm";
  $("hero-outlook-days").textContent = storm
    ? "Observed radar"
    : (data ? data.daily.time.length - todayIndex() : 16) + " days";
  $("hero-outlook").href = storm ? "#map" : "#forecast";
  $("hero-outlook").querySelector("span").textContent = storm
    ? "Stormwatch"
    : "Extended outlook";
  $("hero-future-map").querySelector("b").textContent = storm
    ? "Open lightning"
    : "Future maps";
}
addEventListener("truecast:home-focus", syncHomeFocus);
function renderPreview() {
  if (!engine) return;
  $("preview-hours").innerHTML = engine.preview(
    previewMetric,
    observed()?.temperature,
  );
  $("preview-hours").dataset.plot = previewMetric;
  for (const b of document.querySelectorAll("[data-preview-metric]"))
    b.setAttribute(
      "aria-pressed",
      String(b.dataset.previewMetric === previewMetric),
    );
  requestAnimationFrame(updatePreviewButtons);
}
function updatePreviewButtons() {
  const el = $("preview-hours");
  $("earlier").disabled = el.scrollLeft <= 1;
  $("later").disabled = el.scrollWidth - el.clientWidth - el.scrollLeft <= 1;
}
function openHour(index = 0, nextMetric = "temperature") {
  selected = index;
  metric = nextMetric;
  if (index >= Number($("horizon").value))
    $("horizon").value = index < 72 ? "72" : index < 144 ? "144" : "384";
  document.querySelector('[data-forecast-view="hourly"]').click();
  renderForecast();
  location.hash = "forecast";
  requestAnimationFrame(() => {
    $("main").scrollTop = 0;
    forecastStrip.sync(selected);
  });
}
$("preview-hours").onscroll = updatePreviewButtons;
new ResizeObserver(updatePreviewButtons).observe($("preview-hours"));
for (const [id, dir] of [
  ["earlier", -1],
  ["later", 1],
]) {
  $(id).onclick = () =>
    $("preview-hours").scrollBy({
      left: dir * $("preview-hours").clientWidth * 0.85,
      behavior: reducedMotion() ? "instant" : "smooth",
    });
}
$("preview-hours").onclick = (e) => {
  const b = e.target.closest("[data-preview]");
  if (b) openHour(Number(b.dataset.preview), previewMetric);
};
for (const b of document.querySelectorAll("[data-preview-metric]"))
  b.onclick = () => {
    const left = $("preview-hours").scrollLeft;
    previewMetric = b.dataset.previewMetric;
    renderPreview();
    $("preview-hours").scrollLeft = left;
  };
for (const a of document.querySelectorAll("#open-hourly,#see-hours"))
  a.onclick = (e) => {
    e.preventDefault();
    openHour(0, previewMetric);
  };

function renderSignals() {
  if (!data) return;
  const items = JSON.parse(engine.signals()),
    rail = $("weather-signals");
  rail.replaceChildren();
  for (const item of items) {
    const b = node("button", null, "weather-signal");
    b.dataset.signal = item.kind;
    const value =
      item.kind === "rain"
        ? number(item.value, "%")
        : item.kind === "wind"
          ? wind(item.value)
          : item.kind === "temperature"
            ? temp(item.value)
            : time(item.time);
    const sameDay = day(item.time) === day(Date.now() / 1000);
    const at = sameDay
      ? time(item.time)
      : `${new Intl.DateTimeFormat("en", { weekday: "short", timeZone: data.timezone }).format(new Date(item.time * 1000))} ${time(item.time)}`;
    b.append(
      node("small", item.label),
      node("strong", value),
      node(
        "span",
        item.kind === "sun" ? "Next sun event" : `${at} · ${item.detail}`,
      ),
    );
    b.onclick = () => {
      selected = Math.max(
        0,
        data.hourly.time.findIndex((t) => t >= item.time) - start(),
      );
      metric =
        item.kind === "rain"
          ? "rain"
          : item.kind === "wind"
            ? "wind"
            : "temperature";
      renderForecast();
      document.querySelector('[data-forecast-view="hourly"]').click();
      location.hash = "forecast";
    };
    rail.append(b);
  }
}
function uvLabel(n) {
  return uv_label(n) + " · Daily maximum";
}
function renderForecast() {
  if (!data) return;
  const h = data.hourly,
    begin = start(),
    count = Math.max(
      0,
      Math.min(Number($("horizon").value), h.time.length - begin),
    );
  selected = Math.min(Math.max(0, selected), Math.max(0, count - 1));
  document
    .querySelectorAll("[data-metric]")
    .forEach((n) =>
      n.setAttribute("aria-pressed", String(n.dataset.metric === metric)),
    );
  $("forecast-scrub").max = Math.max(0, count - 1);
  $("forecast-scrub").value = selected;
  $("forecast-scrub").disabled = count === 0;
  engine.explore(count, metric, selected);
  const chart = $("forecast-chart");
  const values = Array.from({ length: count }, (_, i) =>
    metricValue(begin + i),
  );
  forecastPlot = drawForecastChart({
    target: chart,
    values,
    times: h.time.slice(begin, begin + count),
    isDay: h.is_day.slice(begin, begin + count),
    metric,
    secondary:
      metric === "wind"
        ? h.wind_gusts_10m.slice(begin + 1, begin + 1 + count)
        : [],
    format: formatMetric,
    formatTime: (t) =>
      Number($("horizon").value) > 24
        ? `${new Intl.DateTimeFormat("en", { weekday: "short", timeZone: data.timezone }).format(new Date(t * 1000))} ${time(t)}`
        : time(t),
    unit:
      metric === "rain"
        ? "Precipitation chance · %"
        : metric === "temperature"
          ? "Temperature · °" + unit
          : "Wind speed · " + (measurements === "imperial" ? "mph" : "km/h"),
    onSelect: (index) => selectHour(index),
  });
  $("hours").innerHTML = engine.hours();
  selectHour(selected);
}
$("hours").onclick = (e) => {
  const b = e.target.closest(".hour");
  if (b) selectHour(Number(b.dataset.index), { smooth: true });
};
function selectHour(index, { align = true, smooth = false } = {}) {
  if (!engine || !data) return;
  selected = engine.choose(index);
  const reading = JSON.parse(engine.selection());
  if (!reading) {
    $("selected-value").textContent = "—";
    $("selected-condition").textContent = "No upcoming forecast";
    $("selected-icon").replaceChildren();
    $("hour-detail").replaceChildren();
    return;
  }
  selectedTime = reading.time;
  $("selected-date").textContent = reading.stamp;
  $("selected-date").dataset.validAt = String(reading.time);
  $("selected-value").textContent = reading.value;
  $("selected-condition").textContent = reading.description;
  $("selected-icon").innerHTML = reading.icon;
  $("selected-model").textContent =
    reading.model +
    (reading.chanceSource && reading.chanceSource !== reading.model
      ? " · " + reading.chanceSource + " chance"
      : "");
  $("selected-interval").textContent =
    "Precipitation and gusts · " + reading.interval;
  $("forecast-scrub").value = selected;
  $("forecast-scrub").style.setProperty(
    "--progress",
    (selected / Math.max(1, Number($("forecast-scrub").max))) * 100 + "%",
  );
  $("forecast-scrub").setAttribute(
    "aria-valuetext",
    reading.stamp + ", " + reading.value,
  );
  forecastPlot?.setSelected(selected);
  $("hours")
    .querySelector('[aria-pressed="true"]')
    ?.setAttribute("aria-pressed", "false");
  $("hours").children[selected]?.setAttribute("aria-pressed", "true");
  if (align) forecastStrip.sync(selected, { smooth });
  $("hour-detail").replaceChildren(
    ...reading.facts.map(([label, value]) => {
      const cell = node("div");
      cell.append(node("small", label), node("strong", value));
      return cell;
    }),
  );
}
function showDay(i) {
  if (!data || !data.daily.time[i]) return;
  const d = data.daily,
    t = d.time[i];
  detailType = "day:" + i;
  const content = node("div");
  content.append(
    node("p", condition(d.weather_code[i]), "detail-summary"),
    facts([
      [
        "High / low",
        temp(d.temperature_2m_max[i]) + " / " + temp(d.temperature_2m_min[i]),
      ],
      [dailyChance(data, i), number(d.precipitation_probability_max[i], "%")],
      ["Precipitation", rain(d.precipitation_sum[i])],
      ...(d.snowfall_sum?.[i] > 0
        ? [
            [
              "Snowfall",
              measurements === "imperial"
                ? (d.snowfall_sum[i] / 2.54).toFixed(1) + " in"
                : d.snowfall_sum[i].toFixed(1) + " cm",
            ],
          ]
        : []),
      ["Maximum wind", wind(d.wind_speed_10m_max[i])],
      [
        "Maximum UV",
        Number.isFinite(d.uv_index_max[i]) ? d.uv_index_max[i].toFixed(1) : "—",
      ],
      ["Sunrise / sunset", time(d.sunrise[i]) + " / " + time(d.sunset[i])],
    ]),
  );
  const id = model_name(data.daily_models[i]),
    uv = model_name(data.uv_model);
  content.append(
    node(
      "p",
      id + (id !== uv ? " · UV from " + uv : "") + " via Open-Meteo",
      "fine",
    ),
  );
  const idx = data.hourly.time.findIndex(
    (x, j) =>
      j >= start() &&
      stamp(x, data.timezone, "key") === stamp(t + 43200, data.timezone, "key"),
  );
  if (idx >= 0) {
    const action = node("button", "See hourly forecast", "full-button");
    action.onclick = () => {
      $("detail-dialog").close();
      openHour(idx - start());
    };
    content.append(action);
  }
  sheet(day(t + 43200), content, "Daily forecast");
}
for (const id of ["days", "week-rows"])
  $(id).onclick = (e) => {
    const b = e.target.closest("[data-day]");
    if (b) showDay(Number(b.dataset.day));
  };

function facts(items) {
  const g = node("div", null, "detail-facts");
  items.forEach(([label, value]) => {
    const row = node("div");
    row.append(node("span", label), node("strong", value));
    g.append(row);
  });
  return g;
}
function showDetail(type) {
  detailType = type;
  const c = data?.current,
    d = data?.daily,
    k = data ? todayIndex() : 0,
    content = node("div");
  if (type === "alerts") {
    renderAlertsInto(content);
    sheet("Official warnings", content, "LOCAL ALERTS");
    return;
  }
  if (!data) {
    content.append(
      node(
        "p",
        "Weather data is unavailable. Refresh when you have a connection.",
        "muted",
      ),
    );
    sheet("Weather details", content);
    return;
  }
  if (type === "all") {
    conditions.open();
    return;
  }
  if (type === "wind") {
    conditions.wind();
    return;
  }
  if (type === "sun") {
    conditions.sun();
    return;
  }
  let title = "All conditions",
    items = [];
  if (type === "rain") {
    startEcho();
    sheet(
      "Precipitation",
      rainDetails({
        engine,
        data,
        base: sourceStates.forecast.data,
        states: sourceStates,
        units,
        today: k,
        time: nearTermClock(data.timezone),
        openRadar: () => openMapLayer("radar"),
        openHour: (i) => {
          $("detail-dialog").close();
          openHour(i, "rain");
        },
      }),
      "Rain & snow",
    );
    return;
  } else if (type === "humidity") {
    title = "Humidity";
    content.append(
      node("p", number(c.relative_humidity_2m, "%"), "detail-summary"),
    );
    content.append(
      node(
        "p",
        data.station?.fields.includes("humidity")
          ? "From " + data.station.id + " · " + time(data.station.at / 1000)
          : "Current model estimate",
        "fine",
      ),
    );
    items = [
      ["Dew point", temp(c.dew_point_2m)],
      ["Air temperature", temp(c.temperature_2m)],
      ["Feels like", temp(c.apparent_temperature)],
    ];
    content.append(
      node(
        "p",
        "A higher dew point means more moisture in the air. When the air cools to the dew point, condensation can form.",
        "fine",
      ),
    );
  } else if (type === "pressure") {
    title = "Sea-level pressure";
    content.append(node("p", pressure(c.pressure_msl), "detail-summary"));
    content.append(
      node(
        "p",
        data.station?.fields.includes("pressure")
          ? "Observed at " +
              data.station.id +
              " · " +
              time(data.station.at / 1000)
          : "Sea-level model estimate",
        "fine",
      ),
    );
    const map = node("button", "Explore the pressure map", "full-button");
    map.onclick = () => openMapLayer("forecast", "pressure");
    content.append(map);
  } else if (type === "visibility") {
    title = "Visibility";
    content.append(
      node(
        "p",
        units.distance(c.visibility ?? data.hourly.visibility[start()]),
        "detail-summary",
      ),
    );
    items = [
      ["Cloud cover", number(c.cloud_cover, "%")],
      ["Relative humidity", number(c.relative_humidity_2m, "%")],
      [
        "Source",
        data.station?.fields.includes("visibility")
          ? data.station.id + " · " + time(data.station.at / 1000)
          : c.visibility == null
            ? "Hourly model"
            : "Current model",
      ],
    ];
  } else if (type === "uv") {
    title = "UV index";
    const now = JSON.parse(engine.current());
    content.append(node("p", now.uv + " · " + now.uvLabel, "detail-summary"));
    items = [
      ["Current hour", now.uv],
      ["Daily maximum", now.uvMax],
      ["UV model", now.uvModel],
    ];
    content.append(node("div", null, "uv-spectrum"));
    content.append(
      node(
        "p",
        "The UV forecast estimates outdoor intensity. Clouds, shade and altitude can change your exposure.",
        "fine",
      ),
    );
  } else if (type === "aqi") {
    title = "Air quality";
    content.append(node("p", $("aq-note").textContent, "detail-summary"));
    items = [
      ["US AQI", number(air?.current?.us_aqi)],
      [
        "PM2.5",
        Number.isFinite(air?.current?.pm2_5)
          ? `${air.current.pm2_5.toFixed(1)} μg/m³`
          : "—",
      ],
      [
        "PM10",
        Number.isFinite(air?.current?.pm10)
          ? `${air.current.pm10.toFixed(1)} μg/m³`
          : "—",
      ],
      [
        "Ozone",
        Number.isFinite(air?.current?.ozone)
          ? `${air.current.ozone.toFixed(1)} μg/m³`
          : "—",
      ],
    ];
    content.append(
      node(
        "p",
        "CAMS model via Open-Meteo. Regional resolution varies; this is not a neighborhood sensor reading.",
        "fine",
      ),
    );
  }
  content.append(facts(items));
  if (type === "aqi") {
    const button = node(
      "button",
      "Explore air & pollen forecast →",
      "full-button",
    );
    button.id = "open-air-forecast";
    button.onclick = () => environment.open();
    content.append(button);
  }
  content.append(
    node(
      "p",
      `${type === "aqi" ? "CAMS air quality" : "Open-Meteo model forecast"} · ${sourceStates[type === "aqi" ? "air" : "forecast"] ? freshnessText(sourceStates[type === "aqi" ? "air" : "forecast"], { time: (at) => new Date(at).toLocaleString("en", { timeZone: data.timezone, timeZoneName: "short" }) }) : "Unavailable"}`,
      "fine",
    ),
  );
  sheet(title, content);
}
function renderPlan() {
  if (!data) return;
  const activity = $("activity").value,
    duration = Number($("duration").value),
    priority = $("plan-priority").value,
    { windows, limits: bound } = JSON.parse(
      engine.plan(activity, duration, priority),
    ),
    limits = [bound.low, bound.high, bound.wind];
  store.set("truecast-plan", { activity, duration, priority });
  $("window").replaceChildren();
  $("other-windows").replaceChildren();
  $("plan-criteria").textContent =
    duration +
    " consecutive daylight hour" +
    (duration === 1 ? "" : "s") +
    " between " +
    temp(limits[0]) +
    " and " +
    temp(limits[1]) +
    ". Wind up to " +
    wind(limits[2]) +
    ", gusts up to " +
    wind(limits[2] * 1.7) +
    ", precipitation chance up to 25% and up to 0.1 mm per hour. We look 72 hours ahead. Check official warnings before heading out.";
  if (!windows.length) {
    $("window").append(
      node("span", "NO MATCHING WINDOW", "eyebrow"),
      node("h2", "No suitable daylight hours"),
      node(
        "p",
        "No complete interval meets your preferences in the next 72 hours. Try a shorter duration or another activity.",
        "muted",
      ),
    );
    return;
  }
  windows.forEach((w, index) => {
    const card =
        index === 0
          ? $("window")
          : node("article", null, "alternative-window surface"),
      stamp = `${day(w.start)} · ${time(w.start)} – ${time(w.end)}`;
    card.append(
      node(
        "small",
        index === 0
          ? priority === "earliest"
            ? "YOUR NEXT WINDOW"
            : "YOUR BEST FIT"
          : "ANOTHER GOOD WINDOW",
        "eyebrow",
      ),
      node("h2", `${time(w.start)} – ${time(w.end)}`),
      node("p", day(w.start), "window-day"),
    );
    const facts = node("div", null, "window-stats");
    for (const [label, value] of [
      ["Average", temp(w.meanTemp)],
      ["Rain chance", number(w.maxRain, "% max")],
      ["Wind", wind(w.maxWind)],
      ["Gusts", wind(w.maxGust)],
    ]) {
      const cell = node("div");
      cell.append(node("small", label), node("strong", value));
      facts.append(cell);
    }
    card.append(facts);
    const actions = node("div", null, "window-actions"),
      explore = node("button", "Explore these hours"),
      calendar = node("button", "Add to calendar");
    explore.onclick = () => {
      selected = Math.max(0, w.index - start());
      $("horizon").value = "72";
      renderForecast();
      document.querySelector('[data-forecast-view="hourly"]').click();
      location.hash = "forecast";
    };
    calendar.onclick = () => {
      const text = windowCalendar(
        w,
        place,
        `${stamp}. ${temp(w.meanTemp)} average; rain chance up to ${w.maxRain}%; wind up to ${wind(w.maxWind)}. Source: Open-Meteo via TrueCast.`,
      );
      const url = URL.createObjectURL(
          new Blob([text], { type: "text/calendar;charset=utf-8" }),
        ),
        a = node("a");
      a.href = url;
      a.download = `TrueCast-${activity}-${new Date(w.start * 1000).toISOString().slice(0, 10)}.ics`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    actions.append(explore, calendar);
    card.append(actions);
    if (index) $("other-windows").append(card);
  });
}
function renderAir() {
  const n = air?.current?.us_aqi;
  setMeter("aqi", Number.isFinite(n) ? (n / 300) * 100 : null);
  $("aqi").textContent = number(n);
  $("aq-note").textContent = !Number.isFinite(n)
    ? airStatus === "loading"
      ? "Loading…"
      : "Unavailable"
    : n <= 50
      ? "Good · US AQI"
      : n <= 100
        ? "Moderate · US AQI"
        : n <= 150
          ? "Sensitive groups · US AQI"
          : n <= 200
            ? "Unhealthy · US AQI"
            : n <= 300
              ? "Very unhealthy · US AQI"
              : "Hazardous · US AQI";
  if (Number.isFinite(n) && airStatus === "saved")
    $("aq-note").textContent = "Saved · " + $("aq-note").textContent;
}
function renderAlertsInto(content) {
  if (alerts.status === "loading") {
    content.append(node("p", "Checking official alerts…", "muted"));
    return;
  }
  if (alerts.status !== "ok" && alerts.status !== "unverified") {
    content.append(node("p", alerts.message, "muted"));
    return;
  }
  if (alerts.status === "unverified")
    content.append(node("p", alerts.message, "source-warning"));
  if (!alerts.features.length && alerts.status === "ok")
    content.append(
      node(
        "p",
        `No active NWS alerts returned for this point. Checked ${new Date(alerts.at).toLocaleTimeString()}.`,
        "muted",
      ),
    );
  alerts.features.forEach((f) => {
    const p = f.properties,
      card = node("article", null, "warning-detail");
    card.append(
      node("span", `${p.severity} · ${p.event}`, "eyebrow"),
      node("h3", p.headline || p.event),
      node("p", p.description),
      node(
        "p",
        p.instruction || "Follow instructions from the issuing authority.",
      ),
      node("small", `Expires ${new Date(p.expires).toLocaleString()}`),
    );
    content.append(card);
  });
  content.append(
    node("p", "NWS · US coverage. Follow the issuing authority.", "fine"),
  );
}
function updateAlertBadge() {
  $("alert-count").textContent =
    alerts.status === "ok"
      ? String(alerts.features.length)
      : alerts.status === "loading"
        ? "…"
        : alerts.status === "unsupported"
          ? "US"
          : "!";
  $("show-alerts").dataset.hasAlerts = String(alerts.features.length > 0);
  $("show-alerts").dataset.alertState = alerts.status;
  $("show-alerts").setAttribute(
    "aria-label",
    "Official warnings" +
      (alerts.status === "ok"
        ? " · " + alerts.features.length
        : alerts.status === "unsupported"
          ? " · US only"
          : alerts.status === "loading"
            ? " · Checking"
            : " · Unverified"),
  );
  const serious = alerts.features
    .filter(
      (f) =>
        ["Extreme", "Severe"].includes(f.properties?.severity) &&
        Date.parse(f.properties?.expires) > Date.now(),
    )
    .sort(
      (a, b) =>
        (a.properties.severity === "Extreme" ? 0 : 1) -
        (b.properties.severity === "Extreme" ? 0 : 1),
    )[0];
  $("priority-alert").hidden = !serious;
  if (serious) {
    const label =
      alerts.status === "unverified"
        ? "SAVED WARNING · UNVERIFIED"
        : "OFFICIAL WEATHER WARNING";
    if ($("priority-alert-label").textContent !== label)
      $("priority-alert-label").textContent = label;
    if (
      $("priority-alert-title").textContent !==
      (serious.properties.event || "Official weather warning")
    )
      $("priority-alert-title").textContent =
        serious.properties.event || "Official weather warning";
  }
  const signature = JSON.stringify(alerts);
  if (
    $("detail-dialog").open &&
    detailType === "alerts" &&
    signature !== alertViewSignature
  ) {
    const scroll = $("detail-dialog").scrollTop;
    showDetail("alerts");
    $("detail-dialog").scrollTop = scroll;
  }
  alertViewSignature = signature;
}
function keepView(
  renderContent,
  elements = [$("main"), $("hours"), $("preview-hours")],
) {
  // A timestamp survives an hourly rollover, including a repeated local
  // hour. A column index or a scroll offset on its own does not.
  const focus = document.activeElement;
  const saved = elements.map((el) => {
    const x = el.scrollLeft,
      y = el.scrollTop;
    if (el.id === "main") return { el, x, y };
    const center = el.getBoundingClientRect().left + el.clientWidth / 2;
    const anchor =
      x > 0 &&
      [...el.querySelectorAll("[data-hour-at]")].find(
        (b) => b.getBoundingClientRect().right >= center,
      );
    return {
      el,
      x,
      y,
      focus: el.contains(focus) ? focus.dataset.hourAt : null,
      at: anchor?.dataset?.hourAt,
      left: anchor && anchor.getBoundingClientRect().left,
    };
  });
  renderContent();
  for (const s of saved) {
    const { el, x, y } = s;
    const button = (at) => el.querySelector('[data-hour-at="' + at + '"]');
    if (s.focus)
      (button(s.focus) || el.querySelector("[data-hour-at]"))?.focus({
        preventScroll: true,
      });
    const anchor = s.at && button(s.at);
    el.scrollLeft = anchor
      ? el.scrollLeft + anchor.getBoundingClientRect().left - s.left
      : x;
    el.scrollTop = y;
  }
}
function currentAlerts(state) {
  const body = state.data;
  if (body?.unsupported)
    return {
      status: "unsupported",
      features: [],
      message:
        "Official alerts currently cover the US. Alerts have not been checked here; consult your national weather service.",
    };
  const features = (body?.features || []).filter(
    (f) => Date.parse(f.properties?.expires) > Date.now(),
  );
  if (!body)
    return {
      status: state.refreshing ? "loading" : "error",
      features: [],
      message:
        "Official alerts could not be checked. This is not an all-clear. Check weather.gov or your local authority.",
    };
  return {
    status: state.fresh ? "ok" : "unverified",
    features,
    at: state.checkedAt,
    message: `${state.offline ? "Offline" : state.error ? "Alert refresh failed" : "Awaiting a fresh check"}. Last checked ${new Date(state.checkedAt).toLocaleTimeString()}. Listed warnings are saved and unverified; expired warnings are excluded. Check weather.gov for current instructions.`,
  };
}
function refreshLabels() {
  const state = sourceStates.forecast;
  if (!state) return;
  $("status").textContent =
    `${freshnessText(state, { label: "Forecast", time: (at) => time(at / 1000) })} · Open-Meteo`;
  $("status").title = state.checkedAt
    ? `Retrieved ${new Date(state.checkedAt).toLocaleString()}. Model conditions valid ${new Date(state.validAt).toLocaleString()}. This is not a station measurement or model issue time.`
    : "No usable forecast";
  const status = !state.data
    ? state.refreshing
      ? "Updating"
      : "UNAVAILABLE"
    : state.offline
      ? "OFFLINE · SAVED"
      : state.error
        ? "SAVED · RETRYING"
        : state.delayed
          ? "MODEL DATA DELAYED"
          : !state.fresh
            ? "SAVED · CHECK DUE"
            : state.data.model !== chosenModel()
              ? "Best Match fallback"
              : model_name(state.data.model);
  const modelTime = data?.current.time;
  const valid = modelTime
    ? day(modelTime) === day(Date.now() / 1000)
      ? time(modelTime)
      : stamp(modelTime, data.timezone, "selected")
    : "";
  $("freshness").textContent = status;
  $("model-time").textContent = valid;
  $("valid-time").dataset.current = String(!!state.fresh);
  $("valid-time").title = $("status").title;
  const actual = observed();
  if (actual) {
    $("freshness").textContent =
      (station.offline
        ? "Offline · Saved "
        : station.error || !station.fresh
          ? "Last report "
          : "Observed ") + actual.id;
    $("model-time").textContent = time(actual.at / 1000);
    $("valid-time").dataset.current = String(station.fresh && !state.offline);
    const fields = data?.station?.fields.join(", ") || "temperature";
    $("valid-time").title =
      actual.name +
      " supplies " +
      fields +
      ". Other readings use " +
      model_name(data?.model || chosenModel()) +
      ". Tap for station details.";
  } else if (modelTime && Date.now() / 1000 - modelTime > 2700 && state.fresh) {
    $("freshness").textContent = "Delayed estimate";
    $("valid-time").dataset.current = "false";
  }
  $("service-banner").hidden = !!state.data || state.refreshing;
  $("service-message").textContent = state.offline
    ? "No saved forecast for this place."
    : state.error?.status === 429
      ? "Forecast limit reached. TrueCast will retry automatically."
      : "Forecast unavailable. Try another place or check your connection.";
  $("retry").disabled = state.offline || state.retryAt > Date.now();
  $("retry").textContent = state.offline
    ? "Offline"
    : state.retryAt > Date.now()
      ? "Retry in " + Math.ceil((state.retryAt - Date.now()) / 1000) + "s"
      : "Retry";
  document.body.dataset.hasForecast = String(!!state.data);

  $("refresh-weather").disabled = state.refreshing;
  $("refresh-weather").title =
    state.retryAt > Date.now()
      ? `Source retry after ${new Date(state.retryAt).toLocaleTimeString()}`
      : "Refresh weather";
  document.body.dataset.loading = String(!state.data && state.refreshing);
  for (const [name, snapshot] of Object.entries(sourceStates)) {
    const field = document.getElementById(`source-state-${name}`);
    if (field)
      field.textContent = freshnessText(snapshot, {
        label: name,
        time: (at) => time(at / 1000),
      });
  }
}
let lastBase = null,
  lastGuidance = null,
  lastCurrent = null;
function acceptForecast(state) {
  if (state.data !== lastBase) reconcile();
  if (!state.data) renderStation();
}
function reconcile(rollover = false) {
  const base = sourceStates.forecast?.data;
  const outlook = sourceStates.national?.data;
  const national =
    outlook?.issued &&
    outlook.issued * 1000 >= Date.now() - 86400000 &&
    modelPreference === "auto"
      ? outlook
      : null;
  const reading = sourceStates.conditions?.data;
  const modelCurrent =
    base &&
    reading?.model === base.model &&
    reading.current.time > base.current.time
      ? reading.current
      : base?.current;
  const actual = observed();
  if (!base) {
    if (data) {
      data = null;
      clearWeather();
      renderStation();
    }
    lastBase = lastCurrent = lastGuidance = lastObserved = null;
    return;
  }
  if (
    !rollover &&
    lastBase === base &&
    lastGuidance === national &&
    modelCurrent === lastCurrent &&
    actual === lastObserved
  )
    return;
  const merged =
    actual &&
    local_current(
      JSON.stringify(modelCurrent),
      JSON.stringify(actual),
      Date.now(),
    );
  const combined = merged ? JSON.parse(merged) : null;
  const current = combined?.current ?? modelCurrent;
  const reuse =
    !rollover && lastBase === base && lastGuidance === national && data;
  let next = reuse || base;
  if (!reuse && national) {
    try {
      next = JSON.parse(
        with_nws(
          JSON.stringify(base),
          JSON.stringify(national),
          Date.now() / 1000,
        ),
      );
    } catch {
      next = base;
    }
  }
  next = { ...next, current, modelCurrent, station: combined?.station ?? null };
  const sameForecast =
    !!reuse ||
    (data &&
      data.model === next.model &&
      data.timezone === next.timezone &&
      data.uv_model === next.uv_model &&
      JSON.stringify([
        data.hourly,
        data.daily,
        data.national,
        data.nws_days,
        data.hourly_models,
        data.daily_models,
      ]) ===
        JSON.stringify([
          next.hourly,
          next.daily,
          next.national,
          next.nws_days,
          next.hourly_models,
          next.daily_models,
        ]));
  const sameCurrent =
    data &&
    JSON.stringify([data.current, data.station]) ===
      JSON.stringify([next.current, next.station]);
  lastBase = base;
  lastGuidance = national;
  lastCurrent = modelCurrent;
  lastObserved = actual;
  data = next;
  if (sameForecast && !rollover) {
    if (!sameCurrent) {
      engine.set_current(JSON.stringify(current));
      renderCurrent();
      keepView(renderPreview, [$("preview-hours")]);
      if (detailType === "rain") updateRainDetails();
      else if (
        $("detail-dialog").open &&
        [
          "pressure",
          "visibility",
          "humidity",
          "uv",
          "all",
          "wind",
          "sun",
        ].includes(detailType)
      )
        showDetail(detailType);
    }
    return;
  }
  engine?.free();
  engine = new TrueCast(
    JSON.stringify(data),
    Date.now() / 1000,
    todayIndex(),
    units.fahrenheit,
    units.imperial,
  );
  selected = selectionAfterRefresh(
    selectedTime,
    data.hourly.time,
    Date.now(),
    Number($("horizon").value),
  );
  keepView(render);
}
function clearWeather() {
  engine?.free();
  engine = null;
  sky.show("unknown");
  $("station-strip").hidden = true;
  $("region").textContent =
    place.admin1 && place.country_code === "US"
      ? place.admin1
      : place.country || place.country_code || "";
  for (const id of [
    "humidity",
    "humidity-caption",
    "pressure",
    "pressure-caption",
    "visibility",
    "visibility-caption",
    "home-rise",
    "home-set",
    "sun-span",
    "selected-model",
    "attribution-model",
  ])
    $(id).textContent = "—";
  for (const id of ["weather-signals", "selected-icon", "week-rows"])
    $(id).replaceChildren();
  $("needle").hidden = true;
  for (const id of ["humidity", "uv", "aqi"]) setMeter(id, null);
  $("forecast-story").textContent = "Waiting for weather";
  $("outlook-summary").textContent = "";
  $("plan-criteria").textContent = "";
  $("sun-past").style.strokeDasharray = "0 100";
  $("sun-dot").style.display = "none";
  $("forecast-scrub").disabled = true;
  syncUnits();
  syncHomeFocus();
  ["range", "feels", "wind", "today-rain", "today-sunset", "uv", "aqi"].forEach(
    (id) => ($(id).textContent = "—"),
  );
  $("temperature").textContent = "—°";
  $("condition").textContent = "Updating forecast";
  $("rain-caption").textContent = "Updating…";
  $("wind-caption").textContent = "Updating…";
  $("date").textContent = "Updating local forecast";
  $("uv-caption").textContent = "Daily maximum";
  $("daylight-label").textContent = "—";
  $("selected-date").textContent = "—";
  delete $("selected-date").dataset.validAt;
  $("change-brief").textContent = "Checking the next change…";
  $("weather-art").replaceChildren();
  $("daylight-progress").style.width = "0%";
  for (const id of [
    "preview-hours",
    "hours",
    "days",
    "forecast-chart",
    "hour-detail",
    "other-windows",
  ])
    $(id).replaceChildren();
  $("selected-value").textContent = "—";
  $("selected-condition").textContent = "Forecast unavailable";
  $("window").replaceChildren(
    node("p", "Forecast unavailable. Refresh when online."),
  );
}
function load(p, force = false, reset = false) {
  if (!validPlace(p)) return;
  if (
    !reset &&
    resources.forecast &&
    p.latitude === place.latitude &&
    p.longitude === place.longitude
  ) {
    if ($("places-dialog").open) $("places-dialog").close();
    return Promise.all(
      Object.entries(resources).map(([name, r]) =>
        r.refresh({
          force: force,
        }),
      ),
    );
  }
  const g = ++generation;
  Object.values(resources).forEach((r) => r.dispose());
  resources = {};
  sourceStates = {};
  place = p;
  data = null;
  station = null;
  lastBase = lastGuidance = lastCurrent = null;
  lastObserved = null;
  historyView.reset();
  if ($("places-dialog").open) $("places-dialog").close();
  if ($("detail-dialog").open) $("detail-dialog").close();
  $("main").scrollTop = 0;
  $("preview-hours").scrollLeft = 0;
  $("hours").scrollLeft = 0;
  air = null;
  airStatus = "loading";
  selected = 0;
  selectedTime = null;
  alerts = { status: "loading", features: [] };
  clearWeather();
  updateAlertBadge();
  renderAir();
  $("place").textContent = p.name;
  store.set("truecast-last", p);
  savedPlaces();
  window.dispatchEvent(
    new CustomEvent("truecast:place", { detail: { name: p.name } }),
  );
  radar.setPlace();
  const id = [p.latitude, p.longitude].join("-");
  const add = (name, options) => {
    const callback = options.onState;
    resources[name] = new RefreshResource({
      ...options,
      storage: store,
      onState: (state) => {
        if (g !== generation) return;
        sourceStates[name] = state;
        callback(state);
        if (["forecast", "station", "national", "analysis"].includes(name))
          historyView.capture();
        refreshLabels();
      },
    });
    resources[name].emit();
  };
  const model = chosenModel();
  add("forecast", {
    key: "truecast-forecast-v6-" + model + "-" + id,
    ttl: 1800000,
    maxAge: 86400000,
    loader: async ({ signal }) => {
      const fetchModel = async (id) => {
        const raw = await json(forecast_url(p.latitude, p.longitude, id), {
          signal,
          cache: "no-cache",
          timeoutMs: 14000,
        });
        return JSON.parse(
          normalize_forecast(JSON.stringify(raw), id, Date.now() / 1000),
        );
      };
      try {
        return await fetchModel(model);
      } catch (error) {
        // Preserve a good same-model cache. If a named model is unavailable
        // on a cold start, allow a clearly identified regional fallback.
        if (
          signal.aborted ||
          !navigator.onLine ||
          data ||
          model === "best_match" ||
          error?.status === 429 ||
          error?.retryAt
        )
          throw error;
        return fetchModel("best_match");
      }
    },
    validate: (d, old) =>
      validForecast(d) &&
      valid_saved_forecast(JSON.stringify(d)) &&
      d.current.time >= Date.now() / 1000 - 86400 &&
      d.current.time <= Date.now() / 1000 + 300 &&
      Number.isFinite(d.current.temperature_2m) &&
      [model, "best_match"].includes(d.model) &&
      (!old || d.current.time >= old.current.time) &&
      d.hourly.time.at(-1) > Date.now() / 1000 &&
      d.daily.time.some(
        (t) =>
          stamp(t + 43200, d.timezone, "key") ===
          stamp(Date.now() / 1000, d.timezone, "key"),
      ),
    validAt: (d) => d.current.time * 1000,
    sourceMaxAge: 3600000,
    onState: acceptForecast,
  });
  add("conditions", {
    key: "truecast-conditions-v6-" + model + "-" + id,
    ttl: 900000,
    maxAge: 3600000,
    sourceMaxAge: 2700000,
    validAt: (d) => d.current.time * 1000,
    loader: async ({ signal }) => {
      const primary = resources.forecast;
      if (primary.inflight) await primary.inflight;
      if (signal.aborted) throw signal.reason;
      const snapshot = primary.snapshot(),
        body = snapshot.data;
      // The full forecast already contains the latest model sample.
      if (
        body &&
        snapshot.fresh &&
        snapshot.age < 300000 &&
        Date.now() / 1000 - body.current.time < 1200
      )
        return { model: body.model, current: body.current };
      if (!body || snapshot.error?.status === 429)
        throw new Error("Waiting for model");
      const raw = await json(current_url(p.latitude, p.longitude, body.model), {
        signal,
        cache: "no-cache",
        timeoutMs: 12000,
      });
      return {
        model: body.model,
        current: JSON.parse(
          normalize_current(JSON.stringify(raw), Date.now() / 1000),
        ),
      };
    },
    validate: (d, old) =>
      [model, "best_match"].includes(d?.model) &&
      Number.isFinite(d.current?.temperature_2m) &&
      valid_saved_current(JSON.stringify(d.current)) &&
      d.current.time <= Date.now() / 1000 + 300 &&
      d.current.time >= Date.now() / 1000 - 3600 &&
      (!old || d.model !== old.model || d.current.time >= old.current.time),
    onState: () => reconcile(),
  });
  add("air", {
    key: `truecast-air-v4-${id}`,
    ttl: 900000,
    respectExpiry: false,
    maxAge: 3600000,
    loader: ({ signal }) =>
      json(
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${p.latitude}&longitude=${p.longitude}&current=us_aqi,pm2_5,pm10,ozone&timeformat=unixtime&timezone=auto`,
        { signal, metadata: false, cache: "no-cache" },
      ),
    validate: (d, old) =>
      Number.isSafeInteger(d?.current?.time) &&
      Number.isFinite(d.current.us_aqi) &&
      d.current.us_aqi >= 0 &&
      d.current.time <= Date.now() / 1000 + 300 &&
      d.current.time >= Date.now() / 1000 - 10800 &&
      (!old || d.current.time >= old.current.time),
    validAt: (d) => d.current.time * 1000,
    sourceMaxAge: 10800000,
    onState: (state) => {
      air = state.data;
      airStatus = state.data
        ? state.fresh
          ? "ok"
          : "saved"
        : state.refreshing
          ? "loading"
          : "error";
      renderAir();
    },
  });
  let pointRequest;
  const getPoint = (signal) =>
    (pointRequest ??= nwsPoint(p, { signal }).finally(() => {
      pointRequest = null;
    }));
  add("alerts", {
    key: `truecast-alerts-v4-${id}`,
    ttl: (d) =>
      d?.unsupported ? 21600000 : d?.features?.length ? 60000 : 120000,
    respectExpiry: false,
    maxAge: 1800000,
    loader: async ({ signal }) => {
      const point = await getPoint(signal);
      if (!point.supported) return { unsupported: true, features: [] };
      return json(
        `https://api.weather.gov/alerts/active?point=${p.latitude.toFixed(4)},${p.longitude.toFixed(4)}`,
        { signal, cache: "no-cache" },
      );
    },
    validate: (d) =>
      Array.isArray(d?.features) &&
      d.features.every(
        (f) =>
          f?.properties && Number.isFinite(Date.parse(f.properties.expires)),
      ),
    onState: (state) => {
      alerts = currentAlerts(state);
      updateAlertBadge();
    },
  });
  if (!p.country_code || p.country_code === "US") {
    add("station", {
      key: stationKey(p),
      ttl: (d) => (d?.unsupported ? 21600000 : d?.km > 15 ? 600000 : 180000),
      maxAge: 3600000,
      validAt: (d) => d?.at || null,
      sourceMaxAge: 5400000,
      loader: async ({ signal }) => {
        const reading = await nearbyReading(p, {
          signal,
          point: await getPoint(signal),
        });
        const last = station?.data;
        if (
          last?.at &&
          last.at > Date.now() - 2400000 &&
          (reading.missing || (reading.at < last.at && last.km <= reading.km))
        )
          throw new Error("No newer reading available");
        return reading;
      },
      validate: (d) =>
        d?.unsupported === true ||
        d?.missing === true ||
        (typeof d?.id === "string" &&
          typeof d.name === "string" &&
          Number.isFinite(d.km) &&
          d.km >= 0 &&
          d.km <= 50 &&
          Number.isFinite(d.temperature) &&
          d.temperature >= -100 &&
          d.temperature <= 65 &&
          Number.isFinite(d.at) &&
          d.at <= Date.now() + 60000 &&
          d.at > Date.now() - 5400000),
      onState: (state) => {
        station = state;
        reconcile();
        renderStation();
      },
    });
    if (modelPreference === "auto") {
      add("national", {
        key: "truecast-nws-hours-v6-" + id,
        ttl: (d) => (d?.unsupported ? 21600000 : 1800000),
        maxAge: 21600000,
        sourceMaxAge: 86400000,
        validAt: (d) => d.issued * 1000 || null,
        loader: async ({ signal }) =>
          nationalHours(await getPoint(signal), signal),
        validate: (d, old) =>
          d?.unsupported ||
          (d?.issued * 1000 >= Date.now() - 86400000 &&
            d?.issued * 1000 <= Date.now() + 300000 &&
            (!old?.issued || d.issued >= old.issued) &&
            Object.keys(d.periods || {}).some((t) => t * 1000 > Date.now()) &&
            Object.entries(d.periods).every(
              ([t, v]) =>
                Number.isSafeInteger(Number(t)) &&
                Number.isInteger(v?.probability) &&
                v.probability >= 0 &&
                v.probability <= 100 &&
                typeof v.kind === "string",
            )),
        onState: () => reconcile(),
      });
    }
    if (contiguousUS(p)) {
      add("analysis", {
        key: "truecast-qpe-v6-" + id,
        ttl: (d) => (d?.unsupported ? 21600000 : 1800000),
        maxAge: 5400000,
        sourceMaxAge: 7200000,
        validAt: (d) => d.at || null,
        loader: async ({ signal }) =>
          radarEstimate(p, await getPoint(signal), signal),
        validate: (d, old) =>
          d?.unsupported ||
          (Number.isFinite(d?.at) &&
            d.at % 3600000 === 0 &&
            d.at <= Date.now() &&
            d.at >= Date.now() - 7200000 &&
            typeof d.detected === "boolean" &&
            (!old?.at || d.at >= old.at)),
        onState: () => {},
      });
      add("short", {
        key: "truecast-rrfs-v6-" + id,
        ttl: (d) => (d?.unsupported ? 21600000 : 900000),
        maxAge: 2700000,
        loader: async ({ signal }) =>
          nearTerm(p, await getPoint(signal), signal),
        validate: (d) =>
          d?.unsupported ||
          (Array.isArray(d?.rows) &&
            d.rows.length > 0 &&
            d.rows.every(
              (r, i, rows) =>
                Number.isSafeInteger(r.end) &&
                (i === 0 || r.end === rows[i - 1].end + 900) &&
                (r.mm === null ||
                  (Number.isFinite(r.mm) && r.mm >= 0 && r.mm <= 250)) &&
                typeof r.snow === "boolean",
            )),
        onState: () => {
          renderRainBrief();
          updateRainDetails();
        },
      });
    }
  }

  // Station lookup and warnings must never hold up a forecast jump.
  for (const resource of Object.values(resources)) resource.refresh({ force });
  return resources.forecast.inflight || Promise.resolve();
}
function showFreshness() {
  detailType = "";
  const content = node("div");
  for (const [name, label] of [
    [
      "forecast",
      "Forecast · " +
        model_name(data?.model || chosenModel()) +
        " via Open-Meteo",
    ],
    ["conditions", "Current model conditions"],
    ...(resources.station
      ? [["station", "Nearby airport · NWS / Iowa State IEM"]]
      : []),
    ...(resources.national
      ? [["national", "Hourly precipitation chance · NWS"]]
      : []),
    ...(resources.short
      ? [["short", "15-minute precipitation · NOAA RRFS"]]
      : []),
    ["air", "Air quality · CAMS via Open-Meteo"],
    ["alerts", "Official local alerts · NWS (US)"],
  ]) {
    const card = node("article", null, "official-period");
    const value = node(
      "p",
      sourceStates[name]
        ? freshnessText(sourceStates[name], {
            label: name,
            time: (at) => time(at / 1000),
          })
        : "Not checked",
      "muted",
    );
    value.id = `source-state-${name}`;
    card.append(node("h3", label), value);
    content.append(card);
  }
  content.append(
    node(
      "p",
      "Valid time is when model conditions apply. Checked time is when TrueCast retrieved them; neither is a model run’s issue time. Radar timestamps describe observed frames. Model agreement is not an accuracy score.",
      "fine",
    ),
  );
  content.append(
    node(
      "p",
      "While open, TrueCast checks alerts every 1–2 minutes, local stations every 3 minutes, model conditions, short-range precipitation and air quality every 15 minutes, and the longer forecast every 30 minutes. New station reports may arrive less often. Pull down to refresh or use the refresh button.",
      "fine",
    ),
  );
  content.append(
    node(
      "p",
      "Returning to the app checks for missed updates. iOS can pause or close the app in the background. For urgent warnings, enable government alerts on your device.",
      "fine",
    ),
  );
  content.append(
    node(
      "p",
      "Future map fields include DWD ICON 0.25°, using published valid times and model runs. Observed lightning density and infrared satellite: NOAA nowCOAST. These maps refresh independently; a forecast field is not observed radar, and density is not an individual strike location.",
      "fine",
    ),
  );
  const pick = node("button", "Change forecast model", "full-button");
  pick.onclick = () => {
    $("detail-dialog").close();
    location.hash = "settings";
    requestAnimationFrame(() => $("model").focus());
  };
  const modelInfo = node("p", $("model-note").textContent, "fine");
  content.prepend(modelInfo, pick);
  sheet("Sources & freshness", content, "Weather data");
}
const radar = createRadar({
  getPlace: () => place,
  getUnit: () => unit,
  getMeasurements: () => measurements,
  getTimezone: () =>
    data?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
  onSelect: async (p, options = {}) => {
    await load(p);
    if (options.validTime && data) {
      const validAt = options.validTime / 1000;
      const available = data.hourly.time;
      const closest = available.reduce(
        (best, t, i) =>
          Math.abs(t - validAt) < Math.abs(available[best] - validAt)
            ? i
            : best,
        0,
      );
      $("horizon").value = "144";
      selected = Math.max(0, closest - start());
      renderForecast();
      document.querySelector('[data-forecast-view="hourly"]').click();
      location.hash = "forecast";
    } else location.hash = "today";
  },
  showSheet: (title, content) => {
    detailType = "";
    sheet(title, content, "OFFICIAL TRACKING");
  },
});
const historyView = createHistory(() => ({
  engine,
  states: sourceStates,
  place,
  data,
  preference: modelPreference,
  units,
}));
$("forecast-changes").onclick = $("history-link").onclick = () => {
  detailType = "";
  historyView.open();
};
let station = null,
  lastObserved = null;
function observed() {
  const o = station?.data;
  return Number.isFinite(o?.temperature) &&
    local_temperature(o.id, o.km, o.at, Date.now())
    ? o
    : null;
}
function renderStation() {
  const reading = station?.data;
  const actual = observed();
  const value = actual?.temperature ?? data?.current.temperature_2m;
  if (Number.isFinite(value)) {
    setReading("temperature", temp(value));
    $("temperature").setAttribute(
      "aria-label",
      temp(value) +
        unit +
        (actual ? " observed at " + actual.id : " model estimate"),
    );
    $("temperature").dataset.digits = String(temp(value).length - 1);
    if (!data && actual) {
      $("condition").textContent = "Station report";
      $("change-brief").textContent = sourceStates.forecast?.refreshing
        ? "Checking the forecast…"
        : "Forecast unavailable. Tap for details.";
      $("date").textContent = stamp(
        actual.at / 1000,
        place.timezone || "UTC",
        "selected",
      );
    }
  } else if (!data) {
    const loading = sourceStates.forecast?.refreshing;
    $("condition").textContent = loading
      ? "Updating forecast"
      : "Weather unavailable";
    $("date").textContent = loading
      ? "Updating local forecast"
      : "No current forecast";
    $("change-brief").textContent = loading
      ? "Checking the next change…"
      : "Reconnect or try another place.";
    $("temperature").textContent = "—°";
    $("temperature").removeAttribute("aria-label");
  }
  $("station-strip").hidden =
    !!actual || !Number.isFinite(reading?.temperature) || station.delayed;
  if ($("station-strip").hidden) return;
  const metric = measurements === "metric";
  const distance =
    (reading.km / (metric ? 1 : 1.609344)).toFixed(1) +
    (metric ? " km" : " mi");
  const when = Math.max(0, Math.round((Date.now() - reading.at) / 60000));
  $("nearby-reading").textContent =
    (station.fresh ? "Nearby" : "Saved station") +
    " · " +
    temp(reading.temperature) +
    " at " +
    (reading.id || reading.name) +
    " · " +
    distance +
    " away · " +
    when +
    " min ago";
}
function renderRainBrief() {
  if (!engine) return;
  const rain = JSON.parse(engine.rain_outlook());
  const rows = quarters(sourceStates.short);
  $("change-brief").textContent =
    shortOutlook(rain.hours, rows, nearTermClock(data.timezone))?.brief ??
    rain.summary;
}
function updateRainDetails() {
  const dialog = $("detail-dialog");
  if (!dialog.open || detailType !== "rain" || !data) return;
  const scroll = dialog.scrollTop;
  const content = $("detail-content");
  // At an hour boundary the first row expires. Preserve the actual hour
  // in view, even if new guidance changes the height of the text above it.
  const rect = dialog.getBoundingClientRect();
  const middle = rect.top + rect.height / 2;
  const visible =
    scroll > 0 &&
    [...content.querySelectorAll(".rain-row")].find((row) => {
      const box = row.getBoundingClientRect();
      return box.top <= middle && box.bottom > middle;
    });
  const previousTop = visible && visible.getBoundingClientRect().top;
  const expanded = content.querySelector("details")?.open;
  const focus = document.activeElement;
  const selector = focus.matches(".rain-row")
    ? '[data-start="' + focus.dataset.start + '"]'
    : focus.matches("summary")
      ? "summary"
      : focus.matches(".radar-callout")
        ? ".radar-callout"
        : null;
  showDetail("rain");
  const details = content.querySelector("details");
  if (expanded && details) details.open = true;
  if (selector) content.querySelector(selector)?.focus({ preventScroll: true });
  dialog.scrollTop = scroll;
  if (visible) {
    const row = content.querySelector(
      '[data-start="' + visible.dataset.start + '"]',
    );
    if (row) dialog.scrollTop += row.getBoundingClientRect().top - previousTop;
  }
}
function startEcho() {
  if (
    !contiguousUS(place) ||
    !resources.short ||
    sourceStates.short?.data?.unsupported ||
    resources.echo
  )
    return;
  const p = place;
  resources.echo = new RefreshResource({
    key: "truecast-radar-pin-" + p.latitude + "-" + p.longitude,
    ttl: 300000,
    maxAge: 900000,
    sourceMaxAge: 1200000,
    validAt: (d) => d.at,
    loader: ({ signal }) => radarReturn(p, signal),
    onState: (state) => {
      sourceStates.echo = state;
      const el = $("point-radar");
      if (el) el.textContent = radarLabel(state, time);
    },
  });
  resources.echo.refresh();
}
function stopEcho() {
  resources.echo?.dispose();
  delete resources.echo;
  delete sourceStates.echo;
}
$("detail-dialog").addEventListener("close", stopEcho);
$("station-strip").onclick = () => $("station-observation").click();
$("status").onclick = $("home-sources").onclick = showFreshness;
$("valid-time").onclick = () =>
  observed() ? $("station-observation").click() : showFreshness();
$("retry").onclick = $("refresh-weather").onclick = () => load(place, true);
$("model").onchange = () => {
  modelPreference = $("model").value;
  store.set("truecast-model", modelPreference);
  load(place, false, true);
};
for (const b of document.querySelectorAll("[data-unit]"))
  b.onclick = () => {
    if (unit !== b.dataset.unit) $("units").click();
  };
addEventListener("truecast:route", (e) => {
  if (e.detail.route === "plan" && engine) {
    engine.update(
      Date.now() / 1000,
      todayIndex(),
      units.fahrenheit,
      units.imperial,
    );
    renderPlan();
  }
});

$("hero-outlook").onclick = (e) => {
  if (document.body.dataset.homeFocus === "storm") {
    e.preventDefault();
    openMapLayer("radar");
  } else document.querySelector('[data-forecast-view="daily"]').click();
};
$("hero-future-map").onclick = () => {
  if (document.body.dataset.homeFocus === "storm") openMapLayer("lightning");
  else window.dispatchEvent(new Event("truecast:future-map"));
};
$("save").onclick = () => {
  const i = saved.findIndex(
    (p) => p.latitude === place.latitude && p.longitude === place.longitude,
  );
  if (i >= 0) saved.splice(i, 1);
  else saved = [...saved, place].slice(-12);
  store.set("truecast-places", saved);
  savedPlaces();
};
$("units").onclick = () => {
  unit = unit === "F" ? "C" : "F";
  store.set("truecast-unit", unit);
  render();
};
$("measurements").value = measurements;
$("measurements").onchange = () => {
  measurements = $("measurements").value;
  window.dispatchEvent(new Event("truecast:measurements"));
  store.set("truecast-measurements", measurements);
  render();
};
$("horizon").onchange = () => {
  selected = 0;
  renderForecast();
};
$("forecast-scrub").oninput = () =>
  selectHour(Number($("forecast-scrub").value));
document.querySelectorAll("[data-metric]").forEach(
  (b) =>
    (b.onclick = () => {
      metric = b.dataset.metric;
      renderForecast();
    }),
);
document
  .querySelectorAll("[data-detail]")
  .forEach((b) => (b.onclick = () => showDetail(b.dataset.detail)));
$("all-conditions").onclick = () => showDetail("all");
$("show-alerts").onclick = () => showDetail("alerts");
$("priority-alert").onclick = () => showDetail("alerts");
$("open-warnings").onclick = () => showDetail("alerts");
$("activity").onchange = renderPlan;
$("duration").onchange = renderPlan;
$("plan-priority").onchange = renderPlan;
const planPreference = store.get("truecast-plan", null);
if (planPreference) {
  for (const [id, key] of [
    ["activity", "activity"],
    ["duration", "duration"],
    ["plan-priority", "priority"],
  ]) {
    if ([...$(id).options].some((o) => o.value === String(planPreference[key])))
      $(id).value = String(planPreference[key]);
  }
}
placeSearch(load);
let lastWake = 0,
  minute = 0;
function tickSources(forceLabels = false) {
  if (document.hidden) return;
  const now = Date.now(),
    nextMinute = Math.floor(now / 60000),
    newMinute = minute !== nextMinute;
  if (resources.echo && (detailType !== "rain" || !$("detail-dialog").open))
    stopEcho();
  for (const [name, r] of Object.entries(resources)) {
    const due = r.due() && !r.inflight && r.retryAt <= now && navigator.onLine;
    if (due) r.refresh();
    else if (
      forceLabels ||
      newMinute ||
      (name === "alerts" &&
        alerts.features.some(
          (f) => Date.parse(f.properties?.expires) <= now,
        )) ||
      (name === "forecast" && r.retryAt > now && !data)
    )
      r.emit();
  }
  if (newMinute || forceLabels) {
    const lastMinute = minute;
    minute = nextMinute;
    updateClock();
    renderStation();
    if (engine) {
      engine.update(now / 1000, todayIndex(), units.fahrenheit, units.imperial);
      sky.show(engine.scene(), data.current);
      if (document.body.dataset.screen === "plan") renderPlan();
      if (start() !== renderedStart || todayIndex() !== renderedDay) {
        reconcile(true);
        historyView.capture();
      } else if (Math.floor(minute / 15) !== Math.floor(lastMinute / 15)) {
        renderRainBrief();
        updateRainDetails();
      }
    }
    refreshLabels();
  }
}
function wakeSources(reconnect = false) {
  if (document.hidden || (!reconnect && Date.now() - lastWake < 1000)) return;
  lastWake = Date.now();
  for (const [name, resource] of Object.entries(resources)) {
    const state = resource.snapshot();
    const check =
      name === "alerts" ? 30000 : name === "station" ? 120000 : Infinity;
    resource.refresh({
      force: !state.data?.unsupported && (reconnect || state.age > check),
    });
  }
  tickSources(true);
}
addEventListener("online", () => wakeSources(true));
addEventListener("offline", () => tickSources(true));
addEventListener("pageshow", () => wakeSources());
addEventListener("focus", () => wakeSources());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) wakeSources();
});
setInterval(tickSources, 1000);
const environment = createEnvironment({
  getPlace: () => place,
  present: (title, content) => {
    detailType = "";
    sheet(title, content, "YOUR ENVIRONMENT");
  },
});
const officialSources = sourceTools({
  getPlace: () => place,
  getModel: () => data?.modelCurrent,
  getStation: () => data?.station,
  temp,
  wind,
  rain,
  pressure,
  measurements: () => measurements,
  present: (title, content) => {
    detailType = "";
    sheet(title, content, "OFFICIAL LOCAL SOURCE");
  },
});
$("source-freshness").onclick = showFreshness;
$("official-outlook").onclick = officialSources.outlook;
$("station-observation").onclick = officialSources.observation;
function openMapLayer(layer, product) {
  detailType = "";
  $("detail-dialog").close();
  location.hash = "map";
  requestAnimationFrame(() =>
    window.dispatchEvent(
      new CustomEvent("truecast:map-layer", { detail: { layer, product } }),
    ),
  );
}
const conditions = createConditions({
  getData: () => data,
  getAir: () => air,
  getPlace: () => place,
  getMeasurements: () => measurements,
  temp,
  wind,
  rain,
  pressure,
  time,
  todayIndex,
  start,
  present: sheet,
  openMap: openMapLayer,
  openAir: () => {
    detailType = "";
    environment.open();
  },
  openStation: () => {
    detailType = "";
    officialSources.observation();
  },
});
addEventListener("truecast:air", () => {
  detailType = "";
  environment.open();
});
addEventListener("truecast:conditions", () => showDetail("all"));
addEventListener("truecast:saved-place", (e) => load(e.detail));
const forecastStrip = createForecastStrip({
  rail: $("hours"),
  getSelected: () => selected,
  onSelect: (index) => selectHour(index, { align: false }),
});
savedPlaces();
if (new URLSearchParams(location.search).has("place")) {
  const request = generation;
  linkedPlace()
    .then((p) => {
      if (request === generation) load(p || place);
    })
    .catch(() => {
      if (request === generation) load(place);
    });
} else load(place);
if (document.body.dataset.screen === "map") radar.enter();

// Compare model guidance at the same valid hour; never fabricate an accuracy score.
$("compare-models").onclick = async () => {
  detailType = "";
  const content = node("div");
  if (!data) {
    content.append(node("p", "Load a forecast first.", "muted"));
    sheet("Compare models", content);
    return;
  }
  const validAt = data.hourly.time[start() + selected];
  if (!validAt || validAt > Date.now() / 1000 + 71 * 3600) {
    content.append(
      node(
        "p",
        "Model comparison covers the next 72 hours. Select an earlier forecast hour.",
        "muted",
      ),
    );
    sheet("Compare models", content);
    return;
  }
  content.append(node("p", "Loading independent model guidance…", "muted"));
  sheet("Compare models", content, "SAME HOUR · DIFFERENT GUIDANCE");
  const request = generation;
  const key = "truecast-models-v6-" + place.latitude + "-" + place.longitude;
  try {
    const cached = store.get(key, null);
    const params = new URLSearchParams({
      latitude: place.latitude,
      longitude: place.longitude,
      hourly: "temperature_2m,precipitation,wind_speed_10m",
      models: "ecmwf_ifs,gfs_seamless,icon_seamless",
      // Include the end of hour 72 and allow a cached response to span
      // the next local hour while it is still within the 15-minute TTL.
      forecast_hours: 74,
      timeformat: "unixtime",
      timezone: "auto",
    });
    const decode = (body) =>
      JSON.parse(compare_hour(JSON.stringify(body), validAt) || "null");
    let result = cached;
    const age = Date.now() - cached?.at;
    let comparison =
      age >= 0 &&
      age < 900000 &&
      cached?.body?.hourly?.time?.includes?.(validAt + 3600)
        ? decode(cached.body)
        : null;
    if (!comparison) {
      const body = await json(
        "https://api.open-meteo.com/v1/forecast?" + params,
      );
      comparison = decode(body);
      if (!comparison) throw new Error("No comparison for this hour");
      result = { at: Date.now(), body };
      store.set(key, result);
    }
    if (
      request !== generation ||
      !$("detail-dialog").open ||
      $("detail-title").textContent !== "Compare models"
    )
      return;
    const { spread, rows } = comparison;
    content.replaceChildren(
      node("p", stamp(validAt, data.timezone, "selected"), "detail-summary"),
    );
    if (spread) {
      const summary = node("div", null, "model-spread");
      summary.append(
        node("small", `${spread.count} MODELS · SAME VALID HOUR`),
        node("strong", `${temp(spread.min)} to ${temp(spread.max)}`),
        node(
          "p",
          "Temperature spread across the available models. This is disagreement, not a calibrated confidence interval.",
        ),
      );
      content.append(summary);
    }
    const table = node("table", null, "model-table"),
      head = node("thead"),
      row = node("tr");
    ["Model", "Temp", "Precip.", "Wind"].forEach((label) =>
      row.append(node("th", label)),
    );
    head.append(row);
    table.append(head);
    const body = node("tbody");
    for (const row of rows) {
      const r = node("tr");
      r.append(
        node("th", row.name),
        node("td", temp(row.temperature)),
        node("td", rain(row.precipitation)),
        node("td", wind(row.wind)),
      );
      body.append(r);
    }
    table.append(body);
    content.append(
      table,
      node(
        "p",
        "Precipitation covers " +
          stamp(validAt, data.timezone, "zoned") +
          " to " +
          stamp(validAt + 3600, data.timezone, "zoned") +
          ". Temperature and wind apply at the start of the hour. Each model forecasts independently.",
        "fine",
      ),
      node(
        "p",
        `Open-Meteo · retrieved ${new Date(result.at).toLocaleString()}`,
        "fine",
      ),
    );
  } catch {
    if (
      $("detail-dialog").open &&
      $("detail-title").textContent === "Compare models"
    )
      content.replaceChildren(
        node(
          "p",
          "Model comparison is unavailable. Your main forecast is still available.",
          "muted",
        ),
      );
  }
};
