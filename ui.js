import {
  enterScreen,
  fitKeyboard,
  pullRefresh,
  sheetGesture,
} from "./gestures.js";
import { $, reducedMotion } from "./api.js";
const routes = {
  today: "Today",
  forecast: "Forecast",
  map: "Maps",
  plan: "Planner",
  settings: "Settings",
};
let route,
  positions = {};
export function sheet(title, content, kicker = "WEATHER DETAILS") {
  if ($("detail-title").textContent !== title || !$("detail-dialog").open)
    $("detail-dialog").scrollTop = 0;
  $("detail-title").textContent = title;
  $("detail-kicker").textContent = kicker;
  $("detail-content").replaceChildren(content);
  if (!$("detail-dialog").open) $("detail-dialog").showModal();
}
export function initUI() {
  function navigate(focus = false) {
    const key = location.hash.slice(1),
      aliases = { radar: "map", outside: "plan" };
    const next = Object.hasOwn(aliases, key)
      ? aliases[key]
      : Object.hasOwn(routes, key)
        ? key
        : "today";
    const direction =
      Object.keys(routes).indexOf(next) - Object.keys(routes).indexOf(route);
    if (route) positions[route] = $("main").scrollTop;
    document
      .querySelectorAll(".app-screen")
      .forEach((n) => (n.hidden = n.dataset.screen !== next));
    document
      .querySelectorAll("[data-nav]")
      .forEach((n) =>
        n.dataset.nav === next
          ? n.setAttribute("aria-current", "page")
          : n.removeAttribute("aria-current"),
      );
    document.body.dataset.screen = next;
    $("screen-title").textContent = routes[next];
    document.title = `${routes[next]} · TrueCast`;
    if (route && next !== route) {
      enterScreen(
        document.querySelector(".app-screen[data-screen=" + next + "]"),
        Math.sign(direction),
      );
      for (const dialog of document.querySelectorAll("dialog[open]"))
        dialog.close();
    }
    route = next;
    $("main").scrollTop = positions[next] || 0;
    if (focus) $("screen-title").focus({ preventScroll: true });
    window.dispatchEvent(
      new CustomEvent("truecast:route", { detail: { route: next } }),
    );
  }
  addEventListener("hashchange", () => navigate(true));
  navigate();
  fitKeyboard();
  pullRefresh();
  // Rain table dates stick just below the sheet title, including after
  // rotation or a change in the system reading size.
  const detail = $("detail-dialog");
  new ResizeObserver(([{ target }]) => {
    detail.style.setProperty(
      "--sheet-heading-height",
      target.offsetHeight + "px",
    );
  }).observe(detail.querySelector(".dialog-heading"));
  for (const dialog of document.querySelectorAll("dialog"))
    sheetGesture(dialog);
  for (const a of document.querySelectorAll("[data-nav],.app-header .brand"))
    a.addEventListener("click", (e) => {
      const dest = a.dataset.nav || "today";
      if (route === dest) {
        if (location.hash === "#" + dest) e.preventDefault();
        $("main").scrollTo({
          top: 0,
          behavior: reducedMotion() ? "auto" : "smooth",
        });
      }
    });
  for (const [dialog, close] of [
    ["places-dialog", "close-places"],
    ["detail-dialog", "close-detail"],
    ["map-dialog", "close-map-dialog"],
  ]) {
    $(close).onclick = () => $(dialog).close();
    $(dialog).addEventListener("click", (e) => {
      if (e.target === $(dialog)) {
        const r = e.target.getBoundingClientRect();
        if (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        )
          e.target.close();
      }
    });
  }
  document.addEventListener("keydown", (e) => {
    if (
      e.key !== "/" ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.target.closest("input,textarea,select,dialog,[contenteditable]") ||
      document.querySelector("dialog[open]")
    )
      return;
    e.preventDefault();
    $("open-places").click();
  });
  $("pick-place").onclick = $("open-places").onclick = () => {
    $("places-dialog").showModal();
    $("city").focus({ preventScroll: true });
    $("places-dialog").scrollTop = 0;
  };
  addEventListener("truecast:place", (e) => {
    $("header-place").textContent = e.detail.name;
    if ($("places-dialog").open) $("places-dialog").close();
  });
  const theme = $("theme");
  try {
    if (localStorage.getItem("truecast-design-release") !== "3") {
      localStorage.setItem("truecast-theme", "dark");
      localStorage.setItem("truecast-design-release", "3");
    }
    theme.value = localStorage.getItem("truecast-theme") || "dark";
  } catch {
    theme.value = "dark";
  }
  function apply() {
    document.documentElement.dataset.theme = theme.value;
    document.documentElement.dataset.light = String(
      matchMedia("(prefers-color-scheme: light)").matches,
    );
    const dark =
      theme.value === "dark" ||
      (theme.value === "system" &&
        matchMedia("(prefers-color-scheme: dark)").matches);
    document.querySelector("meta[name=theme-color]").content = dark
      ? "#090f1b"
      : "#edf2f8";
  }
  theme.onchange = () => {
    try {
      localStorage.setItem("truecast-theme", theme.value);
    } catch {}
    apply();
  };
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", apply);
  apply();
  for (const [id, key, attribute, defaultValue] of [
    ["home-focus", "truecast-home-focus", "homeFocus", "weather"],
    ["motion-mode", "truecast-motion", "motion", "system"],
    ["type-size", "truecast-reading-size", "readingSize", "standard"],
  ]) {
    const input = $(id);
    try {
      input.value = localStorage.getItem(key) || defaultValue;
    } catch {
      input.value = defaultValue;
    }
    const apply = () => {
      document.body.dataset[attribute] = input.value;
      if (attribute === "homeFocus")
        window.dispatchEvent(new Event("truecast:home-focus"));
      try {
        localStorage.setItem(key, input.value);
      } catch {}
    };
    input.onchange = apply;
    apply();
  }
  const dailyMode = storeDailyMode();
  function storeDailyMode() {
    try {
      return localStorage.getItem("truecast-daily-mode") || "summary";
    } catch {
      return "summary";
    }
  }
  function setDailyMode(mode) {
    document.body.dataset.dailyMode = mode;
    document
      .querySelectorAll("button[data-daily-mode]")
      .forEach((b) =>
        b.setAttribute("aria-pressed", String(b.dataset.dailyMode === mode)),
      );
    try {
      localStorage.setItem("truecast-daily-mode", mode);
    } catch {}
  }
  setDailyMode(dailyMode);
  document
    .querySelectorAll("button[data-daily-mode]")
    .forEach((b) => (b.onclick = () => setDailyMode(b.dataset.dailyMode)));
  function network() {
    $("connection-state").textContent = navigator.onLine ? "Online" : "Offline";
    $("offline-banner").hidden = navigator.onLine;
    document.body.dataset.offline = String(!navigator.onLine);
  }
  addEventListener("online", network);
  addEventListener("offline", network);
  network();
  document.querySelectorAll("[data-forecast-view]").forEach(
    (b) =>
      (b.onclick = () => {
        const hourly = b.dataset.forecastView === "hourly";
        const changed = $("hourly-view").hidden === hourly;
        $("hourly-view").hidden = !hourly;
        $("daily-view").hidden = hourly;
        if (changed)
          enterScreen(
            hourly ? $("hourly-view") : $("daily-view"),
            hourly ? -1 : 1,
          );
        document
          .querySelectorAll("[data-forecast-view]")
          .forEach((n) => n.setAttribute("aria-pressed", String(n === b)));
      }),
  );
}
