//! Markup for the frequently repeated parts of the native-style forecast.
//! Only computed numbers, static strings, and Intl-formatted dates are
//! interpolated. Place names and provider narratives go through textContent.
use crate::model::model_name;
use crate::weather::{condition, icon, pct};
use crate::{Metric, TrueCast};
use std::fmt::Write;
use wasm_bindgen::prelude::*;

fn svg_icon(name: &str) -> String {
    format!(r##"<svg class="glyph" aria-hidden="true"><use href="#i-{name}"/></svg>"##)
}

// Fit a monotonic curve between samples, without overshooting their endpoints
// or drawing through missing values. Every knot is an actual returned value.
fn sparkline(values: &[Option<f64>], metric: Metric) -> String {
    let mut line = String::new();
    let mut dots = String::new();
    let mut fill = String::new();
    let Some(min) = values.iter().flatten().copied().reduce(f64::min) else {
        return String::new();
    };
    let max = values.iter().flatten().copied().fold(min, f64::max);
    let (lo, hi) = match metric {
        Metric::Rain => (0., 100.),
        Metric::Wind => (0., max.max(10.)),
        _ => {
            let pad = (4. - (max - min)).max(0.) / 2.;
            (min - pad, max + pad)
        }
    };
    let y = |v: f64| 56. - (v - lo) / (hi - lo).max(1.) * 48.;
    let width = values.len() * 80;
    for (i, point) in values.iter().enumerate() {
        let Some(value) = point else { continue };
        let x = i * 80 + 40;
        let py = y(*value);
        let next = values.get(i + 1).copied().flatten();
        if i == 0 || values[i - 1].is_none() {
            let _ = write!(line, "M{x},{py:.2}");
            let _ = write!(fill, "M{x},76V{py:.2}");
        }
        if let Some(value) = next {
            let end = y(value);
            let control = x + 40;
            let _ = write!(
                line,
                "C{control},{py:.2} {control},{end:.2} {},{end:.2}",
                x + 80
            );
            let _ = write!(
                fill,
                "C{control},{py:.2} {control},{end:.2} {},{end:.2}",
                x + 80
            );
        } else {
            fill.push_str("V76Z");
        }
        let _ = write!(dots, r#"<circle cx="{x}" cy="{py:.2}" r="3.6"/>"#);
    }
    format!(
        r##"<svg class="trend" aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 {width} 76"><defs><linearGradient id="trend-fill" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".32"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><path d="{fill}" fill="url(#trend-fill)"/><path class="trend-line" d="{line}" pathLength="1"/>{dots}</svg>"##
    )
}

// Open-Meteo cloud/fog codes are instantaneous. Wet codes describe
// the preceding interval. Do not extend a passing shower another hour.
impl TrueCast {
    pub(crate) fn slot_code(&self, i: usize) -> Option<u8> {
        let get = |j| self.data.hourly.at("weather_code", j).map(|v| v as u8);
        let before = get(i);
        let after = get(i + 1);
        if after.is_some_and(|v| v >= 51) || before.is_some_and(|v| v >= 51) {
            after
        } else {
            before
        }
    }
}

#[wasm_bindgen]
impl TrueCast {
    pub fn preview(&self, metric: &str, observed: Option<f64>) -> String {
        let metric = Metric::parse(metric);
        let h = &self.data.hourly;
        let mut html = String::new();
        let mut values = vec![];
        let u = self.units;
        let c = &self.data.current;
        let count = 24.min(h.time.len().saturating_sub(self.begin));
        let current_fresh = self.now.abs_diff(c.time) <= 2700;
        for j in 0..count {
            let i = self.begin + j;
            let now = j == 0 && (current_fresh || observed.is_some());
            let (code, day, temp, wind) = if now {
                (
                    c.weather_code,
                    c.is_day == Some(1),
                    observed.or(c.temperature_2m),
                    c.wind_speed_10m,
                )
            } else {
                (
                    self.slot_code(i),
                    h.at("is_day", i) == Some(1.),
                    h.at("temperature_2m", i),
                    h.at("wind_speed_10m", i),
                )
            };
            let label = if now {
                "Now".to_string()
            } else {
                self.label(h.time[i], "short")
            };
            // The chip represents the interval starting here. The probability
            // belongs to that interval's ending timestamp.
            let chance = h.at("precipitation_probability", i + 1);
            let rain = pct(chance);
            let (reading, secondary, icon_name) = match metric {
                Metric::Temperature => {
                    values.push(temp);
                    (u.temp(temp), rain.clone(), "drop")
                }
                Metric::Rain => {
                    values.push(chance);
                    (rain.clone(), u.rain(h.at("precipitation", i + 1)), "")
                }
                Metric::Wind => {
                    values.push(wind);
                    (u.wind(wind), u.temp(temp), "")
                }
            };
            let wx = icon(code, day);
            let glyph = if icon_name.is_empty() {
                String::new()
            } else {
                svg_icon(icon_name)
            };
            let time = h.time[i];
            let stamp = self.label(time, "selected");
            let description = condition(code);
            let temperature = u.temp(temp);
            let speed = u.wind(wind);
            let _ = write!(
                html,
                r#"<button class="preview-hour" data-preview="{j}" data-hour-at="{time}" style="--order:{j}" aria-label="{stamp}, {description}, {temperature}, {rain} precipitation chance, wind {speed}">
            <small>{label}</small>{wx}<strong>{reading}</strong><span class="rain-chance">{glyph}{secondary}</span></button>"#
            );
        }
        if values.is_empty() {
            return r#"<p class="muted">No upcoming hours in this forecast.</p>"#.to_owned();
        }
        let line = sparkline(&values, metric);
        format!(r#"<div class="hour-track" style="--count:{count}">{html}{line}</div>"#)
    }

    pub fn hours(&self) -> String {
        let h = &self.data.hourly;
        let mut html = String::new();
        for j in 0..self.horizon {
            let i = self.begin + j;
            let time = h.time[i];
            let label = self.label(time, "short");
            let day = self.label(time, "day");
            let stamp = self.label(time, "selected");
            let code = self.slot_code(i);
            let description = condition(code);
            let temp = self.units.temp(h.at("temperature_2m", i));
            let rain = pct(h.at("precipitation_probability", i + 1));
            let wx = icon(code, h.at("is_day", i) == Some(1.));
            let _ = write!(
                html,
                r#"<button class="hour" data-index="{j}" data-hour-at="{time}" aria-pressed="{}" aria-label="{stamp}, {description}, {temp}, {rain} chance of precipitation">
            <small class="hour-day">{day}</small><small>{label}</small>{wx}<strong>{temp}</strong><small class="rain-chance">{rain}</small></button>"#,
                j == self.selected
            );
        }
        html
    }

    pub fn days(&self, compact: bool) -> String {
        let d = &self.data.daily;
        let mut html = String::new();
        let end = if compact {
            (self.today + 7).min(d.time.len())
        } else {
            d.time.len()
        };
        let extrema = (self.today..end)
            .flat_map(|i| [d.at("temperature_2m_min", i), d.at("temperature_2m_max", i)])
            .flatten();
        let min = extrema.clone().reduce(f64::min).unwrap_or_default();
        let span = (extrema.reduce(f64::max).unwrap_or(min) - min).max(1.);
        for i in self.today..end {
            let stamp = self.label(d.time[i] + 43200, "date");
            let label = if i == self.today {
                "Today".into()
            } else if compact {
                self.label(d.time[i] + 43200, "day")
            } else {
                stamp.clone()
            };
            let code = d.at("weather_code", i).map(|v| v as u8);
            let text = condition(code);
            let chance = pct(d.at("precipitation_probability_max", i));
            let lo = d.at("temperature_2m_min", i);
            let hi = d.at("temperature_2m_max", i);
            let low = self.units.temp(lo);
            let high = self.units.temp(hi);
            let mut fill = String::new();
            if let (Some(a), Some(b)) = (lo, hi)
                && b >= a
            {
                let start = ((a - min) / span * 100.).clamp(0., 97.);
                let width = ((b - a) / span * 100.).clamp(3., 100. - start);
                let marker = if let Some(t) = self.data.current.temperature_2m.filter(|&v| {
                    i == self.today
                        && a <= v
                        && v <= b
                        && self.now.abs_diff(self.data.current.time) < 2700
                }) {
                    format!(
                        r#"<b style="left:{:.1}%"></b>"#,
                        (t - a) / (b - a).max(0.01) * 100.
                    )
                } else {
                    String::new()
                };
                let _ = write!(
                    fill,
                    r#"<i style="left:{start:.2}%;width:{width:.2}%">{marker}</i>"#
                );
            }
            let class = if compact { "week-row" } else { "day" };
            let detail = if compact {
                String::new()
            } else {
                let total = self.units.rain(d.at("precipitation_sum", i));
                let wind = self.units.wind(d.at("wind_speed_10m_max", i));
                let uv = d
                    .at("uv_index_max", i)
                    .map_or_else(|| "—".into(), |v| format!("{v:.1}"));
                let model = model_name(&self.data.daily_models[i]);
                format!(
                    r#"<span class="day-condition">{text}</span><span class="day-expanded">{total} precipitation · Wind {wind} · UV {uv} · {model}</span>"#
                )
            };
            let _ = write!(
                html,
                r#"<button class="{class}" data-day="{i}" aria-label="{stamp}, {text}, high {high}, low {low}, {chance} peak precipitation chance">
            <span class="day-name">{label}</span>{}<span class="rain-chance">{}{chance}</span><span class="day-low">{low}</span>
            <span class="temperature-bar">{fill}</span><strong>{high}</strong>{detail}</button>"#,
                icon(code, true),
                svg_icon("drop")
            );
        }
        html
    }

    pub fn selection(&self) -> String {
        let h = &self.data.hourly;
        let i = self.begin + self.selected;
        let u = self.units;
        if i >= h.time.len() {
            return "null".into();
        }
        let time = h.time[i];
        let code = self.slot_code(i);
        let info = [
            ("Temperature", u.temp(h.at("temperature_2m", i))),
            ("Feels like", u.temp(h.at("apparent_temperature", i))),
            ("Precipitation", u.rain(h.at("precipitation", i + 1))),
            ("Wind", u.wind(h.at("wind_speed_10m", i))),
            (
                "Precip. chance",
                pct(h.at("precipitation_probability", i + 1)),
            ),
            ("Wind gusts", u.wind(h.at("wind_gusts_10m", i + 1))),
            ("Humidity", pct(h.at("relative_humidity_2m", i))),
            ("Visibility", u.distance(h.at("visibility", i))),
        ];
        serde_json::json!({
            "time":time,"stamp":self.label(time,"selected"),"description":condition(code),
            "value":self.metric.format(u,h.at(self.metric.key(),if self.metric==Metric::Rain{i+1}else{i})),
            "interval":self.interval(time,time+3600),"chanceSource":self.chance_source(i+1),
            "icon":icon(code,h.at("is_day",i)==Some(1.)),
            "model":model_name(&self.data.hourly_models[i]),"facts":info
        })
        .to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chart_breaks_at_missing_values() {
        let html = sparkline(&[Some(3.), None, Some(7.), Some(6.)], Metric::Temperature);
        assert_eq!(html.matches("<circle").count(), 3);
        assert!(html.contains("M40,56.00M200,8.00"));
        assert!(!html.contains("NaN"));
        assert!(sparkline(&[None, None], Metric::Rain).is_empty());
    }
}
