//! Explicit RGBA colors shared by all document models.

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Color {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColorParseError;

impl Color {
    pub const BLACK: Self = Self::rgb(0, 0, 0);
    pub const WHITE: Self = Self::rgb(255, 255, 255);

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub fn parse(value: &str) -> Result<Self, ColorParseError> {
        let value = value.strip_prefix('#').ok_or(ColorParseError)?;
        if value.len() != 6 && value.len() != 8 {
            return Err(ColorParseError);
        }
        let bytes = (0..value.len())
            .step_by(2)
            .map(|index| u8::from_str_radix(&value[index..index + 2], 16))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| ColorParseError)?;
        Ok(match bytes.as_slice() {
            [r, g, b] => Self::rgb(*r, *g, *b),
            [r, g, b, a] => Self::rgba(*r, *g, *b, *a),
            _ => return Err(ColorParseError),
        })
    }
}
