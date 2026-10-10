use super::xml::invalid;
use crate::diagnostics::ConvertError;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct PackageUri(String);

impl PackageUri {
    pub fn new(value: &str) -> Result<Self, ConvertError> {
        if value.is_empty() || value.starts_with('#') {
            return Err(invalid("invalid package URI"));
        }
        let normalized = value.replace('\\', "/");
        let mut parts = Vec::new();
        for part in normalized.trim_start_matches('/').split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    if parts.pop().is_none() {
                        return Err(invalid("package URI escapes the package root"));
                    }
                }
                segment if segment.contains(':') => {
                    return Err(invalid("absolute package URI is not allowed"))
                }
                segment => parts.push(segment),
            }
        }
        if parts.is_empty() {
            return Err(invalid("empty package URI"));
        }
        Ok(Self(parts.join("/")))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn resolve(base: &str, target: &str) -> Result<Self, ConvertError> {
        let target = target.replace('\\', "/");
        if has_scheme(&target) {
            return Err(invalid(
                "external relationship target is not a package part",
            ));
        }
        if target.starts_with('/') {
            return Self::new(&target);
        }
        let base = base.trim_start_matches('/');
        let parent = base.rsplit_once('/').map_or("", |(parent, _)| parent);
        let combined = if parent.is_empty() {
            target
        } else {
            format!("{parent}/{target}")
        };
        Self::new(&combined)
    }
}

fn has_scheme(value: &str) -> bool {
    value
        .split('/')
        .next()
        .and_then(|segment| segment.find(':'))
        .is_some_and(|index| index > 0)
}
