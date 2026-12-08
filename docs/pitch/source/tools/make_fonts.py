"""Rebuild the PowerPoint fonts in docs/pitch/fonts.

The shipped fonts are already built. Run this only to add an Archivo width/weight pair
(when an HTML slide uses a new font-stretch or font-weight) or to rebuild from upstream.

Usage:
    python3 make_fonts.py archivo <Archivo variable .ttf> <out dir> 80:900 84:850 ...
    python3 make_fonts.py inter <Inter static .ttf> <out dir> <Regular|Medium|SemiBold|Bold>

Archivo variable: https://github.com/Omnibus-Type/Archivo (fonts/variable)
Inter static: https://github.com/rsms/inter (Inter-Regular.ttf etc.)
Needs: pip install fonttools

A new Archivo pair must also be added to ARCHIVO in build_pptx.py.
PowerPoint ignores GPOS kerning, so addkern.py copies it into a legacy 'kern' table.
"""
import os, sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from addkern import main as addkern


def set_names(f, names):
    t = f["name"]
    for nid in (1, 2, 3, 4, 6, 16, 17):
        t.removeNames(nameID=nid)
    for nid, s in names.items():
        t.setName(s, nid, 3, 1, 0x409)
        t.setName(s, nid, 1, 0, 0)


def archivo(src, out_dir, pairs):
    for pair in pairs:
        wdth, wght = (int(x) for x in pair.split(":"))
        f = instancer.instantiateVariableFont(TTFont(src), {"wdth": wdth, "wght": wght})
        fam, ps = f"Archivo Pitch {wdth} {wght}", f"ArchivoPitch{wdth}-{wght}"
        set_names(f, {1: fam, 2: "Regular", 3: f"2.001;OMNI;{ps}", 4: fam, 6: ps})
        os2 = f["OS/2"]
        os2.usWeightClass = wght
        os2.usWidthClass = 3 if wdth < 82 else 4
        os2.fsSelection = (os2.fsSelection & ~0b1100001) | 0b1000000  # REGULAR
        f["head"].macStyle = 0
        tmp = os.path.join(out_dir, ps + ".tmp.ttf")
        f.save(tmp)
        addkern(tmp, os.path.join(out_dir, ps + ".ttf"))
        os.remove(tmp)


def inter(src, out_dir, style):
    f = TTFont(src)
    ps = f"InterPitch-{style}"
    if style in ("Regular", "Bold"):
        names = {1: "Inter Pitch", 2: style, 4: "Inter Pitch" if style == "Regular" else "Inter Pitch Bold"}
    else:
        names = {1: f"Inter Pitch {style}", 2: "Regular", 4: f"Inter Pitch {style}", 16: "Inter Pitch", 17: style}
    names.update({3: f"4.1;RSMS;{ps}", 6: ps})
    set_names(f, names)
    tmp = os.path.join(out_dir, ps + ".tmp.ttf")
    f.save(tmp)
    addkern(tmp, os.path.join(out_dir, ps + ".ttf"))
    os.remove(tmp)


if __name__ == "__main__":
    kind, src, out_dir, *rest = sys.argv[1:]
    os.makedirs(out_dir, exist_ok=True)
    if kind == "archivo":
        archivo(src, out_dir, rest)
    else:
        inter(src, out_dir, rest[0])
