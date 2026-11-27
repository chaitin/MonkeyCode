import { fileType } from '@/shared/file-type'
import { highlightCode } from '@/shared/ui/code-highlight'
export type { FileToken } from '@/shared/ui/code-highlight'
export function highlightFile(content: string, path: string, dark: boolean) {
  return highlightCode(content, fileType(path).language, dark)
}
