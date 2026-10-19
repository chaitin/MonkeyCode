use pure_o2p::package::{
    ContentTypeMap, Manifest, OpcPackage, Package, RelationshipType, MAX_ENTRIES, MAX_PART_SIZE,
    MAX_XML_BYTES,
};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn zip_with(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut output = Cursor::new(Vec::new());
    let mut writer = ZipWriter::new(&mut output);
    for &(name, bytes) in entries {
        writer
            .start_file(name, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap();
    output.into_inner()
}

#[test]
fn reads_zip_parts_and_rejects_unsafe_names() {
    let bytes = zip_with(&[("word/document.xml", b"hello")]);
    let package = Package::open(Cursor::new(bytes)).unwrap();
    assert_eq!(package.read("word/document.xml").unwrap(), b"hello");

    let traversal = zip_with(&[("../outside", b"bad")]);
    assert!(Package::open(Cursor::new(traversal)).is_err());
}

#[test]
fn reads_utf8_and_cp437_part_names() {
    let name = "word/caf\u{e9}.xml";
    let package = Package::open(Cursor::new(zip_with(&[(name, b"utf8")]))).unwrap();
    assert_eq!(package.read(name).unwrap(), b"utf8");

    let raw_name = b"word/cafX.xml";
    let mut bytes = zip_with(&[("word/cafX.xml", b"cp437")]);
    let offsets: Vec<_> = bytes
        .windows(raw_name.len())
        .enumerate()
        .filter_map(|(offset, window)| (window == raw_name).then_some(offset))
        .collect();
    assert_eq!(offsets.len(), 2);
    for offset in offsets {
        bytes[offset + 8] = 0x82; // CP437 中的带尖音符字母 e。
    }
    let package = Package::open(Cursor::new(bytes)).unwrap();
    assert_eq!(package.read(name).unwrap(), b"cp437");
}

#[test]
fn normalizes_backslashes_and_keeps_the_first_duplicate_part() {
    let bytes = zip_with(&[
        ("word\\document.xml", b"first"),
        ("word/document.xml", b"second"),
    ]);
    let package = Package::open(Cursor::new(bytes)).unwrap();
    assert_eq!(package.read("/word/document.xml").unwrap(), b"first");
}

#[test]
fn lazily_reads_and_caches_parts() {
    let bytes = zip_with(&[
        ("word/document.xml", b"<w:document/>"),
        ("word/media/image1.png", b"not-really-a-png"),
    ]);
    let package = Package::open(Cursor::new(bytes)).unwrap();

    let mut names: Vec<&str> = package.names().collect();
    names.sort_unstable();
    assert_eq!(names, ["word/document.xml", "word/media/image1.png"]);
    assert!(package.contains("/word/document.xml"));
    assert!(!package.contains("word/missing.xml"));

    assert_eq!(package.read("word/document.xml").unwrap(), b"<w:document/>");
    assert_eq!(
        package.read("word/media/image1.png").unwrap(),
        b"not-really-a-png"
    );
    // 再次读取应命中缓存，结果保持稳定。
    assert_eq!(package.read("word/document.xml").unwrap(), b"<w:document/>");
    assert!(package.read("word/missing.xml").is_err());
}

#[test]
fn directory_entries_are_not_parts_and_limits_are_exported() {
    let mut output = Cursor::new(Vec::new());
    let mut writer = ZipWriter::new(&mut output);
    writer
        .add_directory("word/", SimpleFileOptions::default())
        .unwrap();
    writer
        .start_file("word/document.xml", SimpleFileOptions::default())
        .unwrap();
    writer.write_all(b"<w:document/>").unwrap();
    writer.finish().unwrap();

    let package = Package::open(Cursor::new(output.into_inner())).unwrap();
    let names: Vec<&str> = package.names().collect();
    assert_eq!(names, ["word/document.xml"]);

    assert!(MAX_ENTRIES > 0);
    assert_eq!(MAX_XML_BYTES, 16 * 1024 * 1024);
    assert!(MAX_PART_SIZE >= MAX_XML_BYTES as u64);
}

#[test]
fn opens_docx_like_zip_with_directory_entries() {
    let mut output = Cursor::new(Vec::new());
    let mut writer = ZipWriter::new(&mut output);
    writer
        .add_directory("word/", SimpleFileOptions::default())
        .unwrap();
    writer
        .add_directory("_rels/", SimpleFileOptions::default())
        .unwrap();
    writer
        .start_file("[Content_Types].xml", SimpleFileOptions::default())
        .unwrap();
    writer.write_all(b"<Types/>").unwrap();
    writer
        .start_file("word/document.xml", SimpleFileOptions::default())
        .unwrap();
    writer.write_all(b"<w:document/>").unwrap();
    writer.finish().unwrap();

    let package = Package::open(Cursor::new(output.into_inner())).unwrap();
    assert_eq!(package.read("word/document.xml").unwrap(), b"<w:document/>");
}

#[test]
fn parses_opc_content_types_and_relationships() {
    let content_types = br#"<?xml version="1.0"?>
        <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
          <Default Extension="xml" ContentType="application/xml"/>
          <Override PartName="/word/document.xml" ContentType="application/document"/>
        </Types>"#;
    let rels = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
      </Relationships>"#;
    let bytes = zip_with(&[
        ("[Content_Types].xml", content_types),
        ("_rels/.rels", rels),
        ("word/document.xml", b"doc"),
    ]);
    let package = Package::open(Cursor::new(bytes)).unwrap();
    let opc = OpcPackage::open(&package).unwrap();
    assert_eq!(
        opc.content_types().content_type("word/document.xml"),
        Some("application/document")
    );
    assert_eq!(
        opc.relationships("/").unwrap()[0].kind,
        RelationshipType::OfficeDocument
    );
    assert_eq!(
        opc.resolve_relationship("/", "rId1").unwrap(),
        "word/document.xml"
    );
}

#[test]
fn keeps_external_opc_targets_enumerable_and_rejects_them_on_resolve() {
    let rels =
        br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="x" Target="https://example.test/a" TargetMode="External"/>
      </Relationships>"#;
    let bytes = zip_with(&[("_rels/.rels", rels)]);
    let package = Package::open(Cursor::new(bytes)).unwrap();
    let opc = OpcPackage::open(&package).unwrap();
    assert!(opc.relationships("/").unwrap()[0].external);
    assert!(opc.resolve_relationship("/", "rId1").is_err());

    let xml = br#"<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><root>&xxe;</root>"#;
    assert!(ContentTypeMap::parse(xml).is_err());
}

#[test]
fn maps_part_relationships_and_resolves_absolute_targets() {
    let content_types = br#"<Types/>"#;
    let rels = br#"<Relationships>
        <Relationship Id="rId1" Type="x" Target="/word/document.xml"/>
      </Relationships>"#;
    let bytes = zip_with(&[
        ("[Content_Types].xml", content_types),
        ("word/_rels/document.xml.rels", rels),
        ("word/document.xml", b"doc"),
    ]);
    let package = Package::open(Cursor::new(bytes)).unwrap();
    let opc = OpcPackage::open(&package).unwrap();
    assert_eq!(opc.relationships("word/document.xml").unwrap().len(), 1);
    assert_eq!(
        opc.resolve_relationship("/word/document.xml", "rId1")
            .unwrap(),
        "word/document.xml"
    );
}

#[test]
fn parses_odf_manifest_and_rejects_path_escape() {
    let manifest = br#"<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">
      <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>
      <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
    </manifest:manifest>"#;
    let parsed = Manifest::parse(manifest).unwrap();
    assert_eq!(parsed.media_type("content.xml"), Some("text/xml"));

    let unsafe_manifest = br#"<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="../secret" manifest:media-type="x"/></manifest:manifest>"#;
    assert!(Manifest::parse(unsafe_manifest).is_err());
}

#[test]
fn duplicate_manifest_entry_keeps_the_first() {
    let duplicate =
        br#"<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">
      <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/first"/>
      <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/second"/>
    </manifest:manifest>"#;
    let parsed = Manifest::parse(duplicate).unwrap();
    assert_eq!(parsed.media_type("content.xml"), Some("text/first"));
}
