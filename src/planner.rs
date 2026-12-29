use crate::model::Series;
use serde::Serialize;

#[derive(Clone, Copy, Serialize, Debug)]
pub struct Limits {
    pub low: f64,
    pub high: f64,
    pub wind: f64,
}
pub fn limits(activity: &str) -> Limits {
    let (low, high, wind) = match activity {
        "run" => (5., 23., 24.),
        "cycle" => (8., 28., 20.),
        "picnic" => (16., 29., 18.),
        _ => (8., 28., 28.),
    };
    Limits { low, high, wind }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub start: i64,
    pub end: i64,
    pub index: usize,
    pub mean_temp: f64,
    pub max_gust: f64,
    pub max_rain: f64,
    pub max_wind: f64,
    pub score: f64,
    pub duration: usize,
    pub activity: String,
}

pub fn rank(
    h: &Series,
    now: i64,
    activity: &str,
    duration: usize,
    priority: &str,
    sun: Option<&Series>,
) -> Vec<Window> {
    let lim = limits(activity);
    let duration = duration.clamp(1, 3);
    let mut options = vec![];
    // Instantaneous fields are valid at the start. Accumulations and
    // probabilities describe the preceding hour and must use its end.
    'candidate: for first in h.active(now)..h.time.len().saturating_sub(duration) {
        let start = h.time[first];
        let end = start + duration as i64 * 3600;
        if start < now || end > now + 72 * 3600 {
            continue;
        }
        if let Some(days) = sun {
            let k = days.time.partition_point(|&t| t <= start).saturating_sub(1);
            if let (Some(rise), Some(set)) = (days.at("sunrise", k), days.at("sunset", k))
                && (start < rise as i64 || end > set as i64)
            {
                continue;
            }
        }
        let (mut total, mut max_wind, mut max_gust, mut max_rain) = (0., 0.0_f64, 0.0_f64, 0.0_f64);
        for j in first..first + duration {
            let Some(t) = h.at("temperature_2m", j) else {
                continue 'candidate;
            };
            let Some(w) = h.at("wind_speed_10m", j) else {
                continue 'candidate;
            };
            let Some(g) = h.at("wind_gusts_10m", j + 1) else {
                continue 'candidate;
            };
            let Some(p) = h.at("precipitation_probability", j + 1) else {
                continue 'candidate;
            };
            let Some(mm) = h.at("precipitation", j + 1) else {
                continue 'candidate;
            };
            let Some(code) = h.at("weather_code", j + 1) else {
                continue 'candidate;
            };
            if h.time[j + 1] - h.time[j] != 3600
                || h.at("is_day", j) != Some(1.)
                || !(lim.low..=lim.high).contains(&t)
                || w > lim.wind
                || g > lim.wind * 1.7
                || p > 25.
                || mm > 0.1
                || code >= 95.0
                || matches!(code as u8, 56 | 57 | 66 | 67)
                || h.at("weather_code", j).is_none_or(|c| c >= 95.)
            {
                continue 'candidate;
            }
            total += t;
            max_wind = max_wind.max(w);
            max_gust = max_gust.max(g);
            max_rain = max_rain.max(p);
        }
        let mean_temp = total / duration as f64;
        let thermal = (mean_temp - (lim.low + lim.high) / 2.).abs() / (lim.high - lim.low);
        let score = match priority {
            "earliest" => (start - now) as f64 / 3600.,
            "calm" => {
                2. * max_wind / lim.wind
                    + 1.5 * max_gust / (lim.wind * 1.7)
                    + max_rain / 25.
                    + thermal
            }
            _ => thermal + max_wind / lim.wind + max_rain / 25.,
        };
        options.push(Window {
            start,
            end,
            index: first,
            mean_temp,
            max_gust,
            max_rain,
            max_wind,
            score,
            duration,
            activity: activity.into(),
        });
    }
    options.sort_by(|a, b| a.score.total_cmp(&b.score).then(a.start.cmp(&b.start)));
    let mut chosen: Vec<Window> = vec![];
    for item in options {
        if chosen
            .iter()
            .all(|w| w.end <= item.start || w.start >= item.end)
        {
            chosen.push(item);
            if chosen.len() == 3 {
                break;
            }
        }
    }
    chosen
}

#[cfg(test)]
mod tests {
    use super::*;
    fn matching() -> Series {
        Series {
            time: (0..100).map(|i| i * 3600).collect(),
            values: [
                ("temperature_2m", 18.),
                ("wind_speed_10m", 5.),
                ("wind_gusts_10m", 8.),
                ("precipitation_probability", 0.),
                ("precipitation", 0.),
                ("is_day", 1.),
                ("weather_code", 1.),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), vec![Some(v); 100]))
            .collect(),
        }
    }
    #[test]
    fn valid_hours_only_and_no_overlap() {
        let mut h = matching();
        let results = rank(&h, 450, "walk", 3, "earliest", None);
        assert_eq!(results.len(), 3);
        assert_eq!(results[0].start, 3600);
        assert_eq!(results[1].start, results[0].end);
        h.values.get_mut("wind_gusts_10m").unwrap()[2] = None;
        h.values.get_mut("precipitation").unwrap()[3] = Some(12.);
        assert_eq!(rank(&h, 450, "walk", 1, "earliest", None)[0].index, 3);
        h.values.get_mut("weather_code").unwrap().fill(Some(67.));
        assert!(rank(&h, 450, "walk", 1, "earliest", None).is_empty());
    }
    #[test]
    fn rejects_daylight_that_ends_midway() {
        let h = matching();
        let sun = Series {
            time: vec![0],
            values: [
                ("sunrise".to_string(), vec![Some(100.)]),
                ("sunset".to_string(), vec![Some(7320.)]),
            ]
            .into(),
        };
        assert!(rank(&h, 0, "walk", 2, "earliest", Some(&sun)).is_empty());
        assert_eq!(rank(&h, 0, "walk", 1, "earliest", Some(&sun)).len(), 1);
    }
}
