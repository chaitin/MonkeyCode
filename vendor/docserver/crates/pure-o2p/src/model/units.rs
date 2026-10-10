//! Unit values used by office formats and the rendering layer.

#[derive(Debug, Clone, Copy, PartialEq, PartialOrd)]
pub struct Pt(pub f64);

impl Pt {
    pub const ZERO: Self = Self(0.0);

    pub fn from_twips(value: i64) -> Self {
        Self(twip_to_pt(value))
    }

    pub fn from_emu(value: i64) -> Self {
        Self(emu_to_pt(value))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Twips(pub i64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Emu(pub i64);

#[derive(Debug, Clone, Copy, PartialEq, PartialOrd)]
pub struct Ratio(pub f64);

pub fn twip_to_pt(value: i64) -> f64 {
    value as f64 / 20.0
}

pub fn emu_to_pt(value: i64) -> f64 {
    value as f64 * 72.0 / 914_400.0
}

pub fn pct_to_ratio(value: i64) -> f64 {
    value as f64 / 100.0
}
