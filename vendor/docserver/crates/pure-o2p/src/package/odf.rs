use super::xml::{attribute, invalid, local_name, parse};
use crate::diagnostics::ConvertError;
use std::collections::HashMap;

#[derive(Debug, Clone, Default)]
pub struct Manifest {
    entries: HashMap<String, String>,
}

impl Manifest {
    pub fn parse(input: &[u8]) -> Result<Self, ConvertError> {
        let mut result = Self::default();
        parse(input, |element, _| {
            if local_name(element.name().as_ref()) == b"file-entry" {
                let path = attribute(element, b"full-path")?
                    .ok_or_else(|| invalid("manifest entry lacks full-path"))?;
                let path = if path == "/" {
                    path
                } else {
                    super::PackageUri::new(&path)?.as_str().to_owned()
                };
                let media_type = attribute(element, b"media-type")?
                    .ok_or_else(|| invalid("manifest entry lacks media-type"))?;
                // 重复条目容错：保留首个，跳过后续而非让整个包失败。
                result.entries.entry(path).or_insert(media_type);
            }
            Ok(())
        })?;
        Ok(result)
    }
    pub fn media_type(&self, path: &str) -> Option<&str> {
        let path = if path == "/" {
            "/"
        } else {
            path.trim_start_matches('/')
        };
        self.entries.get(path).map(String::as_str)
    }
}
