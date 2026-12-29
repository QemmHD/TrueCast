// Controlled responses at a public city center. None are current weather.
const { chromium, webkit, devices } = require("playwright");
const assert = require("node:assert/strict");
const { epoch, forecast } = require("./fixtures.cjs");
const base = process.env.TRUECAST_URL || "http://127.0.0.1:8766/";
const isWebKit = process.argv.includes("--webkit");
const city = {
  name: "Sevierville",
  admin1: "Tennessee",
  country: "United States",
  country_code: "US",
  latitude: 35.86815,
  longitude: -83.56184,
  timezone: "America/New_York",
};
const hour = 3600000;
const grid = "https://api.weather.gov/gridpoints/MRX/84,48";
const iso = (t) => new Date(t).toISOString();
const initial = Math.floor(epoch / hour) * hour;
const stats = {
  forecast: 0,
  current: 0,
  station: 0,
  national: 0,
  short: 0,
  echo: 0,
  alerts: 0,
};
let now = epoch,
  temperature = 59,
  rain = 65,
  latest = epoch - 300000,
  stale = false,
  airportDown = false,
  older = false,
  manualModel;
async function respond(r) {
  const u = new URL(r.request().url());
  const param = (k) => u.searchParams.get(k);
  const send = (json) => r.fulfill({ json });
  if (u.origin === new URL(base).origin) return r.continue();
  if (u.hostname === "geocoding-api.open-meteo.com") {
    if (param("name") !== "Sevierville" || param("countryCode") !== "US")
      return send({});
    return send({ results: [{ ...city, admin1: "Oregon" }, city] });
  }
  if (u.hostname === "api.open-meteo.com") {
    if (param("models") === "ncep_rrfs_conus_15min") {
      stats.short++;
      const start = Math.floor(now / 900000) * 900;
      const time = Array.from({ length: 16 }, (_, i) => start + i * 900);
      return send({
        minutely_15_units: {
          time: "unixtime",
          precipitation: "mm",
          snowfall: "cm",
        },
        minutely_15: {
          time,
          precipitation: time.map((_, i) =>
            i < 4 ? [12, 0, 2.54, null][i] : 0,
          ),
          snowfall: time.map(() => 0),
        },
      });
    }
    const body = forecast(10);
    body.current.time = Math.floor((older ? epoch : now) / 1000);
    if (!param("hourly")) {
      stats.current++;
      body.current.temperature_2m = 11;
      return send({ current: body.current });
    }
    stats.forecast++;
    manualModel = param("models");
    body.hourly.precipitation_probability.fill(12);
    body.hourly.precipitation_probability[12] = 99; // last hour, must stay hidden
    body.hourly.precipitation_probability[14] = 27; // NWS missing for this hour
    body.hourly.precipitation[13] = 2.54;
    if (older) body.hourly.temperature_2m.fill(55);
    return send(body);
  }
  if (u.hostname === "air-quality-api.open-meteo.com")
    return send({ current: { time: Math.floor(now / 1000), us_aqi: 37 } });
  if (u.pathname.startsWith("/points/"))
    return send({
      properties: {
        forecastHourly: grid + "/forecast/hourly",
        observationStations: grid + "/stations",
        timeZone: city.timezone,
        relativeLocation: { properties: { state: "TN" } },
      },
    });
  if (u.pathname === "/alerts/active") {
    stats.alerts++;
    return send({ features: [] });
  }
  if (u.href === grid + "/stations")
    return send({
      features: [
        {
          id: "https://api.weather.gov/stations/KGKT",
          geometry: { type: "Point", coordinates: [-83.53334, 35.85681] },
          properties: {
            name: "Gatlinburg Pigeon Forge",
            stationIdentifier: "KGKT",
          },
        },
      ],
    });
  if (u.pathname === "/stations/KGKT/observations/latest") {
    stats.station++;
    return send({
      properties: {
        timestamp: iso(latest - 12 * 60000),
        stationId: "KGKT",
        temperature: {
          qualityControl: "V",
          value: 8,
          unitCode: "wmoUnit:degC",
        },
      },
    });
  }
  if (u.hostname === "mesonet.agron.iastate.edu") {
    if (airportDown)
      return r.fulfill({ status: 503, body: "Temporarily unavailable" });
    return send({
      data: [
        {
          station: "GKT",
          network: "TN_ASOS",
          raw:
            "KGKT " +
            iso(latest).slice(8, 16).replace(/\D/g, "") +
            "Z AUTO 09010KT 10SM -RA OVC030",
          lat: 35.857,
          lon: -83.533,
          utc_valid: iso(latest),
          tmpf: temperature,
          phour: 0,
          vsby: 10,
          sknt: 10,
          drct: 90,
          relh: 86.5,
          dwpf: 55,
          feel: 57,
        },
      ],
    });
  }
  if (u.href === grid + "/forecast/hourly") {
    stats.national++;
    return send({
      properties: {
        updateTime: iso(stale ? epoch - 3 * hour : now - hour / 2),
        periods: Array.from({ length: 72 }, (_, i) => ({
          startTime: iso(initial + i * hour),
          endTime: iso(initial + (i + 1) * hour),
          probabilityOfPrecipitation: {
            unitCode: "wmoUnit:percent",
            value: i === 1 ? null : i === 2 ? rain : i === 0 ? 55 : 10,
          },
          shortForecast: "Chance Rain Showers",
        })),
      },
    });
  }
  if (u.hostname === "nowcoast.noaa.gov") {
    if (param("request") === "GetCapabilities") {
      return r.fulfill({
        contentType: "application/xml",
        body:
          '<WMS_Capabilities><Capability><Layer><Layer><Name>conus_base_reflectivity_mosaic</Name><Dimension name="time">' +
          iso(now - hour) +
          "/" +
          iso(now - 300000) +
          "/PT5M</Dimension></Layer></Layer></Capability></WMS_Capabilities>",
      });
    }
    stats.echo++;
    return send({ features: [{ properties: { Band1: 10 } }] });
  }
  if (u.pathname.endsWith("/getSamples")) {
    return send({
      samples: [
        {
          attributes: { name: "conus_QPE_24H", idp_validendtime: initial },
          value: "0.0000",
        },
        {
          attributes: {
            name: "conus_QPE_01H",
            idp_validendtime: Math.floor(now / hour) * hour,
          },
          value: "1.0000",
        },
      ],
    });
  }
  return r.fulfill({ status: 404, json: {} });
}

async function main() {
  const executablePath = isWebKit
    ? process.env.TRUECAST_WEBKIT_PATH
    : process.env.TRUECAST_BROWSER_PATH;
  const b = await (isWebKit ? webkit : chromium).launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    const c = await b.newContext({
      ...devices["iPhone 16 Pro"],
      deviceScaleFactor: 1,
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const p = await c.newPage();
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.route("**/*", respond);
    await p.clock.install({ time: new Date(epoch) });
    const read = (s) => p.locator(s).innerText();
    const click = (s) => p.locator(s).click();
    const until = (s, t) =>
      p.waitForFunction(
        ([s, t]) => document.querySelector(s)?.textContent.includes(t),
        [s, t],
      );
    const jump = async (ms) => {
      now += ms;
      await p.clock.fastForward(ms);
    };
    await p.goto(base + "?place=Sevierville%20TN");
    await until("#freshness", "KGKT");
    await until("#change-brief", "7:45");
    await until("[data-preview='0'] .rain-chance", "55%");
    assert.equal(new URL(p.url()).search, "");
    assert.equal(await read("#place"), city.name);
    assert.match(await read("#region"), /Tennessee/);
    assert.equal(manualModel, "gfs_seamless");
    assert.equal(await read("#temperature"), "59°");
    assert.equal(await read("#wind"), "12 mph");
    assert.match(await read("#wind-caption"), /E · KGKT/);
    assert.equal(await read("#humidity"), "87%");
    assert.equal(await read("#feels"), "57°");
    assert.equal(await read("#condition"), "Light rain");
    assert.match(await read("#model-time"), /7:25\s*AM/);
    await click("#valid-time");
    await until("#detail-content", "No gauge report");
    assert.match(await read("#detail-content"), /Iowa State IEM/i);
    assert.match(await read("#detail-content"), /1.8 mi/);
    assert.match(await read("#detail-content"), /Model estimate[^]*50°/);
    assert.match(
      await read("#detail-content"),
      /KGKT for temperature.*humidity.*wind/,
    );
    await click("#close-detail");
    assert.equal(await read("[data-preview='1'] .rain-chance"), "27%");
    assert.equal(await read("[data-preview='2'] .rain-chance"), "65%");
    assert.match(await read("#change-brief"), /7:45\s*AM.*8:00\s*AM.*55%/);
    await click(".weather-brief");
    await until("#point-radar", "Radar echo at pin");
    assert.match(
      await read(".rain-day:first-child .rain-row:first-child"),
      /7–8\s*AM/,
    );
    assert.match(
      await read(".rain-day:first-child .rain-row:first-child"),
      /0.1(?:0)? in/,
    );
    assert.match(
      await read(".source-warning"),
      /NWS gives 55% and NOAA GFS gives 12%/,
    );
    assert.match(
      await p.locator(".quarter").first().getAttribute("aria-label"),
      /7:30\s*AM.*7:45\s*AM.*0/,
    );
    assert.match(
      await p.locator(".quarter").nth(2).getAttribute("aria-label"),
      /Amount unavailable/,
    );
    assert.equal(await p.locator(".quarter").count(), 8);
    assert.equal(await p.locator(".rain-row").count(), 24);
    assert.equal(await p.locator(".rain-day").count(), 2);
    assert.match(
      await read(".rain-day:first-child h3"),
      /Today[^]*Mon, Nov 16[^]*Chance[^]*By source[^]*Amount[^]*GFS/,
    );
    assert.match(
      await read(".rain-day:last-child h3"),
      /Tomorrow[^]*Tue, Nov 17[^]*Chance[^]*NWS/,
    );
    assert.equal(
      await p.locator(".rain-row b small").nth(1).textContent(),
      "GFS",
    );
    assert.match(
      await p.locator(".rain-row").first().getAttribute("aria-label"),
      /Mon, Nov 16[^]*55% chance from NWS[^]*from NOAA GFS/,
    );
    assert.match(await read(".rain-summary"), /Full-day amount · NOAA GFS/);
    await p.locator(".rain-row").nth(2).click();
    await until("#selected-model", "NWS");
    const at = await p.locator("#selected-date").getAttribute("data-valid-at");
    assert.equal(Number(at), (initial + hour * 2) / 1000);
    assert.equal(await read("#selected-value"), "65%");
    console.log(
      "PASS Sevierville lookup, local METAR, missing gauge, exact NWS/GFS hourly alignment, 15-minute gaps, radar and tapped hour",
    );
    // Accelerate independently, keeping the selected 9 AM hour anchored.
    await jump(125000);
    assert.equal(stats.station, 1);
    temperature = 62;
    latest = now;
    await jump(61000);
    await until("#temperature", "62°");
    assert.equal(stats.station, 2);
    assert.ok(stats.alerts >= 2);
    assert.deepEqual(
      [stats.forecast, stats.national, stats.short, stats.current],
      [1, 1, 1, 0],
    );
    // A temporary airport-feed outage leaves only a 12-minute older NWS
    // report. Never roll the displayed reading back to that report.
    airportDown = true;
    await jump(726000);
    await until("#freshness", "Last report KGKT");
    assert.match(await read("#model-time"), /7:32\s*AM/);
    assert.equal(await read("#temperature"), "62°");
    airportDown = false;
    await p.waitForFunction(() =>
      Object.keys(localStorage).some(
        (k) =>
          k.startsWith("truecast-conditions-") &&
          JSON.parse(localStorage.getItem(k)).body.current.temperature_2m ===
            11,
      ),
    );
    assert.deepEqual(
      [stats.forecast, stats.national, stats.short, stats.current],
      [1, 1, 2, 1],
    );
    assert.equal(await read("#selected-value"), "65%");
    // A currently visible late afternoon row must not shift by an hour
    // when 7 AM expires. An expanded interval list must survive as well.
    await click("[data-nav=today]");
    await click(".weather-brief");
    await until(".rain-day:first-child h3", "Today");
    await p.locator(".short-range details summary").click();
    const focusHour = (initial + 10 * hour) / 1000;
    const hourRow = p.locator('.rain-row[data-start="' + focusHour + '"]');
    const beforeTop = await hourRow.evaluate((row) => {
      const dialog = row.closest("dialog");
      const box = dialog.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      dialog.scrollTop +=
        bounds.top + bounds.height / 2 - (box.top + box.height / 2);
      row.focus({ preventScroll: true });
      return row.getBoundingClientRect().top;
    });
    rain = 85;
    await jump(902000);
    await until(".rain-list", "85%");
    await until("#freshness", "Observed KGKT");
    // Read focus and geometry together from the live DOM. A second source
    // can finish while Playwright is resolving a handle to the prior row.
    const position = await p.evaluate((when) => {
      const row = document.querySelector(
        '.rain-row[data-start="' + when + '"]',
      );
      return {
        top: row.getBoundingClientRect().top,
        focused: row === document.activeElement,
        expanded: document.querySelector(".short-range details").open,
        gap:
          row.closest(".rain-day").querySelector("h3").getBoundingClientRect()
            .top -
          document
            .querySelector("#detail-dialog .dialog-heading")
            .getBoundingClientRect().bottom,
      };
    }, focusHour);
    assert.ok(
      Math.abs(position.top - beforeTop) < 2,
      "Rain list moved after refresh " +
        JSON.stringify({ beforeTop, position }),
    );
    assert.ok(
      Math.abs(position.gap) < 2,
      "Date separated from the sheet title",
    );
    assert.equal(position.focused, true);
    assert.equal(position.expanded, true);
    await click("#close-detail");
    await click("[data-nav=forecast]");
    console.log(
      "PASS rain table day and sources, focused hour, scroll position and expanded intervals through rollover",
    );
    await until("#selected-value", "85%");
    assert.equal(
      await p.locator("#selected-date").getAttribute("data-valid-at"),
      at,
    );
    assert.deepEqual([stats.forecast, stats.national], [2, 2]);
    await click("#forecast-changes");
    await until(".forecast-history", "65% → 85%");
    await click("#close-detail");
    // A response older than the published one must not undo that change.
    stale = older = true;
    rain = 5;
    await click("#refresh-weather");
    await until("#status", "Refresh failed");
    assert.equal(await read("#selected-value"), "85%");
    assert.equal(
      await p.locator("#selected-date").getAttribute("data-valid-at"),
      at,
    );
    stale = older = false;
    await c.setOffline(true);
    await until("#freshness", "Saved KGKT");
    assert.match(await read("#model-time"), /7:32\s*AM/);
    assert.equal(await read("#temperature"), "62°");
    const before = stats.forecast;
    await jump(16 * 60000);
    await until("#freshness", "OFFLINE");
    assert.doesNotMatch(await read("#freshness"), /KGKT/);
    assert.equal(await read("#temperature"), "50°");
    assert.equal(await read("#wind"), "7 mph");
    assert.equal(await read("#humidity"), "70%");
    assert.equal(await read("#condition"), "Partly cloudy");
    assert.equal(stats.forecast, before);
    console.log(
      "PASS separate 3, 15 and 30 minute checks, hourly rollover, comparison history, rejected older responses, offline report expiry",
    );
    rain = 85;
    latest = now;
    await c.setOffline(false);
    await until("#freshness", "Observed KGKT");
    // Advance to just after 10 AM so that the 9–10 AM rain prediction
    // from 7:30 can be matched to an independent one-hour MRMS estimate.
    latest = initial + 3 * hour;
    await jump(initial + 3 * hour + 120000 - now);
    await p.waitForFunction(() =>
      Object.keys(localStorage).some(
        (k) =>
          k.startsWith("truecast-history-") &&
          JSON.parse(localStorage.getItem(k)).recent.some(
            (r) => r.kind === "rain" && r.value === 65 && r.result === 1,
          ),
      ),
    );
    await click("#forecast-changes");
    await until(".forecast-history", "Radar estimated precipitation");
    await click("#close-detail");
    // Keep a browsed, focused hour at the same on-screen position even
    // when an earlier hour expires. The two strips use different widths.
    for (const [route, rail, selector] of [
      ["forecast", "#hours", ".hour"],
      ["today", "#preview-hours", ".preview-hour"],
    ]) {
      await click("[data-nav=" + route + "]");
      const item = p.locator(rail + " " + selector).nth(12);
      if (route === "forecast") await item.click();
      const seen = await item.evaluate((el) => {
        el.scrollIntoView({
          inline: "center",
          block: "nearest",
          behavior: "instant",
        });
        el.focus({ preventScroll: true });
        return { at: el.dataset.hourAt, left: el.getBoundingClientRect().left };
      });
      latest = now + hour;
      await jump(hour);
      await p.waitForFunction(
        ({ sel, at }) =>
          document.querySelectorAll(sel)[11]?.dataset.hourAt === at,
        { sel: rail + " " + selector, at: seen.at },
      );
      const again = await p.evaluate(() => ({
        at: document.activeElement.dataset.hourAt,
        left: document.activeElement.getBoundingClientRect().left,
      }));
      assert.equal(again.at, seen.at, route + " focus changed hour");
      assert.ok(
        Math.abs(again.left - seen.left) < 2,
        route + " moved focused hour " + JSON.stringify({ seen, again }),
      );
    }
    console.log(
      "PASS focused hour and horizontal position on Today and Forecast after the clock advances",
    );
    await click("[data-nav=settings]");
    await p.locator("#model").selectOption("ecmwf_ifs");
    await until("#model-note", "ECMWF IFS");
    await until("[data-preview='0'] .rain-chance", "12%");
    assert.equal(manualModel, "ecmwf_ifs,gfs_seamless");
    assert.deepEqual(errors, []);
    console.log(
      "PASS reconnect, later MRMS hour vs saved forecast and explicit model override",
    );
  } finally {
    await b.close();
  }
}
main().catch((e) => {
  console.error(stats, e);
  process.exitCode = 1;
});
