"""Belegbaum – 20-second README film (cinetic-studio, Skia renderer).

One invoice travels through the app's areas; the head band takes each area's colour
(Sales green, Finance blue, System grey), and the app finally becomes the Belegbaum mark.

Run:  CINETIC_SCRIPTS=<cinetic-studio>/scripts python film.py render out/picture.mp4
      (needs numpy, skia-python, opencv-python-headless, scipy, ffmpeg;
       fonts/Archivo-*.ttf are static instances of public/fonts/archivo-latin.woff2)
"""
import math
import os
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import skia

sys.path.insert(0, os.environ.get("CINETIC_SCRIPTS", "cinetic-studio/scripts"))  # stage.py
import stage as st  # noqa: E402

W, H, FPS, SECONDS = 1920, 1080, 60, 20
HERE = Path(__file__).resolve().parent

# DESIGN.md colours
BG = 0xFFF1EFEA
PANEL = 0xFFFFFFFF
SOFT = 0xFFF7F6F2
SIDEBAR = 0xFF1D5B3E
SIDEBAR_ACT = 0xFF164A32
SIDE_TEXT = 0xFFD6E6DB
SIDE_MUTED = 0xFFB4D0BD
SIDE_LINE = 0xFF2B6E4E
PRIMARY = 0xFF1D5B3E
PRIMARY_SOFT = 0xFFE3EFE6
TEXT = 0xFF1E2A24
MUTED = 0xFF5C6B62
BORDER = 0xFFD8D6CE
LINE = 0xFFE7E5DE
SUCCESS = 0xFF226B3C
SUCCESS_FILL = 0xFF3F9B5A
SUCCESS_SOFT = 0xFFE9F4EC
WARN = 0xFF9A4F00
WARN_FILL = 0xFFF08A1C
WARN_SOFT = 0xFFFDF0E0
INFO = 0xFF1F5F8F
INFO_FILL = 0xFF4AA3D8
INFO_SOFT = 0xFFE4F0F8
M_UEB, M_VERK, M_FIN, M_ARB, M_SYS = 0xFFF4EFE4, 0xFF5CB874, 0xFF4AA3D8, 0xFFF2C230, 0xFFC9CCC4
INK_VERK, INK_FIN = 0xFF10241A, 0xFF0D2233

FONT_FILES = {
    "r": HERE / "fonts/Archivo-400.ttf", "s": HERE / "fonts/Archivo-600.ttf",
    "b": HERE / "fonts/Archivo-700.ttf", "x": HERE / "fonts/Archivo-800.ttf",
    "m": Path("/usr/share/fonts/noto/NotoSansMono-Regular.ttf"),
}
TF = {k: skia.Typeface.MakeFromFile(str(v)) for k, v in FONT_FILES.items()}


@lru_cache(None)
def font(kind, size):
    f = skia.Font(TF[kind], size)
    f.setSubpixel(True)
    f.setEdging(skia.Font.Edging.kAntiAlias)
    return f


def paint(color, alpha=1.0, stroke=None, blur=0):
    p = skia.Paint(AntiAlias=True, Color=color)
    p.setAlphaf(max(0.0, min(1.0, alpha)) * ((color >> 24) & 255) / 255)
    if stroke:
        p.setStyle(skia.Paint.kStroke_Style)
        p.setStrokeWidth(stroke)
    if blur:
        p.setMaskFilter(skia.MaskFilter.MakeBlur(skia.kNormal_BlurStyle, blur))
    return p


def rect(x, y, w, h):
    return skia.Rect.MakeXYWH(x, y, w, h)


def rrect(x, y, w, h, r=2):
    return skia.RRect.MakeRectXY(rect(x, y, w, h), r, r)


def text(c, s, x, y, kind, size, color, alpha=1.0, anchor="l", track=0.0):
    f = font(kind, size)
    if track:
        w = sum(f.measureText(ch) for ch in s) + track * size * (len(s) - 1)
    else:
        w = f.measureText(s)
    if anchor == "c":
        x -= w / 2
    elif anchor == "r":
        x -= w
    p = paint(color, alpha)
    if track:
        xx = x
        for ch in s:
            c.drawString(ch, xx, y, f, p)
            xx += f.measureText(ch) + track * size
    else:
        c.drawString(s, x, y, f, p)
    return w


def label(c, s, x, y, color, alpha=1.0, size=11, anchor="l"):
    return text(c, s.upper(), x, y, "b", size, color, alpha, anchor, track=0.1)


ph, arr, mix = st.phase, st.arrive, st.mix


def ease(t, a, b):
    return st.travel(t, a, b, 2.4)


def latched(t, a, rate, n):
    return max(0, min(n, int((t - a) * rate))) if t >= a else 0


# ---------------------------------------------------------------- the app in world space
AW, AH = 1600, 940
SB = 240          # sidebar
BAND = 76         # head band
CX0 = SB + 28     # content left
CY0 = BAND + 24   # content top

AREAS = [  # (start of sweep, colour, ink, title, active nav)
    (-1.0, M_VERK, INK_VERK, "New invoice", "Invoices"),
    (7.85, M_FIN, INK_FIN, "Bank reconciliation", "Bank reconciliation"),
    (11.85, M_SYS, TEXT, "Archive & GoBD", "Archive & GoBD"),
]
NAV = [("Overview", M_UEB, ["Dashboard"]),
       ("Sales", M_VERK, ["Invoices", "Quotes", "Recurring", "Clients", "Products"]),
       ("Finance", M_FIN, ["Payments", "Bank reconciliation", "Expenses", "Dunning"]),
       ("Work", M_ARB, ["Projects", "Tasks", "Time tracking", "Vendors"]),
       ("System", M_SYS, ["Reports", "Archive & GoBD", "Settings"])]


def area_state(t):
    """Index of the current area and progress of the band sweep into it."""
    idx, prog = 0, 1.0
    for i, (a, *_rest) in enumerate(AREAS):
        if t >= a:
            idx, prog = i, ease(t, a, a + 0.4) if i else 1.0
    return idx, prog


def sidebar(c, t):
    c.drawRect(rect(0, 0, SB, AH), paint(SIDEBAR))
    # logo row
    mark(c, 20, 23, 28, tile=False)
    text(c, "Belegbaum", 60, 44, "x", 19, 0xFFFFFFFF)
    c.drawLine(0, BAND, SB, BAND, paint(SIDE_LINE, stroke=1))
    idx, prog = area_state(t)
    active = AREAS[idx][4]
    prev = AREAS[idx - 1][4] if idx else active
    y = BAND + 26
    for group, col, items in NAV:
        c.drawRect(rect(20, y - 9, 10, 10), paint(col))
        label(c, group, 38, y, SIDE_MUTED, size=10.5)
        y += 6
        for it in items:
            y += 26
            k = 0.0
            if it == active:
                k = prog
            elif it == prev and prog < 1:
                k = 1 - prog
            if k > 0:
                c.drawRect(rect(0, y - 18, SB, 27), paint(SIDEBAR_ACT, k))
                c.drawRect(rect(0, y - 18, 3, 27), paint(col, k))
            text(c, it, 40, y, "s" if k > .5 else "r", 14, 0xFFFFFFFF if k > .5 else SIDE_TEXT)
        y += 34


def band(c, t):
    idx, prog = area_state(t)
    _, col, ink, title, _n = AREAS[idx]
    if idx and prog < 1:
        _, pcol, pink, ptitle, _ = AREAS[idx - 1]
        c.drawRect(rect(SB, 0, AW - SB, BAND), paint(pcol))
        edge = SB + (AW - SB) * prog
        c.save()
        c.clipRect(rect(SB, 0, AW - SB, BAND))
        text(c, ptitle, SB + 28, 49, "x", 26, pink, 1 - ph(prog, 0, .45), track=-0.02)
        c.restore()
        c.drawRect(rect(SB, 0, edge - SB, BAND), paint(col))
        c.save()
        c.clipRect(rect(SB, 0, edge - SB, BAND))
        text(c, title, SB + 28, 49 + 10 * (1 - ph(prog, .35, 1)), "x", 26, ink, ph(prog, .35, 1), track=-0.02)
        c.restore()
    else:
        c.drawRect(rect(SB, 0, AW - SB, BAND), paint(col))
        text(c, title, SB + 28, 49, "x", 26, ink, track=-0.02)
    # search + user chip (static)
    c.drawRect(rect(AW - 420, 20, 240, 36), paint(PANEL, .9))
    text(c, "Search", AW - 406, 43, "r", 13, MUTED)
    c.drawRect(rect(AW - 160, 20, 132, 36), paint(PANEL, .9))
    text(c, "Muster Studio", AW - 146, 43, "s", 13, TEXT)


def status(c, kind, x, y, alpha=1.0):
    col = {"VIEWED": INFO_FILL, "OPEN": WARN_FILL, "PAID": SUCCESS_FILL, "SENT": INFO_FILL, "DRAFT": 0xFFB5B9B0,
           "OK": SUCCESS_FILL}[kind]
    ink = {"VIEWED": INFO, "OPEN": WARN, "PAID": SUCCESS, "SENT": INFO, "DRAFT": MUTED, "OK": SUCCESS}[kind]
    c.drawRect(rect(x, y - 9, 9, 9), paint(col, alpha))
    label(c, kind, x + 15, y, ink, alpha, size=11)


def card(c, x, y, w, h, alpha=1.0):
    c.drawRect(rect(x, y, w, h), paint(PANEL, alpha))
    c.drawRect(rect(x, y, w, h), paint(BORDER, alpha, stroke=1))


# ---------------------------------------------------------------- scene 1+2: invoice editor and e-invoice
ROWS = [("Website relaunch", "1", "2.400,00 €", "2.400,00 €"),
        ("Hosting (12 months)", "12", "15,00 €", "180,00 €")]
TOTALS = [("Net", "2.580,00 €"), ("VAT 19 %", "490,20 €")]
TOTAL = "3.070,20 €"
NUMBER = "RE-2026-0142"
CLIENT = "Muster Werkstatt GmbH"


def editor(c, t, alpha=1.0):
    x, y, w = CX0, CY0, AW - CX0 - 28
    card(c, x, y, w, 610, alpha)
    label(c, "Client", x + 24, y + 36, MUTED, alpha)
    text(c, CLIENT, x + 24, y + 62, "b", 18, TEXT, alpha)
    label(c, "Invoice no.", x + 520, y + 36, MUTED, alpha)
    text(c, NUMBER, x + 520, y + 62, "s", 18, TEXT, alpha)
    label(c, "Date", x + 760, y + 36, MUTED, alpha)
    text(c, "17.12.2026", x + 760, y + 62, "r", 18, TEXT, alpha)
    sent = t >= 3.45
    status(c, "SENT" if sent else "DRAFT", x + w - 150, y + 58, alpha)
    # table
    ty = y + 112
    c.drawLine(x + 24, ty + 14, x + w - 24, ty + 14, paint(TEXT, alpha, stroke=1))
    for lab, xx, anc in (("Description", x + 24, "l"), ("Qty", x + 640, "r"),
                         ("Unit price", x + 860, "r"), ("Amount", x + w - 24, "r")):
        label(c, lab, xx, ty + 2, MUTED, alpha, anchor=anc)
    for i, (d, q, u, a) in enumerate(ROWS):
        ry = ty + 56 + i * 52
        start = -0.6 + i * 1.15
        if t < start:
            continue
        k = arr(t, start, start + .18)
        s = d[:latched(t, start, 24, len(d))]
        text(c, s, x + 24, ry, "r", 17, TEXT, alpha * k)
        if t >= start + .75:
            kk = arr(t, start + .75, start + .95)
            text(c, q, x + 640, ry, "r", 17, TEXT, alpha * kk, "r")
            text(c, u, x + 860, ry, "r", 17, TEXT, alpha * kk, "r")
            text(c, a, x + w - 24, ry, "s", 17, TEXT, alpha * kk, "r")
        c.drawLine(x + 24, ry + 20, x + w - 24, ry + 20, paint(LINE, alpha, stroke=1))
    # totals – values swap on the frame the second row lands
    tx = x + w - 24
    two = t >= 0.55 + 0.75
    vals = [("2.580,00 €", "490,20 €", TOTAL), ("2.400,00 €", "456,00 €", "2.856,00 €")][0 if two else 1]
    for i, (lab, _v) in enumerate(TOTALS):
        yy = ty + 210 + i * 34
        text(c, lab, tx - 260, yy, "r", 16, MUTED, alpha)
        text(c, vals[i], tx, yy, "r", 16, TEXT, alpha, "r")
    yy = ty + 290
    c.drawLine(tx - 260, yy - 34, tx, yy - 34, paint(PRIMARY, alpha, stroke=2))
    text(c, "Total", tx - 260, yy, "b", 20, TEXT, alpha)
    pop = 1 + .06 * (1 - arr(t, 1.3, 1.6)) if two else 1
    f = font("x", 24 * pop)
    v = vals[2]
    c.drawString(v, tx - f.measureText(v), yy, f, paint(TEXT, alpha))
    # buttons
    by = y + 540
    c.drawRect(rect(x + 24, by, 150, 40), paint(PANEL, alpha))
    c.drawRect(rect(x + 24, by, 150, 40), paint(BORDER, alpha, stroke=1))
    text(c, "Preview PDF", x + 99, by + 26, "s", 14, TEXT, alpha, "c")
    press = 1 - .5 * (arr(t, 3.05, 3.13) - arr(t, 3.13, 3.4))
    c.drawRect(rect(x + 190, by, 210, 40), paint(SIDEBAR_ACT if 3.05 <= t < 3.4 else PRIMARY, alpha))
    text(c, "Send as e-invoice", x + 295, by + 26, "s", 14, 0xFFFFFFFF, alpha * press + (1 - press) * alpha, "c")


XML = [
    '<Invoice xmlns="urn:oasis:…:Invoice-2">',
    '  <cbc:CustomizationID>urn:cen.eu:en16931:2017#',
    '    compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
    '  <cbc:ID>RE-2026-0142</cbc:ID>',
    '  <cbc:IssueDate>2026-12-17</cbc:IssueDate>',
    '  <cac:AccountingCustomerParty>',
    '    <cbc:RegistrationName>Muster Werkstatt GmbH',
    '  <cac:LegalMonetaryTotal>',
    '    <cbc:PayableAmount currencyID="EUR">3070.20',
    '</Invoice>',
]


def einvoice(c, t):
    """The editor opens like a seam into the PDF/A-3 and the XRechnung XML."""
    if t < 3.4:
        return False
    x, y, w = CX0, CY0, AW - CX0 - 28
    o = ease(t, 3.4, 4.05)      # opening
    gap = 40 * o
    half = (w - gap) / 2
    # left: ZUGFeRD PDF page
    lx = x - 30 * o
    card(c, lx, y, half, 610)
    label(c, "ZUGFeRD · PDF/A-3b", lx + 24, y + 36, MUTED)
    px, py, pw, ph_ = lx + 70, y + 64, half - 140, 500
    c.drawRect(rect(px + 6, py + 8, pw, ph_), paint(0xFF000000, .10, blur=6))
    c.drawRect(rect(px, py, pw, ph_), paint(0xFFFFFFFF))
    c.drawRect(rect(px, py, pw, ph_), paint(BORDER, stroke=1))
    text(c, "Muster Studio", px + 28, py + 44, "x", 16, TEXT)
    text(c, "Invoice " + NUMBER, px + 28, py + 96, "b", 20, TEXT)
    text(c, CLIENT, px + 28, py + 124, "r", 13, MUTED)
    for i, (d, q, u, a) in enumerate(ROWS):
        yy = py + 176 + i * 28
        text(c, d, px + 28, yy, "r", 13, TEXT)
        text(c, a, px + pw - 28, yy, "r", 13, TEXT, 1, "r")
    c.drawLine(px + 28, py + 236, px + pw - 28, py + 236, paint(TEXT, stroke=1))
    text(c, "Total", px + 28, py + 262, "b", 14, TEXT)
    text(c, TOTAL, px + pw - 28, py + 262, "b", 14, TEXT, 1, "r")
    for i in range(5):
        c.drawRect(rect(px + 28, py + 320 + i * 22, (pw - 56) * (1 - (i % 3) * .2), 6), paint(LINE))
    # attachment chip inside the PDF
    k = arr(t, 4.1, 4.35)
    c.drawRect(rect(px + 28, py + ph_ - 66, 210, 38), paint(INFO_SOFT, k))
    c.drawRect(rect(px + 28, py + ph_ - 66, 210, 38), paint(INFO, k, stroke=1))
    text(c, "factur-x.xml embedded", px + 42, py + ph_ - 41, "s", 13, INFO, k)
    # right: XRechnung XML
    rx = x + half + gap + 30 * o
    card(c, rx, y, half, 610)
    label(c, "XRechnung 3.0 · UBL", rx + 24, y + 36, MUTED)
    c.drawRect(rect(rx + 24, y + 60, half - 48, 450), paint(SOFT))
    n = latched(t, 3.85, 9, len(XML))
    for i, line in enumerate(XML[:n]):
        hi = "PayableAmount" in line or "<cbc:ID>" in line
        text(c, line, rx + 40, y + 94 + i * 38, "m", 14, SUCCESS if hi else TEXT)
    k = arr(t, 5.0, 5.2)
    if t < 6.4:
        status(c, "SENT", rx + 24, y + 560, k)
        text(c, "to buchhaltung@muster-werkstatt.example", rx + 100, y + 560, "r", 14, MUTED, k)
    else:
        kv = arr(t, 6.4, 6.6)
        c.drawRect(rect(rx + 1, y + 530, half - 2, 50), paint(INFO_SOFT, kv))
        status(c, "VIEWED", rx + 24, y + 560, 1)
        text(c, "Opened by the client · 17.12. 11:02", rx + 120, y + 560, "s", 14, INFO, kv)
    # the closing editor, still visible for the first frames of the seam
    if o < 1:
        c.saveLayerAlpha(None, int(255 * (1 - ph(o, 0, .35))))
        editor(c, t)
        c.restore()
    return True


# ---------------------------------------------------------------- scene 3: bank reconciliation
BANK = [("15.12.", "Bäckerei Lindner", "Ref. 2026-11 Miete", "−950,00 €"),
        ("16.12.", "Muster Werkstatt GmbH", "RE-2026-0142", "3.070,20 €"),
        ("16.12.", "Telefon AG", "Kd. 88213", "−39,99 €"),
        ("17.12.", "Hofmann & Kurz", "RE-2026-0139", "714,00 €")]


def bank(c, t, alpha=1.0):
    x, y = CX0, CY0
    w = AW - CX0 - 28
    lw = w * .58
    card(c, x, y, lw, 610, alpha)
    label(c, "Imported transactions · bank.csv", x + 24, y + 36, MUTED, alpha)
    ty = y + 80
    c.drawLine(x + 24, ty + 12, x + lw - 24, ty + 12, paint(TEXT, alpha, stroke=1))
    for lab, xx, anc in (("Date", x + 24, "l"), ("Payer / payee", x + 110, "l"),
                         ("Reference", x + 380, "l"), ("Amount", x + lw - 24, "r")):
        label(c, lab, xx, ty, MUTED, alpha, anchor=anc)
    hit = None
    for i, (d, n, r, a) in enumerate(BANK):
        a0 = 8.25 + i * .09
        if t < a0:
            continue
        k = arr(t, a0, a0 + .2)
        ry = ty + 54 + i * 56
        if i == 1 and t >= 8.95:
            c.drawRect(rect(x + 1, ry - 34, lw - 2, 56), paint(PRIMARY_SOFT, alpha * arr(t, 8.95, 9.15)))
            hit = ry
        text(c, d, x + 24, ry, "r", 16, MUTED, alpha * k)
        text(c, n, x + 110, ry, "s", 16, TEXT, alpha * k)
        text(c, r, x + 380, ry, "r", 16, TEXT, alpha * k)
        text(c, a, x + lw - 24, ry, "s", 16, TEXT, alpha * k, "r")
        c.drawLine(x + 24, ry + 22, x + lw - 24, ry + 22, paint(LINE, alpha * k, stroke=1))
    # open invoices
    ox = x + lw + 24
    ow = w - lw - 24
    card(c, ox, y, ow, 610, alpha)
    label(c, "Open invoices", ox + 24, y + 36, MUTED, alpha)
    paid = t >= 9.75
    inv = [(NUMBER, CLIENT, TOTAL, "PAID" if paid else "OPEN"),
           ("RE-2026-0139", "Hofmann & Kurz", "714,00 €", "OPEN"),
           ("RE-2026-0131", "Atelier Brandt", "1.190,00 €", "OPEN")]
    leave = ease(t, 10.75, 11.2)
    for i, (nu, cl, am, stt) in enumerate(inv):
        iy = y + 92 + i * 96 - (96 * leave if i else 0)
        if i == 0 and leave > 0:
            alpha_row = 1 - ph(t, 10.55, 10.8)
            if alpha_row <= 0:
                continue
        else:
            alpha_row = 1.0
        a_ = alpha * alpha_row
        if i == 0 and t >= 9.75:
            c.drawRect(rect(ox + 1, iy - 32, ow - 2, 86), paint(SUCCESS_SOFT, a_ * arr(t, 9.75, 9.95)))
        text(c, nu, ox + 24, iy, "b", 16, TEXT, a_)
        text(c, cl, ox + 24, iy + 26, "r", 15, MUTED, a_)
        text(c, am, ox + ow - 24, iy, "s", 16, TEXT, a_, "r")
        status(c, stt, ox + ow - 110, iy + 27, a_)
        c.drawLine(ox + 24, iy + 46, ox + ow - 24, iy + 46, paint(LINE, a_, stroke=1))
    # open total counts down once the payment is matched
    c.drawLine(ox + 24, y + 536, ox + ow - 24, y + 536, paint(TEXT, alpha, stroke=1))
    label(c, "Open total", ox + 24, y + 572, MUTED, alpha)
    v = 4974.20 - 3070.20 * ease(t, 9.8, 10.4)
    cents = int(round(v * 100))
    euros, ct = divmod(cents, 100)
    txt = f"{euros:,}".replace(",", ".") + f",{ct:02d} €"
    text(c, txt, ox + ow - 24, y + 576, "x", 24, WARN, alpha, "r")
    # match link: travels from the bank row to the invoice
    if hit is not None and 9.0 <= t < 10.8:
        alpha = alpha * (1 - ph(t, 10.5, 10.75))
        p = ease(t, 9.0, 9.7)
        x0, y0 = x + lw - 10, hit - 6
        x1, y1 = ox + 14, y + 92 - 6
        path = skia.Path()
        path.moveTo(x0, y0)
        path.cubicTo(x0 + 40, y0, x1 - 40, y1, x1, y1)
        meas = skia.PathMeasure(path, False)
        seg = skia.Path()
        meas.getSegment(0, meas.getLength() * p, seg, True)
        c.drawPath(seg, paint(PRIMARY, alpha, stroke=3))
        c.drawRect(rect(x0 - 5, y0 - 5, 10, 10), paint(PRIMARY, alpha))
        if p >= 1:
            c.drawRect(rect(x1 - 5, y1 - 5, 10, 10), paint(PRIMARY, alpha))


# ---------------------------------------------------------------- scene 4: archive and hash chain
CHAIN = [  # newest first after the drop
    ("#418", "17.12. 10:42", "payment.matched", NUMBER, "9f3a 61c0 e2d7 …"),
    ("#417", "17.12. 09:15", "invoice.sent", NUMBER, "c71e 08ab 4f93 …"),
    ("#416", "17.12. 09:14", "invoice.archived v1", NUMBER, "04bd 7e21 9ac5 …"),
    ("#415", "17.12. 09:12", "invoice.created", NUMBER, "e5d2 33f7 1b08 …"),
]
HEX = "0123456789abcdef"


def archive(c, t, alpha=1.0):
    x, y = CX0, CY0
    w = AW - CX0 - 28
    # integrity strip
    card(c, x, y, w, 92, alpha)
    status(c, "OK", x + 24, y + 54, alpha)
    text(c, "Integrity confirmed", x + 76, y + 54, "b", 18, SUCCESS, alpha)
    if t >= 14.85:
        text(c, "checked 17.12. 10:43", x + 76, y + 76, "r", 13, MUTED, alpha * arr(t, 14.85, 15.05))
    for i, (lab, val) in enumerate((("Chain links", "418"), ("Archive versions", "97"), ("Log entries", "418"))):
        xx = x + 470 + i * 260
        label(c, lab, xx, y + 38, MUTED, alpha)
        v = val if t >= 12.95 or i == 1 else str(int(val) - 1)
        text(c, v, xx, y + 70, "b", 24, TEXT, alpha)
    press = 13.85 <= t < 14.05
    c.drawRect(rect(x + w - 200, y + 26, 176, 40), paint(SIDEBAR_ACT if press else PRIMARY, alpha))
    text(c, "Verify again", x + w - 112, y + 52, "s", 15, 0xFFFFFFFF, alpha, "c")
    # chain list
    ly = y + 116
    card(c, x, ly, w, 494, alpha)
    label(c, "Hash chain (newest first)", x + 24, ly + 36, MUTED, alpha)
    drop = ease(t, 12.55, 12.95)
    rows = CHAIN if t >= 12.55 else CHAIN[1:]
    for i, (seq, tm, ev, obj, hx) in enumerate(rows):
        j = i if t >= 12.55 else i
        ry = ly + 96 + j * 96
        k = 1.0
        if t >= 12.55:
            if i == 0:
                ry -= 60 * (1 - drop)
                k = drop
            else:
                ry -= 96 * (1 - drop)
        c.save()
        c.clipRect(rect(x, ly + 54, w, 440))
        c.drawRect(rect(x + 24, ry - 34, w - 48, 72), paint(SOFT if i else PANEL, alpha * k))
        c.drawRect(rect(x + 24, ry - 34, w - 48, 72), paint(LINE if i else PRIMARY, alpha * k, stroke=1 if i else 2))
        text(c, seq, x + 48, ry + 8, "x", 22, TEXT, alpha * k)
        text(c, tm, x + 150, ry - 4, "r", 14, MUTED, alpha * k)
        text(c, ev, x + 150, ry + 20, "s", 16, TEXT, alpha * k)
        text(c, obj, x + 520, ry + 8, "r", 16, TEXT, alpha * k)
        h = hx
        if i == 0 and t < 13.35:  # the new link's hash settles character by character
            n = latched(t, 12.75, 40, 14)
            seed = int(t * 60)
            h = "".join(ch if (q < n or ch == " ") else HEX[(seed * 7 + q * 13) % 16]
                        for q, ch in enumerate(hx[:14])) + " …"
        text(c, h, x + w - 92, ry + 8, "m", 17, SUCCESS if i == 0 else MUTED, alpha * k, "r")
        tv = 14.1 + i * .17
        if t >= tv:
            kv = arr(t, tv, tv + .12)
            chk = skia.Path()
            cx_, cy_ = x + w - 70, ry + 2
            chk.moveTo(cx_ - 8, cy_)
            chk.lineTo(cx_ - 2, cy_ + 6)
            chk.lineTo(cx_ + 9, cy_ - 7)
            c.drawPath(chk, paint(SUCCESS_FILL, alpha * k * kv, stroke=3.2))
        # link to predecessor
        if i < len(rows) - 1:
            c.drawLine(x + 70, ry + 38, x + 70, ry + 62, paint(PRIMARY if i == 0 else BORDER, alpha * k, stroke=3))
        c.restore()
    k = arr(t, 13.6, 13.9)
    text(c, "Each link includes the hash of its predecessor.", x + 24, ly + 478, "r", 14, MUTED, alpha * k)


# ---------------------------------------------------------------- mark
def mark(c, x, y, size, tile=True, parts=None):
    """tile: public/img/belegbaum-icon.svg, else public/img/belegbaum-mark.svg in white (as in the sidebar);
    parts = progress of (ground, trunk, sheet, line 1, line 2) for the build."""
    s = size / 32
    ground, trunk, sheet, l1, l2 = parts or (1, 1, 1, 1, 1)
    if tile:
        x0, x1, top, cut, foot, base, gx, gw = 8, 24, 4, 6, 20, 24, 4, 24
        lines = ((12, 10, 8, l1), (16, 14, 4, l2))
    else:
        x0, x1, top, cut, foot, base, gx, gw = 6, 26, 0, 8, 22, 28, 0, 32
        lines = ((10, 10, 12, l1), (16, 16, 6, l2))
    white = paint(0xFFFFFFFF)
    c.save()
    c.translate(x, y)
    c.scale(s, s)
    if tile:
        c.drawRect(rect(0, 0, 32, 32), paint(SIDEBAR))
    c.drawRect(rect(16 - gw / 2 * ground, base, gw * ground, 4), white)
    if trunk > 0:  # overlaps ground and sheet a little, otherwise a hairline shows between them
        c.drawRect(rect(14, base - (base - foot) * trunk - .3, 4, (base - foot) * trunk + .6), white)
    if sheet > 0:
        c.save()
        c.clipRect(rect(0, foot - (foot - top) * sheet, 32, (foot - top) * sheet), True)
        path = skia.Path()
        path.moveTo(x0, top)
        for px, py in ((x1 - cut, top), (x1, top + cut), (x1, foot), (x0, foot)):
            path.lineTo(px, py)
        path.close()
        c.drawPath(path, white)
        c.restore()
    for lx, ly, lw, p in lines:
        if p > 0:
            c.drawRect(rect(lx, ly, lw * p, 2), paint(SIDEBAR))
    c.restore()


# ---------------------------------------------------------------- camera, headline, scene
def camera(t):
    keys = [
        (0.0, 1.75, 640, 240), (0.9, 1.75, 640, 240),
        (2.4, 1.22, 800, 344), (15.5, 1.22, 800, 344),
    ]
    for (t0, s0, x0, y0), (t1, s1, x1, y1) in zip(keys, keys[1:]):
        if t <= t1:
            p = ease(t, t0, t1)
            return st.zoom(s0, s1, p), mix(x0, x1, p), mix(y0, y1, p)
    return keys[-1][1:]


ORIGIN = (960, 620)   # world camera centre lands here
LINES = [
    (0.15, 3.05, "Write the invoice."),
    (3.35, 7.65, "Send it as an e-invoice."),
    (8.05, 11.65, "Match the bank payment."),
    (12.05, 15.35, "Every change, chained and archived."),
]


def headline(c, t):
    for a, b, s in LINES:
        if a - .2 <= t < b + .25:
            ki, ko = arr(t, a, a + .22), 1 - ph(t, b, b + .18)
            k = ki * ko
            f = font("x", 64)
            # optical width with tracking −0.02em
            w = sum(f.measureText(ch) for ch in s) - .02 * 64 * (len(s) - 1)
            text(c, s, 960 - w / 2, 106 + 14 * (1 - ki) - 10 * (1 - ko), "x", 64, TEXT, k, track=-0.02)


_surface = skia.Surface(W, H)
ICON = 210


def finale_geo():
    fw = font("x", 128)
    word = sum(fw.measureText(ch) for ch in "Belegbaum") - .02 * 128 * 8
    total = ICON + 52 + word
    gx = 960 - total / 2
    gy = 520 - ICON / 2
    return gx, gy, word


def scene(t, frame):
    c = _surface.getCanvas()
    c.clear(BG)
    s, cx, cy = camera(t)
    m = ease(t, 15.5, 16.35)  # app collapses into the mark
    gx, gy, word = finale_geo()
    if m < 1:
        # app window rect on screen
        ax = ORIGIN[0] - cx * s
        ay = ORIGIN[1] - cy * s
        sx, sy, sw, sh = ax, ay, AW * s, AH * s
        X, Y = mix(sx, gx, m), mix(sy, gy, m)
        Wd, Hd = mix(sw, ICON, m), mix(sh, ICON, m)
        c.save()
        c.drawRect(rect(X + 10, Y + 18, Wd, Hd), paint(0xFF14281E, .16 * (1 - m), blur=18))
        c.clipRRect(rrect(X, Y, Wd, Hd, mix(3, 0, m)), True)
        c.translate(X, Y)
        c.scale(Wd / AW, Hd / AH)
        c.drawRect(rect(0, 0, AW, AH), paint(BG))
        sidebar(c, t)
        band(c, t)
        if t < 8.05:
            if not einvoice(c, t):
                editor(c, t)
        elif t < 12.05:
            bank(c, t, arr(t, 8.05, 8.2))
        else:
            archive(c, t, arr(t, 12.05, 12.2))
        if m > 0:
            c.drawRect(rect(0, 0, AW, AH), paint(SIDEBAR, ph(m, 0, .5)))
        c.restore()
        c.drawRect(rect(X, Y, Wd, Hd), paint(BORDER, 1 - m, stroke=1))
    else:
        gp = [ph(t, 16.35, 16.7), arr(t, 16.6, 16.85), arr(t, 16.75, 17.0), arr(t, 16.9, 17.15), arr(t, 17.05, 17.25)]
        mark(c, gx, gy, ICON, parts=gp)
        wm = arr(t, 16.65, 17.25)
        if wm > 0:
            c.save()
            c.clipRect(rect(gx + ICON + 12, 0, W, H))
            text(c, "Belegbaum", gx + ICON + 52 - 70 * (1 - wm), gy + ICON / 2 + 46, "x", 128, TEXT, wm, track=-0.02)
            c.restore()
        tg = arr(t, 17.1, 17.6)
        if tg > 0:
            text(c, "All your paperwork on one tree.",
                 960, gy + ICON + 98 + 10 * (1 - tg), "b", 44, TEXT, tg, "c")
            text(c, "Self-hosted invoicing with e-invoices and a write-once archive · MIT",
                 960, gy + ICON + 160 + 10 * (1 - tg), "r", 32, MUTED, tg, "c")
    headline(c, t)
    img = _surface.makeImageSnapshot()
    return img.toarray(colorType=skia.kRGBA_8888_ColorType)[:, :, :3].copy()


def samples(t):
    fast = (1.0 < t < 2.6) or (4.55 < t < 5.3) or (7.8 < t < 8.3) or (11.8 < t < 12.3) or (15.4 < t < 16.4)
    return 3 if fast else 1


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "sheet":
        import cv2
        ts = [float(v) for v in sys.argv[2:]] or [i * 0.5 for i in range(40)]
        tiles = [cv2.resize(scene(t, round(t * FPS)), (480, 270)) for t in ts]
        while len(tiles) % 5:
            tiles.append(np.zeros_like(tiles[0]))
        rows = [np.hstack(tiles[i:i + 5]) for i in range(0, len(tiles), 5)]
        Path("out").mkdir(exist_ok=True)
        cv2.imwrite("out/sheet.png", np.vstack(rows)[:, :, ::-1])
    elif cmd == "still":
        import cv2
        Path("out").mkdir(exist_ok=True)
        for v in sys.argv[2:]:
            t = float(v)
            cv2.imwrite(f"out/still-{t:05.2f}.png", scene(t, round(t * FPS))[:, :, ::-1])
    elif cmd == "render":
        st.render(scene, sys.argv[2], SECONDS, fps=FPS, samples=samples, threads=6)
