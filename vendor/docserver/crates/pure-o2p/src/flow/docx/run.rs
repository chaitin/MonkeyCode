//! DOCX run 文本、字段、公式与符号。

use super::*;

/// 将 OMML 公式转换为近似文本：分数 `(x)/(y)`、上标 `x^2`、下标 `x_i`、
/// 根式 `√(...)`、括号 `(...)`、求和/积分 `Σ`、函数 `f(...)`。
pub(crate) fn omml_to_text(node: &Node<'_, '_>) -> String {
    match local(node) {
        "t" => node.text().unwrap_or_default().to_owned(),
        "r" => node
            .descendants()
            .filter(|child| local(child) == "t" && child.tag_name().namespace() == Some(MATH_NS))
            .filter_map(|child| child.text())
            .collect(),
        "f" => {
            let numerator = omml_child_text(node, "num");
            let denominator = omml_child_text(node, "den");
            format!("({numerator})/({denominator})")
        }
        "sSup" => {
            let base = omml_child_text(node, "e");
            let sup = omml_child_text(node, "sup");
            format!("{}^{}", omml_group(&base), omml_group(&sup))
        }
        "sSub" => {
            let base = omml_child_text(node, "e");
            let sub = omml_child_text(node, "sub");
            format!("{}_{}", omml_group(&base), omml_group(&sub))
        }
        "sSubSup" => {
            let base = omml_child_text(node, "e");
            let sub = omml_child_text(node, "sub");
            let sup = omml_child_text(node, "sup");
            format!(
                "{}_{}^{}",
                omml_group(&base),
                omml_group(&sub),
                omml_group(&sup)
            )
        }
        "rad" => {
            let degree = omml_child_text(node, "deg");
            let base = omml_child_text(node, "e");
            if degree.trim().is_empty() {
                format!("√({base})")
            } else {
                format!("√[{degree}]({base})")
            }
        }
        "d" => {
            let begin = node
                .children()
                .find(|child| local(child) == "dPr")
                .and_then(|properties| properties.children().find(|child| local(child) == "begChr"))
                .and_then(|child| attr(&child, "val"))
                .filter(|value| !value.is_empty())
                .unwrap_or("(")
                .to_owned();
            let end = node
                .children()
                .find(|child| local(child) == "dPr")
                .and_then(|properties| properties.children().find(|child| local(child) == "endChr"))
                .and_then(|child| attr(&child, "val"))
                .filter(|value| !value.is_empty())
                .unwrap_or(")")
                .to_owned();
            let contents = node
                .children()
                .filter(|child| local(child) == "e")
                .map(|child| omml_to_text(&child))
                .collect::<String>();
            format!("{begin}{contents}{end}")
        }
        "nary" => {
            let chr = node
                .children()
                .find(|child| local(child) == "naryPr")
                .and_then(|properties| properties.children().find(|child| local(child) == "chr"))
                .and_then(|child| attr(&child, "val"))
                .filter(|value| !value.is_empty())
                .unwrap_or("∑")
                .to_owned();
            let sub = omml_child_text(node, "sub");
            let sup = omml_child_text(node, "sup");
            let body = omml_child_text(node, "e");
            format!("{chr}{}{}{body}", omml_group(&sub), omml_group(&sup))
        }
        "func" => {
            let name = omml_child_text(node, "fName");
            let body = omml_child_text(node, "e");
            format!("{name}({body})")
        }
        // oMath/oMathPara/groupChr/box/bar/lim 等结构递归拼接。
        _ => node
            .children()
            .filter(|child| child.is_element())
            .map(|child| omml_to_text(&child))
            .collect(),
    }
}

pub(crate) fn omml_child_text(node: &Node<'_, '_>, name: &str) -> String {
    node.children()
        .find(|child| local(child) == name)
        .map(|child| omml_to_text(&child))
        .unwrap_or_default()
}

pub(crate) fn omml_group(value: &str) -> String {
    if value.chars().count() > 1 {
        format!("({value})")
    } else {
        value.to_owned()
    }
}

pub(crate) fn collect_docx_run_text(run: &Node<'_, '_>) -> String {
    run.descendants()
        .filter(|node| node.ancestors().find(|parent| local(parent) == "r") == Some(*run))
        .filter_map(|node| {
            if local(&node) == "t" {
                node.text().map(str::to_owned)
            } else if local(&node) == "tab" {
                Some("\t".to_owned())
            } else if local(&node) == "br" {
                Some(match attr(&node, "type").unwrap_or("textWrapping") {
                    "page" => "\u{000c}".to_owned(),
                    "column" => "\u{000b}".to_owned(),
                    _ => "\n".to_owned(),
                })
            } else if local(&node) == "cr" {
                Some("\n".to_owned())
            } else if local(&node) == "noBreakHyphen" {
                Some("\u{2011}".to_owned())
            } else if local(&node) == "softHyphen" {
                Some("\u{00ad}".to_owned())
            } else if local(&node) == "sym" {
                let code = attr(&node, "char")
                    .and_then(|value| u32::from_str_radix(value.trim_start_matches("0x"), 16).ok());
                let font = attr(&node, "font").unwrap_or("");
                match code {
                    Some(code) => symbol_to_unicode(font, code)
                        .or_else(|| char::from_u32(code))
                        .map(|value| value.to_string()),
                    None => None,
                }
            } else if local(&node) == "footnoteReference" || local(&node) == "endnoteReference" {
                attr(&node, "id").map(|value| format!("[{value}]"))
            } else if local(&node) == "commentReference" {
                // 批注在正文对应位置插入可见标记。
                attr(&node, "id").map(|value| format!("[{value}]"))
            } else {
                None
            }
        })
        .collect()
}

/// `w:sym@w:font/@w:char` 符号字体到 Unicode 的映射（PUA `F0xx`）。
/// 覆盖常用 Wingdings/Wingdings 2/Webdings/Symbol 符号；未知返回 None。
pub(crate) fn symbol_to_unicode(font: &str, code: u32) -> Option<char> {
    let c = if (0xF020..=0xF0FF).contains(&code) {
        code - 0xF000
    } else {
        code
    };
    let key = font.trim().to_ascii_lowercase();
    match key.as_str() {
        "symbol" => match c {
            0xB7 => Some('•'),
            0xD7 => Some('×'),
            0xB8 => Some('÷'),
            0xAE => Some('→'),
            0xAC => Some('←'),
            0xAD => Some('↑'),
            0xAF => Some('↓'),
            0x22 => Some('∀'),
            0xB3 => Some('≥'),
            0xA3 => Some('≤'),
            _ => char::from_u32(c).filter(|ch| !ch.is_control()),
        },
        "wingdings 2" | "wingdings2" => match c {
            0x52 | 0xF0 => Some('☑'),
            0x53 => Some('☒'),
            0xA8 => Some('☐'),
            0x50 => Some('■'),
            0x51 => Some('□'),
            0x6F => Some('⭘'),
            0x40 => Some('✓'),
            _ => None,
        },
        "wingdings" => match c {
            0xA8 => Some('☐'),
            0xFE => Some('☑'),
            0xFC => Some('✓'),
            0xFD => Some('✗'),
            0xD8 => Some('➢'),
            0xE0 => Some('✆'),
            0xA7 => Some('▪'),
            0x6C => Some('●'),
            0x4A => Some('☺'),
            0x4B => Some('☹'),
            _ => None,
        },
        "wingdings 3" | "wingdings3" => match c {
            0x61 | 0x62 | 0x6B | 0x74 => Some('➔'),
            _ => None,
        },
        "webdings" => match c {
            0x21 => Some('✈'),
            0x22 => Some('★'),
            0x6E => Some('■'),
            0x6F => Some('●'),
            0x3A => Some('▬'),
            _ => None,
        },
        _ => None,
    }
}

pub(crate) fn parse_docx_fields(node: &Node<'_, '_>) -> Vec<FlowField> {
    let mut result = Vec::new();
    for field in node
        .descendants()
        .filter(|child| local(child) == "fldSimple")
    {
        result.push(FlowField {
            code: attr(&field, "instr")
                .unwrap_or_default()
                .trim()
                .to_ascii_uppercase(),
            cached: field
                .descendants()
                .filter(|child| local(child) == "t")
                .filter_map(|child| child.text())
                .collect(),
            target: None,
        });
    }

    let mut current: Option<(String, String, bool)> = None;
    for child in node.descendants().filter(|child| {
        !child
            .ancestors()
            .any(|ancestor| local(&ancestor) == "fldSimple")
    }) {
        match local(&child) {
            "fldChar" if attr(&child, "fldCharType") == Some("begin") => {
                current = Some((String::new(), String::new(), false));
            }
            "instrText" => {
                if let Some((code, _, _)) = current.as_mut() {
                    code.push_str(child.text().unwrap_or_default());
                }
            }
            "fldChar" if attr(&child, "fldCharType") == Some("separate") => {
                if let Some((_, _, separated)) = current.as_mut() {
                    *separated = true;
                }
            }
            "t" => {
                if let Some((_, cached, separated)) = current.as_mut() {
                    if *separated {
                        cached.push_str(child.text().unwrap_or_default());
                    }
                }
            }
            "fldChar" if attr(&child, "fldCharType") == Some("end") => {
                if let Some((code, cached, _)) = current.take() {
                    result.push(FlowField {
                        code: code.trim().to_ascii_uppercase(),
                        cached,
                        target: None,
                    });
                }
            }
            _ => {}
        }
    }
    result
}

pub(crate) fn parse_docx_bookmarks(node: &Node<'_, '_>) -> HashMap<String, String> {
    let mut result = HashMap::new();
    let mut active: Option<(String, String)> = None;
    for child in node.descendants().filter(|child| child.is_element()) {
        match local(&child) {
            "bookmarkStart" => {
                if let Some((name, text)) = active.take() {
                    result.insert(name, text);
                }
                active = attr(&child, "name").map(|name| (name.to_owned(), String::new()));
            }
            "bookmarkEnd" => {
                if let Some((name, text)) = active.take() {
                    result.insert(name, text);
                }
            }
            "t" => {
                if let Some((_, text)) = active.as_mut() {
                    text.push_str(child.text().unwrap_or_default());
                }
            }
            _ => {}
        }
    }
    if let Some((name, text)) = active {
        result.insert(name, text);
    }
    result
}
