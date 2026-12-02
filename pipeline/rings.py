"""
Delta encoding for polygon rings.

A ring is stored as absolute WGS84 degrees at six decimal places — about
11 cm, which is finer than the footprints themselves are surveyed. Written
out longhand that is 20-odd characters per vertex, and almost every one of
them repeats the same `-73.9` / `40.7` prefix as its neighbour:

    [[-73.933668,40.753749],[-73.933508,40.753952], ...

Hosts compress JSON in transit, so the obvious response is "let gzip deal
with it". It does, but not well: the digits that differ between adjacent
vertices sit at the end of long, near-identical tokens, which is the case
LZ77 handles worst. Vercel served footprints.json at 6.75 MB.

Storing the first vertex absolutely in millionths of a degree and every
later one as an integer offset from the one before turns those long
high-entropy tokens into two- and three-digit numbers:

    [-73933668,40753749,-160,203, ...

That is 26.0 MB -> 9.8 MB before compression and 6.75 MB -> 2.97 MB after,
at the brotli quality Vercel actually uses. The transform is exact: the
round trip reproduces every original coordinate bit for bit, because the
inputs are already quantised to 1e-6 and integer sums cannot drift.

Decoded in the browser by web/src/rings.js, which must stay in step.
"""

SCALE = 1_000_000
RING_KEY = "ring"
PACKED_KEY = "d"


def encode_ring(ring):
    """[[lon, lat], ...] -> [lon0, lat0, dlon, dlat, ...] in millionths."""
    if not ring:
        return []
    px = round(ring[0][0] * SCALE)
    py = round(ring[0][1] * SCALE)
    out = [px, py]
    for lon, lat in ring[1:]:
        x = round(lon * SCALE)
        y = round(lat * SCALE)
        out.append(x - px)
        out.append(y - py)
        px, py = x, y
    return out


def decode_ring(d):
    """Inverse of encode_ring, for round-trip checks in the pipeline."""
    if not d:
        return []
    x, y = d[0], d[1]
    ring = [[x / SCALE, y / SCALE]]
    for i in range(2, len(d), 2):
        x += d[i]
        y += d[i + 1]
        ring.append([x / SCALE, y / SCALE])
    return ring


def pack(node):
    """Deep-copy a structure, replacing every `ring` with a packed `d`.

    Walks rather than taking a path argument because the three files that
    carry geometry nest it differently: footprints at the top level, parts
    one level down, context both at once.
    """
    if isinstance(node, list):
        return [pack(x) for x in node]
    if isinstance(node, dict):
        out = {}
        for k, v in node.items():
            if k == RING_KEY:
                out[PACKED_KEY] = encode_ring(v)
            else:
                out[k] = pack(v)
        return out
    return node


def unpack(node):
    """Inverse of pack. Used by the round-trip assertion, not by the app."""
    if isinstance(node, list):
        return [unpack(x) for x in node]
    if isinstance(node, dict):
        out = {}
        for k, v in node.items():
            if k == PACKED_KEY:
                out[RING_KEY] = decode_ring(v)
            else:
                out[k] = unpack(v)
        return out
    return node
