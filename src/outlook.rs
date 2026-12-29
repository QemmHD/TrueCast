use crate::TrueCast;
use crate::model::model_name;
use crate::precipitation::HIGHLIGHT_CHANCE;
use crate::weather::{compass, condition, icon, pct, uv_label};
use serde_json::json;
use wasm_bindgen::prelude::*;

impl TrueCast {
    fn next_change(&self) -> String {
        let h = &self.data.hourly;
        if self.begin >= h.time.len() {
            return "No remaining hours in this forecast.".into();
        }
        let begin = self.begin + 1;
        let end = (begin + 12).min(h.time.len());
        let c = self.data.current.weather_code;
        let hour = |i: usize| self.label(h.time[i], "short");
        let code = |i: usize| h.at("weather_code", i).map(|v| v as u8);
        let chance = |i: usize| h.at("precipitation_probability", i);
        let wet = |v: Option<u8>| matches!(v, Some(51..=99));
        let period = |i: usize| self.interval(h.time[i] - 3600, h.time[i]);
        let highlighted = |i| chance(i).is_some_and(|p| p >= HIGHLIGHT_CHANCE);
        // Keep high-impact guidance visible, including when the weather-code
        // model and NWS probability disagree. Name both sources in that case.
        if let Some(i) = (begin..end)
            .find(|&i| code(i) != c && matches!(code(i), Some(56 | 57 | 66 | 67 | 95 | 96 | 99)))
        {
            let origin = model_name(&self.data.hourly_models[i]);
            let forecast = format!(
                "{origin} shows {} {}",
                condition(code(i)).to_lowercase(),
                period(i)
            );
            return if chance(i).is_some() {
                format!(
                    "{forecast} · {} precipitation chance from {}",
                    pct(chance(i)),
                    self.chance_source(i)
                )
            } else {
                forecast
            };
        }
        if wet(c) {
            if let Some(i) = (begin..end).find(|&i| {
                code(i).is_some_and(|v| v <= 3) && chance(i).is_some_and(|p| p < HIGHLIGHT_CHANCE)
            }) {
                return format!("Precipitation may ease around {}.", hour(i));
            }
        } else if let Some(i) = (begin..end).find(|&i| highlighted(i)) {
            return format!(
                "{} possible {} · {}",
                self.precipitation_kind(i),
                period(i),
                pct(chance(i))
            );
        } else if let Some(i) = (begin..end).find(|&i| {
            wet(code(i))
                && chance(i).is_none()
                && h.at("precipitation", i).is_some_and(|mm| mm > 0.)
        }) {
            return format!(
                "{} shows {} {}.",
                model_name(&self.data.hourly_models[i]),
                condition(code(i)).to_lowercase(),
                period(i)
            );
        }
        if let Some(i) = (begin..end).find(|&i| {
            code(i).is_some()
                && code(i) != c
                && !wet(code(i))
                && !(c.is_some_and(|a| a <= 1) && code(i).is_some_and(|b| b <= 1))
        }) {
            return format!("{} possible around {}.", condition(code(i)), hour(i));
        }
        let until = (self.begin + 6).min(h.time.len() - 1);
        if until > self.begin
            && c.is_some()
            && (begin..=until).all(|i| code(i).is_some() && wet(code(i)) == wet(c))
        {
            let temp = h.at("temperature_2m", until);
            let outlook = if temp.is_some() {
                format!(" · {} by {}", self.units.temp(temp), hour(until))
            } else {
                String::new()
            };
            format!("{} through {}{outlook}", condition(c), hour(until))
        } else {
            "See the hourly forecast".into()
        }
    }
}

#[wasm_bindgen]
impl TrueCast {
    pub fn current(&self) -> String {
        let c = &self.data.current;
        let d = &self.data.daily;
        let h = &self.data.hourly;
        let k = self.today;
        let u = self.units;
        let get = |key| d.at(key, k);
        let temperature = u.temp(c.temperature_2m);
        let high = u.temp(get("temperature_2m_max"));
        let low = u.temp(get("temperature_2m_min"));
        let wind_dir = compass(c.wind_direction_10m);
        let uv = c.uv_index.or_else(|| h.at("uv_index", self.begin));
        let max_uv = get("uv_index_max");
        let model = model_name(&self.data.model);
        json!({
            "temperature":temperature,"condition":condition(c.weather_code),
            "icon":icon(c.weather_code,c.is_day==Some(1)),
            "feels":u.temp(c.apparent_temperature),"high":high,"low":low,
            "brief":self.next_change(),"model":model,
            "wind":u.wind(c.wind_speed_10m),"direction":wind_dir,"gust":u.wind(c.wind_gusts_10m),
            "chance":pct(get("precipitation_probability_max")),"accumulation":u.rain(get("precipitation_sum")),
            "humidity":pct(c.relative_humidity_2m),"dew":u.temp(c.dew_point_2m),
            "visibility":u.distance(c.visibility.or_else(||h.at("visibility",self.begin))),
            "pressure":u.pressure(c.pressure_msl),"cloud":pct(c.cloud_cover),
            "uv":uv.map_or_else(||"—".to_string(),|v|format!("{v:.1}")),"uvLabel":uv_label(uv),
            "uvMax":max_uv.map_or_else(||"—".to_string(),|v|format!("{v:.1}")),"uvLevel":uv,
            "uvModel":model_name(&self.data.uv_model)
        }).to_string()
    }
    pub fn signals(&self) -> String {
        let h = &self.data.hourly;
        let mut rows = vec![];
        let start = h.time.partition_point(|&t| t < self.now);
        let end = (start + 24).min(h.time.len());
        let max_index = |key: &str| {
            (start..end)
                .filter_map(|i| h.at(key, i).map(|n| (i, n)))
                .max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)))
        };
        let first = self.begin + 1;
        let last = (first + 24).min(h.time.len());
        let wet = (first..last).find_map(|i| {
            h.at("precipitation_probability", i)
                .filter(|&p| p >= HIGHLIGHT_CHANCE)
                .map(|p| (i, p))
        });
        let peak = if last == first + 24
            && (first..last).all(|i| h.at("precipitation_probability", i).is_some())
        {
            (first..last)
                .filter_map(|i| h.at("precipitation_probability", i).map(|p| (i, p)))
                .max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)))
        } else {
            None
        };
        if let Some((i, value)) = wet.or(peak) {
            rows.push(json!({"kind":"rain","time":h.time[i]-3600,"value":value,"label":if wet.is_some(){"Precipitation"}else{"Peak chance"},"detail":self.chance_source(i)}));
        }
        for (key, kind, label) in [
            ("wind_gusts_10m", "wind", "Peak gust"),
            ("temperature_2m", "temperature", "Warmest hour"),
        ] {
            let result = if kind == "wind" {
                (first..last)
                    .filter_map(|i| h.at(key, i).map(|p| (i - 1, p)))
                    .max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)))
            } else {
                max_index(key)
            };
            if let Some((i, value)) = result {
                rows.push(json!({"kind":kind,"time":h.time[i],"value":value,"label":label,"detail":"Next 24 hours"}))
            }
        }
        let d = &self.data.daily;
        if let Some((time, label)) = (self.today..d.time.len())
            .flat_map(|i| {
                [
                    (d.at("sunrise", i), "Sunrise"),
                    (d.at("sunset", i), "Sunset"),
                ]
            })
            .filter_map(|(t, label)| t.map(|s| (s as i64, label)))
            .filter(|(t, _)| *t > self.now && *t <= self.now + 86400)
            .min()
        {
            rows.push(json!({"kind":"sun","time":time,"label":label,"detail":"Local time"}))
        }
        json!(rows).to_string()
    }
}
