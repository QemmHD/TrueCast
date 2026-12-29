//! Normalize airport reports without treating missing observations as zero.
//! NWS and the Iowa Environmental Mesonet can carry the same METAR at
//! different times. Prefer verified NWS fields on a tie.
use crate::model::allowed;
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;

fn celsius(f: f64) -> f64 {
    (f - 32.) / 1.8
}

fn verified(row: &Value, key: &str, unit: &str) -> Option<f64> {
    let field = &row[key];
    if field["qualityControl"] != "V" || field["unitCode"] != unit {
        return None;
    }
    field["value"].as_f64()
}

fn temperature(obs: &Value, key: &str) -> Option<f64> {
    verified(obs, key, "wmoUnit:degC")
        .or_else(|| verified(obs, key, "wmoUnit:degF").map(celsius))
        .filter(|v| allowed("temperature_2m", *v))
}

fn kmh(obs: &Value, key: &str) -> Option<f64> {
    verified(obs, key, "wmoUnit:km_h-1")
        .or_else(|| verified(obs, key, "wmoUnit:kt").map(|v| v * 1.852))
        .or_else(|| verified(obs, key, "wmoUnit:m_s-1").map(|v| v * 3.6))
        .filter(|v| (0.0..=550.).contains(v))
}

#[wasm_bindgen]
pub fn distance_km(latitude: f64, longitude: f64, lat: f64, lon: f64) -> f64 {
    if ![latitude, lat].iter().all(|x| (-90.0..=90.).contains(x))
        || ![longitude, lon].iter().all(|x| (-180.0..=180.).contains(x))
    {
        return f64::NAN;
    }
    let h = ((lat - latitude).to_radians() / 2.).sin().powi(2)
        + latitude.to_radians().cos()
            * lat.to_radians().cos()
            * ((lon - longitude).to_radians() / 2.).sin().powi(2);
    12_742. * h.sqrt().min(1.).asin()
}

// 'at' and 'now' are Unix milliseconds supplied by the browser's ISO parser.
// A station can be within the comparison radius yet too far for 'current'.
#[wasm_bindgen]
pub fn station_report(input: &str, now: f64) -> Option<String> {
    let r: Value = serde_json::from_str(input).ok()?;
    let at = r["at"].as_i64()?;
    let km = r["km"].as_f64()?;
    if !(0.0..=50.).contains(&km) || !(-60_000..=5_400_000).contains(&(now as i64 - at)) {
        return None;
    }
    let id = r["id"].as_str().unwrap_or("");
    let obs = &r["report"];
    let metar = r["source"] == "iem";
    let mut row = if metar {
        let short = id.strip_prefix('K')?;
        if short.len() != 3 || obs["station"] != short || obs["network"] != r["network"] {
            return None;
        }
        // The decoded temperature and wind must belong to the same report
        // as the station and UTC minute published by the feed.
        metar_body(obs["raw"].as_str()?, id, r["metarTime"].as_str()?)?;
        // Requiring coordinates near the NWS-listed station avoids mislabeling
        // reused airport identifiers or a response for a different network.
        let delta = distance_km(
            r["lat"].as_f64()?,
            r["lon"].as_f64()?,
            obs["lat"].as_f64()?,
            obs["lon"].as_f64()?,
        );
        if !delta.is_finite() || delta > 3. {
            return None;
        }
        let value = |key: &str| obs[key].as_f64();
        let temp = value("tmpf")
            .map(celsius)
            .filter(|v| allowed("temperature_2m", *v))?;
        let speed = |key: &str| {
            value(key)
                .map(|v| v * 1.852)
                .filter(|v| (0.0..=550.).contains(v))
        };
        // IEM phour may be zero even when an automated airport report does
        // not include a gauge. Keep rainfall unmeasured in that case.
        json!({"source":"iem","temperature":temp,"dew":value("dwpf").map(celsius).filter(|v|allowed("temperature_2m",*v)),
     "wind":speed("sknt"),"gust":speed("gust"),"direction":value("drct").filter(|v|allowed("wind_direction_10m",*v)),
     "humidity":value("relh").filter(|v|allowed("relative_humidity_2m",*v)),
     "visibility":value("vsby").filter(|v|*v>=0.).map(|v|v*1609.344),
     "pressure":value("mslp").filter(|v|allowed("pressure_msl",*v)),"precipitation":null})
    } else {
        if r["source"] != "nws"
            || (!id.is_empty() && obs["stationId"].as_str().is_some_and(|v| v != id))
        {
            return None;
        }
        let rain = verified(obs, "precipitationLastHour", "wmoUnit:mm")
            .or_else(|| verified(obs, "precipitationLastHour", "wmoUnit:m").map(|v| v * 1000.))
            .filter(|v| (0.0..=500.).contains(v));
        json!({"source":"nws","temperature":temperature(obs,"temperature")?,"dew":temperature(obs,"dewpoint"),
     "wind":kmh(obs,"windSpeed"),"gust":kmh(obs,"windGust"),
     "direction":verified(obs,"windDirection","wmoUnit:degree_(angle)").filter(|v|allowed("wind_direction_10m",*v)),
     "humidity":verified(obs,"relativeHumidity","wmoUnit:percent").filter(|v|allowed("relative_humidity_2m",*v)),
     "visibility":verified(obs,"visibility","wmoUnit:m").filter(|v|*v>=0.),
     "pressure":verified(obs,"seaLevelPressure","wmoUnit:Pa").map(|v|v/100.).filter(|v|allowed("pressure_msl",*v)),
     "precipitation":rain})
    };
    let raw = if metar {
        &obs["raw"]
    } else {
        &obs["rawMessage"]
    };
    row["code"] = json!(raw.as_str().and_then(|raw| metar_condition(
        raw,
        id,
        r["metarTime"].as_str()?
    )));
    // IEM's feels-like field is derived from that report, not a thermometer.
    row["feels"] = json!(if metar {
        obs["feel"]
            .as_f64()
            .map(celsius)
            .filter(|v| allowed("apparent_temperature", *v))
    } else {
        temperature(obs, "windChill").or_else(|| temperature(obs, "heatIndex"))
    });
    row["id"] = json!(id);
    row["km"] = json!(km);
    row["at"] = json!(at);
    row["name"] = r["name"].clone();
    Some(row.to_string())
}

#[wasm_bindgen]
pub fn local_temperature(id: &str, km: f64, at: f64, now: f64) -> bool {
    id.len() == 4
        && id
            .bytes()
            .all(|v| v.is_ascii_uppercase() || v.is_ascii_digit())
        && (0.0..=15.).contains(&km)
        && (-60_000.0..=2_400_000.).contains(&(now - at))
}

fn metar_body<'a>(
    raw: &'a str,
    id: &str,
    valid: &str,
) -> Option<std::str::SplitAsciiWhitespace<'a>> {
    let mut words = raw.split_ascii_whitespace();
    let mut site = words.next()?;
    if matches!(site, "METAR" | "SPECI") {
        site = words.next()?;
    }
    if site != id || words.next()? != valid || valid.len() != 7 || !valid.ends_with('Z') {
        return None;
    }
    Some(words)
}

// Use a positive, present-weather group from the station, never a remark,
// a vicinity report or absence of a gauge. Automated clear-sky reports
// have a ceiling limit and are not proof that precipitation is absent.
fn metar_condition(raw: &str, id: &str, valid: &str) -> Option<u8> {
    let words = metar_body(raw, id, valid)?;
    let mut sky = None;
    let mut phenomenon = None;
    for w in words.take_while(|w| !matches!(*w, "RMK" | "TEMPO" | "BECMG" | "NOSIG")) {
        let intensity = |light, normal, heavy| {
            if w.starts_with('-') {
                light
            } else if w.starts_with('+') {
                heavy
            } else {
                normal
            }
        };
        let kind = match w.trim_start_matches(['+', '-']) {
            "TS" | "TSRA" | "TSSN" | "TSDZ" => Some(95),
            "TSGR" | "TSRAGR" | "TSGS" | "TSRAGS" => Some(96),
            "FZRA" => Some(intensity(66, 66, 67)),
            "FZDZ" => Some(intensity(56, 56, 57)),
            "DZ" => Some(intensity(51, 53, 55)),
            "RA" => Some(intensity(61, 63, 65)),
            "SHRA" => Some(intensity(80, 81, 82)),
            "SN" => Some(intensity(71, 73, 75)),
            "SHSN" => Some(intensity(85, 85, 86)),
            "FG" => Some(45),
            "FZFG" => Some(48),
            _ => None,
        };
        if let Some(code) = kind {
            // Prefer an explicit storm, then precipitation, then fog.
            if code >= 95 || phenomenon.is_none_or(|prev| prev < 51 && code >= 51) {
                phenomenon = Some(code)
            }
        }
        if w.as_bytes()
            .get(3..6)
            .is_some_and(|s| s.iter().all(u8::is_ascii_digit))
        {
            let code = match w.get(..3) {
                Some("FEW") => 1,
                Some("SCT" | "BKN") => 2,
                Some("OVC") => 3,
                _ => continue,
            };
            sky = Some(code.max(sky.unwrap_or_default()));
        }
    }
    phenomenon.or(sky)
}

// Merge only available, physically plausible fields. Keep the model's valid
// time separate from the observation time, and never write this display
// object into the forecast cache or use it to score that forecast.
#[wasm_bindgen]
pub fn local_current(model: &str, report: &str, now: f64) -> Option<String> {
    let mut c: crate::model::Current = serde_json::from_str(model).ok()?;
    let a: Value = serde_json::from_str(report).ok()?;
    let id = a["id"].as_str()?;
    let at = a["at"].as_i64()?;
    if !matches!(a["source"].as_str(), Some("iem" | "nws"))
        || !local_temperature(id, a["km"].as_f64()?, at as f64, now)
    {
        return None;
    }
    let value = |key: &str, name: &str| a[key].as_f64().filter(|v| allowed(name, *v));
    let mut fields = vec!["temperature"];
    c.temperature_2m = Some(value("temperature", "temperature_2m")?);
    for (key, name, label, out) in [
        (
            "humidity",
            "relative_humidity_2m",
            "humidity",
            &mut c.relative_humidity_2m,
        ),
        ("dew", "dew_point_2m", "dew point", &mut c.dew_point_2m),
        (
            "feels",
            "apparent_temperature",
            "feels like",
            &mut c.apparent_temperature,
        ),
        ("visibility", "visibility", "visibility", &mut c.visibility),
        ("pressure", "pressure_msl", "pressure", &mut c.pressure_msl),
    ] {
        if let Some(n) = value(key, name) {
            *out = Some(n);
            fields.push(label);
        }
    }
    if let Some(speed) = value("wind", "wind_speed_10m") {
        c.wind_speed_10m = Some(speed);
        c.wind_direction_10m = if speed > 0. {
            value("direction", "wind_direction_10m")
        } else {
            None
        };
        // A missing observed gust cannot be filled with a model gust.
        c.wind_gusts_10m = value("gust", "wind_gusts_10m");
        fields.push("wind");
    }
    if let Some(code) = a["code"].as_u64().filter(|n| *n <= 99).map(|n| n as u8)
        && crate::weather::condition(Some(code)) != "Unavailable"
        && (code >= 51 || c.weather_code.is_none_or(|n| n <= 3))
    {
        c.weather_code = Some(code);
        fields.push("sky");
    }
    Some(json!({"current":c,"station":{"id":id,"at":at,"fields":fields}}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn metar_requires_matching_identity_and_time_and_ignores_remarks() {
        let kind = |raw| metar_condition(raw, "KGKT", "290117Z");
        assert_eq!(
            kind("KGKT 290117Z AUTO 05004KT 10SM BKN031 OVC038 05/01 A3009 RMK A01"),
            Some(3)
        );
        assert_eq!(kind("KGKT 290117Z -RA OVC009 RMK TS"), Some(61));
        assert_eq!(kind("KGKT 290117Z +TSRA BR OVC004"), Some(95));
        assert_eq!(kind("KGKT 290117Z VCSH CLR RMK RA"), None);
        assert_eq!(kind("KTYS 290117Z +RA"), None);
        assert_eq!(kind("KGKT 290137Z +RA"), None);
    }

    #[test]
    fn observed_wind_never_acquires_model_gust_or_direction_when_calm() {
        let model=json!({"time":1000,"temperature_2m":10,"weather_code":63,"wind_speed_10m":15,"wind_direction_10m":180,"wind_gusts_10m":25}).to_string();
        let a=json!({"id":"KGKT","source":"iem","km":2.9,"at":1000000,"temperature":9,"code":3,"wind":0,"direction":0,"humidity":101}).to_string();
        let local: Value =
            serde_json::from_str(&local_current(&model, &a, 1100000.).unwrap()).unwrap();
        assert_eq!(local["current"]["temperature_2m"], 9.);
        assert_eq!(local["current"]["weather_code"], 63);
        assert_eq!(local["current"]["wind_speed_10m"], 0.);
        assert!(local["current"]["wind_gusts_10m"].is_null());
        assert!(local["current"]["wind_direction_10m"].is_null());
        assert!(local["current"]["relative_humidity_2m"].is_null());
        assert!(local_current(&model, &a, 3400001.).is_none());
    }

    #[test]
    fn verified_only() {
        let mut row = json!({"id":"KABC","source":"nws","at":10000000,"km":8.5,"report":{
  "temperature":{"value":32,"unitCode":"wmoUnit:degF","qualityControl":"V"},
  "windSpeed":{"value":10,"unitCode":"wmoUnit:m_s-1","qualityControl":"V"},
  "precipitationLastHour":{"value":null,"unitCode":"wmoUnit:mm","qualityControl":"Z"}}});
        let read = |v: &Value| station_report(&v.to_string(), 10_001_000.);
        let actual: Value = serde_json::from_str(&read(&row).unwrap()).unwrap();
        assert_eq!(actual["temperature"], 0.0);
        assert_eq!(actual["wind"], 36.0);
        assert!(actual["precipitation"].is_null());
        row["report"]["temperature"]["qualityControl"] = json!("Z");
        assert!(read(&row).is_none());
        row["report"]["temperature"]["qualityControl"] = json!("V");
        row["at"] = json!(1000);
        assert!(read(&row).is_none());
    }
    #[test]
    fn metar_must_match_airport_and_cannot_prove_zero_rain() {
        let mut row = json!({"id":"KABC","source":"iem","km":2.8,"at":10000000,
     "lat":35.86,"lon":-83.53,"network":"TN_ASOS","metarTime":"100900Z",
     "report":{"station":"ABC","network":"TN_ASOS","raw":"KABC 100900Z AUTO","tmpf":41.0,
     "lat":35.858,"lon":-83.526,"phour":0.0}});
        let read = |v: &Value| station_report(&v.to_string(), 10_001_000.);
        let data: Value = serde_json::from_str(&read(&row).unwrap()).unwrap();
        assert_eq!(data["temperature"], 5.);
        assert!(data["precipitation"].is_null());
        row["report"]["raw"] = json!("KABC 100840Z AUTO");
        assert!(read(&row).is_none());
        row["report"]["raw"] = json!("SPECI KABC 100900Z AUTO");
        assert!(read(&row).is_some());
        row["report"]["station"] = json!("BAD");
        assert!(read(&row).is_none());
        row["report"]["station"] = json!("ABC");
        row["report"]["lon"] = json!(-84.);
        assert!(read(&row).is_none());
        assert!(local_temperature("KABC", 3., 0., 1_200_000.));
        assert!(!local_temperature("KABC", 16., 0., 1_200_000.));
        assert!(!local_temperature("KABC", 3., 0., 2_401_000.));
    }
}
