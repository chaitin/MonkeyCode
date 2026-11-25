import { normalizeServerUrl } from '../api/http';
import { OEM } from '../oem';

/** 比较整个服务地址：同一域名的不同端口或部署前缀可能是不同服务器。 */
export function allowsLoginServer(candidate: string): boolean {
  if (!OEM?.allowCustomUrl) return true;
  try {
    return !!OEM.serverUrl && normalizeServerUrl(candidate) === normalizeServerUrl(OEM.serverUrl);
  } catch {
    return false;
  }
}
