# BiteBook photo stamp

python3 stamp.py jobs.json
jobs.json = [{"src": "/path/photo.jpg", "out": "/path/out.png", "handle": "thebarnsobo", "mode": "wm" or "bb", "fit": false}]

- wm = registered Wing Month restaurant -> "Official Participant / Wing Month" ticket stub
- bb = not registered -> "Featured on BiteBook" stamp
- fit = true for wide or small photos (blurred backdrop instead of zooming in)
Output: 1080x1350 PNG. Needs playwright + Chrome, fonts in /home/claude/fonts (Bricolage Grotesque, Space Mono).
Edit the ICON path in stamp.py to where icon.png lives.

Full-size Instagram photos: on the profile page, call /api/v1/media/<media id>/info/ with header x-ig-app-id 936619743392459
(media id = shortcode decoded base64url). image_versions2.candidates[0] is the largest image; reels give their cover.
Check every photo by eye: Instagram's descriptions call flyers "food".
