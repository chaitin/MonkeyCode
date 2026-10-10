use pure_o2p::{Format, Options, Output};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::PathBuf;

#[derive(Default)]
struct Arguments {
    input: Option<String>,
    output: Option<String>,
    format: Option<String>,
    strict: bool,
    font_path: Option<PathBuf>,
    sheet: Option<String>,
    max_input_bytes: Option<usize>,
    max_output_bytes: Option<usize>,
    capabilities: bool,
}

fn main() {
    if let Err(error) = execute() {
        eprintln!("error: {error}");
        std::process::exit(1);
    }
}

fn execute() -> Result<(), String> {
    let arguments = parse_arguments(std::env::args().skip(1))?;
    if arguments.capabilities {
        println!("{}", Format::capability_report());
        return Ok(());
    }

    let input_name = arguments.input.as_deref().unwrap_or("-");
    let format = arguments
        .format
        .as_deref()
        .map(parse_format)
        .transpose()?
        .or_else(|| {
            if input_name == "-" {
                None
            } else {
                PathBuf::from(input_name)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .and_then(Format::from_extension)
            }
        })
        .ok_or_else(|| "cannot determine input format; pass --format".to_owned())?;

    let bytes = read_input(input_name)?;
    let output = convert(&format, &bytes, &arguments)?;
    for warning in &output.warnings {
        eprintln!("warning: {}", warning.message);
    }
    write_output(arguments.output.as_deref().unwrap_or("-"), &output.bytes)
}

fn parse_arguments<I>(arguments: I) -> Result<Arguments, String>
where
    I: IntoIterator<Item = String>,
{
    let mut parsed = Arguments::default();
    let mut arguments = arguments.into_iter();
    while let Some(argument) = arguments.next() {
        match argument.as_str() {
            "-i" | "--input" => parsed.input = Some(value(&mut arguments, &argument)?),
            "-o" | "--output" => parsed.output = Some(value(&mut arguments, &argument)?),
            "--format" => parsed.format = Some(value(&mut arguments, &argument)?),
            "--font-path" => {
                parsed.font_path = Some(PathBuf::from(value(&mut arguments, &argument)?))
            }
            "--sheet" => parsed.sheet = Some(value(&mut arguments, &argument)?),
            "--max-input-bytes" => {
                parsed.max_input_bytes =
                    Some(parse_limit(&value(&mut arguments, &argument)?, &argument)?)
            }
            "--max-output-bytes" => {
                parsed.max_output_bytes =
                    Some(parse_limit(&value(&mut arguments, &argument)?, &argument)?)
            }
            "--strict" => parsed.strict = true,
            "--capabilities" => parsed.capabilities = true,
            "-h" | "--help" => {
                print_help();
                std::process::exit(0);
            }
            unknown => return Err(format!("unknown argument: {unknown}")),
        }
    }
    Ok(parsed)
}

fn value<I>(arguments: &mut I, option: &str) -> Result<String, String>
where
    I: Iterator<Item = String>,
{
    arguments
        .next()
        .ok_or_else(|| format!("missing value for {option}"))
}

fn parse_limit(value: &str, option: &str) -> Result<usize, String> {
    value
        .parse()
        .map_err(|_| format!("invalid byte limit for {option}: {value}"))
}

fn parse_format(value: &str) -> Result<Format, String> {
    Format::from_extension(value).ok_or_else(|| format!("unsupported format: {value}"))
}

fn read_input(path: &str) -> Result<Vec<u8>, String> {
    let mut input: Box<dyn Read> = if path == "-" {
        Box::new(io::stdin())
    } else {
        Box::new(File::open(path).map_err(|error| error.to_string())?)
    };
    let mut bytes = Vec::new();
    input
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    Ok(bytes)
}

fn convert(format: &Format, bytes: &[u8], arguments: &Arguments) -> Result<Output, String> {
    let options = Options {
        strict: arguments.strict,
        font_path: arguments.font_path.clone(),
        font_dirs: Vec::new(),
        sheet: arguments.sheet.clone(),
        max_input_bytes: arguments.max_input_bytes,
        max_output_bytes: arguments.max_output_bytes,
        // CLI 侧沿用引擎自身的字体发现；映射由库调用方通过 Options 注入。
        substitution: font_substitution::FontSubstitutionProvider::from_env_or_default()
            .map(std::sync::Arc::new),
        progress: None,
    };
    pure_o2p::convert(pure_o2p::Request {
        input: Box::new(io::Cursor::new(bytes.to_vec())),
        format: format.clone(),
        options,
    })
    .map_err(|error| error.to_string())
}

fn write_output(path: &str, bytes: &[u8]) -> Result<(), String> {
    if path == "-" {
        io::stdout()
            .write_all(bytes)
            .map_err(|error| error.to_string())
    } else {
        let mut output = File::create(path).map_err(|error| error.to_string())?;
        output.write_all(bytes).map_err(|error| error.to_string())
    }
}

fn print_help() {
    eprintln!(
        "pure-o2p [--input PATH] [--output PATH] [--format FORMAT] [--strict] [--font-path DIR] [--sheet NAME]"
    );
}
