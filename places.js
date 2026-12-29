import { $, json, node } from "./api.js";

const abbreviations =
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(
    " ",
  );
const regions =
  "Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|District of Columbia|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming".split(
    "|",
  );

export function validPlace(p) {
  if (
    typeof p?.name !== "string" ||
    !p.name.trim() ||
    !Number.isFinite(p.latitude) ||
    Math.abs(p.latitude) > 90 ||
    !Number.isFinite(p.longitude) ||
    Math.abs(p.longitude) > 180 ||
    ["country_code", "country", "admin1", "timezone"].some(
      (k) => p[k] != null && typeof p[k] !== "string",
    )
  )
    return false;
  if (p.timezone) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: p.timezone });
    } catch {
      return false;
    }
  }
  return true;
}
export function parseLocation(text) {
  const query = text.trim().replace(/\s+/g, " ");
  const tail = query.match(/^(.+?)(?:,\s*|\s+)([a-z]{2})$/i);
  const state = tail && regions[abbreviations.indexOf(tail[2].toUpperCase())];
  if (state) return { name: tail[1], state };
  const parts = query
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const full = regions.find((v) => v.toLowerCase() === parts[1]?.toLowerCase());
  return { name: parts[0] || "", state: full, area: parts[1] };
}
export async function geocode(query, signal) {
  const { name, state, area } = parseLocation(query);
  if (name.length < 2) return [];
  const params = new URLSearchParams({
    name,
    count: state || area ? "30" : "8",
    language: "en",
    format: "json",
  });
  if (state) params.set("countryCode", "US");
  const response = await json(
    "https://geocoding-api.open-meteo.com/v1/search?" + params,
    { signal, timeoutMs: 9000 },
  );
  const rows = (response.results || []).filter(validPlace);
  if (state)
    return rows
      .filter((p) => p.country_code === "US" && p.admin1 === state)
      .slice(0, 8);
  if (area)
    return rows
      .filter((p) =>
        [p.admin1, p.country, p.country_code].some(
          (v) => v?.toLowerCase() === area.toLowerCase(),
        ),
      )
      .slice(0, 8);
  return rows;
}

// A link can select a city by name without changing the app's default for
// everyone else. Do not leave a search term in subsequent navigation URLs.
export async function linkedPlace() {
  const url = new URL(location.href);
  const query = url.searchParams.get("place")?.trim().slice(0, 100);
  if (!query) return;
  url.searchParams.delete("place");
  history.replaceState(history.state, "", url);
  return (await geocode(query))[0];
}

export function placeSearch(load) {
  const results = $("results"),
    city = $("city");
  let request = 0,
    controller,
    timer;
  const cancel = () => {
    request++;
    clearTimeout(timer);
    controller?.abort();
  };
  function choose(p) {
    cancel();
    results.replaceChildren();
    city.value = "";
    load(p);
  }
  function message(text) {
    results.replaceChildren(node("p", text, "muted"));
  }
  async function lookup() {
    cancel();
    const query = city.value.trim();
    if (query.length < 2) {
      results.replaceChildren();
      return;
    }
    controller = new AbortController();
    const g = request;
    message("Searching…");
    try {
      const matches = await geocode(query, controller.signal);
      if (g !== request) return;
      results.replaceChildren();
      if (!matches.length)
        message("No matching places. Try just the town or a postal code.");
      for (const p of matches) {
        const b = node("button", p.name);
        b.append(
          node("small", [p.admin1, p.country].filter(Boolean).join(", ")),
        );
        b.type = "button";
        b.onclick = () => choose(p);
        results.append(b);
      }
    } catch {
      if (g === request)
        message("Search unavailable. Try again when connected.");
    }
  }
  $("search").onsubmit = (e) => {
    e.preventDefault();
    lookup();
  };
  city.addEventListener("input", () => {
    cancel();
    results.replaceChildren();
    if (city.value.trim().length > 1) timer = setTimeout(lookup, 330);
  });
  $("places-dialog").addEventListener("close", cancel);
  $("locate").onclick = () => {
    cancel();
    const g = request;
    if (!navigator.geolocation)
      return message("Location unavailable. Search for a city.");
    message("Locating you…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (g !== request) return;
        choose({
          name: "Your location",
          latitude: Number(pos.coords.latitude.toFixed(4)),
          longitude: Number(pos.coords.longitude.toFixed(4)),
        });
      },
      () => {
        if (g === request)
          message(
            "Location unavailable or declined. Search for a city instead.",
          );
      },
      { timeout: 15000, maximumAge: 180000 },
    );
  };
}
