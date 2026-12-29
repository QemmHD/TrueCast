//! TrueCast's application core. All timestamps here are Unix seconds, all
//! weather values are metric until the last step before display.
mod history;
pub mod model;
mod motion;
mod outlook;
pub mod planner;
mod precipitation;
mod station;
mod view;
pub mod weather;

use model::Forecast;
use wasm_bindgen::prelude::*;
use weather::Units;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen(raw_module = "../clock.js")]
extern "C" {
    fn stamp(seconds: f64, timezone: &str, style: &str) -> String;
}

#[wasm_bindgen]
pub struct TrueCast {
    data: Forecast,
    now: i64,
    today: usize,
    begin: usize,
    units: Units,
    selected: usize,
    horizon: usize,
    metric: Metric,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Metric {
    Temperature,
    Rain,
    Wind,
}
impl Metric {
    fn parse(value: &str) -> Self {
        match value {
            "rain" => Self::Rain,
            "wind" => Self::Wind,
            _ => Self::Temperature,
        }
    }
    fn key(self) -> &'static str {
        match self {
            Self::Rain => "precipitation_probability",
            Self::Wind => "wind_speed_10m",
            Self::Temperature => "temperature_2m",
        }
    }
    fn format(self, u: Units, v: Option<f64>) -> String {
        match self {
            Self::Rain => weather::pct(v),
            Self::Wind => u.wind(v),
            Self::Temperature => u.temp(v),
        }
    }
}

#[wasm_bindgen]
impl TrueCast {
    #[wasm_bindgen(constructor)]
    pub fn new(
        normalized: &str,
        now: f64,
        today: usize,
        fahrenheit: bool,
        imperial: bool,
    ) -> Result<TrueCast, String> {
        let data: Forecast =
            serde_json::from_str(normalized).map_err(|_| "Invalid saved forecast")?;
        if data.daily.time.is_empty()
            || data.hourly.time.is_empty()
            || data.hourly_models.len() != data.hourly.time.len()
            || data.daily_models.len() != data.daily.time.len()
        {
            return Err("Incomplete saved forecast".into());
        }
        let mut app = Self {
            data,
            now: 0,
            today: 0,
            begin: 0,
            units: Units::default(),
            selected: 0,
            horizon: 24,
            metric: Metric::Temperature,
        };
        app.update(now, today, fahrenheit, imperial);
        Ok(app)
    }

    pub fn update(&mut self, now: f64, today: usize, fahrenheit: bool, imperial: bool) {
        self.now = now as i64;
        self.today = today.min(self.data.daily.time.len() - 1);
        self.begin = self.data.hourly.active(self.now);
        self.units = Units::new(fahrenheit, imperial);
    }
    pub fn set_current(&mut self, raw: &str) -> Result<(), String> {
        self.data.current =
            serde_json::from_str(raw).map_err(|_| "Invalid current data".to_owned())?;
        Ok(())
    }
    pub fn explore(&mut self, horizon: usize, metric: &str, selected: usize) {
        self.horizon = self
            .data
            .hourly
            .time
            .len()
            .saturating_sub(self.begin)
            .min(horizon);
        self.metric = Metric::parse(metric);
        self.selected = selected.min(self.horizon.saturating_sub(1));
    }
    pub fn choose(&mut self, index: usize) -> usize {
        self.selected = index.min(self.horizon.saturating_sub(1));
        self.selected
    }
    pub fn scene(&self) -> String {
        let c = &self.data.current;
        let near_sun = ["sunrise", "sunset"].iter().any(|event| {
            self.data
                .daily
                .at(event, self.today)
                .is_some_and(|t| (self.now as f64 - t).abs() < 1800.)
        });
        weather::scene(c.weather_code, c.is_day == Some(1), near_sun).into()
    }
    pub fn plan(&self, activity: &str, duration: usize, priority: &str) -> String {
        let windows = planner::rank(
            &self.data.hourly,
            self.now,
            activity,
            duration,
            priority,
            Some(&self.data.daily),
        );
        serde_json::json!({"windows":windows,"limits":planner::limits(activity)}).to_string()
    }
}

impl TrueCast {
    fn label(&self, t: i64, style: &str) -> String {
        #[cfg(target_arch = "wasm32")]
        {
            stamp(t as f64, &self.data.timezone, style)
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            format!("{style}-{t}")
        }
    }
}
