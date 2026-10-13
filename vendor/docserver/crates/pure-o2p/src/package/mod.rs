//! Safe readers for ZIP-based Office Open XML and OpenDocument packages.

mod odf;
mod opc;
mod uri;
pub(crate) mod xml;
mod zip_package;

pub use odf::Manifest;
pub use opc::{ContentTypeMap, OpcPackage, Relationship, RelationshipType};
pub use uri::PackageUri;
pub use xml::MAX_XML_BYTES;
pub use zip_package::{read_limited, Package, MAX_ENTRIES, MAX_INPUT_BYTES, MAX_PART_SIZE};
