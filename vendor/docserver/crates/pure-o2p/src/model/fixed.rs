//! Fixed-layout document model. Pages own their display lists and geometry.

use super::{display_list::DisplayList, geometry::Rect};

#[derive(Debug, Clone, PartialEq, Default)]
pub struct FixedDocument {
    pub pages: Vec<FixedPage>,
}

impl FixedDocument {
    pub fn new() -> Self {
        Self::default()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FixedPage {
    pub bounds: Rect,
    pub display_list: Option<DisplayList>,
}

impl FixedPage {
    pub fn new(bounds: Rect) -> Self {
        Self {
            bounds,
            display_list: None,
        }
    }
}
