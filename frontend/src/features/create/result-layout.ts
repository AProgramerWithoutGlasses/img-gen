export interface ResultLayout {
  columns: number;
  rows: number;
  gap: number;
  imageWidth: number;
  imageHeight: number;
  cardHeight: number;
  totalHeight: number;
  positions: { left: number; top: number }[];
}

/** Cards hug the generated image's aspect ratio; the stage grows to fit its rows. */
export function resultLayout(
  count: number,
  ratio: number,
  width: number,
  viewportHeight: number,
  _previousColumns?: number,
): ResultLayout | null {
  const total = Math.max(1, Math.min(4, Math.trunc(count) || 1));
  if (width <= 0) return null;
  const aspect = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  const gap = width < 560 ? 12 : 20;
  const columns = total === 1 || width < 480 ? 1 : 2;
  // A lone result keeps one cell of the same grid instead of stretching across
  // the whole workspace, matching how the reference feed shows a single image.
  const gridColumns = width < 520 ? 1 : 2;
  const rows = Math.ceil(total / columns);
  let imageWidth = (width - (gridColumns - 1) * gap) / gridColumns;
  if (total === 1 && gridColumns === 2) imageWidth = Math.min(imageWidth, 440);
  // 整体再收 15%，卡片观感更接近参考站。
  imageWidth *= 0.85;
  let imageHeight = imageWidth / aspect;
  // Very tall images shrink so the artwork stays readable inside the viewport
  // instead of towering over the floating composer.
  const maxImageHeight = Math.max(240, Math.min((viewportHeight || 720) * .62, 720));
  if (imageHeight > maxImageHeight) {
    imageHeight = maxImageHeight;
    imageWidth = imageHeight * aspect;
  }
  const cardHeight = imageHeight;
  const positions = Array.from({ length: total }, (_, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const rowCount = Math.min(columns, total - row * columns);
    const rowWidth = rowCount * imageWidth + (rowCount - 1) * gap;
    return {
      left: (width - rowWidth) / 2 + column * (imageWidth + gap),
      top: row * (cardHeight + gap),
    };
  });
  return { columns, rows, gap, imageWidth, imageHeight, cardHeight,
    totalHeight: rows * imageHeight + (rows - 1) * gap, positions };
}

/** UI frame reservation only; automatic generation does not promise an output ratio. */
export function requestedRatio(value: string, attachment?: { width: number; height: number }): number {
  const dimensions = value.split(":").map(Number);
  if (dimensions.length === 2 && dimensions.every(n => Number.isFinite(n) && n > 0))
    return dimensions[0] / dimensions[1];
  return attachment && attachment.width > 0 && attachment.height > 0
    ? attachment.width / attachment.height : 16 / 9;
}
