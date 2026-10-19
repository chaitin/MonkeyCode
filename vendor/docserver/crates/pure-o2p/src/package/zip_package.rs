use super::uri::PackageUri;
use crate::diagnostics::ConvertError;
use std::collections::HashMap;
use std::io::{Cursor, Read, Seek};
use std::sync::{Arc, Mutex, OnceLock};
use zip::ZipArchive;

/// ZIP 中央目录允许的最大条目数（含目录项）。
pub const MAX_ENTRIES: usize = 16_384;
/// 单个 part 解压后的大小上限。
pub const MAX_PART_SIZE: u64 = 64 * 1024 * 1024;
/// 允许的最大输入大小。
pub const MAX_INPUT_BYTES: usize = 256 * 1024 * 1024;
/// 整包解压后的总大小上限。
const MAX_TOTAL_SIZE: u64 = MAX_INPUT_BYTES as u64;
/// 单个 part 允许的最大压缩比。
const MAX_COMPRESSION_RATIO: u64 = 10_000;

/// 一个 part 的惰性缓存槽。
///
/// 只记录中央目录里的下标，真正的解压推迟到首次 `read`，并按需缓存，
/// 从而避免在 `open` 阶段把整包解压结果常驻内存。
#[derive(Debug, Clone)]
struct PartSlot {
    /// 在 `ZipArchive` 中的条目下标。使用下标而非名字，
    /// 可在“反斜杠归一 + 重复 part 首个胜出”时仍指向正确的条目。
    index: usize,
    /// 首次读取后写入的缓存；`OnceLock` 保证只解压一次，
    /// 外层 `Arc` 让 `Package` 的 `Clone` 共享同一缓存而不是复制数据。
    cache: Arc<OnceLock<Vec<u8>>>,
}

/// 对 ZIP 包的只读、可安全共享的视图。
///
/// 内部持有压缩后的归档字节与按需解压缓存；`read(&self, name)` 的签名保持不变。
#[derive(Debug, Clone)]
pub struct Package {
    /// 归档本身。`Arc<Mutex<..>>` 让 `Package` 可 `Clone` 且线程安全。
    archive: Arc<Mutex<ZipArchive<Cursor<Vec<u8>>>>>,
    /// 规范化 part 名到缓存槽的映射。
    parts: HashMap<String, PartSlot>,
}

impl Package {
    pub fn open<R: Read + Seek>(mut reader: R) -> Result<Self, ConvertError> {
        // 先把输入整体读入（带上限），再交给 zip 解析中央目录。
        // 这里换取的是“不再为每个 part 常驻解压结果”。
        let bytes = read_limited(&mut reader, MAX_INPUT_BYTES)?;
        let mut archive = ZipArchive::new(Cursor::new(bytes))
            .map_err(|error| ConvertError::InvalidInput(format!("invalid ZIP: {error}")))?;
        if archive.len() > MAX_ENTRIES {
            return Err(ConvertError::InvalidInput(
                "ZIP contains too many entries".into(),
            ));
        }
        let mut parts = HashMap::with_capacity(archive.len());
        let mut total = 0u64;
        for index in 0..archive.len() {
            let entry = archive.by_index(index).map_err(|error| {
                ConvertError::InvalidInput(format!("invalid ZIP entry: {error}"))
            })?;
            if entry.encrypted() {
                return Err(ConvertError::InvalidInput(
                    "encrypted ZIP entries are not allowed".into(),
                ));
            }
            // 目录项不缓存、不解压，也不计入总大小。
            if entry.is_dir() {
                continue;
            }
            // `PackageUri::new` 会统一反斜杠并规范化 `..`/`.`。
            let name = entry.name().map_err(|error| {
                ConvertError::InvalidInput(format!("invalid ZIP entry name: {error}"))
            })?;
            let uri = PackageUri::new(name.as_ref())?;
            let size = entry.size();
            let compressed = entry.compressed_size();
            if size > MAX_PART_SIZE || size.saturating_add(total) > MAX_TOTAL_SIZE {
                return Err(ConvertError::InvalidInput(
                    "ZIP decompressed data exceeds the size limit".into(),
                ));
            }
            if compressed == 0 && size != 0
                || compressed > 0 && size / compressed > MAX_COMPRESSION_RATIO
            {
                return Err(ConvertError::InvalidInput(
                    "ZIP compression ratio exceeds the safety limit".into(),
                ));
            }
            total += size;
            // 规范化后名字冲突时，先出现的 part 胜出。
            parts
                .entry(uri.as_str().to_owned())
                .or_insert_with(|| PartSlot {
                    index,
                    cache: Arc::new(OnceLock::new()),
                });
        }
        Ok(Self {
            archive: Arc::new(Mutex::new(archive)),
            parts,
        })
    }

    pub fn read(&self, name: &str) -> Result<&[u8], ConvertError> {
        let uri = PackageUri::new(name)?;
        let slot = self
            .parts
            .get(uri.as_str())
            .ok_or_else(|| ConvertError::InvalidInput(format!("package part not found: {name}")))?;
        if slot.cache.get().is_none() {
            // 惰性解压并写回缓存；并发下若已有值则丢弃本次结果。
            let mut archive = self
                .archive
                .lock()
                .map_err(|_| ConvertError::InvalidInput("package archive lock poisoned".into()))?;
            let mut entry = archive.by_index(slot.index).map_err(|error| {
                ConvertError::InvalidInput(format!("invalid ZIP entry: {error}"))
            })?;
            if entry.encrypted() {
                return Err(ConvertError::InvalidInput(
                    "encrypted ZIP entries are not allowed".into(),
                ));
            }
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes)?;
            if bytes.len() as u64 > MAX_PART_SIZE {
                return Err(ConvertError::InvalidInput(
                    "ZIP decompressed data exceeds the size limit".into(),
                ));
            }
            let _ = slot.cache.set(bytes);
        }
        slot.cache
            .get()
            .map(Vec::as_slice)
            .ok_or_else(|| ConvertError::InvalidInput(format!("package part not found: {name}")))
    }

    pub fn contains(&self, name: &str) -> bool {
        PackageUri::new(name).is_ok_and(|uri| self.parts.contains_key(uri.as_str()))
    }
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.parts.keys().map(String::as_str)
    }
}

pub fn read_limited<R: Read>(reader: &mut R, limit: usize) -> Result<Vec<u8>, ConvertError> {
    let mut bytes = Vec::new();
    reader.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(ConvertError::InvalidInput(format!(
            "input exceeds the configured limit of {limit} bytes"
        )));
    }
    Ok(bytes)
}
