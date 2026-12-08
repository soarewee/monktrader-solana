"""Add a legacy 'kern' table (flattened from GPOS pair kerning) so PowerPoint kerns like a browser."""
import sys
from fontTools.ttLib import TTFont, newTable
from fontTools.ttLib.tables._k_e_r_n import KernTable_format_0

CHARS = [chr(c) for c in range(0x20, 0x7F)] + list("‘’“”–—·×→←●…€£¥%°±÷≈≤≥₩")


def pair_values(font, glyphs):
    gpos = font["GPOS"].table
    feats = {fr.FeatureTag: fr.Feature for fr in gpos.FeatureList.FeatureRecord}
    lookup_ids = set()
    for fr in gpos.FeatureList.FeatureRecord:
        if fr.FeatureTag == "kern":
            lookup_ids |= set(fr.Feature.LookupListIndex)
    gs = set(glyphs)
    total = {}
    for li in sorted(lookup_ids):
        lk = gpos.LookupList.Lookup[li]
        subs = lk.SubTable
        if lk.LookupType == 9:
            subs = [s.ExtSubTable for s in subs]
        elif lk.LookupType != 2:
            continue
        done = set()  # (left) handled by an earlier subtable for given right
        for st in subs:
            cov = st.Coverage.glyphs
            if st.Format == 1:
                for i, left in enumerate(cov):
                    if left not in gs:
                        continue
                    for rec in st.PairSet[i].PairValueRecord:
                        right = rec.SecondGlyph
                        if right not in gs or (left, right) in done:
                            continue
                        v = getattr(rec.Value1, "XAdvance", 0) if rec.Value1 else 0
                        done.add((left, right))
                        if v:
                            total[(left, right)] = total.get((left, right), 0) + v
            elif st.Format == 2:
                c1 = st.ClassDef1.classDefs; c2 = st.ClassDef2.classDefs
                for left in cov:
                    if left not in gs:
                        continue
                    k1 = c1.get(left, 0)
                    for right in glyphs:
                        if (left, right) in done:
                            continue
                        k2 = c2.get(right, 0)
                        rec = st.Class1Record[k1].Class2Record[k2]
                        v = getattr(rec.Value1, "XAdvance", 0) if rec.Value1 else 0
                        done.add((left, right))
                        if v:
                            total[(left, right)] = total.get((left, right), 0) + v
    return total


def main(path, out):
    f = TTFont(path)
    cmap = f.getBestCmap()
    glyphs = sorted({cmap[ord(c)] for c in CHARS if ord(c) in cmap})
    pairs = pair_values(f, glyphs)
    kern = newTable("kern")
    kern.version = 0
    st = KernTable_format_0()
    st.version = 0; st.coverage = 1; st.format = 0
    st.kernTable = {k: int(v) for k, v in pairs.items() if v}
    kern.kernTables = [st]
    f["kern"] = kern
    f.save(out)
    print(out.split("/")[-1], len(glyphs), "glyphs", len(st.kernTable), "pairs")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
