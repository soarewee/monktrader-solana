# Pitch deck v3

The Monktrader pitch for the Solana hackathon (Track 2, Solana Ventures), in English and Korean. Both decks are
editable PowerPoint files; the presenter tailors them to the talk from here.

The full presenter guide is in Korean: [guide-ko.md](guide-ko.md) (what each slide is for, how to edit, the
rules the deck keeps, open questions, links).

## What is here

| Path | What |
|---|---|
| `en/monktrader-pitch-v3-en.pptx` | English deck, 36 slides (23 slides × option A/B), script in the speaker notes |
| `ko/monktrader-pitch-v3-ko.pptx` | Korean deck, same layout |
| `en/…pdf`, `ko/…pdf`, `*/slides/*.png` | Rendered slides, the reference look |
| `script-ko.md` | The talk script (Korean, about 13.5 minutes), shared by both decks |
| `sources.md` | Every number on the slides with its date and source |
| `fonts/` | Fonts to install before opening the decks, with their OFL licenses |
| `source/{en,ko}/NNx.html` | Slide sources, one HTML file per slide (`08a` = slide 8, option A) |
| `source/assets/`, `source/tools/` | Deck-only images; render and build scripts |

Option A leans on app screens, option B on the message or a diagram. Slides 1–7, 10, 21 and 23 have option A only.

## Quick start

1. Install every font in `fonts/` and restart PowerPoint. `Archivo Pitch` and `Inter Pitch` are copies of
   Archivo and Inter with a legacy kern table so PowerPoint spaces text like the browser; without them text overflows.
2. Open the `.pptx` in PowerPoint (not Keynote or Google Slides). Text boxes are editable; cards, pictures and
   app screens are one background image per slide.
3. To change layout or pictures, edit the HTML and rebuild from the repo root:

```sh
pip install -r docs/pitch/source/tools/requirements.txt && python3 -m playwright install chromium
python3 docs/pitch/source/tools/render.py ko 08a          # PNG + PDF
python3 docs/pitch/source/tools/build_pptx.py ko          # PPTX, overwrites the deck
PITCH_ONLY=01a,02a,08b python3 docs/pitch/source/tools/build_pptx.py en   # chosen slides only, -selected.pptx
```

Slide HTML loads logos and brand images from `apps/web/public/` by relative path, so renaming those files breaks
the slides. Rendering needs internet for the web fonts.
