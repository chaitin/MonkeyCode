/** Pure layout helpers for native tables and image frames. */
export function tableColumnWidths(
  rows: number[][],
  viewport: number,
): number[] {
  const count = Math.max(0, ...rows.map(row => row.length));
  const natural = Array.from({ length: count }, (_, column) =>
    Math.max(0, ...rows.map(row => row[column] ?? 0)),
  );
  const total = natural.reduce((sum, width) => sum + width, 0);
  const scale = total > 0 ? Math.max(1, viewport / total) : 1;
  return natural.map(width => width * scale);
}
export function markdownImageFrame(
  width: number,
  height: number,
  availableWidth: number,
) {
  if (!(width > 0 && height > 0)) return { width: availableWidth, height: 160 };
  const scale = Math.min(1, availableWidth / width, 360 / height);
  return { width: width * scale, height: height * scale };
}
