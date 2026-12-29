use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn condition(code: Option<u8>) -> String {
    match code {
        Some(0) => "Clear",
        Some(1) => "Mainly clear",
        Some(2) => "Partly cloudy",
        Some(3) => "Overcast",
        Some(45) => "Fog",
        Some(48) => "Freezing fog",
        Some(51) => "Light drizzle",
        Some(53) => "Drizzle",
        Some(55) => "Heavy drizzle",
        Some(56) => "Light freezing drizzle",
        Some(57) => "Heavy freezing drizzle",
        Some(61) => "Light rain",
        Some(63) => "Rain",
        Some(65) => "Heavy rain",
        Some(66) => "Light freezing rain",
        Some(67) => "Heavy freezing rain",
        Some(71) => "Light snow",
        Some(73) => "Snow",
        Some(75) => "Heavy snow",
        Some(77) => "Snow grains",
        Some(80) => "Light showers",
        Some(81) => "Rain showers",
        Some(82) => "Heavy showers",
        Some(85) => "Snow showers",
        Some(86) => "Heavy snow showers",
        Some(95) => "Thunderstorms",
        Some(96) => "Storms with hail",
        Some(99) => "Storms with heavy hail",
        _ => "Unavailable",
    }
    .to_owned()
}

pub fn icon(code: Option<u8>, day: bool) -> String {
    let key = match code {
        Some(0) if day => "sun",
        Some(0) => "moon",
        Some(1 | 2) if day => "partly",
        Some(1 | 2) => "partly-night",
        Some(3) => "cloud",
        Some(45 | 48) => "fog",
        Some(51 | 53 | 55 | 61 | 63 | 65 | 80 | 81 | 82) => "rain",
        Some(56 | 57 | 66 | 67) => "sleet",
        Some(71 | 73 | 75 | 77 | 85 | 86) => "snow",
        Some(95 | 96 | 99) => "storm",
        _ => "missing",
    };
    format!(
        r##"<svg class="wx" aria-hidden="true" viewBox="0 0 48 48"><use href="#wx-{key}"/></svg>"##
    )
}

pub fn scene(code: Option<u8>, day: bool, twilight: bool) -> &'static str {
    match code {
        Some(95 | 96 | 99) => "storm",
        Some(71 | 73 | 75 | 77 | 85 | 86) => "snow",
        Some(51..=67 | 80..=82) => "rain",
        Some(45 | 48) => "fog",
        Some(3) => "overcast",
        Some(0..=2) if twilight => "twilight",
        Some(0..=2) if !day => "night",
        Some(0) => "clear",
        Some(1 | 2) => "clouds",
        _ => "unknown",
    }
}

pub fn format_number(value: Option<f64>, suffix: &str) -> String {
    value
        .filter(|v| v.is_finite())
        .map_or_else(|| "—".into(), |v| format!("{}{suffix}", v.round() as i32))
}
pub fn pct(value: Option<f64>) -> String {
    format_number(value, "%")
}

#[wasm_bindgen]
pub fn compass(degrees: Option<f64>) -> String {
    const DIR: [&str; 16] = [
        "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW",
        "NW", "NNW",
    ];
    degrees
        .filter(|d| d.is_finite())
        .map_or_else(String::new, |d| {
            DIR[(d.rem_euclid(360.0) / 22.5).round() as usize % 16].to_owned()
        })
}

#[wasm_bindgen]
pub fn uv_label(uv: Option<f64>) -> String {
    match uv {
        Some(v) if v < 3.0 => "Low",
        Some(v) if v < 6.0 => "Moderate",
        Some(v) if v < 8.0 => "High",
        Some(v) if v < 11.0 => "Very high",
        Some(_) => "Extreme",
        None => "Unavailable",
    }
    .to_string()
}

#[wasm_bindgen]
#[derive(Clone, Copy, Default)]
pub struct Units {
    pub fahrenheit: bool,
    pub imperial: bool,
}

#[wasm_bindgen]
impl Units {
    #[wasm_bindgen(constructor)]
    pub fn new(fahrenheit: bool, imperial: bool) -> Self {
        Self {
            fahrenheit,
            imperial,
        }
    }
    pub fn temp(&self, c: Option<f64>) -> String {
        format_number(
            c.map(|v| if self.fahrenheit { v * 1.8 + 32.0 } else { v }),
            "°",
        )
    }
    pub fn wind(&self, speed: Option<f64>) -> String {
        if self.imperial {
            format_number(speed.map(|v| v / 1.609344), " mph")
        } else {
            format_number(speed, " km/h")
        }
    }
    pub fn pressure(&self, hpa: Option<f64>) -> String {
        if self.imperial {
            hpa.map_or_else(|| "—".into(), |v| format!("{:.2} inHg", v / 33.86389))
        } else {
            format_number(hpa, " hPa")
        }
    }
    pub fn rain(&self, amount: Option<f64>) -> String {
        let Some(mm) = amount else {
            return "—".into();
        };
        if self.imperial {
            if mm > 0.0 && mm / 25.4 < 0.005 {
                return "<0.01 in".into();
            }
            format!("{:.2} in", mm / 25.4)
        } else {
            if mm > 0.0 && mm < 0.05 {
                return "<0.1 mm".into();
            }
            format!("{mm:.1} mm")
        }
    }
    pub fn distance(&self, meters: Option<f64>) -> String {
        meters.map_or_else(
            || "—".into(),
            |v| {
                if self.imperial {
                    format!("{:.1} mi", v / 1609.344)
                } else {
                    format!("{:.1} km", v / 1000.0)
                }
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_snow_freezing_rain_and_hail() {
        for (code, label) in [
            (2, "Partly cloudy"),
            (56, "Light freezing drizzle"),
            (67, "Heavy freezing rain"),
            (75, "Heavy snow"),
            (85, "Snow showers"),
            (96, "Storms with hail"),
            (9, "Unavailable"),
        ] {
            assert_eq!(condition(Some(code)), label)
        }
        assert_eq!(condition(None), "Unavailable");
        assert_eq!(scene(None, false, false), "unknown");
        assert_eq!(scene(Some(0), false, true), "twilight");
        assert_eq!(scene(Some(99), true, true), "storm");
    }
    #[test]
    fn missing_is_not_zero_or_dry() {
        let u = Units::new(true, true);
        assert_eq!(u.temp(None), "—");
        assert_eq!(u.temp(Some(0.0)), "32°");
        assert_eq!(u.wind(Some(16.09344)), "10 mph");
        assert_eq!(u.rain(Some(0.1)), "<0.01 in");
        assert_eq!(u.rain(Some(0.0)), "0.00 in");
        assert_eq!(compass(Some(270.0)), "W");
        assert_eq!(compass(Some(360.0)), "N");
        assert_eq!(compass(None), "");
    }
}
