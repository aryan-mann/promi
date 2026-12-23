/** The part of the canvas that has ink on it, with a margin; undefined when it is blank. */
export function inkBounds(
  canvas: { width: number; height: number; getContext(kind: "2d"): Pick<CanvasRenderingContext2D, "getImageData"> | null },
  margin: number,
): { x: number; y: number; width: number; height: number } | undefined {
  const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
  if (!pixels) return undefined;
  let left = canvas.width, top = canvas.height, right = -1, bottom = -1;
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      if ((pixels[(y * canvas.width + x) * 4 + 3] ?? 0) === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return undefined;
  const x = Math.max(0, left - margin);
  const y = Math.max(0, top - margin);
  return {
    x, y,
    width: Math.min(canvas.width, right + margin + 1) - x,
    height: Math.min(canvas.height, bottom + margin + 1) - y,
  };
}
