"""Unpacks the ink of a sample. The format is described in ink.js."""
import zlib

UNITS = (10, 10, 10, 1000)


def unpack(data: bytes) -> list:
    """Gives strokes as lists of [x, y, milliseconds, pressure]."""
    if data[0] not in (1, 2):
        raise ValueError(f"unknown ink format {data[0]}")
    body = data[1:] if data[0] == 1 else zlib.decompress(data[1:], -15)
    at = 0

    def whole():
        nonlocal at
        value = shift = 0
        while True:
            byte = body[at]
            at += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return value

    last = [0, 0, 0, 0]
    strokes = []
    for _ in range(whole()):
        stroke = []
        for _ in range(whole()):
            for i in range(4):
                z = whole()
                last[i] += -(z + 1) // 2 if z & 1 else z // 2
            stroke.append([last[i] / UNITS[i] for i in range(4)])
        strokes.append(stroke)
    if at != len(body):
        raise ValueError("ink has bytes left over")
    return strokes
