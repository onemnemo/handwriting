// Small checks on the device. They only ask, they never refuse.

/** How many characters fit in one line, from the width of the pad and how large this writer writes. */
export function roomFor(width, lang, perLetter = []) {
  const usual = lang === "zh" ? 48 : 24, least = lang === "zh" ? 6 : 14;
  const sorted = [...perLetter].sort((a, b) => a - b), own = sorted.length >= 3 ? sorted[sorted.length >> 1] * 1.15 : usual;
  return Math.max(least, Math.min(80, Math.floor(width * 0.94 / Math.max(usual * 0.6, Math.min(usual * 2, own)))));
}

/** Why a line is probably not the text that was asked for, or null. */
export function doubt(prompt, strokes, lang) {
  const letters = [...prompt.text].filter(c => /[\p{L}\p{N}]/u.test(c)).length || 1, points = strokes.flatMap(s => s.points);
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]), wide = Math.max(...xs) - Math.min(...xs), high = Math.max(...ys) - Math.min(...ys);
  let length = 0;
  for (const { points: s } of strokes) for (let i = 1; i < s.length; i++) length += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
  if (length < 14) return "This looks empty.";
  if (Math.max(wide, high) < 12 || letters > 3 && wide < letters * (lang === "zh" ? 6 : 3)) return "This looks too short for the prompt.";
  if (length < letters * 6) return "Part of the prompt seems to be missing.";
  return null;
}
