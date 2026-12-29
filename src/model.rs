//! Open-Meteo's multi-model format has one shared time axis, suffixed arrays,
//! and an unsuffixed 'current' object from the first requested model.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;

pub const GFS: &str = "gfs_seamless";
pub const IFS: &str = "ecmwf_ifs";
pub const REGIONAL: &str = "best_match";
const CURRENT: &str = "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,wind_direction_10m,dew_point_2m,pressure_msl,wind_gusts_10m,precipitation,visibility,cloud_cover,uv_index";
const HOURLY: &str = "temperature_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m,is_day,visibility,relative_humidity_2m,apparent_temperature,wind_gusts_10m,uv_index";
const DAILY: &str = "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,snowfall_sum";

#[wasm_bindgen]
pub fn choose_model(preference: &str, country: &str, latitude: f64, longitude: f64) -> String {
    let conus = (24.0..=50.0).contains(&latitude) && (-125.0..=-66.0).contains(&longitude);
    match preference {
        REGIONAL | GFS | IFS => preference,
        _ if country == "US" || (country.is_empty() && conus) => GFS,
        _ => IFS,
    }
    .to_owned()
}

#[wasm_bindgen]
pub fn model_name(model: &str) -> String {
    match model {
        GFS => "NOAA GFS",
        IFS => "ECMWF IFS",
        _ => "Best Match",
    }
    .to_owned()
}

#[wasm_bindgen]
pub fn forecast_url(latitude: f64, longitude: f64, model: &str) -> String {
    let mut url = format!(
        "https://api.open-meteo.com/v1/forecast?latitude={latitude}&longitude={longitude}&current={CURRENT}&hourly={HOURLY}&daily={DAILY}&timezone=auto&timeformat=unixtime&forecast_days=16"
    );
    match model {
        IFS => url.push_str("&models=ecmwf_ifs,gfs_seamless"),
        GFS => url.push_str("&models=gfs_seamless"),
        _ => {}
    }
    url
}

#[derive(Deserialize, Serialize, Debug)]
pub struct Series {
    pub time: Vec<i64>,
    #[serde(flatten)]
    pub values: BTreeMap<String, Vec<Option<f64>>>,
}
impl Series {
    pub fn at(&self, name: &str, i: usize) -> Option<f64> {
        self.values.get(name)?.get(i).copied().flatten()
    }
    pub fn active(&self, now: i64) -> usize {
        if self
            .time
            .last()
            .is_none_or(|end| now >= end.saturating_add(3600))
        {
            return self.time.len();
        }
        self.time.partition_point(|v| *v <= now).saturating_sub(1)
    }
}

#[derive(Deserialize, Serialize, Debug)]
pub struct Current {
    pub time: i64,
    pub interval: Option<u32>,
    pub temperature_2m: Option<f64>,
    pub apparent_temperature: Option<f64>,
    pub relative_humidity_2m: Option<f64>,
    pub weather_code: Option<u8>,
    pub is_day: Option<u8>,
    pub dew_point_2m: Option<f64>,
    pub pressure_msl: Option<f64>,
    pub wind_speed_10m: Option<f64>,
    pub wind_direction_10m: Option<f64>,
    pub wind_gusts_10m: Option<f64>,
    pub precipitation: Option<f64>,
    pub visibility: Option<f64>,
    pub cloud_cover: Option<f64>,
    pub uv_index: Option<f64>,
}

#[derive(Deserialize, Serialize, Debug)]
pub struct Forecast {
    pub timezone: String,
    pub current: Current,
    pub hourly: Series,
    pub daily: Series,
    pub model: String,
    pub hourly_models: Vec<String>,
    pub daily_models: Vec<String>,
    pub uv_model: String,
    #[serde(default)]
    pub national: crate::precipitation::Guidance,
    #[serde(default)]
    pub nws_days: Vec<bool>,
}

pub(crate) fn allowed(key: &str, value: f64) -> bool {
    match key {
        "temperature_2m" | "temperature_2m_max" | "temperature_2m_min" => {
            (-100.0..=65.0).contains(&value)
        }
        "relative_humidity_2m"
        | "cloud_cover"
        | "precipitation_probability"
        | "precipitation_probability_max" => (0.0..=100.0).contains(&value),
        "wind_direction_10m" => (0.0..=360.0).contains(&value),
        "is_day" => value == 0.0 || value == 1.0,
        "weather_code" => value.fract() == 0.0 && (0.0..=99.0).contains(&value),
        "sunrise" | "sunset" => value.fract() == 0.0 && (1.0..=253_402_300_799.0).contains(&value),
        "dew_point_2m" | "apparent_temperature" => (-150.0..=120.0).contains(&value),
        "pressure_msl" => (800.0..=1100.0).contains(&value),
        "wind_speed_10m" | "wind_gusts_10m" | "wind_speed_10m_max" => {
            (0.0..=550.0).contains(&value)
        }
        "precipitation" => (0.0..=600.0).contains(&value),
        "precipitation_sum" | "snowfall_sum" => (0.0..=3000.0).contains(&value),
        "visibility" => (0.0..=1_000_000.0).contains(&value),
        "uv_index" | "uv_index_max" => (0.0..=50.0).contains(&value),
        _ => true,
    }
}

fn sample(key: &str, val: &Value) -> Option<f64> {
    val.as_f64().filter(|v| allowed(key, *v))
}

fn valid_axis(times: &[i64], daily: bool) -> bool {
    !(times.is_empty()
        || times.len() > (if daily { 18 } else { 432 })
        || times.iter().any(|t| !(1..=253_402_300_799).contains(t))
        || times.windows(2).any(|pair| {
            let Some(step) = pair[1].checked_sub(pair[0]) else {
                return true;
            };
            if daily {
                !(82_800..=90_000).contains(&step)
            } else {
                step != 3600
            }
        }))
}

// Verify the unit metadata on each requested model before converting the
// numbers. Both single-model and suffixed multi-model responses occur.
fn check_units(units: &Value) -> Result<(), String> {
    let Some(fields) = units.as_object() else {
        return Ok(());
    };
    for (id, unit) in fields {
        let key = id
            .strip_suffix("_ecmwf_ifs")
            .or_else(|| id.strip_suffix("_gfs_seamless"))
            .or_else(|| id.strip_suffix("_icon_seamless"))
            .unwrap_or(id);
        let expected = match key {
            "time" | "sunrise" | "sunset" => "unixtime",
            "temperature_2m"
            | "temperature_2m_min"
            | "temperature_2m_max"
            | "apparent_temperature"
            | "dew_point_2m" => "°C",
            "relative_humidity_2m"
            | "precipitation_probability"
            | "precipitation_probability_max"
            | "cloud_cover" => "%",
            "wind_speed_10m" | "wind_gusts_10m" | "wind_speed_10m_max" => "km/h",
            "wind_direction_10m" => "°",
            "precipitation" | "precipitation_sum" => "mm",
            "snowfall_sum" => "cm",
            "pressure_msl" => "hPa",
            "visibility" => "m",
            _ => continue,
        };
        if unit.as_str() != Some(expected) {
            return Err(format!("Unexpected units for {key}"));
        }
    }
    Ok(())
}

fn series_complete(series: &Series, models: &[String], daily: bool) -> bool {
    let length = series.time.len();
    valid_axis(&series.time, daily)
        && models.len() == length
        && models
            .iter()
            .all(|name| matches!(name.as_str(), GFS | IFS | REGIONAL))
        && (if daily { DAILY } else { HOURLY }).split(',').all(|name| {
            series.values.get(name).is_some_and(|row| {
                row.len() == length && row.iter().flatten().all(|v| allowed(name, *v))
            })
        })
}

// Local storage is not a trusted representation of a Rust structure. A
// partial write, an old schema or a corrupted value must trigger a refetch.
#[wasm_bindgen]
pub fn valid_saved_forecast(raw: &str) -> bool {
    let Ok(f) = serde_json::from_str::<Forecast>(raw) else {
        return false;
    };
    f.national.periods.is_empty()
        && f.nws_days.is_empty()
        && series_complete(&f.hourly, &f.hourly_models, false)
        && series_complete(&f.daily, &f.daily_models, true)
        && matches!(f.uv_model.as_str(), GFS | IFS | REGIONAL)
        && valid_current(&f.current)
}

fn valid_current(current: &Current) -> bool {
    current.temperature_2m.is_some()
        && serde_json::to_value(current).ok().is_some_and(|v| {
            v.as_object().is_some_and(|fields| {
                fields
                    .iter()
                    .all(|(k, value)| value.as_f64().is_none_or(|n| allowed(k, n)))
            })
        })
}

#[wasm_bindgen]
pub fn valid_saved_current(raw: &str) -> bool {
    serde_json::from_str::<Current>(raw)
        .ok()
        .is_some_and(|c| valid_current(&c))
}

fn series(raw: &Value, model: &str, daily: bool) -> Result<(Series, Vec<String>), String> {
    let keys = if daily { DAILY } else { HOURLY };
    let temp = if daily {
        "temperature_2m_max"
    } else {
        "temperature_2m"
    };
    let times: Vec<i64> =
        serde_json::from_value(raw["time"].clone()).map_err(|_| "Invalid time axis")?;
    if !valid_axis(&times, daily) {
        return Err("Forecast has missing or duplicate times".into());
    }
    let multi = model == IFS && raw.get(format!("{temp}_{IFS}")).is_some();

    let variable = |key: &str, id: &str| -> &Value {
        if multi {
            &raw[format!("{key}_{id}")]
        } else {
            &raw[key]
        }
    };
    let mut origins = vec![model.to_owned(); times.len()];
    if multi {
        // Switch a whole hour or day at the end of IFS coverage. Never fill in
        // an isolated unknown chance of precipitation with a different model.
        for (i, origin) in origins.iter_mut().enumerate() {
            if sample(temp, &variable(temp, IFS)[i]).is_none()
                && sample(temp, &variable(temp, GFS)[i]).is_some()
            {
                *origin = GFS.to_owned()
            }
        }
    }
    let mut values = BTreeMap::new();
    for key in keys.split(',') {
        let uv = key.starts_with("uv_index");
        if !matches!(key, "uv_index" | "snowfall_sum")
            && variable(key, model).as_array().map(Vec::len) != Some(times.len())
        {
            return Err(format!("Missing or misaligned {key}"));
        }
        let row = origins
            .iter()
            .enumerate()
            .map(|(i, origin)| {
                let id = if multi && uv { GFS } else { origin.as_str() };
                sample(key, &variable(key, id)[i])
            })
            .collect();
        values.insert(key.to_owned(), row);
    }
    Ok((
        Series {
            time: times,
            values,
        },
        origins,
    ))
}

// Fast observation cycles should not download or replace the two-week series.
#[wasm_bindgen]
pub fn current_url(latitude: f64, longitude: f64, model: &str) -> String {
    let suffix = match model {
        GFS => "&models=gfs_seamless",
        IFS => "&models=ecmwf_ifs",
        _ => "",
    };
    format!(
        "https://api.open-meteo.com/v1/forecast?latitude={latitude}&longitude={longitude}&current={CURRENT}&timeformat=unixtime{suffix}"
    )
}

#[wasm_bindgen]
pub fn normalize_current(raw: &str, now: f64) -> Result<String, String> {
    let mut source: Value = serde_json::from_str(raw).map_err(|_| "Unreadable conditions")?;
    let current = read_current(&mut source, now as i64, 2700)?;
    serde_json::to_string(&current).map_err(|_| "Invalid conditions".into())
}

fn read_current(source: &mut Value, now: i64, limit: i64) -> Result<Current, String> {
    check_units(&source["current_units"])?;
    if let Some(current) = source["current"].as_object_mut() {
        for (key, v) in current {
            if v.as_f64().is_some_and(|x| !allowed(key, x)) {
                *v = Value::Null;
            }
        }
    }
    let current: Current =
        serde_json::from_value(source["current"].take()).map_err(|_| "Incomplete conditions")?;
    if current.temperature_2m.is_none() || current.time > now + 300 || current.time < now - limit {
        return Err("Missing or out-of-date current temperature".into());
    }
    Ok(current)
}

pub fn decode(raw: &str, model: &str, now: i64) -> Result<Forecast, String> {
    let mut source: Value = serde_json::from_str(raw).map_err(|_| "Unreadable forecast")?;
    let timezone = source["timezone"]
        .as_str()
        .filter(|x| !x.is_empty())
        .ok_or("Missing time zone")?
        .to_owned();
    if !matches!(model, GFS | IFS | REGIONAL) {
        return Err("Unknown model".into());
    }
    check_units(&source["daily_units"])?;
    check_units(&source["hourly_units"])?;
    // An old local snapshot is explicitly labeled. A fresh network response
    // must carry a recent sample for the currently active hour.
    let current = read_current(&mut source, now, 2700)?;
    let (hourly, hourly_models) = series(&source["hourly"], model, false)?;
    let (daily, daily_models) = series(&source["daily"], model, true)?;
    let active = hourly.active(now);
    if hourly.time[0] > now + 3600
        || daily.time[0] > now + 43_200
        || daily.time.last().unwrap() < &(now - 90_000)
        || hourly.time.len().saturating_sub(active) < 2
        || hourly.at("temperature_2m", active).is_none()
        || daily.at("temperature_2m_max", 0).is_none()
    {
        return Err("Missing forecast coverage for this time".into());
    }
    let uv_model = if model == IFS && source["hourly"].get("uv_index_gfs_seamless").is_some() {
        GFS
    } else {
        model
    };
    Ok(Forecast {
        timezone,
        current,
        hourly,
        daily,
        model: model.into(),
        hourly_models,
        daily_models,
        uv_model: uv_model.into(),
        national: Default::default(),
        nws_days: vec![],
    })
}

#[wasm_bindgen]
pub fn normalize_forecast(raw: &str, model: &str, now: f64) -> Result<String, String> {
    let data = decode(raw, model, now as i64)?;
    serde_json::to_string(&data).map_err(|_| "Invalid forecast".to_string())
}

/// Temperatures and wind are valid at the selected instant. The accumulated
/// precipitation for that same hour is stamped at the *end* of the interval.
#[wasm_bindgen]
pub fn compare_hour(input: &str, valid_at: f64) -> Option<String> {
    #[derive(Deserialize)]
    struct Response {
        #[serde(default)]
        hourly_units: Value,
        hourly: Series,
    }
    let result: Response = serde_json::from_str(input).ok()?;
    check_units(&result.hourly_units).ok()?;
    let h = result.hourly;
    if !valid_axis(&h.time, false) || valid_at.fract() != 0.0 {
        return None;
    }
    let index = h.time.binary_search(&(valid_at as i64)).ok()?;
    let mut temps = Vec::new();
    let mut rows = Vec::new();
    for (label, id) in [("ECMWF IFS", IFS), ("GFS", GFS), ("ICON", "icon_seamless")] {
        let read = |quantity: &str, at: usize| {
            let column = h.values.get(&format!("{quantity}_{id}"))?;
            if column.len() != h.time.len() {
                return None;
            }
            column
                .get(at)
                .copied()
                .flatten()
                .filter(|&v| allowed(quantity, v))
        };
        let temp = read("temperature_2m", index);
        if let Some(v) = temp {
            temps.push(v);
        }
        rows.push(json!({
            "name":label, "temperature":temp,
            "wind":read("wind_speed_10m", index),
            "precipitation":read("precipitation", index + 1)
        }));
    }
    let spread = (temps.len() >= 2).then(|| {
        json!({
            "min":temps.iter().copied().fold(f64::INFINITY, f64::min),
            "max":temps.iter().copied().fold(f64::NEG_INFINITY, f64::max),
            "count":temps.len()
        })
    });
    Some(json!({"spread":spread,"rows":rows}).to_string())
}
