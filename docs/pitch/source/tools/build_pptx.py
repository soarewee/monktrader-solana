"""Build an editable PowerPoint deck from the pitch HTML slides.

Usage (from the repo root):
    python3 docs/pitch/source/tools/build_pptx.py          # en and ko
    python3 docs/pitch/source/tools/build_pptx.py ko       # one language
    PITCH_ONLY=01a,02a,08b python3 docs/pitch/source/tools/build_pptx.py en
        # only these slides, in slide order, saved as monktrader-pitch-v3-en-selected.pptx
        # (use it to make the final deck once A or B is chosen for each slide)

Building overwrites monktrader-pitch-v3-{lang}.pptx, so edits made directly in that
PowerPoint file are lost. Copy the file first if you edited it by hand.

Needs: pip install playwright python-pptx && python3 -m playwright install chromium
and the fonts in docs/pitch/fonts installed on the machine.

How it works: each slide is rendered in Chromium twice. One render hides the text and
becomes the slide background (pictures, cards, logos, lines). The other pass reads every
text block with its position, font, size, colour and line breaks, and writes it as a
native PowerPoint text box on top. Text is editable in PowerPoint; layout and pictures
come from the HTML. To move a card or change a picture, edit the HTML and rebuild.
Speaker notes come from docs/pitch/script-ko.md.
"""
import asyncio, glob, io, json, os, re, statistics, sys
from xml.sax.saxutils import escape

TOOLS = os.path.dirname(os.path.abspath(__file__))
PITCH = os.path.abspath(os.path.join(TOOLS, "..", ".."))
EMU = 6350                 # 1 CSS px on a 1920 px wide slide = 6350 EMU = 0.5 pt
BASELINE = 0.754           # PowerPoint puts the first baseline at 0.754 x exact line spacing
HIDE_TEXT = """
.slide, .slide * { -webkit-text-fill-color: transparent !important; }
.slide *::before, .slide *::after, .slide *::marker, .slide *::placeholder,
.slide input, .slide textarea, .slide select, .slide svg, .slide svg * {
  -webkit-text-fill-color: currentcolor !important; }
"""
HANGUL = re.compile(r"[ᄀ-ᇿ㄰-㆏가-힣　-〿＀-￯]")

ARCHIVO = {(78, 900), (80, 850), (80, 900), (82, 800), (84, 850), (86, 850)}
INTER = {400: ("Inter Pitch", 0), 500: ("Inter Pitch Medium", 0), 600: ("Inter Pitch SemiBold", 0),
         700: ("Inter Pitch", 1), 800: ("Inter Pitch", 1), 900: ("Inter Pitch", 1)}
MONO = {400: ("JetBrains Mono", 0), 500: ("JetBrains Mono Medium", 0), 600: ("JetBrains Mono SemiBold", 0),
        700: ("JetBrains Mono", 1), 800: ("JetBrains Mono", 1)}
PRETENDARD = {100: ("Pretendard Thin", 0), 200: ("Pretendard ExtraLight", 0), 300: ("Pretendard Light", 0),
              400: ("Pretendard", 0), 500: ("Pretendard Medium", 0), 600: ("Pretendard SemiBold", 0),
              700: ("Pretendard", 1), 800: ("Pretendard ExtraBold", 0), 900: ("Pretendard Black", 0)}


def near(table, w):
    return table[min(table, key=lambda k: (abs(k - w), -k))]


def latin_font(st):
    fam = st["family"].split(",")[0].strip("\"' ")
    w = st["weight"]
    if fam == "Archivo":
        sw = int(round(float(st["stretch"].rstrip("%"))))
        best = min(ARCHIVO, key=lambda c: (abs(c[0] - sw) * 10 + abs(c[1] - w)))
        return f"Archivo Pitch {best[0]} {best[1]}", 0
    if fam == "JetBrains Mono":
        return near(MONO, w)
    if fam.startswith("Pretendard"):
        return near(PRETENDARD, w)
    return near(INTER, w)


def ea_font(st):
    w = st["weight"]
    if w == 850:
        w = 900
    return near(PRETENDARD, w)


def rgba(css, opacity):
    m = re.match(r"rgba?\(([^)]*)\)", css)
    parts = [p.strip() for p in m.group(1).replace("/", ",").split(",")] if m else ["0", "0", "0"]
    r, g, b = (int(float(x)) for x in parts[:3])
    a = float(parts[3]) if len(parts) > 3 else 1.0
    return f"{r:02X}{g:02X}{b:02X}", max(0.0, min(1.0, a * opacity))


# ---------- layout: characters -> lines -> boxes ----------

def split_lines(chars):
    lines, cur = [], []
    for c in chars:
        if cur:
            p = cur[-1]
            if c[1] < p[1] + p[3] - 2 and c[7] > p[7] + 2:
                lines.append(cur); cur = []
        cur.append(c)
    if cur:
        lines.append(cur)
    out = []
    for ln in lines:
        while ln and ln[0][0] == " ":
            ln = ln[1:]
        while ln and ln[-1][0] == " ":
            ln = ln[:-1]
        if ln:
            out.append(ln)
    return out


def split_gaps(line, styles):
    segs, cur = [], [line[0]]
    for a, b in zip(line, line[1:]):
        gap = b[1] - (a[1] + a[3])
        size = styles[b[5]]["size"]
        if gap > max(5.0, 0.4 * size) or gap < -max(5.0, 0.6 * size):
            segs.append(cur); cur = []
        cur.append(b)
    segs.append(cur)
    return [[c for c in s] for s in segs if "".join(c[0] for c in s).strip()]


def blocks_of(data):
    styles, owners = data["styles"], data["owners"]
    by_owner = {}
    for c in data["chars"]:
        by_owner.setdefault(c[6], []).append(c)
    blocks = []
    for oi, chars in by_owner.items():
        lines = split_lines(chars)
        if not lines:
            continue
        pieces = [split_gaps(ln, styles) for ln in lines]
        if all(len(p) == 1 for p in pieces):
            blocks.append((oi, [p[0] for p in pieces], False))
        else:
            for p in pieces:
                for seg in p:
                    seg = [c for c in seg]
                    while seg and seg[0][0] == " ":
                        seg = seg[1:]
                    while seg and seg[-1][0] == " ":
                        seg = seg[:-1]
                    if seg:
                        blocks.append((oi, [seg], True))
    return blocks


def runs_of(line, styles):
    runs = []
    for c in line:
        key = (c[5], bool(HANGUL.match(c[0])), c[0] == " ")
        if runs and runs[-1][0] == key:
            runs[-1][1].append(c[0])
        else:
            runs.append((key, [c[0]]))
    return [(k[0], k[1], k[2], "".join(t)) for k, t in runs]


def rpr_xml(st, hangul, space):
    lat, lb = latin_font(st)
    ea, eb = ea_font(st)
    bold = eb if hangul else lb
    color, alpha = rgba(st["color"], st["op"])
    spc = st["ls"] + (st["ws"] if space else 0)
    attrs = [f'lang="{"ko-KR" if hangul else "en-US"}"', 'altLang="en-US"' if hangul else "",
             f'sz="{max(100, int(round(st["size"] * 50)))}"', f'b="{bold}"', f'i="{1 if st["italic"] else 0}"',
             f'kern="100"', f'spc="{int(round(spc * 50))}"', 'dirty="0"']
    if st["under"]:
        attrs.append('u="sng"')
    if st["strike"]:
        attrs.append('strike="sngStrike"')
    alpha_xml = f'<a:alpha val="{int(round(alpha * 100000))}"/>' if alpha < 0.999 else ""
    return (f'<a:rPr {" ".join(a for a in attrs if a)}><a:solidFill><a:srgbClr val="{color}">{alpha_xml}'
            f'</a:srgbClr></a:solidFill><a:latin typeface="{escape(lat)}"/><a:ea typeface="{escape(ea)}"/>'
            f'<a:cs typeface="{escape(lat)}"/></a:rPr>')


def line_height(owner, lines, styles):
    bls = [ln[0][7] for ln in lines]
    diffs = [b - a for a, b in zip(bls, bls[1:]) if b - a > 1]
    lh = owner["lh"]
    css = float(lh[:-2]) if lh.endswith("px") else None
    if css is None:
        css = 1.2 * max(styles[c[5]]["size"] for c in lines[0])
    if diffs:
        m = min(diffs)
        pitch = css if abs(m - css) < 0.15 * css else m
    else:
        pitch = css
    return pitch


def box_xml(sid, data, oi, lines, split):
    styles, owner = data["styles"], data["owners"][oi]
    pitch = line_height(owner, lines, styles)
    lefts = [ln[0][1] for ln in lines]
    rights = [ln[-1][1] + ln[-1][3] for ln in lines]
    l, r = min(lefts), max(rights)
    align = owner["align"]
    if len(lines) > 1:
        if max(lefts) - min(lefts) < 2:
            align = "left"
        elif max(rights) - min(rights) < 2:
            align = "right"
        elif max(abs((a + b) / 2 - (l + r) / 2) for a, b in zip(lefts, rights)) < 2:
            align = "center"
    algn = {"center": "ctr", "right": "r", "end": "r"}.get(align, "l")
    if not split:
        cl, cr = owner["x"] + owner["pl"], owner["x"] + owner["w"] - owner["pr"]
        if algn == "l" and abs(cl - l) < 3:
            r = max(r, cr)
        elif algn == "r" and abs(cr - r) < 3:
            l = min(l, cl)
        elif algn == "ctr" and abs((cl + cr) / 2 - (l + r) / 2) < 3:
            l, r = min(l, cl), max(r, cr)
    w = r - l
    slack = 0.06 * w + 8
    if algn == "l":
        r += slack
    elif algn == "r":
        l -= slack
    else:
        l -= slack / 2; r += slack / 2
    top = lines[0][0][7] - BASELINE * pitch
    # paragraphs: one per visual line group; empty lines where the browser left a gap
    body = []
    prev_bl = None
    for ln in lines:
        if prev_bl is not None:
            k = int(round((ln[0][7] - prev_bl) / pitch))
            body.extend(["BR"] * max(1, k))
        prev_bl = ln[0][7]
        body.append(ln)
    parts = []
    last_rpr = None
    for item in body:
        if item == "BR":
            parts.append(f"<a:br>{last_rpr}</a:br>")
            continue
        for si, hangul, space, text in runs_of(item, styles):
            last_rpr = rpr_xml(styles[si], hangul, space)
            parts.append(f"<a:r>{last_rpr}<a:t>{escape(text)}</a:t></a:r>")
    nlines = sum(1 for x in body if x == "BR") + 1
    h = pitch * nlines
    text = " / ".join("".join(c[0] for c in ln) for ln in lines)
    name = escape(f"{owner['name']}: {text[:40]}", {'"': "&quot;"})
    sz = int(round(styles[lines[0][0][5]]["size"] * 50))
    return f'''<p:sp xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:nvSpPr><p:cNvPr id="{sid}" name="{name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{int(round(l * EMU))}" y="{int(round(top * EMU))}"/><a:ext cx="{int(round((r - l) * EMU))}" cy="{int(round(h * EMU))}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr vert="horz" wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t" anchorCtr="0"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="{algn}" marL="0" indent="0"><a:lnSpc><a:spcPts val="{int(round(pitch * 50))}"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft><a:buNone/></a:pPr>{"".join(parts)}<a:endParaRPr lang="en-US" sz="{sz}" dirty="0"/></a:p></p:txBody></p:sp>'''


# ---------- speaker notes ----------

def load_notes():
    path = os.path.join(PITCH, "script-ko.md")
    if not os.path.exists(path):
        return {}
    notes, num, title, quote, images = {}, None, "", [], []
    def flush():
        if num is not None:
            for key in images or [f"{num:02d}a"]:
                ab = "A안" if key.endswith("a") else "B안"
                notes[key] = f"[{num}장 {ab}] {title}\n\n" + "\n".join(quote).strip()
    for line in open(path, encoding="utf-8"):
        m = re.match(r"^### (\d+)\. (.*)", line)
        if m:
            flush(); num, title, quote, images = int(m.group(1)), m.group(2).strip(), [], []
            continue
        if line.startswith("## "):
            flush(); num = None
            continue
        if num is None:
            continue
        mi = re.search(r"slides/(\d\d[ab])\.png", line)
        if mi:
            images.append(mi.group(1))
        if line.startswith("> ") and not line.startswith("> [!"):
            quote.append(line[2:].rstrip())
    flush()
    return notes


# ---------- build ----------

async def build(lang):
    from playwright.async_api import async_playwright
    from pptx import Presentation
    from pptx.util import Emu
    from pptx.oxml import parse_xml

    extract = open(os.path.join(TOOLS, "extract.js"), encoding="utf-8").read()
    files = sorted(glob.glob(f"{PITCH}/source/{lang}/*.html"))
    only = set(filter(None, os.environ.get("PITCH_ONLY", "").split(",")))
    if only:
        files = [f for f in files if os.path.basename(f)[:-5] in only]
    notes = load_notes()
    prs = Presentation()
    prs.slide_width, prs.slide_height = Emu(1920 * EMU), Emu(1080 * EMU)
    blank = prs.slide_layouts[6]
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await (await b.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=2)).new_page()
        for f in files:
            key = os.path.basename(f)[:-5]
            await pg.goto("file://" + f, wait_until="networkidle")
            await pg.evaluate("document.fonts.ready")
            await pg.wait_for_timeout(300)
            data = await pg.evaluate(extract)
            await pg.add_style_tag(content=HIDE_TEXT)
            await pg.wait_for_timeout(100)
            png = await pg.screenshot(type="png")
            slide = prs.slides.add_slide(blank)
            img_part, rid = slide.part.get_or_add_image_part(io.BytesIO(png))
            bg = parse_xml(
                '<p:bg xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
                'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                f'<p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="{rid}"/><a:srcRect/>'
                '<a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>')
            slide._element.cSld.insert(0, bg)
            tree = slide.shapes._spTree
            sid = 100
            blocks = blocks_of(data)
            for oi, lines, split in blocks:
                sid += 1
                tree.append(parse_xml(box_xml(sid, data, oi, lines, split)))
            if key in notes:
                note = notes[key]
                if lang == "en":
                    note = note.replace('"이대로 만들기"', '"Build this take"')
                slide.notes_slide.notes_text_frame.text = note
            print(lang, key, len(blocks), "text boxes")
        await b.close()
    suffix = "-selected" if only else ""
    out = f"{PITCH}/{lang}/monktrader-pitch-v3-{lang}{suffix}.pptx"
    prs.save(out)
    print("saved", out)


if __name__ == "__main__":
    langs = [a for a in sys.argv[1:] if a in ("en", "ko")] or ["en", "ko"]
    for lang in langs:
        asyncio.run(build(lang))
