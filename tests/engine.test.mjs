// Exercise the actual Rust / browser interface, including Intl time zones.
// The simulated provider payloads are isolated from the production app.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import fixture from "./fixtures.cjs";
import init, {
  TrueCast,
  choose_model,
  forecast_url,
  current_url,
  normalize_current,
  normalize_forecast,
  normalize_nws,
  normalize_rrfs,
  valid_saved_forecast,
  valid_saved_current,
  with_nws,
} from "../pkg/truecast.js";
import { quarters, shortOutlook } from "../precipitation.js";
import { parseLocation, validPlace } from "../places.js";
import { localDayIndex, nearTermClock } from "../clock.js";

await init({
  module_or_path: await readFile(
    new URL("../pkg/truecast_bg.wasm", import.meta.url),
  ),
});
const now = fixture.epoch / 1000,
  H = 3600,
  GFS = "gfs_seamless",
  IFS = "ecmwf_ifs";
const normalize = (input = fixture.forecast(), model = GFS, t = now) =>
  normalize_forecast(JSON.stringify(input), model, t);
const guide = (periods, t = now) =>
  normalize_nws(JSON.stringify({ issued: t - 300, periods }), t);
const period = (end, probability = 30) => ({
  start: end - H,
  end,
  probability,
  unit: "wmoUnit:percent",
  description: "Chance Rain Showers",
});

test("Automatic model selection and explicit choices use independent current requests", () => {
  assert.equal(choose_model("auto", "US", 35.86, -83.56), GFS);
  assert.equal(choose_model("auto", "GB", 51.5, 0), IFS);
  assert.equal(choose_model("auto", "CA", 49, -123), IFS);
  assert.equal(choose_model(IFS, "US", 36, -84), IFS);
  assert.equal(choose_model("best_match", "US", 36, -84), "best_match");
  const url = new URL(forecast_url(35.86, -83.56, IFS)).searchParams;
  assert.equal(url.get("models"), IFS + "," + GFS);
  const light = new URL(current_url(35.86, -83.56, IFS)).searchParams;
  assert.equal(light.get("models"), IFS);
  assert.ok(
    !light.has("hourly") && !light.has("daily") && light.has("current"),
  );
});

test("Model fields are kept together at the end of IFS coverage", () => {
  const a = fixture.forecast(9);
  for (const group of [a.hourly, a.daily]) {
    for (const [key, row] of Object.entries(group)) {
      if (key === "time") continue;
      group[key + "_" + IFS] = row.map((v, i) =>
        i === row.length - 1 ? null : v,
      );
      group[key + "_" + GFS] = row.map((v) =>
        key.startsWith("temperature_") ? v + 5 : v,
      );
      delete group[key];
    }
  }
  a.hourly.precipitation_probability_ecmwf_ifs[15] = null;
  a.hourly.uv_index_gfs_seamless = a.hourly.time.map(() => 4);
  a.hourly.uv_index_ecmwf_ifs = a.hourly.time.map(() => null);
  a.daily.uv_index_max_gfs_seamless.fill(6);
  const f = JSON.parse(normalize(a, IFS));
  assert.equal(f.hourly.precipitation_probability[15], null);
  assert.equal(f.hourly.temperature_2m[15], 9);
  assert.equal(f.hourly.temperature_2m.at(-1), 14);
  assert.equal(f.daily.temperature_2m_max.at(-1), 17);
  assert.equal(f.hourly_models.at(-1), GFS);
  assert.equal(f.daily_models.at(-1), GFS);
  assert.equal(f.uv_model, GFS);
  assert.equal(f.hourly.uv_index[15], 4);
  assert.equal(f.daily.uv_index_max[0], 6);
});

test("Wrong physical units or timestamps cannot become live measurements", () => {
  const f = fixture.forecast();
  f.current_units = { temperature_2m: "°F" };
  assert.throws(() => normalize(f), /Unexpected units/);
  delete f.current_units;
  f.hourly_units = { precipitation_gfs_seamless: "inch" };
  assert.throws(() => normalize(f), /Unexpected units/);
  delete f.hourly_units;
  f.current.time = now - 2701;
  assert.throws(() => normalize(f), /out-of-date/);
  assert.throws(() => normalize_current(JSON.stringify(f), now), /out-of-date/);
  f.current.time = now + 301;
  assert.throws(() => normalize(f), /out-of-date/);
  f.current.time = now;
  f.hourly.time[12] = f.hourly.time[13];
  assert.throws(() => normalize(f), /duplicate/);
});

test("Cache corruption is rejected while real zeros remain usable", () => {
  const f = fixture.forecast(0);
  f.current.relative_humidity_2m = -1;
  f.hourly.precipitation_probability[12] = 101;
  f.hourly.precipitation[13] = 0;
  const valid = normalize(f);
  const d = JSON.parse(valid);
  assert.equal(d.current.temperature_2m, 0);
  assert.equal(d.current.relative_humidity_2m, null);
  assert.equal(d.hourly.precipitation_probability[12], null);
  assert.equal(d.hourly.precipitation[13], 0);
  assert.ok(valid_saved_current(JSON.stringify(d.current)));
  assert.ok(valid_saved_forecast(valid));
  assert.ok(!valid_saved_forecast("{}"));
  d.hourly.temperature_2m.pop();
  assert.equal(valid_saved_forecast(JSON.stringify(d)), false);
  d.current.pressure_msl = 0;
  assert.equal(valid_saved_current(JSON.stringify(d.current)), false);
});

test("NWS chance is aligned by interval end with no cumulative or stale probability", () => {
  const d = fixture.forecast();
  const end = d.hourly.time[13];
  d.hourly.precipitation_probability[12] = 97;
  d.hourly.precipitation[13] = null;
  const raw = normalize(d);
  const national = guide([
    period(end, 30),
    period(end + H, null),
    period(end + 2 * H, 0),
  ]);
  const combined = with_nws(raw, national, now);
  const forecast = JSON.parse(combined);
  assert.equal(forecast.nws_days[0], false);
  assert.equal(forecast.daily.precipitation_probability_max[0], 20);
  assert.equal(
    valid_saved_forecast(combined),
    false,
    "an overlay must not be saved as raw model input",
  );
  const app = new TrueCast(combined, now, 0, true, true);
  try {
    const rain = JSON.parse(app.rain_outlook());
    assert.deepEqual(
      rain.hours.slice(0, 3).map((row) => row.chance),
      [30, 20, 0],
    );
    assert.equal(rain.hours[1].source, "NOAA GFS");
    assert.equal(rain.hours[0].amount, "—");
    assert.match(rain.summary, /Rain possible 7–8\s*AM · 30%/);
    assert.equal(rain.summary, JSON.parse(app.current()).brief);
    const next = JSON.parse(app.signals()).find((r) => r.kind === "rain");
    assert.equal(next.time, end - H);
    assert.equal(next.label, "Precipitation");
  } finally {
    app.free();
  }
  const expired = JSON.parse(with_nws(raw, national, now + 86400));
  assert.equal(expired.hourly.precipitation_probability[13], 20);
});

for (const [name, midnight, length] of [
  ["spring forward", "2026-03-08T05:00Z", 23],
  ["fall back", "2026-11-01T04:00Z", 25],
]) {
  test("US " + name + " uses every real hour of the local day", () => {
    const f = fixture.forecast();
    const start = Date.parse(midnight) / 1000;
    const t = start + 300;
    f.daily.time = f.daily.time.map((_, i) => start + i * 24 * H);
    f.hourly.time = f.hourly.time.map((_, i) => start + i * H);
    f.current.time = t;
    const raw = normalize(f, GFS, t);
    const periods = Array.from({ length }, (_, i) =>
      period(start + (i + 1) * H, i === length - 1 ? 77 : 10),
    );
    const combined = with_nws(raw, guide(periods, t), t);
    const data = JSON.parse(combined);
    assert.equal(data.nws_days[0], true);
    assert.equal(data.nws_days[1], false);
    assert.equal(data.daily.precipitation_probability_max[0], 77);
    assert.equal(localDayIndex(data, (start + length * H - 1) * 1000), 0);
    assert.equal(localDayIndex(data, (start + length * H) * 1000), 1);
    const app = new TrueCast(combined, start + H + 300, 0, true, true);
    try {
      const label = JSON.parse(app.rain_outlook()).hours[0].time;
      assert.match(label, length === 25 ? /1\s*AM EDT–1\s*AM EST/ : /1–3\s*AM/);
    } finally {
      app.free();
    }
    periods.splice(1, 1);
    const gap = JSON.parse(with_nws(raw, guide(periods, t), t));
    assert.equal(gap.nws_days[0], false);
    assert.equal(gap.daily.precipitation_probability_max[0], 20);
  });
}

test("Quarter-hour forecasts distinguish both 1 AM hours and the spring jump", () => {
  const zone = "America/New_York";
  const back = Date.parse("2027-11-07T06:00Z") / 1000;
  const ahead = Date.parse("2027-03-14T07:00Z") / 1000;
  const time = nearTermClock(zone, back - 5400);
  const wet = (end) => [{ end, mm: 1 }];
  assert.match(
    shortOutlook([], wet(back), time).brief,
    /1:45\s*AM EDT – 1:00\s*AM EST/,
  );
  assert.match(time(back - H), /1:00\s*AM EDT/);
  assert.match(time(back), /1:00\s*AM EST/);
  assert.match(nearTermClock(zone, back + 900)(back + 900), /1:15\s*AM EST/);
  assert.match(
    shortOutlook([], wet(ahead), nearTermClock(zone, ahead - 900)).note,
    /1:45\s*AM EST – 3:00\s*AM EDT/,
  );
  assert.match(nearTermClock(zone, back + 86400)(back + 86400), /^1:00\s*AM$/);
  assert.match(nearTermClock("America/Phoenix", back)(back), /^11:00\s*PM$/);
});

test("Low probabilities do not turn an isolated model shower into a rain headline", () => {
  const f = fixture.forecast();
  f.hourly.weather_code[13] = 61;
  f.hourly.precipitation_probability.fill(0);
  const app = new TrueCast(normalize(f), now, 0, true, true);
  try {
    assert.doesNotMatch(JSON.parse(app.current()).brief, /rain|shower/i);
    assert.match(JSON.parse(app.rain_outlook()).summary, /0% peak/i);
  } finally {
    app.free();
  }
});

test("Disagreement gets context without replacing the actual hourly probability", () => {
  const h = [{ start: 0, end: H, source: "NWS", chance: 2 }];
  const wet = [{ end: H, mm: 0.5 }];
  const text = shortOutlook(h, wet, String);
  assert.match(text.brief, /Mixed precipitation signals/);
  assert.match(text.note, /NWS gives just 2%/);
  assert.equal(h[0].chance, 2);
  const gap = shortOutlook(h, [{ end: H + 900, mm: 1 }], String);
  assert.match(gap.note, /chance is unavailable/);
  assert.equal(shortOutlook(h, [{ end: H, mm: null }], String), null);
});

test("Late or incomplete short-range coverage never becomes zero rainfall", () => {
  const inputs = {
    minutely_15_units: { time: "unixtime", precipitation: "mm" },
    minutely_15: {
      time: [now, now + 900, now + 1800],
      precipitation: [10, null, 0],
    },
  };
  const data = JSON.parse(normalize_rrfs(JSON.stringify(inputs), now));
  assert.deepEqual(
    quarters({ data }, now).map((r) => r.mm),
    [null, 0],
  );
  assert.deepEqual(quarters({ data, delayed: true }, now), []);
  assert.deepEqual(quarters({ data }, now - 1000), []);
  inputs.minutely_15.time[1]++;
  assert.throws(() => normalize_rrfs(JSON.stringify(inputs), now), /Irregular/);
});

test("City names with a state or region and stored locations are validated", () => {
  assert.deepEqual(parseLocation(" Sevierville    tn "), {
    name: "Sevierville",
    state: "Tennessee",
  });
  assert.equal(parseLocation("Sevierville, Tennessee").state, "Tennessee");
  assert.equal(parseLocation("Paris, FR").area, "FR");
  const p = {
    name: "Sevierville",
    latitude: 35.86,
    longitude: -83.56,
    timezone: "America/New_York",
  };
  assert.ok(validPlace(p));
  assert.equal(validPlace({ ...p, longitude: -185 }), false);
  assert.equal(validPlace({ ...p, timezone: "Not/Real" }), false);
  assert.equal(validPlace({ ...p, country_code: 12 }), false);
});
