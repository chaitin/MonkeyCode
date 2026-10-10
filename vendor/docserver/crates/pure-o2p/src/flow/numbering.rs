//! 编号定义与数字/项目符号格式。

use super::*;

#[derive(Debug, Clone, Default)]
pub(crate) struct DocxNumbering {
    abstract_nums: HashMap<i64, HashMap<usize, DocxLevel>>,
    nums: HashMap<i64, DocxNum>,
}

#[derive(Debug, Clone)]
pub(crate) struct DocxNum {
    abstract_num_id: i64,
    start_overrides: HashMap<usize, i64>,
}

#[derive(Debug, Clone)]
pub(crate) struct DocxLevel {
    start: i64,
    format: String,
    text: String,
    left_indent: Option<f64>,
    hanging: Option<f64>,
    run: FlowRun,
    suffix: String,
}

#[derive(Debug, Default)]
pub(crate) struct DocxListCounters {
    values: HashMap<(i64, usize), i64>,
    previous_levels: HashMap<i64, usize>,
}

pub(crate) fn parse_numbering(text: &str) -> DocxNumbering {
    let Ok(xml) = Document::parse(text) else {
        return DocxNumbering::default();
    };
    let mut numbering = DocxNumbering::default();
    for abstract_node in xml
        .descendants()
        .filter(|node| local(node) == "abstractNum")
    {
        let Some(abstract_id) =
            attr(&abstract_node, "abstractNumId").and_then(|value| value.parse().ok())
        else {
            continue;
        };
        let levels = abstract_node
            .children()
            .filter(|node| local(node) == "lvl")
            .filter_map(|level| {
                let ilvl = attr(&level, "ilvl").and_then(|value| value.parse().ok())?;
                let paragraph_properties = level.children().find(|node| local(node) == "pPr");
                let indentation = paragraph_properties
                    .and_then(|properties| properties.children().find(|node| local(node) == "ind"));
                Some((
                    ilvl,
                    DocxLevel {
                        start: level
                            .children()
                            .find(|node| local(node) == "start")
                            .and_then(|node| attr(&node, "val"))
                            .and_then(|value| value.parse().ok())
                            .unwrap_or(1),
                        format: level
                            .children()
                            .find(|node| local(node) == "numFmt")
                            .and_then(|node| attr(&node, "val"))
                            .unwrap_or("decimal")
                            .to_owned(),
                        text: level
                            .children()
                            .find(|node| local(node) == "lvlText")
                            .and_then(|node| attr(&node, "val"))
                            .unwrap_or("")
                            .to_owned(),
                        left_indent: indentation.and_then(|node| twips_attr(&node, "left")),
                        hanging: indentation.and_then(|node| twips_attr(&node, "hanging")),
                        run: {
                            let mut run = FlowRun::default();
                            if let Some(props) = level.children().find(|n| local(n) == "rPr") {
                                apply_run_properties(props, &mut run);
                            }
                            run
                        },
                        suffix: match level
                            .children()
                            .find(|n| local(n) == "suff")
                            .and_then(|n| attr(&n, "val"))
                        {
                            Some("space") => " ",
                            Some("nothing") => "",
                            _ => "\t",
                        }
                        .into(),
                    },
                ))
            })
            .collect();
        numbering.abstract_nums.insert(abstract_id, levels);
    }
    for num_node in xml.descendants().filter(|node| local(node) == "num") {
        let Some(num_id) = attr(&num_node, "numId").and_then(|value| value.parse().ok()) else {
            continue;
        };
        let Some(abstract_num_id) = num_node
            .children()
            .find(|node| local(node) == "abstractNumId")
            .and_then(|node| attr(&node, "val"))
            .and_then(|value| value.parse().ok())
        else {
            continue;
        };
        let mut start_overrides = HashMap::new();
        for override_node in num_node
            .children()
            .filter(|node| local(node) == "lvlOverride")
        {
            let Some(ilvl) = attr(&override_node, "ilvl").and_then(|value| value.parse().ok())
            else {
                continue;
            };
            if let Some(start) = override_node
                .children()
                .find(|node| local(node) == "startOverride")
                .and_then(|node| attr(&node, "val"))
                .and_then(|value| value.parse().ok())
            {
                start_overrides.insert(ilvl, start);
            }
        }
        numbering.nums.insert(
            num_id,
            DocxNum {
                abstract_num_id,
                start_overrides,
            },
        );
    }
    numbering
}

#[allow(dead_code)]
pub(crate) fn apply_docx_numbering(
    node: &Node<'_, '_>,
    numbering: Option<&DocxNumbering>,
    counters: &mut DocxListCounters,
    paragraph: &mut FlowParagraph,
) {
    apply_docx_numbering_with(node, numbering, counters, paragraph, None);
}

/// 解析段落的编号定义。`numPr` 可直接写在段落 `pPr`，也可来自段落样式（`w:pStyle`）链，
/// 后者由 `fallback` 传入（`styles.xml` 中 heading 等多级编号常定义在样式里）。
pub(crate) fn apply_docx_numbering_with(
    node: &Node<'_, '_>,
    numbering: Option<&DocxNumbering>,
    counters: &mut DocxListCounters,
    paragraph: &mut FlowParagraph,
    fallback: Option<(i64, usize)>,
) {
    let Some(numbering) = numbering else { return };
    let inline = node
        .children()
        .find(|child| local(child) == "pPr")
        .and_then(|properties| properties.children().find(|child| local(child) == "numPr"))
        .and_then(|num_properties| {
            let num_id = num_properties
                .children()
                .find(|child| local(child) == "numId")
                .and_then(|child| attr(&child, "val"))
                .and_then(|value| value.parse().ok())?;
            let level = num_properties
                .children()
                .find(|child| local(child) == "ilvl")
                .and_then(|child| attr(&child, "val"))
                .and_then(|value| value.parse().ok())
                .unwrap_or(0);
            Some((num_id, level))
        });
    let Some((num_id, level)) = inline.or(fallback) else {
        return;
    };
    // `numId=0` 表示「无列表」：段落在样式链里带 `w:numPr` 但取消编号，此时
    // 编号级别的缩进被清空（左缩进/首行/悬挂都归 0），不能继承基础样式的缩进
    // （Word/LO 行为，如大纲标题基于带 `w:ind` 的 Normal 时仍顶格）。
    if num_id == 0 {
        paragraph.list_label = None;
        paragraph.list_level = 0;
        paragraph.list_kind = ListKind::None;
        paragraph.left_indent = 0.0;
        paragraph.hanging_indent = 0.0;
        paragraph.first_line_indent = 0.0;
        paragraph.left_chars = None;
        paragraph.hanging_chars = None;
        paragraph.first_line_chars = None;
        return;
    }
    let Some(num) = numbering.nums.get(&num_id) else {
        return;
    };
    let Some(level_definition) = numbering
        .abstract_nums
        .get(&num.abstract_num_id)
        .and_then(|levels| levels.get(&level))
    else {
        return;
    };

    if counters
        .previous_levels
        .get(&num_id)
        .is_some_and(|previous| level < *previous)
    {
        counters
            .values
            .retain(|(candidate_num_id, candidate_level), _| {
                *candidate_num_id != num_id || *candidate_level <= level
            });
    }
    let key = (num_id, level);
    let value = match counters.values.get(&key).copied() {
        Some(value) => value + 1,
        None => num
            .start_overrides
            .get(&level)
            .copied()
            .unwrap_or(level_definition.start),
    };
    counters.values.insert(key, value);
    counters.previous_levels.insert(num_id, level);

    let label = render_list_label(
        &level_definition.text,
        level_definition,
        level,
        num,
        &numbering.abstract_nums,
        counters,
        num_id,
    );
    paragraph.list_label = (!label.is_empty()).then_some(label);
    paragraph.list_level = level;
    paragraph.list_kind = if level_definition.format == "bullet" {
        ListKind::Bullet
    } else if level_definition.format == "none" {
        ListKind::None
    } else {
        ListKind::Ordered
    };
    paragraph.list_run = level_definition.run.clone();
    paragraph.list_suffix = level_definition.suffix.clone();
    // 编号标签未指定字符属性时，继承段落首个 run 的字体/字号/颜色
    // （Word：标签与正文同字体，除非编号/段落标记 rPr 另指定）。
    if let Some(first) = paragraph.runs.first() {
        if paragraph.list_run.font_family.is_none() {
            paragraph.list_run.font_family = first.font_family.clone();
        }
        if paragraph.list_run.font_size.is_none() {
            paragraph.list_run.font_size = first.font_size;
        }
        if paragraph.list_run.color.is_none() {
            paragraph.list_run.color = first.color;
        }
    }
    if let Some(left) = level_definition.left_indent {
        paragraph.left_indent = left;
    }
    if let Some(hanging) = level_definition.hanging {
        paragraph.hanging_indent = hanging;
        paragraph.first_line_indent = 0.0;
        paragraph.first_line_chars = None;
        paragraph.hanging_chars = None;
    }
    // Direct paragraph properties have priority over numbering properties.
    if let Some(properties) = node.children().find(|child| local(child) == "pPr") {
        // 编号标签的字符格式：编号 level 的 rPr 优先级最低，段落标记 rPr
        // （`w:pPr/w:rPr`）的**粗体/斜体/字号**应覆盖它（Word 行为，如标题 3 的
        // `<w:b/>` 被段落标记的 `<w:b w:val="0"/>` 覆盖）。字体不覆盖，保留级别
        // rPr 的符号字体（如 Wingdings）。
        if let Some(mark) = properties.children().find(|child| local(child) == "rPr") {
            for child in mark.children() {
                match local(&child) {
                    "b" => {
                        paragraph.list_run.bold =
                            Some(!matches!(attr(&child, "val"), Some("0" | "false" | "off")))
                    }
                    "i" => {
                        paragraph.list_run.italic =
                            Some(!matches!(attr(&child, "val"), Some("0" | "false" | "off")))
                    }
                    "sz" => {
                        if let Some(value) = attr(&child, "val").and_then(|v| v.parse::<f64>().ok())
                        {
                            paragraph.list_run.font_size = Some(value / 2.0);
                        }
                    }
                    _ => {}
                }
            }
        }
        apply_paragraph_properties(&properties, paragraph);
    }
}

pub(crate) fn render_list_label(
    template: &str,
    level_definition: &DocxLevel,
    level: usize,
    num: &DocxNum,
    abstract_nums: &HashMap<i64, HashMap<usize, DocxLevel>>,
    counters: &DocxListCounters,
    num_id: i64,
) -> String {
    if level_definition.format == "bullet" {
        return template.to_owned();
    }
    let mut label = template.to_owned();
    for placeholder_level in 1..=level + 1 {
        let placeholder = format!("%{placeholder_level}");
        let value = counters
            .values
            .get(&(num_id, placeholder_level - 1))
            .copied()
            .unwrap_or_else(|| {
                abstract_nums
                    .get(&num.abstract_num_id)
                    .and_then(|levels| levels.get(&(placeholder_level - 1)))
                    .map(|definition| definition.start)
                    .unwrap_or(1)
            });
        // Word/LibreOffice 在同一 lvlText 内对所有占位符使用**当前层级**的数字格式
        // （如 lvl0=汉字、lvl1="%1.%2" 仍渲染为 "2.1" 而非 "二.1"）。
        label = label.replace(
            &placeholder,
            &format_list_value(value, &level_definition.format),
        );
    }
    label
}

pub(crate) fn format_list_value(value: i64, format: &str) -> String {
    format_number(value, format)
}

/// `w:numFmt`/`w:pgNumType@fmt` 的编号生成统一入口。
pub(crate) fn format_number(value: i64, format: &str) -> String {
    let v = value.max(0);
    match format {
        "lowerLetter" => alphabetic_number(v, b'a'),
        "upperLetter" => alphabetic_number(v, b'A'),
        "lowerRoman" => roman_number(v).to_lowercase(),
        "upperRoman" => roman_number(v),
        "decimalZero" => format!("{:02}", v),
        "decimalFullWidth" | "decimalFullWidth2" => v
            .to_string()
            .chars()
            .map(|c| {
                if c.is_ascii_digit() {
                    char::from_u32(0xFF10 + (c as u32 - '0' as u32)).unwrap_or(c)
                } else {
                    c
                }
            })
            .collect(),
        "decimalHalfWidth" => v.to_string(),
        "chineseCounting"
        | "chineseCountingThousand"
        | "japaneseCounting"
        | "taiwaneseCounting"
        | "taiwaneseCountingThousand"
        | "taiwaneseDigital"
        | "japaneseDigitalTenThousand"
        | "ideographDigital" => chinese_number(
            v,
            &['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'],
            &["", "十", "百", "千"],
            &["万", "亿", "兆"],
        ),
        "chineseLegalSimplified" => chinese_number(
            v,
            &['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'],
            &["", "拾", "佰", "仟"],
            &["万", "亿", "兆"],
        ),
        "ideographLegalTraditional" => chinese_number(
            v,
            &['零', '壹', '貳', '參', '肆', '伍', '陸', '柒', '捌', '玖'],
            &["", "拾", "佰", "仟"],
            &["萬", "億", "兆"],
        ),
        "ideographTraditional" => cycle_symbol(v, "甲乙丙丁戊己庚辛壬癸"),
        "ideographZodiac" | "ideographZodiacTraditional" => {
            cycle_symbol(v, "子丑寅卯辰巳午未申酉戌亥")
        }
        "decimalEnclosedCircle" | "decimalEnclosedCircleChinese" | "ideographEnclosedCircle" => {
            enclosed_circle(v)
        }
        "decimalEnclosedParen" => enclosed_table(v, 0x2474, 20),
        "decimalEnclosedFullstop" => enclosed_table(v, 0x2488, 20),
        "ordinal" => ordinal_english(v),
        "cardinalText" => cardinal_english(v),
        "ordinalText" => ordinal_text_english(v),
        "numberInDash" => format!("- {v} -"),
        "hex" => format!("{:X}", v),
        "ganada" => cycle_symbol(v, "가나다라마바사아자차카타파하"),
        "chosung" => cycle_symbol(v, "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ"),
        "koreanCounting" | "koreanDigital" | "koreanDigital2" | "koreanLegal" => korean_number(v),
        "russianLower" => alphabetic_unicode(v, 'а'),
        "russianUpper" => alphabetic_unicode(v, 'А'),
        "thaiLetters" => thai_letters(v),
        "thaiNumbers" | "thaiCounting" => thai_numbers(v),
        "hindiNumbers" | "hindiCounting" => devanagari_numbers(v),
        "hindiVowels" => cycle_symbol(v, "अआइईउऊऋएऐओऔ"),
        "hindiConsonants" => cycle_symbol(v, "कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसह"),
        "arabicAlpha" => cycle_symbol(v, "ابتثجحخدذرزسشصضطظعغفقكلمنهوي"),
        "arabicAbjad" => cycle_symbol(v, "ابجدهوزحطيكلمنسعفصقرشتثخذضظغ"),
        "hebrew1" => hebrew_number(v),
        "hebrew2" => alphabetic_unicode(v, 'א'),
        "vietnameseCounting" | "bahtText" | "dollarText" | "custom" | "chicago" | "bullet"
        | "none" | "decimal" => v.to_string(),
        _ => v.to_string(),
    }
}

/// 循环取符号表（天干/地支/韩文字母等），超出部分回退十进制。
pub(crate) fn cycle_symbol(value: i64, symbols: &str) -> String {
    if value < 1 {
        return value.to_string();
    }
    let chars: Vec<char> = symbols.chars().collect();
    if chars.is_empty() {
        return value.to_string();
    }
    let index = ((value - 1) as usize) % chars.len();
    if value as usize > chars.len() {
        return value.to_string();
    }
    chars[index].to_string()
}

/// ①-⑳；1-20 之外回退十进制。
pub(crate) fn enclosed_circle(value: i64) -> String {
    enclosed_table(value, 0x2460, 20)
}

pub(crate) fn enclosed_table(value: i64, base: u32, max: i64) -> String {
    if (1..=max).contains(&value) {
        char::from_u32(base + (value as u32 - 1))
            .map(|c| c.to_string())
            .unwrap_or_else(|| value.to_string())
    } else {
        value.to_string()
    }
}

/// 汉字数字（含万/亿/兆权位与省略规则）。
pub(crate) fn chinese_number(
    value: i64,
    digits: &[char; 10],
    units: &[&str; 4],
    big: &[&str; 3],
) -> String {
    if value <= 0 {
        return value.to_string();
    }
    if value < 10 {
        return digits[value as usize].to_string();
    }
    let mut sections = Vec::new();
    let mut n = value;
    while n > 0 {
        sections.push(n % 10_000);
        n /= 10_000;
    }
    let mut result = String::new();
    for (index, &section) in sections.iter().enumerate().rev() {
        if section == 0 {
            if !result.is_empty() && !result.ends_with('零') {
                result.push('零');
            }
            continue;
        }
        if index < sections.len() - 1
            && section < 1000
            && !result.is_empty()
            && !result.ends_with('零')
        {
            result.push('零');
        }
        result.push_str(&chinese_section(section, digits, units));
        if index > 0 {
            result.push_str(big[index - 1]);
        }
    }
    // 10-19 习惯写作 十、十一（不写 一十）。
    if sections.len() == 1 && (10..20).contains(&value) {
        let prefix = digits[1].to_string();
        if let Some(stripped) = result.strip_prefix(&prefix) {
            return stripped.to_owned();
        }
    }
    result
}

pub(crate) fn chinese_section(section: i64, digits: &[char; 10], units: &[&str; 4]) -> String {
    let mut s = String::new();
    let mut zero_pending = false;
    let mut unit_pos = 0;
    let mut n = section;
    while n > 0 {
        let d = (n % 10) as usize;
        if d == 0 {
            if !s.is_empty() {
                zero_pending = true;
            }
        } else {
            if zero_pending {
                s.insert(0, '零');
                zero_pending = false;
            }
            let mut part = String::new();
            part.push(digits[d]);
            part.push_str(units[unit_pos]);
            s.insert_str(0, &part);
        }
        n /= 10;
        unit_pos += 1;
    }
    s
}

pub(crate) fn ordinal_english(value: i64) -> String {
    let v = value.max(0);
    let suffix = if (11..=13).contains(&(v % 100)) {
        "th"
    } else {
        match v % 10 {
            1 => "st",
            2 => "nd",
            3 => "rd",
            _ => "th",
        }
    };
    format!("{v}{suffix}")
}

pub(crate) fn cardinal_english(value: i64) -> String {
    let v = value.max(0);
    const ONES: [&str; 20] = [
        "Zero",
        "One",
        "Two",
        "Three",
        "Four",
        "Five",
        "Six",
        "Seven",
        "Eight",
        "Nine",
        "Ten",
        "Eleven",
        "Twelve",
        "Thirteen",
        "Fourteen",
        "Fifteen",
        "Sixteen",
        "Seventeen",
        "Eighteen",
        "Nineteen",
    ];
    const TENS: [&str; 10] = [
        "", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety",
    ];
    if v < 20 {
        return ONES[v as usize].to_owned();
    }
    if v < 100 {
        let t = TENS[(v / 10) as usize];
        return if v % 10 == 0 {
            t.to_owned()
        } else {
            format!("{t}-{}", ONES[(v % 10) as usize])
        };
    }
    if v < 1000 {
        let head = format!("{} Hundred", ONES[(v / 100) as usize]);
        return if v % 100 == 0 {
            head
        } else {
            format!("{head} {}", cardinal_english(v % 100))
        };
    }
    v.to_string()
}

pub(crate) fn ordinal_text_english(value: i64) -> String {
    let v = value.max(0);
    match v {
        1 => "First".into(),
        2 => "Second".into(),
        3 => "Third".into(),
        4 => "Fourth".into(),
        5 => "Fifth".into(),
        6 => "Sixth".into(),
        7 => "Seventh".into(),
        8 => "Eighth".into(),
        9 => "Ninth".into(),
        10 => "Tenth".into(),
        11 => "Eleventh".into(),
        12 => "Twelfth".into(),
        _ => format!("{}th", cardinal_english(v)),
    }
}

pub(crate) fn korean_number(value: i64) -> String {
    if value <= 0 {
        return value.to_string();
    }
    let digits = ['일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
    if value < 10 {
        return digits[(value - 1) as usize].to_string();
    }
    if value == 10 {
        return "십".into();
    }
    if value < 20 {
        return format!("십{}", digits[(value - 11) as usize]);
    }
    value.to_string()
}

pub(crate) fn thai_letters(value: i64) -> String {
    if value < 1 {
        return value.to_string();
    }
    let letters: Vec<char> = "กขฃคฅฆงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรลวศษสหฬอฮ"
        .chars()
        .collect();
    if value as usize > letters.len() {
        return value.to_string();
    }
    letters[(value - 1) as usize].to_string()
}

pub(crate) fn thai_numbers(value: i64) -> String {
    if value < 0 {
        return value.to_string();
    }
    const THAI: [char; 10] = ['๐', '๑', '๒', '๓', '๔', '๕', '๖', '๗', '๘', '๙'];
    value
        .to_string()
        .chars()
        .map(|c| {
            if c.is_ascii_digit() {
                THAI[(c as u8 - b'0') as usize]
            } else {
                c
            }
        })
        .collect()
}

pub(crate) fn devanagari_numbers(value: i64) -> String {
    if value < 0 {
        return value.to_string();
    }
    const DEV: [char; 10] = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];
    value
        .to_string()
        .chars()
        .map(|c| {
            if c.is_ascii_digit() {
                DEV[(c as u8 - b'0') as usize]
            } else {
                c
            }
        })
        .collect()
}

/// 希伯来数字（简化 gematria，1-999）。
pub(crate) fn hebrew_number(value: i64) -> String {
    if !(1..=999).contains(&value) {
        return value.to_string();
    }
    const HEB: [(i64, &str); 10] = [
        (400, "ת"),
        (300, "ש"),
        (200, "ר"),
        (100, "ק"),
        (90, "צ"),
        (80, "פ"),
        (70, "ע"),
        (60, "ס"),
        (50, "נ"),
        (40, "מ"),
    ];
    let mut n = value;
    let mut out = String::new();
    for (amount, symbol) in HEB {
        while n >= amount {
            out.push_str(symbol);
            n -= amount;
        }
    }
    const SMALL: [(i64, &str); 9] = [
        (30, "ל"),
        (20, "כ"),
        (10, "י"),
        (9, "ט"),
        (8, "ח"),
        (7, "ז"),
        (6, "ו"),
        (5, "ה"),
        (4, "ד"),
    ];
    for (amount, symbol) in SMALL {
        if n >= amount {
            out.push_str(symbol);
            n -= amount;
        }
    }
    if n > 0 {
        const ONES: [&str; 3] = ["א", "ב", "ג"];
        out.push_str(ONES[(n - 1) as usize]);
    }
    out
}

pub(crate) fn alphabetic_number(mut value: i64, first: u8) -> String {
    if value < 1 {
        return value.to_string();
    }
    let mut output = Vec::new();
    while value > 0 {
        value -= 1;
        output.push((first + (value % 26) as u8) as char);
        value /= 26;
    }
    output.into_iter().rev().collect()
}

/// 以任意 Unicode 首字母起的字母序编号（西里尔/希伯来等）。
pub(crate) fn alphabetic_unicode(mut value: i64, first: char) -> String {
    if value < 1 {
        return value.to_string();
    }
    let base = first as u32;
    let mut output = Vec::new();
    while value > 0 {
        value -= 1;
        output.push(char::from_u32(base + (value % 26) as u32).unwrap_or('?'));
        value /= 26;
    }
    output.into_iter().rev().collect()
}

pub(crate) fn roman_number(value: i64) -> String {
    let mut value = value;
    let mut output = String::new();
    for (number, numeral) in [
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ] {
        while value >= number {
            output.push_str(numeral);
            value -= number;
        }
    }
    if output.is_empty() {
        value.to_string()
    } else {
        output
    }
}
