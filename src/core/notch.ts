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
/** The memory ring and up to "100°". */
const statsWidth = 84;
/** Pets to the notch's left, memory to its right, no wider than that: the window takes clicks from what is under it. */
export function notchBounds(notch: NotchArea, pets: number) {
  const left = pets * slot + 12;
  return {
    x: Math.round(notch.x - left),
    y: Math.round(notch.y),
    width: Math.round(left + notch.width + statsWidth),
    height: Math.round(notch.height),
  };
}

/** Memory in use, as Activity Monitor counts it: files macOS only keeps cached don't count. Kilobytes in. */
export function memoryUse(info: { total: number; free: number; fileBacked: number; purgeable: number }) {
  const used = Math.min(info.total, Math.max(0, info.total - info.free - info.fileBacked - info.purgeable));
  return {
    percent: Math.round((used / info.total) * 100),
    label: `Memory: ${(used / 1048576).toFixed(1)} of ${Math.round(info.total / 1048576)} GB used`,
  };
}

export function parseTemperature(text: string): number | null {
  const value = Number.parseFloat(text);
  return value > 0 && value < 130 ? Math.round(value) : null;
}

// shortcut: fixed steps for every Mac; make them per chip if one runs hot by design.
/** Green, amber, red: for memory in percent and temperature in Celsius alike. */
export const level = (value: number) => (value < 70 ? 'ok' : value < 85 ? 'warm' : 'hot');
