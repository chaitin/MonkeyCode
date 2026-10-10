use super::uri::PackageUri;
use super::xml::{attribute, invalid, local_name, parse};
use super::Package;
use crate::diagnostics::ConvertError;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RelationshipType {
    OfficeDocument,
    Other(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relationship {
    pub id: String,
    pub kind: RelationshipType,
    pub target: String,
    pub external: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ContentTypeMap {
    defaults: HashMap<String, String>,
    overrides: HashMap<String, String>,
}

impl ContentTypeMap {
    pub fn parse(input: &[u8]) -> Result<Self, ConvertError> {
        let mut result = Self::default();
        parse(input, |element, _| {
            match local_name(element.name().as_ref()) {
                b"Default" => {
                    let ext = attribute(element, b"Extension")?
                        .ok_or_else(|| invalid("content type Default lacks Extension"))?;
                    let kind = attribute(element, b"ContentType")?
                        .ok_or_else(|| invalid("content type Default lacks ContentType"))?;
                    result.defaults.insert(ext.to_ascii_lowercase(), kind);
                }
                b"Override" => {
                    let part = PackageUri::new(
                        attribute(element, b"PartName")?
                            .as_deref()
                            .ok_or_else(|| invalid("content type Override lacks PartName"))?
                            .trim_start_matches('/'),
                    )?;
                    let kind = attribute(element, b"ContentType")?
                        .ok_or_else(|| invalid("content type Override lacks ContentType"))?;
                    result.overrides.insert(part.as_str().to_owned(), kind);
                }
                b"Types" => {}
                _ => return Err(invalid("unexpected element in content types XML")),
            }
            Ok(())
        })?;
        Ok(result)
    }
    pub fn content_type(&self, part: &str) -> Option<&str> {
        let name = part.trim_start_matches('/');
        self.overrides
            .get(name)
            .or_else(|| {
                name.rsplit_once('.')
                    .and_then(|(_, ext)| self.defaults.get(&ext.to_ascii_lowercase()))
            })
            .map(String::as_str)
    }
}

#[derive(Debug, Clone)]
pub struct OpcPackage {
    content_types: ContentTypeMap,
    relationships: HashMap<String, Vec<Relationship>>,
}

impl OpcPackage {
    pub fn open(package: &Package) -> Result<Self, ConvertError> {
        // `[Content_Types].xml` is commonly present but not required to read
        // relationships; a package without it still exposes its rels.
        let content_types = match package.read("[Content_Types].xml") {
            Ok(bytes) => ContentTypeMap::parse(bytes)?,
            Err(_) => ContentTypeMap::default(),
        };
        let mut relationships = HashMap::new();
        for name in package.names().filter(|name| name.ends_with(".rels")) {
            let source = if name == "_rels/.rels" {
                "/".to_owned()
            } else if let Some((directory, relation_name)) = name.rsplit_once("/_rels/") {
                let filename = relation_name
                    .strip_suffix(".rels")
                    .ok_or_else(|| invalid("invalid relationships part name"))?;
                format!("{directory}/{filename}")
            } else {
                continue;
            };
            relationships.insert(source, parse_relationships(package.read(name)?)?);
        }
        Ok(Self {
            content_types,
            relationships,
        })
    }
    pub fn content_types(&self) -> &ContentTypeMap {
        &self.content_types
    }
    pub fn relationships(&self, source: &str) -> Result<&[Relationship], ConvertError> {
        let normalized_source = if source == "/" {
            "/".to_owned()
        } else {
            PackageUri::new(source)?.as_str().to_owned()
        };
        self.relationships
            .get(&normalized_source)
            .map(Vec::as_slice)
            .ok_or_else(|| invalid("relationships part not found"))
    }
    pub fn resolve_relationship(&self, source: &str, id: &str) -> Result<String, ConvertError> {
        let relation = self
            .relationships(source)?
            .iter()
            .find(|relation| relation.id == id)
            .ok_or_else(|| invalid("relationship ID not found"))?;
        if relation.external {
            return Err(invalid("cannot resolve an external relationship target"));
        }
        Ok(PackageUri::resolve(source, &relation.target)?
            .as_str()
            .to_owned())
    }
}

fn parse_relationships(input: &[u8]) -> Result<Vec<Relationship>, ConvertError> {
    let mut relationships = Vec::new();
    parse(input, |element, _| {
        if local_name(element.name().as_ref()) == b"Relationship" {
            let id = attribute(element, b"Id")?.ok_or_else(|| invalid("relationship lacks Id"))?;
            let target = attribute(element, b"Target")?
                .ok_or_else(|| invalid("relationship lacks Target"))?;
            let external = attribute(element, b"TargetMode")?
                .is_some_and(|mode| mode.eq_ignore_ascii_case("External"))
                || target
                    .split('/')
                    .next()
                    .is_some_and(|segment| segment.contains(':'));
            let kind =
                attribute(element, b"Type")?.ok_or_else(|| invalid("relationship lacks Type"))?;
            let kind = if kind.ends_with("/officeDocument") {
                RelationshipType::OfficeDocument
            } else {
                RelationshipType::Other(kind)
            };
            relationships.push(Relationship {
                id,
                kind,
                target,
                external,
            });
        }
        Ok(())
    })?;
    Ok(relationships)
}
