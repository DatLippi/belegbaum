"""Belegbaum – 20-second README film (cinetic-studio, Skia renderer).

One invoice travels through the app in the look "Nachtblau" on a night-blue stage. The highlight in the
sidebar glides from page to page; at the end the window becomes the white sheet of the Belegbaum mark.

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
STAGE = 0xFF0F1728
BG = 0xFFF1F4F9
PANEL = 0xFFFFFFFF
SOFT = 0xFFF6F8FB
SIDEBAR = 0xFF0F1728
SIDEBAR_ACT = 0xFF26345A
SIDE_TEXT = 0xFFCDD5E5
SIDE_MUTED = 0xFF93A0BA
SIDE_LINE = 0xFF26334F
AREA_MARK = 0xFF5B6A8A
ACCENT = 0xFFFFC48A
PRIMARY = 0xFF24407F
PRIMARY_DARK = 0xFF1A3066
PRIMARY_SOFT = 0xFFE2E8F6
TEXT = 0xFF0F1728
MUTED = 0xFF56627A
BORDER = 0xFFD5DBE6
LINE = 0xFFE4E8F0
SUCCESS = 0xFF226B3C
SUCCESS_FILL = 0xFF3F9B5A
SUCCESS_SOFT = 0xFFE9F4EC
WARN = 0xFF9A4F00
INFO = 0xFF1F5F8F
INFO_FILL = 0xFF4AA3D8
INFO_SOFT = 0xFFE4F0F8

MONO = next((f for f in ("/usr/share/fonts/noto/NotoSansMono-Regular.ttf",
                         "/usr/share/fonts/truetype/noto/NotoSansMono-Regular.ttf",
                         "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf") if Path(f).exists()), "")
FONT_FILES = {
    "r": HERE / "fonts/Archivo-400.ttf", "s": HERE / "fonts/Archivo-600.ttf",
    "b": HERE / "fonts/Archivo-700.ttf", "x": HERE / "fonts/Archivo-800.ttf",
    "m": Path(MONO),
}
TF = {k: skia.Typeface.MakeFromFile(str(v)) for k, v in FONT_FILES.items()}


@lru_cache(None)
def font(kind, size):
    f = skia.Font(TF[kind], size)
    f.setSubpixel(True)
    f.setHinting(skia.FontHinting.kNone)
    f.setLinearMetrics(True)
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


def rrect(x, y, w, h, r=12):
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


def button(c, x, y, w, h, s, alpha=1.0, primary=False, pressed=False):
    c.drawRRect(rrect(x, y, w, h, 9), paint((PRIMARY_DARK if pressed else PRIMARY) if primary else PANEL, alpha))
    if not primary:
        c.drawRRect(rrect(x, y, w, h, 9), paint(BORDER, alpha, stroke=1))
    text(c, s, x + w / 2, y + h / 2 + 5, "s", 14, PANEL if primary else TEXT, alpha, "c")


def label(c, s, x, y, color, alpha=1.0, size=11, anchor="l"):
    return text(c, s.upper(), x, y, "b", size, color, alpha, anchor, track=0.1)


ph, arr, mix = st.phase, st.arrive, st.mix


def ease(t, a, b):
    return st.travel(t, a, b, 2.4)


def latched(t, a, rate, n):
    return max(0, min(n, int((t - a) * rate))) if t >= a else 0


# ---------------------------------------------------------------- the app in world space
AW, AH = 1440, 846
SB = 240          # sidebar
BAND = 76         # header
CX0 = SB + 28     # content left
CY0 = BAND + 24   # content top
CARD = 570        # height of the large cards

PAGES = [  # (start of the change, title, entry in the sidebar)
    (-1.0, "New invoice", "Invoices"),
    (7.85, "Bank reconciliation", "Bank reconciliation"),
    (11.85, "Archive & GoBD", "Archive & GoBD"),
]
NAV = [("Overview", ["Dashboard", "Tutorial"]),
       ("Sales", ["Invoices", "Quotes", "Recurring", "Clients", "Products"]),
       ("Finance", ["Payments", "Bank reconciliation", "Expenses", "Dunning"]),
       ("Work", ["Projects", "Tasks", "Time tracking", "Vendors"]),
       ("System", ["Reports", "Archive & GoBD", "Settings"])]


def nav_rows():
    """Baselines of the group names and entries, spaced like the app in a window of this height."""
    y, groups, items = BAND + 20, [], {}
    for group, names in NAV:
        groups.append((group, y))
        y += 1
        for name in names:
            y += 27
            items[name] = y
        y += 29
    return groups, items


GROUPS, ITEMS = nav_rows()


def page_state(t):
    """Index of the current page and progress of the change to it."""
    idx, prog = 0, 1.0
    for i, (a, *_rest) in enumerate(PAGES):
        if t >= a:
            idx, prog = i, ease(t, a, a + 0.4) if i else 1.0
    return idx, prog


def sidebar(c, t):
    c.drawRect(rect(0, 0, SB, AH), paint(SIDEBAR))
    mark(c, 20, 20, 28)
    text(c, "Belegbaum", 58, 40, "x", 18, PANEL, track=-0.01)
    idx, prog = page_state(t)
    here = ITEMS[PAGES[idx][2]]
    y = mix(ITEMS[PAGES[idx - 1][2]], here, prog) if idx else here
    c.drawRect(rect(0, y - 18.5, SB, 27), paint(SIDEBAR_ACT))
    for group, gy in GROUPS:
        label(c, group, 20, gy, SIDE_MUTED)
    for name, iy in ITEMS.items():
        on = abs(iy - y) < 13.5
        if on:
            c.drawRect(rect(18, iy - 12, 14, 14), paint(ACCENT))
        else:
            c.drawRect(rect(20, iy - 10, 10, 10), paint(AREA_MARK))
        text(c, name, 42, iy, "b" if on else "r", 14, PANEL if on else SIDE_TEXT)


def header(c, t):
    c.drawRect(rect(SB, 0, AW - SB, BAND), paint(PANEL))
    c.drawLine(SB, BAND, AW, BAND, paint(BORDER, stroke=1))
    idx, prog = page_state(t)
    if prog < 1:
        text(c, PAGES[idx - 1][1], SB + 28, 47, "x", 26, TEXT, 1 - ph(prog, 0, .45), track=-0.02)
    k = ph(prog, .45, 1)
    text(c, PAGES[idx][1], SB + 28, 47 + 8 * (1 - k), "x", 26, TEXT, k, track=-0.02)
    c.drawRRect(rrect(AW - 440, 21, 240, 34, 9), paint(PANEL))
    c.drawRRect(rrect(AW - 440, 21, 240, 34, 9), paint(BORDER, stroke=1))
    text(c, "Search...", AW - 428, 43, "r", 13, MUTED)
    c.drawRRect(rrect(AW - 172, 23, 30, 30, 9), paint(PRIMARY))
    text(c, "MS", AW - 157, 43, "b", 12, PANEL, 1, "c")
    text(c, "Muster Studio", AW - 132, 43, "s", 13, TEXT)


def status(c, kind, x, y, alpha=1.0):
    """Status marks as in the app: draft dashed, open and viewed hollow, the others filled."""
    ink, col = {"DRAFT": (MUTED, MUTED), "OPEN": (INFO, INFO_FILL), "VIEWED": (INFO, INFO_FILL),
                "PAID": (SUCCESS, SUCCESS_FILL), "OK": (SUCCESS, SUCCESS_FILL)}[kind]
    if kind in ("PAID", "OK"):
        c.drawRect(rect(x, y - 9, 9, 9), paint(col, alpha))
    else:
        p = paint(col, alpha, stroke=1.5 if kind == "DRAFT" else 2)
        if kind == "DRAFT":
            p.setPathEffect(skia.DashPathEffect.Make([2.5, 2], 0))
        c.drawRect(rect(x + 1, y - 8, 7, 7), p)
    label(c, kind, x + 16, y, ink, alpha)


def card(c, x, y, w, h, alpha=1.0):
    c.drawRRect(rrect(x, y, w, h), paint(PANEL, alpha))
    c.drawRRect(rrect(x, y, w, h), paint(BORDER, alpha, stroke=1))


# ---------------------------------------------------------------- scene 1+2: invoice editor and e-invoice
ROWS = [("Website relaunch", "1", "2,400.00 EUR", "2,400.00 EUR"),
        ("Hosting (12 months)", "12", "15.00 EUR", "180.00 EUR")]
TOTALS = [("Subtotal", "2,580.00 EUR"), ("VAT 19%", "490.20 EUR")]
TOTAL = "3,070.20 EUR"
NUMBER = "RE-2026-0142"
CLIENT = "Muster Werkstatt GmbH"


def editor(c, t, alpha=1.0):
    x, y, w = CX0, CY0, AW - CX0 - 28
    card(c, x, y, w, CARD, alpha)
    label(c, "Client", x + 24, y + 36, MUTED, alpha)
    text(c, CLIENT, x + 24, y + 62, "b", 18, TEXT, alpha)
    label(c, "Invoice no.", x + 520, y + 36, MUTED, alpha)
    text(c, NUMBER, x + 520, y + 62, "s", 18, TEXT, alpha)
    label(c, "Date", x + 760, y + 36, MUTED, alpha)
    text(c, "17/12/2026", x + 760, y + 62, "r", 18, TEXT, alpha)
    sent = t >= 3.45
    status(c, "OPEN" if sent else "DRAFT", x + w - 96, y + 58, alpha)
    # table
    ty = y + 112
    c.drawLine(x + 24, ty + 14, x + w - 24, ty + 14, paint(TEXT, alpha, stroke=1))
    for lab, xx, anc in (("Description", x + 24, "l"), ("Quantity", x + 640, "r"),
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
    vals = [("2,580.00 EUR", "490.20 EUR", TOTAL), ("2,400.00 EUR", "456.00 EUR", "2,856.00 EUR")][0 if two else 1]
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
    by = y + 506
    button(c, x + 24, by, 150, 40, "PDF (ZUGFeRD)", alpha)
    button(c, x + 186, by, 130, 40, "Send email", alpha, primary=True, pressed=3.05 <= t < 3.4)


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
    gap = 24 * o
    half = (w - gap) / 2
    # left: ZUGFeRD PDF page
    lx = x
    card(c, lx, y, half, CARD)
    label(c, "ZUGFeRD · PDF/A-3b", lx + 24, y + 36, MUTED)
    px, py, pw, ph_ = lx + 60, y + 58, half - 120, 482
    c.drawRect(rect(px + 6, py + 8, pw, ph_), paint(STAGE, .10, blur=6))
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
    for i in range(4):
        c.drawRect(rect(px + 28, py + 320 + i * 22, (pw - 56) * (1 - (i % 3) * .2), 6), paint(LINE))
    # attachment chip inside the PDF
    k = arr(t, 4.1, 4.35)
    c.drawRRect(rrect(px + 28, py + ph_ - 58, 190, 36, 9), paint(INFO_SOFT, k))
    c.drawRRect(rrect(px + 28, py + ph_ - 58, 190, 36, 9), paint(INFO, k, stroke=1))
    text(c, "factur-x.xml embedded", px + 42, py + ph_ - 35, "s", 13, INFO, k)
    # right: XRechnung XML
    rx = x + half + gap
    card(c, rx, y, half, CARD)
    label(c, "XRechnung 3.0 · UBL", rx + 24, y + 36, MUTED)
    c.drawRRect(rrect(rx + 24, y + 58, half - 48, 420, 9), paint(SOFT))
    n = latched(t, 3.85, 9, len(XML))
    for i, line in enumerate(XML[:n]):
        hi = "PayableAmount" in line or "<cbc:ID>" in line
        text(c, line, rx + 40, y + 92 + i * 39, "m", 14, SUCCESS if hi else TEXT)
    k = arr(t, 5.0, 5.2)
    if t < 6.4:
        status(c, "OPEN", rx + 24, y + 530, k)
        text(c, "Sent to buchhaltung@muster-werkstatt.example", rx + 100, y + 530, "r", 14, MUTED, k)
    else:
        kv = arr(t, 6.4, 6.6)
        c.drawRRect(rrect(rx + 12, y + 500, half - 24, 50, 9), paint(INFO_SOFT, kv))
        status(c, "VIEWED", rx + 24, y + 530, 1)
        text(c, "Opened by the client · 17/12, 11:02", rx + 116, y + 530, "s", 14, INFO, kv)
    # the closing editor, still visible for the first frames of the seam
    if o < 1:
        c.saveLayerAlpha(None, int(255 * (1 - ph(o, 0, .35))))
        editor(c, t)
        c.restore()
    return True


# ---------------------------------------------------------------- scene 3: bank reconciliation
BANK = [("15/12", "Muster Immobilien", "Office rent 12/2026", "−950.00 EUR"),
        ("16/12", "Muster Werkstatt GmbH", "RE-2026-0142", "3,070.20 EUR"),
        ("16/12", "Beispiel Telefon", "Customer 88213", "−39.99 EUR"),
        ("17/12", "Handel & Partner KG", "RE-2026-0139", "714.00 EUR")]


def bank(c, t, alpha=1.0):
    x, y = CX0, CY0
    w = AW - CX0 - 28
    lw = w * .58
    card(c, x, y, lw, CARD, alpha)
    label(c, "Bank transactions · CAMT.053", x + 24, y + 36, MUTED, alpha)
    ty = y + 80
    c.drawLine(x + 24, ty + 12, x + lw - 24, ty + 12, paint(TEXT, alpha, stroke=1))
    for lab, xx, anc in (("Date", x + 24, "l"), ("Payee / payer", x + 110, "l"),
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
    card(c, ox, y, ow, CARD, alpha)
    label(c, "Open invoices", ox + 24, y + 36, MUTED, alpha)
    paid = t >= 9.75
    inv = [(NUMBER, CLIENT, TOTAL, "PAID" if paid else "OPEN"),
           ("RE-2026-0139", "Handel & Partner KG", "714.00 EUR", "OPEN"),
           ("RE-2026-0131", "Atelier Gestaltung AG", "1,190.00 EUR", "OPEN")]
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
        status(c, stt, ox + ow - 24 - 52, iy + 27, a_)
        c.drawLine(ox + 24, iy + 46, ox + ow - 24, iy + 46, paint(LINE, a_, stroke=1))
    # open total counts down once the payment is matched
    c.drawLine(ox + 24, y + 496, ox + ow - 24, y + 496, paint(TEXT, alpha, stroke=1))
    label(c, "Open total", ox + 24, y + 532, MUTED, alpha)
    v = 4974.20 - 3070.20 * ease(t, 9.8, 10.4)
    cents = int(round(v * 100))
    txt = f"{cents / 100:,.2f} EUR"
    text(c, txt, ox + ow - 24, y + 536, "x", 24, WARN, alpha, "r")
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
        c.drawCircle(x0, y0, 5, paint(PRIMARY, alpha))
        if p >= 1:
            c.drawCircle(x1, y1, 5, paint(PRIMARY, alpha))


# ---------------------------------------------------------------- scene 4: archive and hash chain
CHAIN = [  # newest first after the drop
    ("#418", "17/12, 10:42", "payment.created", NUMBER, "9f3a 61c0 e2d7 …"),
    ("#417", "17/12, 09:15", "invoice.emailed", NUMBER, "c71e 08ab 4f93 …"),
    ("#416", "17/12, 09:14", "invoice.updated", NUMBER, "04bd 7e21 9ac5 …"),
    ("#415", "17/12, 09:12", "invoice.created", NUMBER, "e5d2 33f7 1b08 …"),
]
HEX = "0123456789abcdef"


def archive(c, t, alpha=1.0):
    x, y = CX0, CY0
    w = AW - CX0 - 28
    # integrity strip
    c.drawRRect(rrect(x, y, w, 92), paint(SUCCESS_SOFT, alpha))
    c.drawRRect(rrect(x, y, w, 92), paint(SUCCESS_FILL, alpha, stroke=1))
    status(c, "OK", x + 24, y + 54, alpha)
    text(c, "Integrity confirmed", x + 76, y + 54, "b", 18, TEXT, alpha)
    if t >= 14.85:
        text(c, "checked 17/12/2026, 10:43", x + 76, y + 76, "r", 13, MUTED, alpha * arr(t, 14.85, 15.05))
    for i, (lab, val) in enumerate((("Chain links", "418"), ("Archive versions", "97"), ("Log entries", "418"))):
        xx = x + 380 + i * 190
        label(c, lab, xx, y + 38, MUTED, alpha)
        v = val if t >= 12.95 or i == 1 else str(int(val) - 1)
        text(c, v, xx, y + 70, "b", 24, TEXT, alpha)
    button(c, x + w - 144, y + 26, 120, 40, "Verify again", alpha, pressed=13.85 <= t < 14.05)
    if 13.85 <= t < 14.05:
        c.drawRRect(rrect(x + w - 144, y + 26, 120, 40, 9), paint(PRIMARY, alpha, stroke=2))
    # chain list
    ly = y + 116
    card(c, x, ly, w, CARD - 116, alpha)
    label(c, "Hash chain (newest first)", x + 24, ly + 36, MUTED, alpha)
    drop = ease(t, 12.55, 12.95)
    rows = CHAIN if t >= 12.55 else CHAIN[1:]
    for i, (seq, tm, ev, obj, hx) in enumerate(rows):
        j = i if t >= 12.55 else i
        ry = ly + 86 + j * 90
        k = 1.0
        if t >= 12.55:
            if i == 0:
                ry -= 60 * (1 - drop)
                k = drop
            else:
                ry -= 90 * (1 - drop)
        c.save()
        c.clipRect(rect(x, ly + 49, w, 360))
        c.drawRRect(rrect(x + 24, ry - 32, w - 48, 68, 9), paint(SOFT if i else PANEL, alpha * k))
        c.drawRRect(rrect(x + 24, ry - 32, w - 48, 68, 9), paint(LINE if i else PRIMARY, alpha * k, stroke=1 if i else 2))
        text(c, seq, x + 48, ry + 8, "x", 22, TEXT, alpha * k)
        text(c, tm, x + 150, ry - 4, "r", 14, MUTED, alpha * k)
        text(c, ev, x + 150, ry + 20, "s", 16, TEXT, alpha * k)
        text(c, obj, x + 520, ry + 8, "r", 16, TEXT, alpha * k)
        h = hx
        if i == 0 and 12.55 <= t < 13.35:  # the new link's hash settles character by character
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
            c.drawLine(x + 70, ry + 36, x + 70, ry + 58, paint(PRIMARY if i == 0 else BORDER, alpha * k, stroke=3))
        c.restore()
    k = arr(t, 13.6, 13.9)
    text(c, "Each link includes the hash of its predecessor.", x + 24, ly + 432, "r", 14, MUTED, alpha * k)


# ---------------------------------------------------------------- mark
def mark(c, x, y, size, parts=None):
    """public/img/belegbaum-mark.svg in white, as in the sidebar;
    parts = progress of (cut corner, trunk, ground, line 1, line 2) for the build."""
    s = size / 32
    corner, trunk, ground, l1, l2 = parts or (1, 1, 1, 1, 1)
    white = paint(PANEL)
    c.save()
    c.translate(x, y)
    c.scale(s, s)
    path = skia.Path()
    path.moveTo(6, 0)
    for px, py in ((26 - 8 * corner, 0), (26, 8 * corner), (26, 22), (6, 22)):
        path.lineTo(px, py)
    path.close()
    c.drawPath(path, white)
    if trunk > 0:  # overlaps sheet and ground a little, otherwise a hairline shows between them
        c.drawRect(rect(14, 21.7, 4, 6.6 * trunk), white)
    if ground > 0:
        c.drawRect(rect(16 - 16 * ground, 28, 32 * ground, 4), white)
    for lx, ly, lw, p in ((10, 10, 12, l1), (16, 16, 6, l2)):
        if p > 0:
            c.drawRect(rect(lx, ly, lw * p, 2), paint(STAGE))
    c.restore()


# ---------------------------------------------------------------- camera, headline, scene
def camera(t):
    keys = [
        (0.0, 1.75, 690, 262), (0.9, 1.75, 690, 262),
        (2.4, 1.27, 720, 362), (15.5, 1.27, 720, 362),
    ]
    for (t0, s0, x0, y0), (t1, s1, x1, y1) in zip(keys, keys[1:]):
        if t <= t1:
            p = ease(t, t0, t1)
            return st.zoom(s0, s1, p), mix(x0, x1, p), mix(y0, y1, p)
    return keys[-1][1:]


ORIGIN = (960, 620)   # world camera centre lands here
LINES = [
    (-1.0, 3.05, "Write the invoice."),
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
            text(c, s, 960 - w / 2, 104 + 14 * (1 - ki) - 10 * (1 - ko), "x", 64, PANEL, k, track=-0.02)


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
    c.clear(STAGE)
    s, cx, cy = camera(t)
    m = ease(t, 15.5, 16.35)  # the window becomes the sheet of the mark
    gx, gy, word = finale_geo()
    if m < 1:
        # app window rect on screen
        ax = ORIGIN[0] - cx * s
        ay = ORIGIN[1] - cy * s
        sx, sy, sw, sh = ax, ay, AW * s, AH * s
        u = ICON / 32
        X, Y = mix(sx, gx + 6 * u, m), mix(sy, gy, m)
        Wd, Hd = mix(sw, 20 * u, m), mix(sh, 22 * u, m)
        shape = rrect(X, Y, Wd, Hd, mix(14, 0, m))
        c.save()
        c.clipRRect(shape, True)
        c.translate(X, Y)
        c.scale(Wd / AW, Hd / AH)
        c.drawRect(rect(0, 0, AW, AH), paint(BG))
        sidebar(c, t)
        header(c, t)
        if t < 8.05:
            if not einvoice(c, t):
                editor(c, t)
        elif t < 12.05:
            bank(c, t, arr(t, 7.95, 8.2))  # already half there at the change, no empty frame
        else:
            archive(c, t, arr(t, 11.95, 12.2))
        if m > 0:
            c.drawRect(rect(0, 0, AW, AH), paint(PANEL, ph(m, 0, .5)))
        c.restore()
        c.drawRRect(shape, paint(SIDE_LINE, 1 - m, stroke=1.5))
    else:
        gp = [arr(t, 16.35, 16.6), arr(t, 16.5, 16.75), arr(t, 16.65, 16.95), arr(t, 16.9, 17.15), arr(t, 17.05, 17.25)]
        mark(c, gx, gy, ICON, parts=gp)
        wm = arr(t, 16.65, 17.25)
        if wm > 0:
            c.save()
            c.clipRect(rect(gx + ICON + 12, 0, W, H))
            text(c, "Belegbaum", gx + ICON + 52 - 70 * (1 - wm), gy + ICON / 2 + 46, "x", 128, PANEL, wm, track=-0.02)
            c.restore()
        tg = arr(t, 17.1, 17.6)
        if tg > 0:
            text(c, "All your paperwork on one tree.",
                 960, gy + ICON + 98 + 10 * (1 - tg), "b", 44, ACCENT, tg, "c")
            text(c, "Self-hosted invoicing with e-invoices and a write-once archive · MIT",
                 960, gy + ICON + 160 + 10 * (1 - tg), "r", 32, SIDE_TEXT, tg, "c")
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
        st.render(scene, sys.argv[2], SECONDS, fps=FPS, samples=samples, threads=min(4, os.cpu_count() or 1),
                  cache="out/parts", inputs=[HERE / "film.py", *HERE.glob("fonts/*.ttf")])  # an interrupted render continues
