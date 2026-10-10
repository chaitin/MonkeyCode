use crate::diagnostics::ConvertError;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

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
    reader.config_mut().trim_text(true);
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
            Ok(Event::Text(_)) | Ok(Event::Comment(_)) | Ok(Event::CData(_)) => {}
            Ok(Event::Decl(_)) | Ok(Event::PI(_)) => {}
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
