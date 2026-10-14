use crate::diagnostics::ConvertError;
use quick_xml::events::{BytesStart, BytesText, Event};

/// Preserve the pre-0.38 text boundaries: references belong to their surrounding
/// text, and whitespace is trimmed before (not after) entity decoding.
pub(crate) struct Reader<'a> {
    input: &'a [u8],
    inner: quick_xml::Reader<&'a [u8]>,
    pending: Option<(u64, Result<Event<'a>, quick_xml::Error>)>,
}

impl<'a> Reader<'a> {
    pub(crate) fn from_reader(input: &'a [u8]) -> Self {
        Self {
            input,
            inner: quick_xml::Reader::from_reader(input),
            pending: None,
        }
    }

    pub(crate) fn read_event_into(
        &mut self,
        _buffer: &mut Vec<u8>,
    ) -> Result<Event<'a>, quick_xml::Error> {
        loop {
            let (start, event) = self
                .pending
                .take()
                .unwrap_or_else(|| (self.inner.buffer_position(), self.inner.read_event()));
            match event? {
                Event::Text(_) | Event::GeneralRef(_) => {
                    let mut end = self.inner.buffer_position();
                    loop {
                        let next = self.inner.read_event();
                        if matches!(next, Ok(Event::Text(_) | Event::GeneralRef(_))) {
                            end = self.inner.buffer_position();
                        } else {
                            self.pending = Some((end, next));
                            break;
                        }
                    }
                    let raw = &self.input[start as usize..end as usize];
                    let start = raw
                        .iter()
                        .position(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
                        .unwrap_or(raw.len());
                    let end = raw
                        .iter()
                        .rposition(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
                        .map_or(start, |i| i + 1);
                    let raw = &raw[start..end];
                    if raw.is_empty() {
                        continue;
                    }
                    return Ok(Event::Text(BytesText::from_escaped(
                        self.inner.decoder().decode(raw)?,
                    )));
                }
                event => return Ok(event),
            }
        }
    }
}

pub(crate) fn unescape_text(text: &BytesText<'_>) -> Result<String, quick_xml::Error> {
    let decoded = text.decode()?;
    Ok(quick_xml::escape::unescape(&decoded)?.into_owned())
}

/// roxmltree / quick-xml 主路径共享的 XML 输入大小上限（16 MiB）。
///
/// `package` 内的 OPC/ODF 解析直接使用它；`flow` 与 `workbook` 的 XML
/// 读取路径也应复用 `crate::package::MAX_XML_BYTES`，避免各自维护魔数。
pub const MAX_XML_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const MAX_XML_DEPTH: usize = 128;

pub(crate) fn parse<F>(input: &[u8], mut on_element: F) -> Result<(), ConvertError>
where
    F: FnMut(&BytesStart<'_>, bool) -> Result<(), ConvertError>,
{
    if input.len() > MAX_XML_BYTES {
        return Err(invalid("XML document exceeds the size limit"));
    }
    let mut reader = Reader::from_reader(input);
    let mut buffer = Vec::new();
    let mut depth = 0usize;
    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(element)) => {
                depth += 1;
                if depth > MAX_XML_DEPTH {
                    return Err(invalid("XML document exceeds the nesting limit"));
                }
                on_element(&element, false)?;
            }
            Ok(Event::Empty(element)) => on_element(&element, true)?,
            Ok(Event::End(_)) => {
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| invalid("unbalanced XML"))?
            }
            Ok(Event::Text(text)) => {
                // Reader 已合并实体事件；即使调用方只关心元素，也必须校验文本中的实体。
                unescape_text(&text)
                    .map_err(|error| invalid(format!("invalid XML text: {error}")))?;
            }
            Ok(Event::Comment(_)) | Ok(Event::CData(_)) => {}
            Ok(Event::Decl(_)) | Ok(Event::PI(_)) => {}
            Ok(Event::GeneralRef(_)) => unreachable!("Reader merges references into text"),
            Ok(Event::DocType(_)) => {
                return Err(invalid("DTD and entity references are not allowed"));
            }
            Ok(Event::Eof) => {
                if depth != 0 {
                    return Err(invalid("unclosed XML element"));
                }
                return Ok(());
            }
            Err(error) => return Err(invalid(format!("invalid XML: {error}"))),
        }
        buffer.clear();
    }
}

pub(crate) fn local_name(name: &[u8]) -> &[u8] {
    name.rsplit(|byte| *byte == b':').next().unwrap_or(name)
}

pub(crate) fn attribute(
    element: &BytesStart<'_>,
    name: &[u8],
) -> Result<Option<String>, ConvertError> {
    for item in element.attributes().with_checks(true) {
        let attribute = item.map_err(|error| invalid(format!("invalid XML attribute: {error}")))?;
        if local_name(attribute.key.as_ref()) == name {
            let value = attribute
                .unescape_value()
                .map_err(|error| invalid(format!("invalid XML attribute value: {error}")))?;
            return Ok(Some(value.into_owned()));
        }
    }
    Ok(None)
}

pub(crate) fn invalid(message: impl Into<String>) -> ConvertError {
    ConvertError::InvalidInput(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_references_preserve_boundaries_and_single_decoding() {
        let mut reader = Reader::from_reader(
            b"<t>  A &amp; B &lt;&gt;&quot;&apos; &#65;&#x1F600; &amp;lt; &#32; </t>",
        );
        let mut buffer = Vec::new();
        assert!(matches!(
            reader.read_event_into(&mut buffer).unwrap(),
            Event::Start(_)
        ));
        let Event::Text(text) = reader.read_event_into(&mut buffer).unwrap() else {
            panic!("expected merged text")
        };
        assert_eq!(
            unescape_text(&text).unwrap(),
            "A & B <>\"' A\u{1f600} &lt;  "
        );
        assert!(matches!(
            reader.read_event_into(&mut buffer).unwrap(),
            Event::End(_)
        ));
        assert!(matches!(
            reader.read_event_into(&mut buffer).unwrap(),
            Event::Eof
        ));
    }

    #[test]
    fn references_do_not_merge_across_markup_or_decode_cdata() {
        let mut reader = Reader::from_reader(b"<t>&amp;<!--c-->&lt;<![CDATA[&amp;]]>&#32;</t>");
        let mut buffer = Vec::new();
        let mut texts = Vec::new();
        loop {
            match reader.read_event_into(&mut buffer).unwrap() {
                Event::Text(text) => texts.push(unescape_text(&text).unwrap()),
                Event::CData(text) => assert_eq!(text.as_ref(), b"&amp;"),
                Event::Eof => break,
                Event::GeneralRef(_) => panic!("unmerged reference"),
                _ => {}
            }
        }
        assert_eq!(texts, ["&", "<", " "]);
    }

    #[test]
    fn parser_accepts_builtin_references_but_rejects_dtd_and_custom_entities() {
        for input in [
            "<root>A &amp; B &#65; &#x4E2D; &#x1F600;</root>",
            "<root>&amp;custom; &amp;lt;</root>",
            "<root><![CDATA[&custom;]]></root>",
        ] {
            assert!(parse(input.as_bytes(), |_, _| Ok(())).is_ok(), "{input}");
        }
        for input in [
            "<root>&custom;</root>",
            "<root>&#0;</root>",
            "<root>&#x110000;</root>",
            "<!DOCTYPE root [<!ENTITY custom 'secret'>]><root>&custom;</root>",
            "<!DOCTYPE root SYSTEM 'file:///not-read'><root/>",
        ] {
            assert!(parse(input.as_bytes(), |_, _| Ok(())).is_err(), "{input}");
        }
    }

    #[test]
    fn parser_keeps_size_depth_and_markup_limits() {
        assert!(parse(&vec![b' '; MAX_XML_BYTES + 1], |_, _| Ok(())).is_err());
        let at_limit = format!(
            "{}{}",
            "<r>".repeat(MAX_XML_DEPTH),
            "</r>".repeat(MAX_XML_DEPTH)
        );
        assert!(parse(at_limit.as_bytes(), |_, _| Ok(())).is_ok());
        let too_deep = format!("<r>{at_limit}</r>");
        assert!(parse(too_deep.as_bytes(), |_, _| Ok(())).is_err());
        for input in ["<root>", "<root></other>", "<root>&amp</root>"] {
            assert!(parse(input.as_bytes(), |_, _| Ok(())).is_err(), "{input}");
        }
    }

    #[test]
    fn invalid_references_still_fail_text_decoding() {
        for input in ["<t>A &unknown; B</t>", "<t>&#0;</t>", "<t>&#x110000;</t>"] {
            let mut reader = Reader::from_reader(input.as_bytes());
            let mut buffer = Vec::new();
            reader.read_event_into(&mut buffer).unwrap();
            let Event::Text(text) = reader.read_event_into(&mut buffer).unwrap() else {
                panic!("expected text")
            };
            assert!(unescape_text(&text).is_err(), "{input}");
        }
    }
}
