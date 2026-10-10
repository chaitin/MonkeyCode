//! Independent pure-Rust Office document conversion foundation.
//!
//! Format readers and renderers are added behind this stable public contract.

mod api;
pub mod diagnostics;
pub mod fixed;
pub mod flow;
pub mod model;
pub mod output;
pub mod package;
pub mod pptx;
pub mod text;
pub mod workbook;

pub use api::{system_font_dirs, Capability, Format, Options, Output, Progress, Request, Result};
pub use diagnostics::{ConvertError, Severity, Warning, WarningKind, WarningLocation};
pub use text::discovery::prewarm_font_dirs;

/// Dispatch a conversion request to the adapter for its declared format.
///
pub fn convert(mut request: Request) -> Result {
    if matches!(&request.format, Format::Unknown(_)) {
        return Err(ConvertError::unsupported(request.format));
    }
    let input_limit = request
        .options
        .max_input_bytes
        .unwrap_or(package::MAX_INPUT_BYTES);
    let bytes = package::read_limited(&mut request.input, input_limit)?;
    // 解析进度：docx/odt 的细粒度进度在 flow 管线里回报；这里给 pptx/xlsx 的阶段进度。
    let progress = request.options.progress.clone();
    if let Some(progress) = &progress {
        progress.report("reading", 0.05);
    }
    let output = match request.format {
        Format::Xlsx => {
            let result = workbook::convert_to_html_with_options(
                &bytes,
                request.format,
                request.options.sheet.as_deref(),
            );
            if let Some(progress) = &progress {
                progress.report("render", 0.9);
            }
            result
        }
        Format::Ods => {
            let result = workbook::convert_to_html(&bytes, request.format);
            if let Some(progress) = &progress {
                progress.report("render", 0.9);
            }
            result
        }
        Format::Docx => flow::docx_to_pdf_with_options(&bytes, &request.options),
        Format::Odt => flow::odt_to_pdf_with_options(&bytes, &request.options),
        Format::Pptx => {
            let fixed = pptx::convert_to_fixed_with_options(
                std::io::Cursor::new(&bytes),
                &request.options,
            );
            if let Some(progress) = &progress {
                progress.report("layout", 0.6);
            }
            fixed_to_pdf(fixed)
        }
        Format::Odp => {
            let fixed = fixed::odp_to_fixed_with_options(
                std::io::Cursor::new(&bytes),
                &request.options,
            );
            if let Some(progress) = &progress {
                progress.report("layout", 0.6);
            }
            fixed_to_pdf(fixed)
        }
        Format::Unknown(_) => unreachable!(),
    }?;
    if let Some(progress) = &progress {
        progress.report("done", 1.0);
    }
    if request.options.strict && !output.warnings.is_empty() {
        return Err(ConvertError::Conversion(format!(
            "warning: {}",
            format_warning_error(&output.warnings)
        )));
    }
    if let Some(limit) = request.options.max_output_bytes {
        if output.bytes.len() > limit {
            return Err(ConvertError::Conversion(format!(
                "output exceeds the configured limit of {limit} bytes"
            )));
        }
    }
    Ok(output)
}

fn fixed_to_pdf(result: std::result::Result<fixed::FixedOutput, ConvertError>) -> Result {
    let fixed = result?;
    let rendered = output::pdf::render_document_with_warnings(&fixed.document)?;
    Ok(Output {
        bytes: rendered.bytes,
        content_type: "application/pdf".into(),
        warnings: fixed
            .warnings
            .into_iter()
            .chain(rendered.warnings)
            .collect(),
    })
}

fn format_warning_error(warnings: &[Warning]) -> String {
    warnings
        .iter()
        .map(|warning| warning.message.as_str())
        .collect::<Vec<_>>()
        .join("; ")
}
