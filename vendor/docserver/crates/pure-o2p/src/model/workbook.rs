//! Spreadsheet model. Grid concerns remain separate from flow and fixed pages.

#[derive(Debug, Clone, PartialEq, Default)]
pub struct WorkbookDocument {
    pub sheets: Vec<Worksheet>,
}

impl WorkbookDocument {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_sheet(&mut self, sheet: Worksheet) {
        self.sheets.push(sheet);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Worksheet {
    pub name: String,
}

impl Worksheet {
    pub fn new(name: impl Into<String>) -> Self {
        Self { name: name.into() }
    }

    pub fn is_named(&self, name: &str) -> bool {
        self.name == name
    }
}
