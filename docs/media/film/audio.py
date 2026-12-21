"""Original score and sound design for the Belegbaum film (synthesized, no third-party recordings)."""
import os
import sys
import numpy as np
from scipy.signal import lfilter
sys.path.insert(0, os.environ.get("CINETIC_SCRIPTS", "cinetic-studio/scripts"))
import stage as st
import film

R, SEC = 48000, film.SECONDS
N = R * SEC
bus = np.zeros((N, 2), "f4")
rng = np.random.default_rng(11)


def place(y, t, gain=1.0, pan=0.0):
    a = int(t * R)
    if a < 0:
        y, a = y[-a:], 0
    if a >= N:
        return
    y = y[: N - a]
    l, r = np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)
    bus[a:a + len(y), 0] += y * gain * l * 1.41
    bus[a:a + len(y), 1] += y * gain * r * 1.41


def hz(n):
    return 440 * 2 ** ((n - 69) / 12)


def env(n, a, d):
    t = np.arange(n) / R
    return np.minimum(1, t / a) * np.exp(-t / d)


def lowpass(x, cutoff):
    k = 1 - np.exp(-2 * np.pi * cutoff / R)
    return lfilter([k], [1, k - 1], x).astype("f4")


def noise(n):
    return rng.standard_normal(n).astype("f4")


def marimba(m, dur=.6):
    n = int(dur * R); tt = np.arange(n) / R
    f = hz(m)
    y = np.sin(2 * np.pi * f * tt) * env(n, .002, .22) + .5 * np.sin(2 * np.pi * f * 4 * tt) * env(n, .001, .03)
    return y.astype("f4")


# --- music: F major, 100 bpm; pad + marimba ostinato + soft kick
BEAT = 0.6
CH = [(0, [53, 57, 60, 65]), (4.0, [50, 57, 60, 65]), (8.0, [46, 53, 58, 62]),
      (12.0, [48, 55, 60, 64]), (15.5, [41, 53, 57, 60, 65])]
for i, (t0, notes) in enumerate(CH):
    t1 = CH[i + 1][0] if i + 1 < len(CH) else SEC
    n = int((t1 - t0 + 1.0) * R); tt = np.arange(n) / R
    pad = sum(np.sin(2 * np.pi * hz(m) * tt) + .25 * np.sin(2 * np.pi * hz(m) * 3.001 * tt) for m in notes)
    e = np.minimum(1, tt / .5) * np.clip((t1 - t0 + 1.0 - tt) / 1.0, 0, 1)
    if i == len(CH) - 1:
        e = np.minimum(1, tt / .05) * np.exp(-tt / 2.4)
    place(lowpass(pad * e, 1100) * .05, t0)
pattern = [0, 2, 3, 2, 1, 3, 2, 3]
k, t = 0, 0.0
while t < 15.4:
    notes = [c for c in CH if c[0] <= t][-1][1]
    m = notes[pattern[k % 8] % len(notes)] + 12
    place(marimba(m), t, .07 if k % 2 == 0 else .045, pan=.3 * np.sin(k * .7))
    k += 1
    t += BEAT / 2
for b in np.arange(0, 15.4, BEAT * 2):
    n = int(.25 * R); tt = np.arange(n) / R
    f = 48 + 60 * np.exp(-tt / .03)
    place((np.sin(2 * np.pi * np.cumsum(f) / R) * env(n, .002, .1)).astype("f4"), b, .2)


# --- sound design
def click():
    n = int(.03 * R)
    x = noise(n)
    return (x - lowpass(x, 2200)) * env(n, .0003, .004)


def tick(freq=2800, d=.015):
    n = int(.08 * R); tt = np.arange(n) / R
    return (np.sin(2 * np.pi * freq * tt) * env(n, .0005, d)).astype("f4")


def whoosh(dur=.3, lo=400, hi=3000):
    n = int(dur * R); tt = np.arange(n) / R
    x = lowpass(noise(n), hi)
    x = x - lowpass(x, lo)
    return x * np.sin(np.pi * tt / dur) ** 2


def thump(f=120, d=.08):
    n = int(.3 * R); tt = np.arange(n) / R
    return (np.sin(2 * np.pi * f * tt) * env(n, .002, d)).astype("f4")


def stamp():
    y = thump(90, .06)
    y[:int(.03 * R)] += .5 * click()
    return y


place(tick(1760, .1), 6.4, .1, .4)                         # viewed
for i in range(0, 12, 2):                                  # open total counts down
    place(tick(2600 - 60 * i, .008), 9.8 + i * .05, .06, .35)
place(whoosh(.35, 500, 3500), 10.7, .12, .35)              # paid row leaves
place(click() * 2, 13.85, .45, .3)                          # verify pressed
for i in range(4):
    place(tick(1760 + 220 * i, .05), 14.1 + i * .17, .12, .3)
# typing the two rows
for r, (d, *_rest) in enumerate(film.ROWS):
    start = -0.6 + r * 1.15
    for i in range(1, len(d) + 1, 2):
        place(click(), start + i / 24, .16, -.2)
    place(thump(160, .05), start + .75, .3, .2)            # values land
place(tick(1760, .08), 1.3, .12, .3)                        # total updates
place(click() * 2, 3.05, .5, -.3)                           # send pressed
place(whoosh(.5), 3.25, .22, 0)                             # seam opens
for i in range(len(film.XML)):
    place(tick(2400 + 60 * i, .01), 3.85 + (i + 1) / 9, .07, .4)
place(tick(1397, .12), 5.0, .12, .4)
place(tick(2093, .16), 5.0, .12, .4)     # sent
for t0 in (7.85, 11.85):                                    # band sweeps
    place(whoosh(.45, 300, 2500), t0 - .05, .3, 0)
for i in range(4):
    place(tick(2000 + 150 * i, .012), 8.25 + i * .09, .1, -.3)
n = int(.7 * R); tt = np.arange(n) / R                      # link draws: rising tone
f = 600 + 900 * tt / .7
place((np.sin(2 * np.pi * np.cumsum(f) / R) * np.sin(np.pi * tt / .7) ** 2 * .3).astype("f4"), 9.0, .25, .1)
place(marimba(77, 1.0), 9.75, .25, .3)
place(marimba(84, 1.0) * .6, 9.75, .25, .3)   # paid
place(stamp(), 12.55, .55, 0)                               # new chain link
for i in range(0, 14, 2):
    place(tick(3200, .006), 12.75 + i / 40, .08, .3)
place(tick(1568, .2), 13.35, .1, .3)
place(whoosh(.7, 200, 2000), 15.35, .3, 0)                  # collapse
for i, m in enumerate((65, 69, 72, 77)):                     # tree grows
    place(marimba(m, 1.2), 16.35 + i * .17, .22, -.3 + .2 * i)
n = int(3 * R); tt = np.arange(n) / R
bell = sum(a * np.sin(2 * np.pi * hz(89) * r * tt) * np.exp(-tt / d) for a, r, d in ((1, 1, 1.5), (.4, 2.76, .5)))
place(bell.astype("f4") * .06, 16.7)

st.finish("out/picture.mp4", "out/belegbaum-film.mp4", SEC, film.FPS, bed=bus, lufs=-15)
print("ok")
