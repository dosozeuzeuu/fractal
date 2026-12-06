# Draws the toolbar and store icons (16/32/48/128) from the Lethe mark. Run once; PNGs are committed.
import asyncio, sys
from playwright.async_api import async_playwright
OUT = sys.argv[1]
SVG = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="{s}" height="{s}">
<rect x="4" y="4" width="120" height="120" rx="28" fill="#05080a"/>
<rect x="4.75" y="4.75" width="118.5" height="118.5" rx="27.25" fill="none" stroke="#9ad8cf" stroke-opacity="0.45" stroke-width="1.5"/>
<g transform="translate(18 18) scale(2.9)"><path d="M3 27V5h20v16H11V11h8v6" fill="none" stroke="#e6e0d2" stroke-width="{w}" stroke-linecap="square"/>
<circle cx="25" cy="17" r="1.9" fill="#9ad8cf"/><circle cx="28" cy="21" r="1.45" fill="#9ad8cf" fill-opacity="0.7"/><circle cx="29.5" cy="25.5" r="1.05" fill="#9ad8cf" fill-opacity="0.45"/></g></svg>'''
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for s in (16, 32, 48, 128):
            pg = await b.new_page(viewport={'width': s, 'height': s})
            w = 3.6 if s <= 16 else 3.2 if s <= 32 else 2.8
            await pg.set_content(f'<html><body style="margin:0;background:transparent">{SVG.format(s=s, w=w)}</body></html>')
            await pg.screenshot(path=f'{OUT}/{s}.png', omit_background=True, clip={'x': 0, 'y': 0, 'width': s, 'height': s})
        await b.close()
asyncio.run(main())
