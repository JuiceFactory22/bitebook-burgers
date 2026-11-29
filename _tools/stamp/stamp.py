"""Stamp restaurant photos for BiteBook.
Usage: python3 stamp.py jobs.json
jobs.json = [{"src": "/path/photo.jpg", "out": "/path/out.png", "handle": "thebarnsobo", "mode": "wm"|"bb"}]
wm = registered Wing Month restaurant -> "Official Participant / Wing Month" ticket stub
bb = everyone else -> small BiteBook stamp
Output is 1080x1350 (Instagram 4:5), photo cropped to fill.
"""
import json, sys, asyncio, os, html
from playwright.async_api import async_playwright

FONTS = '''@font-face{font-family:'Bricolage Grotesque';src:url('file:///home/claude/fonts/Bricolage.ttf');font-weight:100 900;}
@font-face{font-family:'Space Mono';src:url('file:///home/claude/fonts/SpaceMono-Regular.ttf');font-weight:400;}
@font-face{font-family:'Space Mono';src:url('file:///home/claude/fonts/SpaceMono-Bold.ttf');font-weight:700;}
html,body{margin:0}'''
ICON = 'file:///home/claude/stamp/icon.png'

def tag(handle):
    return f'<div style="position:absolute;left:48px;top:48px;background:#1c140f;color:#f8efdd;font-size:24px;padding:10px 18px;letter-spacing:1px">@{html.escape(handle)}</div>'

def wm_stamp():
    return '''<div style="position:absolute;left:56px;bottom:72px;transform:rotate(-4deg);display:flex;box-shadow:0 10px 30px rgba(0,0,0,.4)">
  <div style="background:#f2ac1d;color:#1c140f;padding:26px 34px 24px 38px;display:flex;flex-direction:column;gap:4px">
    <div style="font-size:17px;font-weight:700;letter-spacing:4px">OFFICIAL PARTICIPANT</div>
    <div style="font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:54px;line-height:.95;letter-spacing:-1px">WING MONTH</div>
  </div>
  <div style="width:0;border-left:4px dashed #1c140f"></div>
  <div style="background:#e0442a;color:#f8efdd;padding:24px 26px;display:flex;flex-direction:column;align-items:center;justify-content:center">
    <div style="font-size:15px;font-weight:700;letter-spacing:3px">ADMIT</div>
    <div style="font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:50px;line-height:1">1</div>
  </div></div>'''

def bb_stamp():
    return f'''<div style="position:absolute;left:56px;bottom:72px;transform:rotate(-4deg);display:flex;align-items:center;gap:14px;background:#fffaf0;padding:14px 26px 14px 18px;border-radius:999px;box-shadow:0 10px 30px rgba(0,0,0,.35)">
  <img src="{ICON}" style="height:54px">
  <div style="display:flex;flex-direction:column">
    <div style="font-family:'Space Mono',monospace;font-size:14px;font-weight:700;letter-spacing:3px;color:#1c140f">FEATURED ON</div>
    <div style="font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:40px;line-height:.95;letter-spacing:1px"><span style="color:#f37021">BITE</span><span style="color:#1c140f">BOOK</span></div>
  </div></div>'''

def photo(job):
    src = 'file://' + job['src']
    if job.get('fit'):
        return (f'<img src="{src}" style="position:absolute;inset:-60px;width:1200px;height:1470px;object-fit:cover;filter:blur(38px) brightness(.55)">'
                f'<img src="{src}" style="position:absolute;left:0;top:0;width:1080px;height:1350px;object-fit:contain">')
    return f'<img src="{src}" style="position:absolute;inset:0;width:1080px;height:1350px;object-fit:cover;object-position:{job.get("pos","center")}">'

def page(job):
    stamp = wm_stamp() if job['mode'] == 'wm' else bb_stamp()
    return f'''<!doctype html><html><head><meta charset="utf-8"><style>{FONTS}</style></head><body>
<div style="width:1080px;height:1350px;position:relative;overflow:hidden;background:#1c140f;font-family:'Space Mono',monospace">
{photo(job)}
{tag(job['handle'])}{stamp}</div></body></html>'''

async def main(jobs):
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--allow-file-access-from-files'])
        pg = await b.new_page(viewport={'width': 1080, 'height': 1350})
        for j in jobs:
            tmp = '/tmp/stamp_page.html'
            open(tmp, 'w').write(page(j))
            await pg.goto('file://' + tmp)
            await pg.evaluate('document.fonts.ready')
            await pg.wait_for_timeout(300)
            os.makedirs(os.path.dirname(j['out']), exist_ok=True)
            await pg.screenshot(path=j['out'], clip={'x': 0, 'y': 0, 'width': 1080, 'height': 1350})
            print('ok', j['out'])
        await b.close()

asyncio.run(main(json.load(open(sys.argv[1]))))
