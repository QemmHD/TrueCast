//! Small, time-based sky simulation. Coordinates are normalized to the visible
//! viewport. Never accumulate steps while the app is in the background.
use wasm_bindgen::prelude::*;
#[derive(Clone, Copy)]
enum Kind {
    Rain,
    Snow,
    Stars,
    Haze,
    Light,
}
struct Particle {
    x: f32,
    y: f32,
    z: f32,
    phase: f32,
}
#[wasm_bindgen]
pub struct Sky {
    particles: Vec<Particle>,
    kind: Kind,
    elapsed: f32,
    wind: f32,
}
#[wasm_bindgen]
impl Sky {
    #[wasm_bindgen(constructor)]
    pub fn new(scene: &str, wind: Option<f32>, direction: Option<f32>, width: f32) -> Sky {
        let (kind, count) = match scene {
            "night" => (Kind::Stars, 58),
            "rain" => (Kind::Rain, 132),
            "storm" => (Kind::Rain, 192),
            "snow" => (Kind::Snow, 110),
            "overcast" | "fog" | "clouds" => (Kind::Haze, 7),
            _ => (Kind::Light, 28),
        };
        let mut seed = 76_u32;
        let mut rnd = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 8) as f32 / 16777216.0
        };
        let count = if width < 550. { count * 2 / 3 } else { count };
        let particles = (0..count)
            .map(|_| Particle {
                x: rnd(),
                y: rnd(),
                z: rnd(),
                phase: rnd() * std::f32::consts::TAU,
            })
            .collect();
        let wind = -(wind.unwrap_or(8.) / 40.).clamp(0., 1.)
            * direction.unwrap_or(290.).to_radians().sin();
        Self {
            particles,
            kind,
            elapsed: 0.,
            wind,
        }
    }
    // x, y, depth and opacity per particle. A single bridge crossing per frame.
    pub fn step(&mut self, seconds: f32) -> Vec<f32> {
        let dt = seconds.clamp(0., 0.08);
        self.elapsed += dt;
        let mut frame = Vec::with_capacity(self.particles.len() * 4);
        for p in &mut self.particles {
            let z = p.z;
            let t = self.elapsed + p.phase;
            let (x, y, a) = match self.kind {
                Kind::Rain => {
                    p.x = (p.x + dt * self.wind * (0.12 + z * 0.25)).rem_euclid(1.);
                    p.y = (p.y + dt * (1.0 + z * 1.45)).fract();
                    (p.x, p.y, 0.08 + 0.28 * z)
                }
                Kind::Snow => {
                    p.x = (p.x + dt * (self.wind * 0.09 + 0.012 * t.sin())).rem_euclid(1.);
                    p.y = (p.y + dt * (0.088 + 0.24 * z)).fract();
                    (p.x, p.y, 0.22 + z * 0.55)
                }
                Kind::Stars => (p.x, p.y * 0.59, 0.24 + 0.22 * (t * (0.8 + z)).sin()),
                Kind::Haze => {
                    p.x = (p.x
                        + dt * (0.009 + self.wind.abs() * 0.02)
                            * if self.wind < 0. { -1. } else { 1. })
                    .rem_euclid(1.);
                    (p.x * 1.7 - 0.35, 0.32 + 0.46 * p.y, 0.04 + 0.07 * z)
                }
                Kind::Light => (
                    0.64 + p.x * 0.24,
                    0.87 + p.y * 0.12,
                    (t * 2.4).sin().max(0.).powi(4) * 0.32,
                ),
            };
            frame.extend([x, y, z, a]);
        }
        frame
    }
    pub fn drift(&self) -> f32 {
        self.wind
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn suspension_does_not_make_snow_jump() {
        let mut a = Sky::new("snow", None, None, 400.);
        let mut b = Sky::new("snow", None, None, 400.);
        assert_eq!(a.step(120.), b.step(0.08));
        for _ in 0..100 {
            assert!(a.step(0.03).into_iter().all(|v| (0.0..=1.0).contains(&v)));
        }
    }
}
