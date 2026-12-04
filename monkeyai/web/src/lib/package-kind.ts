import { BlobReader, ZipReader } from "@zip.js/zip.js"
import { LocalizedError } from "./ui-message.ts"

const manifestLimit = 16 * 1024 * 1024
const directoryBudgetExceeded = Symbol("directoryBudgetExceeded")
const invalid = () =>
  new LocalizedError(
    "importUi.invalidManifest",
    "无法读取资源包清单，请检查 ZIP 文件。"
  )

export async function isClientPackage(
  file: Blob,
  signal: AbortSignal
): Promise<boolean | undefined> {
  // 中央目录位于 ZIP 尾部；包可以超过 2 GiB，不读取安装包正文。
  class MetadataReader extends BlobReader {
    override readUint8Array(index: number, length: number) {
      signal.throwIfAborted()
      if (length > 2 * manifestLimit) throw directoryBudgetExceeded
      return super.readUint8Array(index, length)
    }
  }
  const zip = new ZipReader(new MetadataReader(file), { useWebWorkers: false })
  try {
    for await (const entry of zip.getEntriesGenerator()) {
      signal.throwIfAborted()
      if (entry.directory || entry.filename !== "manifest.json") continue
      if (
        entry.uncompressedSize > manifestLimit ||
        entry.compressedSize > 2 * manifestLimit
      )
        return false // 大清单不符合客户端包契约，仍允许按普通资源包上传。
      const data = new Uint8Array(entry.uncompressedSize)
      let offset = 0
      await entry.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (offset + chunk.length > data.length) throw invalid()
            data.set(chunk, offset)
            offset += chunk.length
          },
        }),
        { signal, checkSignature: true }
      )
      if (offset !== data.length) throw invalid()
      const manifest: unknown = JSON.parse(new TextDecoder().decode(data))
      return (
        manifest !== null &&
        typeof manifest === "object" &&
        Object.hasOwn(manifest, "client_dist")
      )
    }
    return false
  } catch (error) {
    signal.throwIfAborted()
    if (error === directoryBudgetExceeded) return undefined
    throw invalid()
  } finally {
    await zip.close()
  }
}
