# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "scipy==1.18.1", "soundfile==0.14.0"]
# ///
"""Author the Stamina Lab WAV masters and Source 2 sound bank.

Use "uv run --script addons/stamina_lab/scripts/mix_audio.py" to remix from
local recordings. The game build uses the finished masters directly. Time
arguments below are milliseconds, including the trim offsets in each take.
"""

from __future__ import annotations

from fractions import Fraction
from functools import lru_cache
import io
from pathlib import Path
import struct
import wave

import numpy as np
from scipy import signal
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
AUDIO = ROOT / "references/audio"
SAMPLES = ROOT / "content/sounds/stamina_lab"
BANK = ROOT / "content/soundevents/stamina_lab.vsndevts"
RATE = 44_100
HEADER = "<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:generic:version{7412167c-06e9-4698-aff2-e63eb59037e7} -->"
TAKE = {
    "voice1": AUDIO / "halgrimm-human-grunts-2-hq-preview.mp3",
    "voice2": AUDIO / "nocturnal-vanguard-female-hurt-grunts.ogg",
    "coat": AUDIO / "foley/870604.flac",
    "body": AUDIO / "foley/503277.mp3",
    "cloth": AUDIO / "foley/486396.mp3",
    "chain": AUDIO / "foley/874471.mp3",
    "snap": AUDIO / "foley/679776.mp3",
    "shiver": AUDIO / "foley/275159.mp3",
    "slide": AUDIO / "foley/815764.mp3",
    "stone": AUDIO / "foley/521590.mp3",
    "grit": AUDIO / "foley/521588.mp3",
    "breath": AUDIO / "foley/682879.mp3",
    "pant": AUDIO / "foley/682882.mp3",
    "forest": AUDIO / "foley/530907.mp3",
    "air1": AUDIO / "foley/60007.mp3",
    "air2": AUDIO / "foley/60004.mp3",
    "air3": AUDIO / "foley/59988.mp3",
    "air4": AUDIO / "foley/60013.mp3",
}


def samples(ms: float) -> int:
    return round(ms * RATE / 1000)


def amp(db: float) -> float:
    return 10 ** (db / 20)


@lru_cache(maxsize=48)
def take(name: str) -> np.ndarray:
    src = TAKE.get(name, AUDIO / "foley" / f"{name}.flac")
    x, rate = sf.read(src, always_2d=True)
    x = x.mean(axis=1)
    if rate != RATE:
        x = signal.resample_poly(x, RATE, rate, window=("kaiser", 10))
    return x


def tone(x: np.ndarray, lo: int, hi: int) -> np.ndarray:
    band = signal.butter(3, (lo, hi), btype="bandpass", output="sos", fs=RATE)
    return signal.sosfilt(band, x)


def level(x: np.ndarray, db: float, window: float = 14) -> np.ndarray:
    """Set the loudest short window to a desired RMS level, retaining the tail."""
    n = min(len(x), samples(window))
    power = np.cumsum(np.r_[0., x * x])
    rms = np.sqrt((power[n:] - power[:-n]).max() / n)
    if rms < 1e-8:
        raise ValueError("The chosen source window is silent")
    return x * (amp(db) / rms)


def ramp(n: int) -> np.ndarray:
    return np.sin(np.linspace(0, np.pi / 2, n)) ** 2


def layer(
    name: str, offset: float, start: float, length: float, speed: float,
    db: float, lo: int, hi: int, attack: float = 0.6, tail: float = 27,
) -> tuple[int, np.ndarray]:
    """Take a passage, vary speed, shape its spectrum and place it in the mix."""
    k = samples(offset)
    n = samples(length)
    src = take(name)[k:k + int(np.ceil(n * speed)) + 1]
    if len(src) < int(n * speed):
        raise ValueError(f"{name} cannot supply {length} ms at speed {speed} from {offset} ms")
    if speed != 1:
        ratio = Fraction(str(speed))
        src = signal.resample_poly(src, ratio.denominator, ratio.numerator, window=("kaiser", 10))
    x = tone(src[:n], lo, hi)
    x[:samples(attack)] *= ramp(samples(attack))
    x[-samples(tail):] *= ramp(samples(tail))[::-1]
    return samples(start), level(x, db)


def write_changed(path: Path, data: bytes) -> None:
    if path.exists() and path.read_bytes() == data:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def write_wave(path: Path, x: np.ndarray, *, loop: bool) -> None:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as stream:
        stream.setnchannels(1)
        stream.setsampwidth(2)
        stream.setframerate(RATE)
        stream.writeframes(np.rint(x * 32767).astype("<i2").tobytes())
    riff = bytearray(buf.getvalue())
    if loop:
        # Source 2 recognizes a pair of RIFF loop cues. Leave a brief intro
        # and a matching post-loop guard sample for the interpolating mixer.
        points = [samples(600), len(x) - 1]
        chunk = struct.pack("<I", len(points))
        for i, position in enumerate(points, start=1):
            chunk += struct.pack("<II4sIII", i, position, b"data", 0, 0, position)
        riff += struct.pack("<4sI", b"cue ", len(chunk)) + chunk
        struct.pack_into("<I", riff, 4, len(riff) - 8)
    write_changed(path, riff)


class Mixer:
    def __init__(self) -> None:
        self.events = [HEADER, "{"]

    def publish(self, event: str, stem: str, x: np.ndarray, volume: float, distance: int, loop: bool = False) -> None:
        write_wave(SAMPLES / f"sl_{stem}.wav", x, loop=loop)
        self.events.extend([
            f"\tSL.{event} =",
            "\t{",
            '\t\ttype = "dota_src1_3d"',
            f"\t\tvolume = {volume:.2f}",
            "\t\tpitch = 1.0",
            f"\t\tsoundlevel = {distance}.0",
            "\t\tlimiter_on = 1.0",
            f'\t\tvsnd_files = "sounds/stamina_lab/sl_{stem}.vsnd"',
            "\t}",
        ])

    def render(
        self, event: str, stem: str, ms: float, rms: float, volume: float, distance: int,
        *layers: tuple[int, np.ndarray], space: float = -20,
    ) -> None:
        bus = np.zeros(samples(ms))
        for start, sound in layers:
            stop = min(start + len(sound), len(bus))
            bus[start:stop] += sound[:stop-start]
        # Three short early returns from stone. Keep the attack dry and
        # avoid stacking long reverb tails during a rapid exchange.
        room = tone(bus, 240, 5600)
        for delay, weight in ((18, 1), (39, -0.61), (64, 0.37)):
            i = samples(delay)
            bus[i:] += room[:-i] * amp(space) * weight
        fade = samples(min(40, ms * .16))
        bus[-fade:] *= ramp(fade)[::-1]
        # A soft ceiling catches narrow contact peaks without driving quieter
        # cues to the level of a deflection or a break.
        x = 0.90 * np.tanh(level(bus, rms) / .90)
        self.publish(event, stem, x, volume, distance)

    def save_bank(self) -> None:
        write_changed(BANK, ("\n".join([*self.events, "}", ""])).encode())


# All layer rows are source name, source trim (ms), offset in the event (ms),
# playable length (ms), speed, level (dB), low and high cut (Hz), fade in/out (ms).
def movement(mix: Mixer) -> None:
    # First contact with the heavy coat, then a short breath and buckle tick.
    for i, (cloth, air, chain) in enumerate([(714, 1180, 507), (1889, 1900, 831)], 1):
        mix.render(f"Read.{i}", f"read_{i:02}", 430, -20.0, .66, 82,
                   layer("coat", cloth, 0, 300, .80, -5, 116, 6700, 14, 110),
                   layer("pant", air, 30, 390, 1.05, -6, 235, 3800, 39, 130),
                   layer("chain", chain, 54, 140, .66, -13, 1350, 5800, 6, 92),
                   layer("wood", 0, 48, 122, .63, -13, 95, 750))
    for i, (stone, grit, cloth, gear) in enumerate([(96, 95, 1900, 496), (1807, 1559, 733, 1660)], 1):
        mix.render(f"Step.{i}", f"step_{i:02}", 282, -18.0, .55, 80,
                   layer("stone", stone, 0, 145, .80, -3, 60, 5450),
                   layer("grit", grit, 5, 235, 1.10, -9, 760, 9700, 6, 95),
                   layer("coat", cloth, 33, 225, .86, -13, 230, 4200, 26, 64),
                   layer("chain", gear, 87, 136, .72, -16, 1200, 5900, 10, 52))
    for i, (speed, cloth, air) in enumerate([(.92, 705, 4), (1.04, 1898, 3), (.90, 2600, 1), (1.12, 731, 2)], 1):
        mix.render(f"Windup.{i}", f"windup_{i:02}", 177, -20.5, .61, 81,
                   layer("coat", cloth, 0, 140, 1.08, -12, 170, 4900, 6, 55),
                   layer(f"air{i}", 0, 26, 143, speed, -4, 135, 9000, 19, 51),
                   layer(f"air{air}", 9, 54, 118, 1.22, -9, 1080, 10500, 13, 52))


def contact(mix: Mixer) -> None:
    # The unopposed hit is a short padded impact followed by moving cloth.
    for i, (skin, cloth, knock, air) in enumerate([
        (365, 998, "wood", 3), (1949, 2998, "wood2", 1),
        (3502, 4998, "oak", 4), (5128, 6998, "grip", 2),
    ], 1):
        mix.render(f"Hit.{i}", f"hit_{i:02}", 191, -15.5, .65, 83,
                   layer("cloth", cloth, 0, 167, .88, -4, 86, 7900, .45, 80),
                   layer("body", skin, 2, 179, .94, -5, 52, 1400, 1, 84),
                   layer(knock, 0, 8, 120, .73, -12, 215, 4700),
                   layer(f"air{air}", 34, 9, 155, 1.08, -13, 1920, 10700, 8, 62))

    # A heavier muted catch. Rotate the actual recorded contacts and keep
    # their different natural resonances instead of randomizing every pitch.
    for i, (plate, wood, tap, buckle) in enumerate([
        ("pommel", "oak", "catch", 1051),
        ("grip", "wood", "tin", 1643),
        ("bar", "wood2", "scrape", 512),
    ], 1):
        mix.render(f"Guard.{i}", f"guard_{i:02}", 178, -13.6, .71, 86,
                   layer(plate, 0, 0, 148, .83, -5, 185, 7200, .25, 86),
                   layer(wood, 0, 2, 162, .61, -4, 60, 1730, .3, 93),
                   layer(tap, 0, 8, 123, .81, -10, 1260, 7900, .5, 73),
                   layer("cloth", i*1000-1, 6, 128, .56, -8, 55, 700),
                   layer("chain", buckle, 10, 146, .75, -16, 800, 6800, 17, 81))

    # A parry leaves a narrow resonating tail. The dry opposing contacts
    # arrive 4–8 ms apart. Bass is much lighter than a Guard.
    for i, (point, ring, sheen, speed) in enumerate([
        ("ring", "clear", "bright", .93),
        ("high", "bell", "high2", 1.07),
        ("bright", "long", "iron", 1.00),
    ], 1):
        mix.render(f"Deflect.{i}", f"deflect_{i:02}", 344, -12.9, .76, 88,
                   layer(point, 0, 0, 175, speed, -5, 570, 13600, .26, 76),
                   layer(ring, 0, 4, 332, .70, -5, 365, 6900, .35, 162),
                   layer(sheen, 13, 8, 308, .85, -12, 1800, 9100, 10, 142),
                   layer("shiver", 15, 17, 321, 1.11, -16, 1550, 7800, 26, 146),
                   layer("grip", 0, 0, 79, .58, -10, 93, 1280, .5, 45),
                   space=-17)

    # The clash is a brief, two-part accent over the existing defense.
    for i, (a, b, delay) in enumerate([("pin", "high", 24), ("tick", "tin", 30)], 1):
        mix.render(f"ClashTick.{i}", f"clash_tick_{i:02}", 82, -16.8, .70, 87,
                   layer(a, 0, 0, 54, 1.02, -5, 1750, 11800, .15, 34),
                   layer(b, 0, delay, 50, 1.18, -7, 1300, 12400, .15, 36),
                   space=-33)


def stamina(mix: Mixer) -> None:
    # Telegraph an inhale, a shifting stance and a single sustained bright
    # edge. The host can stop the sound midway if the attempt is interrupted.
    mix.render("RallyStart", "rally_start", 1488, -17.8, .70, 86,
               layer("pommel", 0, 0, 214, .77, -9, 190, 5200),
               layer("clear", 0, 8, 341, .83, -9, 670, 7900, .6, 179),
               layer("breath", 400, 18, 1230, .76, -6, 155, 3850, 70, 305),
               layer("slide", 736, 224, 1234, .94, -13, 1560, 6500, 509, 120),
               layer("chain", 460, 1030, 410, .80, -15, 980, 7400, 229, 85))
    mix.render("RallyCancel", "rally_cancel", 221, -14.6, .69, 86,
               layer("snap", 1877, 0, 191, 1.20, -5, 180, 7600, .4, 51),
               layer("oak", 0, 6, 148, .65, -5, 90, 2750, .36, 76),
               layer("bar", 0, 48, 132, .69, -11, 700, 5300, .8, 72))
    mix.render("RallySoft", "rally_soft", 223, -18.0, .65, 84,
               layer("coat", 719, 0, 215, .71, -4, 100, 2900, 20, 118),
               layer("slide", 790, 26, 176, .62, -6, 740, 4100, 8, 99),
               layer("scrape", 0, 34, 105, .52, -8, 155, 3600))
    mix.render("RallyResolve", "rally_resolve", 366, -15.0, .71, 87,
               layer("stone", 1255, 0, 138, .66, -8, 66, 1740),
               layer("long", 0, 6, 357, .52, -5, 480, 5600, .6, 182),
               layer("grip", 0, 22, 185, .98, -8, 580, 8300),
               layer("chain", 1600, 45, 305, 1.34, -12, 1550, 7500, 49, 114))
    mix.render("Reform", "reform", 341, -15.5, .69, 86,
               layer("coat", 1885, 0, 271, .87, -7, 155, 4800, 29, 138),
               layer("iron", 0, 46, 289, 1.00, -6, 680, 9400, .55, 162),
               layer("knock", 0, 48, 226, .92, -7, 155, 6200, .7, 146),
               layer("chain", 322, 85, 197, .94, -13, 810, 7500, 12, 105))
    # A decisive fracture separates the two fighters. On victory the
    # second, much darker impact and falling debris replace the ring.
    mix.render("Break", "break", 561, -11.1, .86, 93,
               layer("snap", 1877, 0, 364, .58, -4, 290, 10900, .3, 134),
               layer("wood", 0, 4, 272, .41, -7, 70, 2500, .6, 168),
               layer("body", 1932, 0, 414, .57, -6, 40, 1270, 4, 205),
               layer("ring", 0, 18, 437, .55, -8, 530, 12300, .6, 207),
               layer("bright", 1, 47, 418, .91, -10, 1280, 10100, .6, 221),
               layer("chain", 415, 102, 437, 1.48, -12, 1600, 11200, 38, 215),
               space=-16)
    mix.render("Finale", "finale", 745, -10.6, .87, 94,
               layer("high", 0, 0, 415, .68, -8, 380, 9300, .4, 217),
               layer("body", 3494, 4, 352, .60, -6, 42, 1700, 2, 142),
               layer("snap", 1877, 3, 410, .44, -5, 275, 11900, .25, 173),
               layer("oak", 0, 136, 418, .37, -7, 53, 2000, .7, 209),
               layer("cloth", 7995, 142, 408, .42, -8, 58, 1300, .3, 234),
               layer("chain", 1600, 162, 568, .94, -12, 630, 9750, 21, 318),
               layer("grit", 1557, 163, 564, .69, -15, 330, 4700, 54, 293),
               space=-15)


def abilities(mix: Mixer) -> None:
    mix.render("SpellHit", "spell_hit", 231, -17.5, .63, 83,
               layer("air1", 19, 0, 181, 1.54, -6, 240, 10300, 6, 111),
               layer("bell", 0, 15, 211, 1.12, -9, 590, 10300, .7, 135),
               layer("cloth", 998, 11, 171, .85, -8, 165, 4900))
    mix.render("Stun", "stun", 282, -15.6, .68, 87,
               layer("cloth", 3995, 0, 228, .54, -5, 60, 1700),
               layer("bar", 0, 3, 257, .65, -6, 176, 3400, .4, 176),
               layer("tin", 0, 58, 213, .69, -13, 700, 4100, 12, 129))
    mix.render("Silence", "silence", 258, -17.6, .66, 84,
               layer("slide", 1183, 0, 249, 1.16, -6, 1720, 9900, 7, 100),
               layer("air4", 52, 4, 245, .67, -5, 87, 3660, 23, 112),
               layer("wood", 0, 90, 116, .41, -13, 115, 2900))


def voices(mix: Mixer) -> None:
    # One break reaction per fighter, after the initial contact.
    mix.render("Voice.Break.1", "voice_break_01", 560, -16.9, .58, 85,
               layer("voice1", 4033, 37, 523, .96, -6, 104, 6500, 9, 65))
    mix.render("Voice.Break.2", "voice_break_02", 638, -16.9, .58, 85,
               layer("voice2", 2080, 31, 607, .98, -6, 122, 7030, 9, 72))


def court(mix: Mixer) -> None:
    # Equal-power overlap hides the boundary in the gusts. The lead-in is
    # contiguous with the loop but gently faded up after a duel restart.
    breeze = tone(take("forest"), 96, 7200)
    lead, loop, blend = samples(600), samples(20500), samples(2300)
    phase = np.linspace(0, np.pi / 2, blend)
    head = breeze[blend:blend + loop].copy()
    head[-blend:] = head[-blend:] * np.cos(phase) + breeze[:blend] * np.sin(phase)
    intro = head[-lead:].copy() * ramp(lead)
    x = level(np.r_[intro, head, head[0]], -24, 450)
    mix.publish("Court", "court", x, .27, 85, loop=True)


def main() -> None:
    mix = Mixer()
    movement(mix)
    contact(mix)
    stamina(mix)
    voices(mix)
    abilities(mix)
    court(mix)
    mix.save_bank()


if __name__ == "__main__":
    main()
