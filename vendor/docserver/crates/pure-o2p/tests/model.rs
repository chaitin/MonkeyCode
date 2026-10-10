use pure_o2p::model::{
    color::Color,
    display_list::{DisplayList, DisplayOp},
    fixed::{FixedDocument, FixedPage},
    flow::{FlowDocument, Paragraph},
    geometry::{Path, Point, Rect, Transform},
    text::{Glyph, GlyphRun},
    units::{emu_to_pt, pct_to_ratio, twip_to_pt, Pt},
    workbook::{WorkbookDocument, Worksheet},
};

fn close(left: f64, right: f64) {
    assert!((left - right).abs() < 1e-9, "{left} != {right}");
}

#[test]
fn converts_common_office_units() {
    close(twip_to_pt(1440), 72.0);
    close(emu_to_pt(914_400), 72.0);
    close(pct_to_ratio(125), 1.25);
    assert_eq!(Pt::from_twips(20), Pt(1.0));
}

#[test]
fn parses_rgb_and_rgba_colors() {
    assert_eq!(
        Color::parse("#336699").unwrap(),
        Color::rgb(0x33, 0x66, 0x99)
    );
    assert_eq!(
        Color::parse("#33669980").unwrap(),
        Color::rgba(0x33, 0x66, 0x99, 0x80)
    );
    assert!(Color::parse("33669").is_err());
}

#[test]
fn composes_affine_transforms_in_order() {
    let transform = Transform::translation(10.0, 20.0).then(Transform::scale(2.0, 3.0));
    assert_eq!(
        transform.apply(Point::new(1.0, 2.0)),
        Point::new(12.0, 26.0)
    );
}

#[test]
fn glyph_run_keeps_cluster_mapping() {
    let run = GlyphRun::new(
        "Test",
        Pt(12.0),
        vec![Glyph::new(10, 4, 6.0), Glyph::new(11, 0, 7.0)],
    );
    assert_eq!(run.glyphs[0].cluster, 4);
    assert_eq!(run.glyphs[1].cluster, 0);
}

#[test]
fn display_list_records_ordered_drawing_operations() {
    let mut list = DisplayList::new(Rect::new(0.0, 0.0, 100.0, 200.0));
    list.save();
    list.transform(Transform::translation(2.0, 3.0));
    list.clip(Rect::new(0.0, 0.0, 50.0, 50.0));
    list.path(Path::rectangle(Rect::new(1.0, 2.0, 3.0, 4.0)));
    list.restore();
    assert!(matches!(list.operations()[0], DisplayOp::Save));
    assert!(matches!(list.operations()[1], DisplayOp::Transform(_)));
    assert!(matches!(list.operations()[2], DisplayOp::Clip(_)));
    assert!(matches!(list.operations()[3], DisplayOp::Path(_)));
    assert!(matches!(list.operations()[4], DisplayOp::Restore));
}

#[test]
fn high_level_documents_keep_separate_domains() {
    let mut flow = FlowDocument::new();
    flow.paragraphs.push(Paragraph::new("text"));
    let mut fixed = FixedDocument::new();
    fixed
        .pages
        .push(FixedPage::new(Rect::new(0.0, 0.0, 10.0, 10.0)));
    let mut workbook = WorkbookDocument::new();
    workbook.sheets.push(Worksheet::new("Sheet1"));

    assert_eq!(flow.paragraphs.len(), 1);
    assert_eq!(fixed.pages.len(), 1);
    assert_eq!(workbook.sheets[0].name, "Sheet1");
}
