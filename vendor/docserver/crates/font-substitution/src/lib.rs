//! 字体替换映射的统一提供者。
//!
//! 它同时服务两类使用者：
//!
//! * **服务端**：加载远程字体时，把「除系统字体目录外远程可提供」的字体
//!   注入进来（[`FontSubstitutionProvider::register_file`] /
//!   [`FontSubstitutionProvider::register_doc_name`]），或声明字体搜索目录
//!   （[`FontSubstitutionProvider::add_search_dir`]）。
//! * **渲染引擎**：按文档中请求的字体名向提供者索取可用的字体文件
//!   （[`FontSubstitutionProvider::resolve`]）。
//!
//! 映射数据来自一个 YAML 文件，路径由环境变量
//! [`ENV_VAR`]（`FONT_SUBSTITUTION_FILE`）指定。顶层键为
//! `font_subtitution`，**键是字体文件名、值是文档字体名**（值可以是单个
//! 字符串，也可以是字符串列表）：
//!
//! ```yaml
//! font_subtitution:
//!   simfang.ttf: [仿宋, 仿宋_GB2312, FangSong]
//!   simhei.ttf: 黑体
//! ```
//!
//! 这样同一个字体文件可以覆盖多个文档字体别名，而 YAML 的书写方向与
//! 「文档请求某字体 → 落到某个文件」的查找方向通过内部的文档名索引统一
//! 起来。

use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// 指定 YAML 映射文件路径的环境变量。
pub const ENV_VAR: &str = "FONT_SUBSTITUTION_FILE";

/// 未设置环境变量时回退查找的约定文件名。
pub const DEFAULT_FILE_NAME: &str = "font_subtitution.yaml";

/// 顶层键：`font_subtitution`（同时接受规范的 `font_substitution` 拼写）。
#[derive(Debug, Deserialize)]
struct YamlRoot {
    #[serde(default, alias = "font_substitution")]
    font_subtitution: HashMap<String, StringOrList>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum StringOrList {
    One(String),
    Many(Vec<String>),
}

/// 字体替换提供者。
#[derive(Debug, Clone, Default)]
pub struct FontSubstitutionProvider {
    /// 文档字体名（归一化）-> 字体文件路径。
    by_doc_name: HashMap<String, PathBuf>,
    /// 文档字体名（归一化）-> 字体文件内部声明的族名。
    ///
    /// 引擎（如 office2pdf）在「字体族名」空间工作，拿到路径无用；它需要
    /// 知道文档请求的字体名最终落到字体库里哪个真实族名。该映射由 provider
    /// 读取字体文件的 name 表得出。
    by_doc_family: HashMap<String, String>,
    /// 字体文件名（小写）-> 文档字体名列表（保留原始写法）。
    by_file_name: HashMap<String, Vec<String>>,
    /// 已声明的字体搜索目录，用于把文件名映射解析为绝对路径。
    search_dirs: Vec<PathBuf>,
}

impl FontSubstitutionProvider {
    /// 空的提供者：没有任何映射时会回退到引擎自身的字体发现。
    pub fn new() -> Self {
        Self::default()
    }

    /// 从环境变量 [`ENV_VAR`] 指向的 YAML 加载；未设置或读取失败返回 `None`。
    ///
    /// 读取失败会向 stderr 打印一行诊断，但不打断调用方。
    pub fn from_env() -> Option<Self> {
        let path = std::env::var_os(ENV_VAR)?;
        let path = PathBuf::from(path);
        match Self::load(&path) {
            Ok(provider) => Some(provider),
            Err(error) => {
                eprintln!(
                    "font-substitution: failed to load {}: {error}",
                    path.display()
                );
                None
            }
        }
    }

    /// 先尝试环境变量，再回退到当前目录与可执行文件同目录下的
    /// [`DEFAULT_FILE_NAME`]。
    pub fn from_env_or_default() -> Option<Self> {
        if let Some(provider) = Self::from_env() {
            return Some(provider);
        }
        let candidate = PathBuf::from(DEFAULT_FILE_NAME);
        if candidate.is_file() {
            return Self::load(&candidate).ok();
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                let beside = dir.join(DEFAULT_FILE_NAME);
                if beside.is_file() {
                    return Self::load(&beside).ok();
                }
            }
        }
        None
    }

    /// 从 YAML 文件加载映射。
    pub fn load(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref();
        let text =
            std::fs::read_to_string(path).map_err(|error| format!("read failed: {error}"))?;
        Self::from_yaml(&text)
    }

    /// 从 YAML 文本加载映射。
    pub fn from_yaml(text: &str) -> Result<Self, String> {
        let root: YamlRoot = serde_yaml::from_str(text).map_err(|error| error.to_string())?;
        let mut provider = Self::new();
        for (file, names) in root.font_subtitution {
            let names = match names {
                StringOrList::One(name) => vec![name],
                StringOrList::Many(names) => names,
            };
            provider
                .by_file_name
                .entry(file.trim().to_lowercase())
                .or_default()
                .extend(names);
        }
        Ok(provider)
    }

    /// 声明一个字体搜索目录：目录下与 YAML 文件名匹配的字体会被解析成
    /// 文档字体名的候选文件。文件名匹配大小写不敏感（YAML 键会被小写化，
    /// 而目标文件系统可能区分大小写，例如 `Deng.ttf`）。
    pub fn add_search_dir(&mut self, dir: impl Into<PathBuf>) {
        let dir = dir.into();
        // 建立「小写文件名 -> 实际路径」的目录索引，只读一次目录。
        let mut files: HashMap<String, PathBuf> = HashMap::new();
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
                    files.entry(name.to_lowercase()).or_insert(path);
                }
            }
        }
        let entries: Vec<(String, Vec<String>)> = self
            .by_file_name
            .iter()
            .map(|(file, names)| (file.clone(), names.clone()))
            .collect();
        for (file, names) in entries {
            if let Some(path) = files.get(&file) {
                self.record_resolved(&names, path.clone(), true);
            }
        }
        self.search_dirs.push(dir);
    }

    /// 注入一个「远程可提供」的字体文件：用 YAML 的文件名映射反查它覆盖的
    /// 文档字体名。服务端在加载远程字体后调用。
    pub fn register_file(&mut self, path: impl AsRef<Path>) {
        let path = path.as_ref();
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            return;
        };
        if let Some(names) = self.by_file_name.get(&file_name.to_lowercase()).cloned() {
            self.record_resolved(&names, path.to_path_buf(), true);
        }
    }

    /// 记录一组文档字体名到某个文件；`read_family` 为真时读取字体内部族名。
    fn record_resolved(&mut self, names: &[String], path: PathBuf, read_family: bool) {
        let family = read_family.then(|| embedded_family_name(&path)).flatten();
        for name in names {
            let key = normalize_doc_name(name);
            self.by_doc_name.insert(key.clone(), path.clone());
            if let Some(family) = &family {
                self.by_doc_family.insert(key, family.clone());
            }
        }
    }

    /// 直接登记「文档字体名 -> 字体文件」的一条映射，绕过 YAML。
    pub fn register_doc_name(&mut self, doc_font_name: &str, file: impl Into<PathBuf>) {
        let file = file.into();
        let key = normalize_doc_name(doc_font_name);
        if let Some(family) = embedded_family_name(&file) {
            self.by_doc_family.insert(key.clone(), family);
        }
        self.by_doc_name.insert(key, file);
    }

    /// 引擎侧查找：给定文档请求的字体名，返回可用的字体文件。
    pub fn resolve(&self, doc_font_name: &str) -> Option<&Path> {
        self.by_doc_name
            .get(&normalize_doc_name(doc_font_name))
            .map(PathBuf::as_path)
    }

    /// 引擎侧查找：给定文档请求的字体名，返回字体文件内部声明的族名。
    /// office2pdf 之类在「族名」空间工作的引擎用它把请求名接到真实族名。
    pub fn family_alias(&self, doc_font_name: &str) -> Option<&str> {
        self.by_doc_family
            .get(&normalize_doc_name(doc_font_name))
            .map(String::as_str)
    }

    /// 服务端查找：给定文档请求的字体名，返回 YAML 中声明的字体文件名
    /// （尚未下载/解析到路径时也能用，供远程字体按名下载）。
    pub fn declared_file_for(&self, doc_font_name: &str) -> Option<&str> {
        let key = normalize_doc_name(doc_font_name);
        self.by_file_name.iter().find_map(|(file, names)| {
            names
                .iter()
                .any(|name| normalize_doc_name(name) == key)
                .then_some(file.as_str())
        })
    }

    /// 是否存在任何映射。
    pub fn is_empty(&self) -> bool {
        self.by_doc_name.is_empty()
    }

    /// 已解析出的全部「文档字体名 -> 文件」映射。
    pub fn resolved(&self) -> impl Iterator<Item = (&str, &Path)> {
        self.by_doc_name
            .iter()
            .map(|(name, path)| (name.as_str(), path.as_path()))
    }

    /// 声明过的字体搜索目录。
    pub fn search_dirs(&self) -> impl Iterator<Item = &Path> {
        self.search_dirs.iter().map(PathBuf::as_path)
    }

    /// YAML 中登记的文件名覆盖的文档字体名（尚未解析到路径的也算）。
    pub fn declared_names(&self) -> impl Iterator<Item = &str> {
        self.by_file_name
            .values()
            .flat_map(|names| names.iter())
            .map(String::as_str)
    }
}

fn normalize_doc_name(name: &str) -> String {
    name.trim().to_lowercase()
}

/// 读取字体文件内部声明的族名（name 表 16 优先，其次 1；英文优先）。
/// 用于把「文档请求的字体名」接到 Typst 等引擎实际认识的族名。
fn embedded_family_name(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let face = ttf_parser::Face::parse(&bytes, 0).ok()?;
    let mut english: Option<String> = None;
    let mut any: Option<String> = None;
    for name in face.names() {
        if name.name_id != 1 && name.name_id != 16 {
            continue;
        }
        let Some(value) = name.to_string() else {
            continue;
        };
        if value.trim().is_empty() {
            continue;
        }
        if name.is_unicode() && name.language_id == 0x409 {
            english = Some(value);
        } else if any.is_none() {
            any = Some(value);
        }
    }
    english.or(any)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const SAMPLE: &str = r#"
# 字体替换映射：文件名 -> 文档字体名
font_subtitution:
  simfang.ttf: [仿宋, 仿宋_GB2312, FangSong]
  simhei.ttf: 黑体
  simsun.ttc:
    - 宋体
    - SimSun
"#;

    #[test]
    fn parses_one_and_many_names() {
        let provider = FontSubstitutionProvider::from_yaml(SAMPLE).unwrap();
        let mut names = provider.declared_names().collect::<Vec<_>>();
        names.sort_unstable();
        assert_eq!(
            names,
            vec!["FangSong", "SimSun", "仿宋", "仿宋_GB2312", "宋体", "黑体"]
        );
    }

    #[test]
    fn resolves_via_search_dir_and_registration() {
        let dir = std::env::temp_dir().join(format!("font-sub-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("simfang.ttf"), b"not-a-real-font").unwrap();
        fs::write(dir.join("simhei.ttf"), b"not-a-real-font").unwrap();

        let mut provider = FontSubstitutionProvider::from_yaml(SAMPLE).unwrap();
        provider.add_search_dir(&dir);
        assert_eq!(
            provider.resolve("仿宋_GB2312"),
            Some(dir.join("simfang.ttf").as_path())
        );
        assert_eq!(
            provider.resolve("黑体"),
            Some(dir.join("simhei.ttf").as_path())
        );
        assert_eq!(provider.resolve("不存在的字体"), None);

        // 远程注入：文件名反查文档字体名。
        let remote_dir =
            std::env::temp_dir().join(format!("font-sub-remote-{}", std::process::id()));
        fs::create_dir_all(&remote_dir).unwrap();
        let remote_file = remote_dir.join("simsun.ttc");
        fs::write(&remote_file, b"not-a-real-font").unwrap();
        provider.register_file(&remote_file);
        assert_eq!(provider.resolve("SimSun"), Some(remote_file.as_path()));

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&remote_dir).ok();
    }

    #[test]
    fn rejects_invalid_yaml() {
        assert!(FontSubstitutionProvider::from_yaml("font_subtitution: [").is_err());
    }

    #[test]
    fn declared_file_lookup_is_case_insensitive() {
        let provider = FontSubstitutionProvider::from_yaml(
            "font_subtitution:\n  simfang.ttf: [仿宋, 仿宋_GB2312]\n",
        )
        .unwrap();
        assert_eq!(
            provider.declared_file_for("仿宋_GB2312"),
            Some("simfang.ttf")
        );
        assert_eq!(provider.declared_file_for("FangSong"), None);
    }

    #[test]
    fn matches_file_names_case_insensitively() {
        let dir = std::env::temp_dir().join(format!("font-sub-case-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        // YAML 键是小写 `deng.ttf`，磁盘上是 `Deng.ttf`。
        fs::write(dir.join("Deng.ttf"), b"x").unwrap();
        let yaml = "font_subtitution:\n  deng.ttf: [等线, 等线 Light]\n";
        let mut provider = FontSubstitutionProvider::from_yaml(yaml).unwrap();
        provider.add_search_dir(&dir);
        assert_eq!(
            provider.resolve("等线 Light"),
            Some(dir.join("Deng.ttf").as_path())
        );
        fs::remove_dir_all(&dir).ok();
    }
}
