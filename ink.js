// Packs strokes into a few bytes per point, and back.
//
// A stroke is a list of points [x, y, t, pressure]: CSS pixels, milliseconds since the first point, and 0 to 1.
// Packed: the number of strokes, then per stroke its number of points and each point as the difference from the one
// before, in tenths of a pixel, tenths of a millisecond and thousandths of the pressure. All are variable-length
// integers, seven bits per byte, and the differences are zigzag encoded. In front is one byte: 1 when that is all,
// 2 when the rest is compressed with raw deflate.

const UNITS = [10, 10, 10, 1000];

export function pack(strokes) {
  const out = [];
  const whole = v => { while (v > 127) { out.push(v % 128 | 128); v = Math.floor(v / 128); } out.push(v); };
  const last = [0, 0, 0, 0];
  whole(strokes.length);
  for (const stroke of strokes) {
    whole(stroke.length);
    for (const point of stroke) {
      for (let i = 0; i < 4; i++) {
        const v = Math.round(point[i] * UNITS[i]), d = v - last[i];
        whole(d < 0 ? -2 * d - 1 : 2 * d);
        last[i] = v;
      }
    }
  }
  return Uint8Array.from(out);
}

export function unpack(bytes) {
  let at = 0;
  const whole = () => {
    let v = 0, unit = 1, b;
    do { b = bytes[at++]; if (b === undefined) throw new Error("ink ends too early"); v += (b & 127) * unit; unit *= 128; } while (b & 128);
    return v;
  };
  const last = [0, 0, 0, 0];
  const strokes = Array.from({ length: whole() }, () => Array.from({ length: whole() }, () => UNITS.map((unit, i) => {
    const z = whole();
    last[i] += z % 2 ? -(z + 1) / 2 : z / 2;
    return last[i] / unit;
  })));
  if (at !== bytes.length) throw new Error("ink has bytes left over");
  return strokes;
}

export async function encode(strokes) {
  const plain = pack(strokes);
  let rest = plain, first = 1;
  if (typeof CompressionStream === "function") {
    try {
      const small = new Uint8Array(await new Response(new Blob([plain]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
      if (small.length < plain.length) { rest = small; first = 2; }
    } catch { /* an older browser without deflate-raw */ }
  }
  let text = String.fromCharCode(first);
  for (let i = 0; i < rest.length; i += 8192) text += String.fromCharCode(...rest.subarray(i, i + 8192));
  return btoa(text);
}
