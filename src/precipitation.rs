//! All accumulated amounts and probabilities in series use the **end** of
//! their interval. NWS supplies explicit bounds. Only match an exact elapsed
//! hour, never join on a local text label (two 1 AMs can occur on one day).
use crate::TrueCast;
use crate::model::{Forecast, Series, model_name};
use crate::weather::pct;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use wasm_bindgen::prelude::*;

const PROB: &str = "precipitation_probability";
/// Threshold for foregrounding an hour in the summary. Values and detailed
/// percentages are always shown as supplied, including lower chances.
pub(crate) const HIGHLIGHT_CHANCE: f64 = 30.;

#[derive(Debug, Default, Deserialize, Serialize)]
pub struct Guidance {
    pub issued: i64,
    pub periods: BTreeMap<i64, Period>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Period {
    pub probability: u8,
    pub kind: String,
}

fn precipitation_type(description: &str) -> &'static str {
    let lower = description.to_lowercase();
    let rain = lower.contains("rain") || lower.contains("drizzle");
    let snow = lower.contains("snow") || lower.contains("flurries");
    if lower.contains("thunder") {
        "Thunderstorms"
    } else if lower.contains("freezing rain") || lower.contains("freezing drizzle") {
        "Freezing rain"
    } else if (rain && snow) || lower.contains("sleet") || lower.contains("wintry") {
        "Wintry mix"
    } else if snow {
        "Snow"
    } else if rain {
        "Rain"
    } else {
        "Precipitation"
    }
}

fn kind_by_code(code: Option<f64>) -> &'static str {
    match code.map(|c| c as u8) {
        Some(95 | 96 | 99) => "Thunderstorms",
        Some(56 | 57 | 66 | 67) => "Freezing rain",
        Some(71..=77 | 85 | 86) => "Snow",
        Some(51..=55 | 61..=65 | 80..=82) => "Rain",
        _ => "Precipitation",
    }
}

// The JS boundary parses ISO 8601 offsets into Unix seconds using Date.parse.
#[wasm_bindgen]
pub fn normalize_nws(input: &str, now: f64) -> Result<String, String> {
    let raw: Value = serde_json::from_str(input).map_err(|_| "Invalid NWS response")?;
    let issued = raw["issued"]
        .as_i64()
        .filter(|t| ((now as i64 - 86400)..=(now as i64 + 300)).contains(t))
        .ok_or("NWS guidance expired")?;
    let mut periods = BTreeMap::new();
    for row in raw["periods"]
        .as_array()
        .ok_or("Missing NWS hours")?
        .iter()
        .take(200)
    {
        let (Some(start), Some(end), Some(p)) = (
            row["start"].as_i64(),
            row["end"].as_i64(),
            row["probability"].as_f64(),
        ) else {
            continue;
        };
        if end.checked_sub(start) != Some(3600)
            || end <= now as i64
            || end > now as i64 + 8 * 86400
            || !(0.0..=100.).contains(&p)
            || row["unit"] != "wmoUnit:percent"
        {
            continue;
        }
        let kind = precipitation_type(row["description"].as_str().unwrap_or("")).to_owned();
        if periods
            .insert(
                end,
                Period {
                    probability: p.round() as u8,
                    kind,
                },
            )
            .is_some()
        {
            return Err("Duplicate NWS hour".into());
        }
    }
    if periods.is_empty() {
        return Err("No upcoming NWS probabilities".into());
    }
    serde_json::to_string(&Guidance { issued, periods }).map_err(|_| "Invalid guidance".into())
}

fn calendar_day(t: i64, zone: &str) -> String {
    #[cfg(target_arch = "wasm32")]
    {
        crate::stamp(t as f64, zone, "key")
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let _ = zone;
        t.div_euclid(86400).to_string()
    }
}

fn overlay(data: &mut Forecast, guidance: Guidance, now: i64) {
    let h = &mut data.hourly;
    let Some(values) = h.values.get_mut(PROB) else {
        return;
    };
    let mut dates: BTreeMap<String, Option<u8>> = BTreeMap::new();
    let mut finished = BTreeSet::new();
    for (i, &end) in h.time.iter().enumerate() {
        if end <= now {
            continue;
        }
        let day = calendar_day(end - 3600, &data.timezone);
        let peak = dates.entry(day.clone()).or_insert(Some(0));
        if let Some(period) = guidance.periods.get(&end) {
            values[i] = Some(f64::from(period.probability));
            *peak = peak.map(|p| p.max(period.probability));
        } else {
            // An incomplete NWS day keeps its explicitly identified model peak.
            *peak = None;
        }
        if day != calendar_day(end, &data.timezone) {
            finished.insert(day);
        }
    }
    let daily = &mut data.daily;
    data.nws_days = vec![false; daily.time.len()];
    if let Some(peaks) = daily.values.get_mut("precipitation_probability_max") {
        for (i, &t) in daily.time.iter().enumerate() {
            let day = calendar_day(t + 43200, &data.timezone);
            if let Some(Some(peak)) = dates.get(&day)
                && finished.contains(&day)
            {
                peaks[i] = Some(f64::from(*peak));
                data.nws_days[i] = true;
            }
        }
    }
    data.national = guidance;
}

#[wasm_bindgen]
pub fn with_nws(forecast: &str, input: &str, now: f64) -> Result<String, String> {
    let mut f: Forecast = serde_json::from_str(forecast).map_err(|_| "Invalid forecast")?;
    let guidance: Guidance = serde_json::from_str(input).map_err(|_| "Invalid NWS guidance")?;
    if guidance.issued >= now as i64 - 86400 && guidance.issued <= now as i64 + 300 {
        overlay(&mut f, guidance, now as i64);
    }
    serde_json::to_string(&f).map_err(|_| "Invalid combined forecast".into())
}

#[wasm_bindgen]
pub fn normalize_rrfs(raw: &str, now: f64) -> Result<String, String> {
    let mut r: Value = serde_json::from_str(raw).map_err(|_| "Invalid short-range data")?;
    if r["minutely_15_units"]["precipitation"] != "mm"
        || r["minutely_15_units"]["time"] != "unixtime"
    {
        return Err("Unknown short-range units".into());
    }
    let series: Series =
        serde_json::from_value(r["minutely_15"].take()).map_err(|_| "Missing short-range data")?;
    if series.time.len() > 96
        || series
            .time
            .windows(2)
            .any(|t| t[1].checked_sub(t[0]) != Some(900))
        || series.values.get("precipitation").map(Vec::len) != Some(series.time.len())
    {
        return Err("Irregular 15-minute forecast".into());
    }
    let first = series.time.partition_point(|t| *t <= now as i64);
    if series
        .time
        .get(first)
        .is_none_or(|end| *end > now as i64 + 900)
        || !(first..first + 8).any(|i| {
            series
                .at("precipitation", i)
                .is_some_and(|p| (0.0..=250.).contains(&p))
        })
    {
        return Err("No short-range coverage".into());
    }
    let rows: Vec<_> = series
        .time
        .iter()
        .enumerate()
        .skip(first)
        .take(24)
        .map(|(i, t)| {
            let amount = series
                .at("precipitation", i)
                .filter(|p| (0.0..=250.).contains(p));
            json!({"end":t,"mm":amount,"snow":series.at("snowfall",i).is_some_and(|v|v>0.)})
        })
        .collect();
    Ok(json!({"rows":rows}).to_string())
}

impl TrueCast {
    pub(crate) fn precipitation_kind(&self, i: usize) -> &str {
        let h = &self.data.hourly;
        self.data
            .national
            .periods
            .get(&h.time[i])
            .map(|p| p.kind.as_str())
            .unwrap_or_else(|| kind_by_code(h.at("weather_code", i)))
    }
    pub(crate) fn chance_source(&self, i: usize) -> String {
        let h = &self.data.hourly;
        if h.time
            .get(i)
            .is_some_and(|t| self.data.national.periods.contains_key(t))
        {
            return "NWS".into();
        }
        self.data
            .hourly_models
            .get(i)
            .map(|s| model_name(s))
            .unwrap_or_default()
    }
    pub(crate) fn interval(&self, start: i64, end: i64) -> String {
        let a = self.label(start, "short");
        let b = self.label(end, "short");
        if a == b {
            return format!(
                "{}–{}",
                self.label(start, "zoned"),
                self.label(end, "zoned")
            );
        }
        let left = if a.ends_with(" AM") && b.ends_with(" AM")
            || a.ends_with(" PM") && b.ends_with(" PM")
        {
            &a[..a.len() - 3]
        } else {
            &a
        };
        format!("{left}–{b}")
    }
}

#[wasm_bindgen]
impl TrueCast {
    pub fn rain_outlook(&self) -> String {
        let h = &self.data.hourly;
        let mut hours = vec![];
        let mut first = None;
        let mut peak = None;
        let mut complete = true;
        let start = self.begin + 1;
        for i in start..(start + 24).min(h.time.len()) {
            let end = h.time[i];
            let amount = h.at("precipitation", i);
            let chance = h.at(PROB, i);
            let kind = self.precipitation_kind(i);
            let label = self.interval(end - 3600, end);
            let source = self.chance_source(i);
            hours.push(json!({"start":end-3600,"end":end,"time":label,"chance":chance,"amount":self.units.rain(amount),
     "source":source,"model":model_name(&self.data.hourly_models[i]),"kind":kind}));
            if i >= start + 12 {
                continue;
            }
            if let Some(p) = chance {
                if p >= HIGHLIGHT_CHANCE && first.is_none() {
                    first = Some(format!("{kind} possible {label} · {}", pct(chance)));
                }
                if peak.is_none_or(|old| p > old) {
                    peak = Some(p)
                }
            } else {
                complete = false
            }
        }
        let summary = first
            .or_else(|| {
                if !complete || hours.len() < 12 {
                    return None;
                }
                let until = self.label(h.time[start + 11], "short");
                Some(format!(
                    "{} peak precipitation chance through {until}",
                    pct(peak)
                ))
            })
            .unwrap_or_else(|| "See precipitation timing".to_owned());
        json!({"hours":hours,"summary":summary}).to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uses_exact_windows_and_preserves_zero() {
        let input = json!({"issued":600,"periods":[
    {"start":0,"end":3600,"probability":0,"unit":"wmoUnit:percent"},
    {"start":3600,"end":7200,"probability":null,"unit":"wmoUnit:percent"},
    {"start":7200,"end":10800,"probability":50,"unit":"wmoUnit:percent","description":"Rain And Snow Showers"},
    {"start":10800,"end":18000,"probability":75,"unit":"wmoUnit:percent"}]});
        let data: Guidance =
            serde_json::from_str(&normalize_nws(&input.to_string(), 1800.).unwrap()).unwrap();
        assert_eq!(data.periods.len(), 2);
        assert_eq!(data.periods[&3600].probability, 0);
        assert_eq!(data.periods[&10800].kind, "Wintry mix");
        assert!(normalize_nws(&input.to_string(), 100000.).is_err());
    }
    #[test]
    fn quarter_hours_are_not_interpolated() {
        let mut input = json!({"minutely_15_units":{"precipitation":"mm","time":"unixtime"},"minutely_15":{"time":[900,1800,2700,3600],"precipitation":[1,0,null,0.2]}});
        let out: Value =
            serde_json::from_str(&normalize_rrfs(&input.to_string(), 901.).unwrap()).unwrap();
        assert_eq!(out["rows"][0]["end"], 1800);
        assert_eq!(out["rows"][0]["mm"], 0.);
        assert!(out["rows"][1]["mm"].is_null());
        input["minutely_15"]["time"][1] = json!(1799);
        assert!(normalize_rrfs(&input.to_string(), 901.).is_err());
    }
}
