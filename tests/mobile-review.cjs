// The desktop WebKit port has no hardware display cutout. Supply iPhone safe
// area values through the same CSS variables the installed app reads from env().
const { chromium, webkit, devices } = require("playwright");
const { epoch, forecast } = require("./fixtures.cjs");
const assert = require("node:assert/strict");
const base = process.env.TRUECAST_URL || "http://127.0.0.1:8766/";
const isWebKit = process.argv.includes("--webkit");
const tiny = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  "base64",
);
const screens = [
  [320, 692],
  [360, 780],
  [375, 812],
  [390, 844],
  [393, 852],
  [402, 874],
  [420, 912],
  [430, 932],
  [440, 956],
  [402, 672], // short viewport with Safari chrome
  [844, 390],
  [852, 393],
  [874, 402],
  [932, 430],
  [956, 440],
];
async function verifyLayout(p, width, height) {
  await p.setViewportSize({ width, height });
  const landscape = width > height;
  const safe = landscape
    ? { top: 0, left: 62, right: 62, bottom: 21 }
    : {
        top: height < 700 ? 0 : 62,
        bottom: height < 700 ? 0 : 34,
        left: 0,
        right: 0,
      };
  await p.evaluate((insets) => {
    for (const [side, px] of Object.entries(insets))
      document.documentElement.style.setProperty("--safe-" + side, px + "px");
  }, safe);
  await p.waitForFunction(
    ({ width, height }) => innerWidth === width && innerHeight === height,
    { width, height },
  );
  const issues = await p.evaluate(async (safe) => {
    const issues = [];
    const get = (s) => document.querySelector(s);
    const box = (s) => get(s).getBoundingClientRect();
    const twoFrames = () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
    const check = (ok, msg) => {
      if (!ok) issues.push(document.body.dataset.screen + " " + msg);
    };
    function horizontal(selector) {
      const e = get(selector);
      if (!e?.clientWidth) return;
      check(
        e.scrollWidth <= e.clientWidth + 2,
        selector + " scroll " + e.scrollWidth + "/" + e.clientWidth,
      );
    }
    function within(selector) {
      const { left, right, top, bottom, width } = box(selector);
      if (!width) return;
      check(
        left >= safe.left - 1 &&
          right <= innerWidth - safe.right + 1 &&
          top >= safe.top - 1 &&
          bottom <= innerHeight - safe.bottom + 1,
        selector +
          " clipped [" +
          [left, top, right, bottom].map(Math.round) +
          "]",
      );
    }
    function checkBase() {
      for (const selector of [
        "body",
        ".top-bar",
        "main",
        ".app-screen:not([hidden])",
        ".app-nav",
      ])
        horizontal(selector);
      for (const selector of [
        "#open-places",
        "#show-alerts",
        "#refresh-weather",
        ".unit-toggle",
        ".brand",
      ])
        within(selector);
      if (innerWidth >= 386 && innerWidth <= 560) {
        for (const selector of [
          "#open-places",
          "#refresh-weather",
          "#show-alerts",
        ]) {
          const r = box(selector);
          check(
            r.height >= 44 && r.width >= 44,
            selector + " target " + r.width + "x" + r.height,
          );
        }
      }
      for (const tab of document.querySelectorAll("[data-nav]")) {
        const s = "[data-nav=" + tab.dataset.nav + "]";
        within(s);
        horizontal(s);
        const r = box(s);
        check(
          r.height >= 43 && r.width >= 44,
          s + " target " + r.width + "x" + r.height,
        );
        check(
          document
            .elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
            ?.closest("[data-nav]") === tab,
          s + " cannot be tapped",
        );
      }
      check(
        box("main").bottom <= box(".app-nav").top + 1,
        "home indicator collision",
      );
    }
    async function go(name) {
      if (document.body.dataset.screen !== name) {
        const routed = new Promise((done) =>
          window.addEventListener("truecast:route", done, { once: true }),
        );
        get("[data-nav=" + name + "]").click();
        await routed;
      }
      await twoFrames();
      get("main").scrollTop = 0;
      check(document.body.dataset.screen === name, "routing to " + name);
      checkBase();
    }
    for (const name of ["today", "forecast", "plan", "settings", "map"]) {
      await go(name);
      if (name === "today") {
        for (const selector of [
          ".weather-brief",
          "#valid-time",
          ".preview-metrics",
          ".hour-preview",
          ".instruments",
          ".week",
          ".home-tools",
        ])
          horizontal(selector);
        check(
          box("#temperature").right <= box("#condition").left + 1,
          "condition over temperature",
        );
        if (innerHeight >= 770)
          check(
            box("#preview-hours").top < box("main").bottom - 50,
            "hourly forecast too low",
          );
        within("#temperature");
        get("#open-places").click();
        await twoFrames();
        horizontal("#places-dialog");
        within("#city");
        within("#close-places");
        check(
          parseFloat(getComputedStyle(get("#city")).fontSize) >= 16,
          "search would auto-zoom",
        );
        get("#close-places").click();
        get(".weather-brief").click();
        await twoFrames();
        horizontal("#detail-dialog");
        within("#close-detail");
        get("#close-detail").click();
      }
      if (name === "forecast") {
        horizontal("#hourly-view");
        get("[data-forecast-view=daily]").click();
        await twoFrames();
        horizontal("main");
        horizontal("#daily-view");
        get("[data-forecast-view=hourly]").click();
      }
      if (name === "map") {
        horizontal(".map-layers");
        horizontal("#radar-console");
        for (const el of document.querySelectorAll("[data-layer]")) {
          const s = "[data-layer=" + el.dataset.layer + "]";
          within(s);
          const r = box(s);
          check(
            r.width >= 42 && r.height >= 43,
            s + " target " + r.width + "x" + r.height,
          );
        }
        within("#map-options");
        within("#radar-console");
        within("#recenter-map");
        check(
          box("#map-options").right <= box("#radar-console").left ||
            box("#map-options").bottom <= box("#radar-console").top,
          "map settings overlap",
        );
        get("#map-options").click();
        await twoFrames();
        horizontal("#map-dialog");
        within("#layer-search");
        within("#close-map-dialog");
        get("#close-map-dialog").click();
      }
    }
    return issues;
  }, safe);
  return issues.map((issue) => width + "x" + height + " " + issue);
}
// Observe actual rain strokes, independent of frame rate. Resizing or
// applying reduced motion can clear the canvas without drawing any rain.
async function verifySky(p) {
  const drawing = (waitForStart = false) =>
    p.evaluate(async (waitForStart) => {
      const ctx = document.querySelector("#sky-motion").getContext("2d");
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      await frame();
      await frame();
      const stroke = ctx.stroke;
      let paints = 0;
      ctx.stroke = function (...args) {
        paints++;
        return stroke.apply(this, args);
      };
      try {
        // A system preference change can reach WebKit after the next paint.
        const deadline = performance.now() + 3000;
        for (let i = 0; i < 12; i++) await frame();
        while (waitForStart && !paints && performance.now() < deadline)
          await frame();
      } finally {
        delete ctx.stroke;
      }
      return paints > 0;
    }, waitForStart);
  assert.equal(await drawing(), false, "system reduced motion");
  await p.emulateMedia({ reducedMotion: "no-preference" });
  assert.equal(await drawing(true), true, "visible storm");
  await p.locator(".weather-brief").tap();
  assert.equal(await drawing(), false, "covered by precipitation");
  await p.locator("#close-detail").tap();
  assert.equal(await drawing(true), true, "resumed after dismissal");
  await p.locator("#open-places").tap();
  assert.equal(await drawing(), false, "covered by place search");
  await p.emulateMedia({ reducedMotion: "reduce" });
  await p.waitForFunction(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  await p.locator("#close-places").tap();
  assert.equal(await drawing(), false, "reduce motion while covered");
  console.log(
    "PASS animated sky pauses behind sheets, resumes on dismissal and honors reduced motion",
  );
}

async function main() {
  const executablePath = isWebKit
    ? process.env.TRUECAST_WEBKIT_PATH
    : process.env.TRUECAST_BROWSER_PATH;
  const browser = await (isWebKit ? webkit : chromium).launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    const context = await browser.newContext({
      ...devices["iPhone 16 Pro"],
      serviceWorkers: "block",
      deviceScaleFactor: 3,
      reducedMotion: "reduce",
    });
    const p = await context.newPage();
    const issues = [],
      errors = [];
    p.on("pageerror", (e) => errors.push(e.stack || e.message));
    const d = forecast(40);
    d.current.weather_code = 95;
    d.current.wind_speed_10m = 79;
    d.hourly.precipitation_probability.fill(100);
    d.daily.precipitation_probability_max.fill(100);
    let forecastCalls = 0;
    await p.clock.setFixedTime(new Date(epoch));
    await p.addInitScript(() =>
      localStorage.setItem(
        "truecast-last",
        JSON.stringify({
          name: "Kingston upon Hull",
          admin1: "East Riding of Yorkshire",
          latitude: 53.744,
          longitude: -0.335,
          country_code: "GB",
          country: "United Kingdom",
        }),
      ),
    );
    await p.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (u.origin === new URL(base).origin) return r.continue();
      if (u.host === "api.open-meteo.com") {
        forecastCalls++;
        return r.fulfill({ json: d });
      }
      if (u.host === "air-quality-api.open-meteo.com")
        return r.fulfill({
          json: { current: { time: epoch / 1000, us_aqi: 113 } },
        });
      if (r.request().resourceType() === "image")
        return r.fulfill({ body: tiny, contentType: "image/png" });
      return r.fulfill({ status: 503, json: {} });
    });
    await p.goto(base);
    await p.waitForFunction(
      () => document.querySelectorAll(".day").length === 16,
    );
    await p.evaluate(() => document.fonts.ready);
    assert.equal(await p.locator("#temperature").innerText(), "104°");
    await verifySky(p);
    for (const size of ["standard", "larger"]) {
      await p.evaluate((size) => {
        for (const [id, value] of [
          ["type-size", size],
          ["theme", size === "standard" ? "dark" : "light"],
        ]) {
          const input = document.getElementById(id);
          input.value = value;
          input.dispatchEvent(new Event("change"));
        }
      }, size);
      for (const [w, h] of screens) {
        const found = await verifyLayout(p, w, h);
        issues.push(...found.map((v) => size + " " + v));
      }
    }
    if (issues.length) console.error(issues.join("\n"));
    assert.equal(issues.length, 0);
    console.log(
      "PASS " +
        (isWebKit ? "WebKit" : "Chromium") +
        " phone safe areas, 3× density, both text sizes, long place, 104°, map & dialogs in " +
        screens.length +
        " viewports",
    );
    // Keep the CSS viewport unchanged and simulate iOS shrinking only the
    // visual viewport. Test both portrait and the smallest landscape keyboard.
    for (const [width, height, available] of [
      [402, 874, 513],
      [874, 402, 142],
      [956, 440, 172],
    ]) {
      await p.setViewportSize({ width, height });
      await p.evaluate(
        ({ width, height }) => {
          const root = document.documentElement;
          root.style.setProperty("--safe-top", width > height ? "0px" : "62px");
          root.style.setProperty(
            "--safe-bottom",
            width > height ? "21px" : "34px",
          );
          for (const side of ["left", "right"])
            root.style.setProperty(
              "--safe-" + side,
              width > height ? "62px" : "0px",
            );
        },
        { width, height },
      );
      for (const [open, input, close] of [
        ["#open-places", "#city", "#close-places"],
        ["#map-options", "#layer-search", "#close-map-dialog"],
      ]) {
        await p.locator(open).tap();
        await p.locator(input).focus();
        const problems = await p.evaluate(
          async ({ available, input, close }) => {
            const view = window.visualViewport;
            Object.defineProperty(view, "height", {
              configurable: true,
              value: available,
            });
            view.dispatchEvent(new Event("resize"));
            await new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r)),
            );
            const errors = [];
            for (const id of [
              input,
              close,
              ...(input === "#city" ? ["#search button[type=submit]"] : []),
            ]) {
              const target = document.querySelector(id);
              const box = target.getBoundingClientRect();
              if (box.y < 0 || box.bottom > available + 1)
                errors.push([id, box.y, box.bottom, available]);
              if (
                !target.contains(
                  document.elementFromPoint(
                    box.x + box.width / 2,
                    box.y + box.height / 2,
                  ),
                )
              )
                errors.push([id, "covered"]);
            }
            delete view.height;
            view.dispatchEvent(new Event("resize"));
            return errors;
          },
          { available, input, close },
        );
        assert.deepEqual(
          problems,
          [],
          "Keyboard layout " +
            width +
            "x" +
            height +
            " " +
            JSON.stringify(problems),
        );
        await p.locator(close).tap();
      }
    }
    console.log(
      "PASS portrait and landscape keyboard clearance for city and layer search",
    );
    await p.setViewportSize({ width: 402, height: 874 });
    await p.evaluate(() => document.documentElement.removeAttribute("style"));
    await p.locator("[data-nav=today]").tap();
    await p.locator("#open-places").tap();
    await p.locator("#city").fill("Sevierville TN");
    const h = await p
      .locator("#places-dialog .dialog-heading h2")
      .boundingBox();
    await p.mouse.move(h.x + 10, h.y + h.height / 2);
    await p.mouse.down();
    await p.mouse.move(h.x + 12, h.y + 170, { steps: 6 });
    await p.mouse.up();
    await p
      .locator("#places-dialog")
      .waitFor({ state: "hidden", timeout: 3000 });
    const before = forecastCalls;
    async function pull(dx, dy) {
      return p.evaluate(
        ({ dx, dy }) => {
          const main = document.querySelector("main");
          main.scrollTop = 0;
          function touch(type, x, y) {
            const e = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(e, "touches", {
              value: type === "touchend" ? [] : [{ clientX: x, clientY: y }],
            });
            main.dispatchEvent(e);
          }
          touch("touchstart", 80, 120);
          touch("touchmove", 80 + dx, 120 + dy);
          const ready =
            document.getElementById("pull-indicator").dataset.ready === "true";
          touch("touchend", 80 + dx, 120 + dy);
          return ready;
        },
        { dx, dy },
      );
    }
    assert.equal(await pull(128, 25), false);
    assert.equal(await pull(10, 30), false);
    assert.equal(forecastCalls, before);
    assert.equal(await pull(2, 148), true);
    await p.waitForFunction(
      () => !document.querySelector("#refresh-weather").disabled,
    );
    assert.equal(forecastCalls, before + 1);
    await p.locator("[data-nav=map]").tap();
    await p.locator("#radar-console .collapse-map").tap();
    assert.equal(await p.locator("#radar-playback").isVisible(), false);
    await p.locator("#radar-console .collapse-map").tap();
    assert.equal(await p.locator("#radar-playback").isVisible(), true);
    assert.deepEqual(errors, []);
    console.log(
      "PASS sheet drag, pull-to-refresh threshold, horizontal gesture exclusion and reversible map controls",
    );
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
