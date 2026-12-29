//! On-device forecast history. A comparison is keyed to the same valid
//! hour, place, lead and source. We never score a new analysis against itself.
use crate::TrueCast;
use crate::model::allowed;
use crate::station::local_temperature;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;

const HOUR: i64 = 3600;
#[derive(Default, Serialize, Deserialize)]
struct Book {
    editions: Vec<Edition>,
    recent: Vec<Check>,
}
#[derive(Serialize, Deserialize)]
struct Edition {
    at: i64,
    first: i64,
    // Compact storage: temperature in Celsius, probability, true for NWS.
    samples: Vec<(Option<f64>, Option<f64>, bool)>,
}
#[derive(Serialize, Deserialize)]
struct Check {
    time: i64,
    saved: i64,
    value: f64,
    result: f64,
    observed: i64,
    source: String,
    kind: String,
    nws: bool,
}
impl Edition {
    fn sample(&self, t: i64) -> Option<(Option<f64>, Option<f64>, bool)> {
        let delta = t.checked_sub(self.first)?;
        if delta < 0 || delta % HOUR != 0 {
            return None;
        }
        self.samples.get((delta / HOUR) as usize).copied()
    }
}

impl Book {
    fn store(&mut self, now: i64, edition: Edition) {
        self.editions
            .retain(|v| (now - 48 * HOUR..=now + 60).contains(&v.at) && v.samples.len() <= 73);
        self.recent
            .retain(|v| (now - 7 * 24 * HOUR..=now + 900).contains(&v.time));
        if edition.at > now + 60 || edition.at < now - 1800 || edition.samples.is_empty() {
            return;
        }
        if let Some(last) = self.editions.last_mut() {
            // One slot per three hours bounds storage. A just-arrived NWS forecast
            // can replace the fallback recorded when opening the app.
            if last.at.abs_diff(edition.at) < 90 {
                *last = edition;
                return;
            }
            if edition.at - last.at < 3 * HOUR {
                return;
            }
        }
        self.editions.push(edition);
    }
    fn changes(&self, at: i64, current: &Edition) -> Value {
        let earlier = self
            .editions
            .iter()
            .filter(|v| (1800..=86400).contains(&at.saturating_sub(v.at)))
            .min_by_key(|v| v.at.abs_diff(at.saturating_sub(6 * HOUR)));
        let Some(previous) = earlier else {
            return Value::Null;
        };
        let mut changes = vec![];
        let mut largest: Option<f64> = None;
        let mut compared = 0;
        for (i, &(temp, p, nws)) in current.samples.iter().enumerate().take(24) {
            let t = current.first + i as i64 * HOUR;
            let Some((old_temp, old_p, old_nws)) = previous.sample(t) else {
                continue;
            };
            let diff = if nws == old_nws {
                p.zip(old_p).map(|(a, b)| (a - b).abs())
            } else {
                None
            };
            let warmth = temp.zip(old_temp).map(|(a, b)| (a - b).abs());
            if let Some(change) = diff {
                largest = Some(change.max(largest.unwrap_or_default()))
            }
            if diff.is_some() || warmth.is_some() {
                compared += 1
            }
            if diff.is_some_and(|n| n >= 10.) || warmth.is_some_and(|n| n >= 2.) {
                changes.push(json!({"time":t,"before":old_temp,"after":temp,"nws":nws,
         "oldChance":diff.and(old_p),"newChance":diff.and(p)}));
            }
        }
        json!({"since":previous.at,"rows":changes,"compared":compared,"largest":largest})
    }
    fn match_report(&mut self, now: i64, input: &Value, kind: &str) {
        let Some(ms) = input["at"].as_i64() else {
            return;
        };
        let at = ms / 1000;
        if !(now - 2 * HOUR..=now + 60).contains(&at) {
            return;
        }
        let (time, result, source) = if kind == "rain" {
            // MRMS returns a rolling set of windows. Only the one-hour product
            // ending on an exact valid hour is compared to that interval's chance.
            let Some(wet) = input["detected"].as_bool() else {
                return;
            };
            if ms % 3_600_000 != 0 || at > now {
                return;
            }
            (at - HOUR, if wet { 1. } else { 0. }, "NOAA MRMS")
        } else {
            let (Some(id), Some(km), Some(temp)) = (
                input["id"].as_str(),
                input["km"].as_f64(),
                input["temperature"].as_f64(),
            ) else {
                return;
            };
            if !local_temperature(id, km, ms as f64, (now * 1000) as f64)
                || !allowed("temperature_2m", temp)
            {
                return;
            }
            let nearest = (at + 1800) / HOUR * HOUR;
            if nearest.abs_diff(at) > 900 || nearest > now {
                return;
            }
            (nearest, temp, id)
        };
        // Use the earliest saved prediction within 24 h, at least one hour
        // before the interval begins. The comparison always shows its timestamp.
        let Some((saved, value, nws)) = self.editions.iter().find_map(|edition| {
            if !(HOUR..=24 * HOUR).contains(&(time - edition.at)) {
                return None;
            }
            let (temp, chance, nws) = edition.sample(time)?;
            Some((
                edition.at,
                if kind == "rain" { chance? } else { temp? },
                nws,
            ))
        }) else {
            return;
        };
        if self.recent.iter().any(|r| {
            r.time == time && r.kind == kind && r.observed.abs_diff(time) <= at.abs_diff(time)
        }) {
            return;
        }
        self.recent.retain(|r| r.time != time || r.kind != kind);
        self.recent.push(Check {
            time,
            saved,
            value,
            result,
            observed: at,
            source: source.to_owned(),
            kind: kind.to_owned(),
            nws,
        });
        self.recent.sort_by_key(|v| std::cmp::Reverse(v.time));
        self.recent.truncate(48);
    }
}

#[wasm_bindgen]
impl TrueCast {
    pub fn history(&self, saved: &str, checked: f64, station: &str, radar: &str) -> String {
        let mut book: Book = serde_json::from_str(saved).unwrap_or_default();
        let h = &self.data.hourly;
        let Some(&first) = h.time.get(self.begin) else {
            return "null".into();
        };
        let at = checked as i64;
        let samples = (self.begin..(self.begin + 72).min(h.time.len()))
            .map(|i| {
                (
                    h.at("temperature_2m", i),
                    h.at("precipitation_probability", i + 1),
                    self.data.national.periods.contains_key(&(h.time[i] + HOUR)),
                )
            })
            .collect();
        let edition = Edition { first, at, samples };
        let changes = book.changes(at, &edition);
        book.store(self.now, edition);
        for (raw, kind) in [(station, "temperature"), (radar, "rain")] {
            if let Ok(input) = serde_json::from_str(raw) {
                book.match_report(self.now, &input, kind)
            }
        }
        json!({"book":book,"changes":changes}).to_string()
    }
}

// Optional independent check. The previous-runs API supplies forecasts made
// at least one day earlier. Only pair verified observations from a single
// station with the nearest top-of-hour forecast, at most 15 minutes apart.
#[wasm_bindgen]
pub fn archive_check(hourly: &str, reports: &str, now: f64) -> Result<String, String> {
    let data: Value = serde_json::from_str(hourly).map_err(|_| "Missing earlier model runs")?;
    let raw: Vec<Value> = serde_json::from_str(reports).map_err(|_| "Missing observations")?;
    let mut seen = BTreeMap::new();
    for r in raw {
        let (Some(at), Some(c)) = (r["at"].as_i64(), r["temp"].as_f64()) else {
            continue;
        };
        if !allowed("temperature_2m", c)
            || r["verified"] != true
            || !(now as i64 - 7 * 86400..=now as i64).contains(&at)
        {
            continue;
        }
        let hour = (at + 1800) / HOUR * HOUR;
        if at.abs_diff(hour) > 900 || hour > now as i64 {
            continue;
        }
        let previous = seen.entry(hour).or_insert((at, c));
        if previous.0.abs_diff(hour) > at.abs_diff(hour) {
            *previous = (at, c)
        }
    }
    let mut error = 0.0;
    let mut count = 0;
    let mut from = 0;
    let mut through = 0;
    let mut last = Value::Null;
    let Some(times) = data["time"].as_array() else {
        return Err("Missing times".into());
    };
    for (i, t) in times.iter().enumerate() {
        let Some(t) = t.as_i64() else { continue };
        let Some(prediction) = data["temperature_2m_previous_day1"][i]
            .as_f64()
            .filter(|v| allowed("temperature_2m", *v))
        else {
            continue;
        };
        if let Some((at, observed)) = seen.remove(&t) {
            if count == 0 {
                from = t
            }
            through = t;
            count += 1;
            error += (observed - prediction).abs();
            last = json!({"time":t,"at":at,"forecast":prediction,"actual":observed});
        }
    }
    if count == 0 {
        return Err("No comparable hours".into());
    }
    Ok(
        json!({"count":count,"from":from,"to":through,"last":last,"mae":error/f64::from(count)})
            .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn edition(at: i64, p: f64) -> Edition {
        Edition {
            at,
            first: 7200,
            samples: vec![(Some(12.), Some(p), true), (Some(17.), Some(0.), false)],
        }
    }
    #[test]
    fn reports_compare_only_with_earlier_predictions_for_that_interval() {
        let mut history = Book::default();
        history.store(0, edition(0, 70.));
        history.match_report(10800, &json!({"at":10800000,"detected":false}), "rain");
        assert_eq!(history.recent.len(), 1);
        assert_eq!(history.recent[0].value, 70.);
        assert_eq!(history.recent[0].result, 0.);
        history.match_report(10800, &json!({"at":10800000,"detected":null}), "rain");
        history.match_report(10800, &json!({"at":10800001,"detected":true}), "rain");
        assert_eq!(history.recent.len(), 1);
        history.match_report(
            10800,
            &json!({"at":10620000,"temperature":14,"km":5,"id":"KABC"}),
            "temperature",
        );
        assert_eq!(history.recent[0].value, 17.);
        let mut too_late = Book::default();
        too_late.store(7200, edition(7200, 70.));
        too_late.match_report(10800, &json!({"at":10800000,"detected":true}), "rain");
        assert!(too_late.recent.is_empty());
    }
    #[test]
    fn changes_exclude_source_swaps_and_do_not_mix_hours() {
        let mut history = Book::default();
        history.store(0, edition(0, 15.));
        let mut next = edition(3600, 55.);
        assert_eq!(history.changes(next.at, &next)["largest"], 40.);
        next.samples[0].2 = false;
        assert_eq!(history.changes(next.at, &next)["largest"], 0.);
        next.first = 21600;
        assert_eq!(history.changes(next.at, &next)["compared"], 0);
    }
    #[test]
    fn archive_pairs_nearest_verified_temperature_and_skips_gaps() {
        let h = json!({"time":[0,3600,7200],"temperature_2m_previous_day1":[10,15,null]});
        let r = json!([{"at":0,"temp":4,"verified":false},{"at":3000,"temp":8,"verified":true},
   {"at":3540,"temp":14,"verified":true},{"at":7200,"temp":5,"verified":true}]);
        let result: Value =
            serde_json::from_str(&archive_check(&h.to_string(), &r.to_string(), 9000.).unwrap())
                .unwrap();
        assert_eq!(result["count"], 1);
        assert_eq!(result["mae"], 1.);
    }
}
