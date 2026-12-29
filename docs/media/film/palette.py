"""Palette of the README GIF: the colours of film.py and the tones between text and its ground.

ffmpeg's own palette follows the area a colour covers, so the small green and blue status marks would turn grey.
Run:  python palette.py out/palette.png
"""
import sys

import cv2
import numpy as np

import film as f

# (ink, ground, tones between them) for the edges of text and lines
EDGES = [
    (f.PANEL, f.STAGE, 14), (f.TEXT, f.BG, 6), (f.MUTED, f.PANEL, 7), (f.SIDE_TEXT, f.STAGE, 6),
    (f.SIDE_MUTED, f.STAGE, 3), (f.PANEL, f.SIDEBAR_ACT, 5), (f.ACCENT, f.STAGE, 5), (f.PANEL, f.PRIMARY, 5),
    (f.SUCCESS, f.SUCCESS_SOFT, 4), (f.SUCCESS_FILL, f.PANEL, 3), (f.SUCCESS, f.SOFT, 3), (f.INFO, f.PANEL, 4),
    (f.INFO_FILL, f.PANEL, 2), (f.INFO, f.INFO_SOFT, 2), (f.WARN, f.PANEL, 6), (f.PRIMARY, f.PRIMARY_SOFT, 2),
]
FLAT = [f.BORDER, f.LINE, f.SOFT, f.SIDE_LINE, f.AREA_MARK, f.PRIMARY_DARK]


def rgb(colour):
    return np.array([(colour >> 16) & 255, (colour >> 8) & 255, colour & 255], float)


colours = [tuple(rgb(c)) for c in FLAT]
for ink, ground, steps in EDGES:
    colours += [tuple(np.round(rgb(ink) + (rgb(ground) - rgb(ink)) * i / (steps + 1))) for i in range(steps + 2)]
colours = list(dict.fromkeys(colours))
assert len(colours) <= 128, len(colours)
print(len(colours), "colours")
colours += [colours[0]] * (256 - len(colours))
cv2.imwrite(sys.argv[1], np.array(colours, "u1").reshape(16, 16, 3)[:, :, ::-1])
