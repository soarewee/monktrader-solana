"""Render the pitch slides from HTML to PNG and one PDF.

Usage (from the repo root):
    python3 docs/pitch/source/tools/render.py            # both languages, all slides
    python3 docs/pitch/source/tools/render.py ko 08a 11b # one language, some slides

Needs: pip install playwright pillow && python3 -m playwright install chromium
Writes docs/pitch/{en,ko}/slides/NNx.png and docs/pitch/{en,ko}/monktrader-pitch-v3-{en,ko}.pdf.
The PDF is rebuilt from all PNGs in the folder, so render every changed slide first.
"""
import asyncio, glob, os, sys

PITCH = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


async def render(langs, only):
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await (await b.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)).new_page()
        for lang in langs:
            out = f"{PITCH}/{lang}/slides"
            os.makedirs(out, exist_ok=True)
            for f in sorted(glob.glob(f"{PITCH}/source/{lang}/*.html")):
                key = os.path.basename(f)[:-5]
                if only and key not in only:
                    continue
                await pg.goto("file://" + f, wait_until="networkidle")
                await pg.evaluate("document.fonts.ready")
                await pg.wait_for_timeout(300)
                await pg.screenshot(path=f"{out}/{key}.png")
                print(lang, key)
        await b.close()


def build_pdf(lang):
    from PIL import Image
    pngs = sorted(glob.glob(f"{PITCH}/{lang}/slides/*.png"))
    imgs = [Image.open(x).convert("RGB") for x in pngs]
    pdf = f"{PITCH}/{lang}/monktrader-pitch-v3-{lang}.pdf"
    imgs[0].save(pdf, save_all=True, append_images=imgs[1:], resolution=144, quality=92)
    print("pdf", pdf, len(imgs), "pages")


if __name__ == "__main__":
    args = sys.argv[1:]
    langs = [a for a in args if a in ("en", "ko")] or ["en", "ko"]
    only = {a for a in args if a not in ("en", "ko")}
    asyncio.run(render(langs, only))
    for lang in langs:
        build_pdf(lang)
