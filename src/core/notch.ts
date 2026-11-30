/** The camera housing on this Mac's own display, in screen points. */
export interface NotchArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function parseNotch(text: string): NotchArea | null {
  try {
    const value = JSON.parse(text);
    const { x, y, width, height } = value;
    return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0
      ? { x, y, width, height }
      : null;
  } catch {
    return null;
  }
}

const slot = 30;
/** Wide enough for "128.0 / 192 GB". */
const ramWidth = 104;
/** Pets to the notch's left, memory to its right, no wider than that: the window takes clicks from what is under it. */
export function notchBounds(notch: NotchArea, pets: number) {
  const left = pets * slot + 12;
  return {
    x: Math.round(notch.x - left),
    y: Math.round(notch.y),
    width: Math.round(left + notch.width + ramWidth),
    height: Math.round(notch.height),
  };
}

/** Memory in use, as Activity Monitor counts it: files macOS only keeps cached don't count. Kilobytes in. */
export function memoryText(info: { total: number; free: number; fileBacked: number; purgeable: number }) {
  const used = Math.max(0, info.total - info.free - info.fileBacked - info.purgeable);
  return `${(used / 1048576).toFixed(1)} / ${Math.round(info.total / 1048576)} GB`;
}
