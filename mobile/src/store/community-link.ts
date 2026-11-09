/** Reuse a successful link for 48 hours; refresh only when settings opens after expiry. */
import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { decodeQrImage } from '../native/qr-scanner';

export const COMMUNITY_QR_URL =
  'https://work.baizhi.cloud/wecom-community-qr.png';
export const COMMUNITY_LINK_CACHE_KEY = 'settings.communityLink.v1';
export const COMMUNITY_LINK_TTL = 2 * 24 * 60 * 60 * 1000;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const LINK_PROTOCOLS = new Set([
  'https:',
  'http:',
  'wxwork:',
  'wecom:',
  'weixin:',
  'dingtalk:',
]);

export function communityUrl(value: string | null): string | null {
  const text = value?.trim();
  if (
    !text ||
    text.length > 8192 ||
    [...text].some(
      character =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    return null;
  try {
    const url = new URL(text);
    if (
      !LINK_PROTOCOLS.has(url.protocol.toLowerCase()) ||
      url.username ||
      url.password
    )
      return null;
    if (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.hostname
    )
      return null;
    return text;
  } catch {
    return null;
  }
}

export async function loadCommunityUrl(
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(COMMUNITY_LINK_CACHE_KEY);
    if (signal.aborted) return null;
    if (raw) {
      const cached: unknown = JSON.parse(raw);
      if (
        cached &&
        typeof cached === 'object' &&
        'source' in cached &&
        cached.source === COMMUNITY_QR_URL &&
        'url' in cached &&
        typeof cached.url === 'string' &&
        'updatedAt' in cached &&
        typeof cached.updatedAt === 'number'
      ) {
        const age = Date.now() - cached.updatedAt;
        const url = communityUrl(cached.url);
        if (url && age >= 0 && age < COMMUNITY_LINK_TTL) return url;
      }
    }
  } catch {
    // A missing or corrupt local cache does not block a fresh read.
  }
  if (signal.aborted) return null;
  try {
    const response = await fetch(COMMUNITY_QR_URL, {
      signal,
      credentials: 'omit',
      headers: { Accept: 'image/*', 'Cache-Control': 'no-cache' },
    });
    if (
      !response.ok ||
      Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES
    )
      return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (signal.aborted || !bytes.length || bytes.length > MAX_IMAGE_BYTES)
      return null;
    const decoded = await decodeQrImage(bytes);
    if (signal.aborted) return null;
    const url = communityUrl(decoded);
    if (url) {
      await AsyncStorage.setItem(
        COMMUNITY_LINK_CACHE_KEY,
        JSON.stringify({
          source: COMMUNITY_QR_URL,
          url,
          updatedAt: Date.now(),
        }),
      ).catch(() => undefined);
    }
    return url;
  } catch {
    return null;
  }
}

export function useCommunityLink(): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    loadCommunityUrl(controller.signal)
      .then(value => {
        if (!controller.signal.aborted) setUrl(value);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  return url;
}
