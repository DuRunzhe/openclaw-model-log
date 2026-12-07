/** Terminal display width helpers that understand East Asian wide characters. */

function isWide(codePoint) {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2329 && codePoint <= 0x232a) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1f64f) ||
    (codePoint >= 0x1f900 && codePoint <= 0x1f9ff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

export function displayWidth(text) {
  let width = 0;
  for (const char of String(text ?? "")) {
    const codePoint = char.codePointAt(0);
    if (codePoint === undefined) continue;
    if (codePoint === 0) continue;
    width += isWide(codePoint) ? 2 : 1;
  }
  return width;
}

export function padEndDisplay(text, width) {
  const value = String(text ?? "");
  const padding = Math.max(0, width - displayWidth(value));
  return value + " ".repeat(padding);
}

export function padStartDisplay(text, width) {
  const value = String(text ?? "");
  const padding = Math.max(0, width - displayWidth(value));
  return " ".repeat(padding) + value;
}

export function truncateDisplay(text, width, ellipsis = "…") {
  const value = String(text ?? "");
  if (width <= 0) return "";
  if (displayWidth(value) <= width) return value;
  const ellipsisWidth = displayWidth(ellipsis);
  const target = Math.max(0, width - ellipsisWidth);
  let out = "";
  let used = 0;
  for (const char of value) {
    const charWidth = displayWidth(char);
    if (used + charWidth > target) break;
    out += char;
    used += charWidth;
  }
  return `${out}${ellipsis}`;
}
