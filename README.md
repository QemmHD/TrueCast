# TrueCast 6

[Open TrueCast](https://qemmhd.github.io/TrueCast/) · [Source](https://github.com/QemmHD/TrueCast)

TrueCast is an installable weather app for phones, tablets and computers. Its Rust engine runs as WebAssembly on the device. It uses public weather services directly, with no account or separate application server.

## Install or update

On an iPhone or iPad, open TrueCast in Safari. Choose **Share → Add to Home Screen**, leave **Open as Web App** on if offered, and tap **Add**. On supported Android and desktop browsers, use **Settings → Install TrueCast**.

For an existing installation, open it online and use **Settings → Check for updates**. A downloaded update can also apply at the next launch. A complete, versioned app shell includes the Rust engine, typeface, map library, icons and eight weather scenes. An interrupted download keeps the previous installation usable. Saved places and preferences carry over from v5.

## Using the forecast

- **Today** shows the observation or forecast time beside the source. Tap it for details. Pull down to refresh. Tap the precipitation summary to inspect radar at your pin, 15-minute amounts and hourly chances where available.
- **Forecast** offers hourly and daily views up to 16 calendar days. Slide the chart or swipe the hour strip to inspect a specific time. Compare available models at the same hour, or open **Changes** to see how predictions have moved.
- **Maps** separates observed radar from simulated future precipitation. Explore satellite imagery, lightning density, official U.S. warnings, tropical tracks, fire reports, storm outlooks and global forecast fields. Tap a point to explore its forecast.
- **Planner** finds continuous outdoor windows in the next 72 hours using activity, temperature, wind, gusts, precipitation and daylight. Tap a result to inspect its forecast or save a calendar event.
- **Settings** controls model choice, units, appearance, reading size, motion and shortcuts. **Sources & freshness** lists independent check times.

Search accepts a city, postal code or U.S. city and state. Location permission is optional. A link such as [Sevierville, TN](https://qemmhd.github.io/TrueCast/?place=Sevierville%2C%20TN) selects a location through the same search. It leaves the default for other installations alone.

The app respects iPhone safe areas, rotation, the on-screen keyboard, display zoom and reduced motion. An internal scrolling area keeps navigation accessible. Pinch zoom remains enabled.

## What the readings mean

**Current observations.** In supported U.S. areas TrueCast looks for a nearby National Weather Service station and a matching airport report via the Iowa Environmental Mesonet. The main reading requires an identified station within 15 km that reported within 40 minutes. The app checks station identity, units, time, plausible ranges and NWS field quality. It uses available local fields for temperature, humidity, wind, visibility, dew point and other conditions. The station sheet explains the sources. Feels-like temperature is an estimate. A missing gauge report gives no evidence about whether it rained. Elevation and terrain can create substantial differences over a short distance.

**Forecasts.** Automatic selects NOAA GFS Seamless for U.S. cities and ECMWF IFS elsewhere through Open-Meteo. Coordinates with no known country use a regional bounding box. GFS supplies UV and extends coverage at the end of the IFS series. A cold start can use the labeled Best Match fallback when a named model is unavailable. Manual model selection leaves that model’s precipitation chances intact.

**Precipitation timing.** In Automatic mode, the app uses NWS probabilities for matching U.S. hourly intervals. The daily percentage shows the highest hourly chance. The probability of rain at some point during the day can be different. A complete set of NWS hours through local midnight provides the remaining peak. Otherwise the labeled model day is used. Over the contiguous U.S., NOAA RRFS via Open-Meteo provides 15-minute amounts for the next two hours when available. Each amount is a forecast for the interval shown. The app calls out disagreement without manufacturing a combined probability or exact arrival time.

The engine aligns accumulated amounts and probabilities to the end of their intervals. It matches UTC instants, including repeated hours at a daylight saving transition. Missing values stay distinct from zero. The 30% threshold highlights a time window in the summary. Lower chances remain visible. Weather can occur at a low forecast probability.

**Comparing models.** Tap an hour under **Precipitation** to inspect that same interval. The date and sources stay visible as you scroll. A chance and a predicted amount answer different questions. An NWS chance can appear next to a GFS estimate of zero. **Forecast → Compare models** shows ECMWF IFS, NOAA GFS and DWD ICON over the next 72 hours. Temperature and wind apply at the selected time. The precipitation total covers the following hour. Comparisons are cached for 15 minutes.

**Forecast history.** Changes compares overlapping hours with a saved forecast, preferring a snapshot near six hours earlier. It highlights changes of at least 10 percentage points or 2°C. It compares precipitation chances only when both use the same source. On later visits, a prediction saved 1–24 hours in advance can be matched with a nearby observation or a corresponding NOAA MRMS hourly precipitation estimate. An optional temperature check uses earlier Open-Meteo runs and verified reports from the same airport within 15 minutes of each valid hour. A short sample cannot establish long-term skill or validate a precipitation probability.

## Refresh and offline behavior

These are normal checks while the app is visible. Provider timestamps describe when a reading or forecast applies. An unchanged source can return the same observation.

| Data | Normal check interval |
| --- | --- |
| Supported local U.S. alerts | 1 minute with active alerts, otherwise 2 minutes |
| Nearby station | 3 minutes, or 10 minutes for a more distant comparison station |
| Current model conditions, air quality, 15-minute guidance | 15 minutes |
| Extended forecast, NWS hourly probabilities, hourly precipitation analysis | 30 minutes |
| Radar timeline metadata | About 1 minute while the map is active |
| Recent radar sample at the pin | 5 minutes while precipitation details are open |

Resuming checks due sources. Reconnecting requests fresh data. Checks share in-flight requests, honor rate-limit backoff and reject older observations. Browsing stays anchored to a selected valid hour where possible. The app retains dated forecasts for up to 24 hours and air quality for up to one hour. Offline and unverified data are marked. A suspended or closed iPhone app cannot promise continuous background refresh. Keep government emergency alerts enabled.

## Build and test

Use a recent stable Rust toolchain with the 2024 edition, Python 3.10 or newer, Node.js 22 or newer and npm. Install the matching WebAssembly bindings generator once.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.131 --locked --bin wasm-bindgen
npm ci
npx playwright install chromium webkit
npm start
```

Open [the local app](http://127.0.0.1:8766/). The browser needs HTTP on localhost or HTTPS in production. Opening the HTML file directly will not load the modules, service worker or WebAssembly.

```sh
npm test
npm run test:webkit
npm run test:live
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
```

- `npm test` builds, runs the Rust and JS/WebAssembly unit tests, starts a temporary server and exercises the app in Chromium with controlled responses. It includes rollout, offline recovery, source failure, automatic refresh and weather timing.
- `npm run test:webkit` repeats the location and phone checks in desktop WebKit. The suite simulates 15 viewport sizes at 3× density, portrait and landscape safe areas, two text sizes, a shortened browser viewport, keyboard space, long names and triple-digit temperatures. These are browser simulations. Physical iPhone testing is separate.
- `npm run test:live` contacts real providers and tests layout and installation flows. Active warning and hurricane examples are separate controlled fixtures. Provider availability affects this run. For an already deployed build, use `TRUECAST_URL=https://qemmhd.github.io/TrueCast/ npm run test:providers`.
- `TRUECAST_BROWSER_PATH` and `TRUECAST_WEBKIT_PATH` can select compatible browser executables. Synthetic fixtures and test screenshots stay outside the published artifact.

## Project layout

- `src/` contains the Rust model parser, observation checks, precipitation logic, local comparisons, chart and card rendering, unit conversions, outdoor planner and weather animation simulation.
- The JavaScript modules connect browser APIs, local storage, accessibility, gestures, network requests, rendering, maps and installation. `clock.js` supplies the browser’s time-zone database.
- `npm run build` compiles Rust to `pkg/`, bundles the component styles into `app.css`, verifies local module paths and assembles `_site/` from the offline asset list in `sw.js`. Edit the CSS sources, then rebuild. The version stamp covers the complete published app.
- GitHub Pages serves the relative-path build at `/TrueCast/`. A push to `main` runs the deployment workflow. The uploaded artifact excludes development tools and tests.

## Sources, privacy and limits

Forecasts and geocoding use [Open-Meteo](https://open-meteo.com/). Air quality uses CAMS via Open-Meteo. U.S. guidance, station data and warnings use [NWS](https://www.weather.gov/documentation/services-web-api) and [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/). [NOAA nowCOAST](https://nowcoast.noaa.gov/) supplies radar, lightning density and satellite data. [NOAA MRMS](https://www.nssl.noaa.gov/projects/mrms/) supplies precipitation estimates. Radar coverage varies and echoes may miss drizzle or reflect clutter. A gap in coverage gives no all-clear.

U.S. future reflectivity uses HRRR via IEM. Radar history outside the U.S. depends on [RainViewer](https://www.rainviewer.com/). Global future maps use [DWD ICON](https://www.dwd.de/EN/ourservices/geoservices/geodienste.html) including six-hour precipitation totals. Other sources include NOAA/NHC, NOAA/SPC, NIFC/WFIGS and [OpenStreetMap](https://www.openstreetmap.org/copyright). Lightning density cannot locate individual strikes. Forecast tracks, fire reports and model maps are additional context for official warnings.

Search terms and selected coordinates go to the services used to answer the request. Map providers receive requests for displayed regions. Preferences, saved cities and comparison history stay in browser storage. The app keeps up to 48 hours of forecast snapshots and the latest 48 matches from the past week. Use **Forecast → Changes → Clear comparison history** to clear local comparisons for the selected place and model. There is no analytics account, notification backend or embedded API key.

Respect provider attribution, access terms and limits. Open-Meteo’s free endpoint is for noncommercial use. Public OpenStreetMap tiles require visible attribution, normal caching and no bulk or offline tile collection. Vendor notices cover Leaflet, Inter and the SunCalc moon calculation.

Earlier release notes are historical references. See [Horizon 5](HORIZON-RELEASE.md), [Observatory](OBSERVATORY-RELEASE.md) and [Radar Timeline](RADAR-TIMELINE-RELEASE.md).
