use super::model::ThemeModel;
use crate::model::color::Color;

pub fn resolve_color(theme: &ThemeModel, value: &str) -> Option<Color> {
    theme.colors.get(value).copied().or_else(|| match value {
        "tx1" => theme.colors.get("dk1").copied(),
        "bg1" => theme.colors.get("lt1").copied(),
        "tx2" => theme.colors.get("dk2").copied(),
        "bg2" => theme.colors.get("lt2").copied(),
        _ => None,
    })
}
