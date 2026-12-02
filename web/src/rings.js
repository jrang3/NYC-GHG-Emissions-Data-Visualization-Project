// Decoder for the delta-encoded polygon rings the pipeline writes.
// pipeline/rings.py is the other half of this and explains why: storing a
// ring as one absolute vertex in millionths of a degree plus integer offsets
// takes footprints.json from 6.75 MB to 2.97 MB over the wire, because the
// digits that differ between neighbouring vertices stop being buried at the
// end of long near-identical tokens that compress badly.
//
// Decoding restores the exact `ring` arrays the layer code already expects,
// so nothing downstream of the fetch knows this happened. The round trip is
// lossless: the pipeline quantises to 1e-6 before encoding, and summing
// integers cannot drift.

const SCALE = 1e6;

export function decodeRing(d) {
  const n = d.length >> 1;
  const ring = new Array(n);
  let x = d[0];
  let y = d[1];
  ring[0] = [x / SCALE, y / SCALE];
  for (let i = 1; i < n; i++) {
    x += d[2 * i];
    y += d[2 * i + 1];
    ring[i] = [x / SCALE, y / SCALE];
  }
  return ring;
}

// Walks a parsed file and swaps every packed `d` back to a `ring`, in place.
// In place because footprints.json is 50,000 records: rebuilding the tree
// would double peak memory during load for no benefit.
export function unpackRings(node) {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) unpackRings(node[i]);
    return node;
  }
  if (node && typeof node === "object") {
    if (Array.isArray(node.d)) {
      node.ring = decodeRing(node.d);
      delete node.d;
    }
    for (const k in node) {
      const v = node[k];
      // `ring` is already decoded; recursing into 50,000 coordinate pairs
      // to find nothing is the single most expensive thing this could do.
      if (k !== "ring" && v && typeof v === "object") unpackRings(v);
    }
    return node;
  }
  return node;
}
