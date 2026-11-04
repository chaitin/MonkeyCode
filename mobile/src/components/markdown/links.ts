/** Resolve only supported link schemes; device paths and active content stay inert. */
export function markdownUrl(
  value: string,
  serverUrl?: string,
  image = false,
): string | null {
  const source = value.trim();
  if (
    !source ||
    Array.from(source).some(
      character =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    return null;
  if (!image && /^(mailto:|tel:)/i.test(source)) return source;
  if (/^[a-z][a-z\d+.-]*:/i.test(source) && !/^https?:\/\//i.test(source))
    return null;
  try {
    let target = source;
    if (!/^[a-z][a-z\d+.-]*:/i.test(source)) {
      if (!serverUrl) return null;
      const base = new URL(
        `${serverUrl.replace(/\/+$/, '')}/`.replace(/^https?:/i, scheme =>
          scheme.toLowerCase(),
        ),
      );
      if (!['http:', 'https:'].includes(base.protocol.toLowerCase()))
        return null;
      // RN's URL shim concatenates paths; resolve origin-relative links explicitly.
      target = source.startsWith('//')
        ? `${base.protocol}${source}`
        : source.startsWith('/')
        ? `${base.origin}${source}`
        : `${base.toString()}${source}`;
    }
    const url = new URL(
      target.replace(/^https?:/i, scheme => scheme.toLowerCase()),
    );
    return ['http:', 'https:'].includes(url.protocol.toLowerCase()) &&
      url.hostname &&
      !url.username &&
      !url.password
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}
