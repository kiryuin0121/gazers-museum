"""作品の間の歩きを画面で動かし、毎フレームのカメラの動きと、連続写真を残す。

計算だけの検査（tools/tour/check.sh）に対し、こちらは実際の画面で、ふらつきと跳びが無いかを確かめる。
使い方: python tools/review/walk.py <出力フォルダ> next|back|ask
  next / back: 一周を「次へ」「戻る」で歩く。ask: モナリザの前で「あなたの肖像を描く」を押す
"""

import asyncio
import base64
import io
import json
import math
import os
import sys
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
SIZE = {"width": 1280, "height": 720}
WATCH = """() => { window.__log = []; let last = 0;
  const step = (now) => { const c = window.__camera, t = window.__tour; const e = c.matrixWorld.elements;
    window.__log.push([now, c.position.x, c.position.z, Math.atan2(-e[8], -e[10]), t.walking ? 1 : 0, t.roomTurned ? 1 : 0, c.position.y, t.light.level]);
    requestAnimationFrame(step); };
  requestAnimationFrame(step); }"""


def wrap(a):
    return math.atan2(math.sin(a), math.cos(a))


def judge(rows):
    """1 回の歩きの、時間・回る向きの入れ替わり・1 フレームの跳び。部屋が回ったフレームは、回した分を戻して比べる"""
    turned, rates, jump, gaps = 0, [], 0.0, []
    for a, b in zip(rows, rows[1:]):
        dt = (b[0] - a[0]) / 1000
        gaps.append(dt)
        ax, az, ay = a[1], a[2], a[3]
        if a[5] != b[5] and math.hypot(b[1] - ax, b[2] - az) > 30:
            # 部屋の真ん中を軸に 180° 回った
            turned += 1
            continue
        jump = max(jump, math.hypot(b[1] - ax, b[2] - az) / max(dt, 1 / 60))
        rates.append((dt, math.degrees(wrap(b[3] - ay)) / dt))
    # 0.2 秒ずつならして、向きの入れ替わりを数える（歩の揺れより大きいものだけ）
    smooth, total, span = [], 0.0, 0.0
    for dt, r in rates:
        total += r * dt
        span += dt
        if span >= 0.2:
            smooth.append(total / span)
            total = span = 0.0
    side, flips = 0, -1
    for r in smooth:
        if abs(r) > 3 and (r > 0) != (side > 0) or (side == 0 and abs(r) > 3):
            side = 1 if r > 0 else -1
            flips += 1
    seconds = (rows[-1][0] - rows[0][0]) / 1000
    return {
        "秒": round(seconds, 1),
        "向きの反転": max(0, flips),
        "回る速さの最大": round(max(abs(r) for r in smooth)),
        "一番速い動き cm/s": round(jump),
        "部屋が回った": turned,
        "フレーム間隔の最大 ms": round(max(gaps) * 1000),
        "止まった所（始めからの秒、ms）": [
            (round((b[0] - rows[0][0]) / 1000, 1), round(b[0] - a[0])) for a, b in zip(rows, rows[1:]) if b[0] - a[0] > 60
        ],
        "回る速さ": [round(r) for r in smooth[::2]],
    }


async def main():
    out, mode = Path(sys.argv[1]), sys.argv[2]
    out.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=os.environ.get("CHROMIUM"),
            args=["--headless=new", "--enable-unsafe-webgpu", "--ignore-gpu-blocklist", "--use-angle=d3d11"],
        )
        page = await browser.new_page(viewport=SIZE)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)[:200]))
        await page.route("**/api/portraits", lambda r: r.fulfill(json={"enabled": True}))
        await page.goto(f"{BASE}/?perf", wait_until="commit")
        await page.wait_for_selector("html[data-scene-ready]", timeout=60000, state="attached")
        await page.get_by_role("button", name="マウスで鑑賞する").click(timeout=15000)
        await page.evaluate(WATCH)
        cdp = await page.context.new_cdp_session(page)
        shots = []

        async def acknowledge(session):
            try:
                await cdp.send("Page.screencastFrameAck", {"sessionId": session})
            except Exception:
                pass  # 終わった後に届いた分

        def keep(event):
            shots.append((event["metadata"]["timestamp"], event["data"]))
            asyncio.ensure_future(acknowledge(event["sessionId"]))

        cdp.on("Page.screencastFrame", keep)
        await cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 70, "maxWidth": 960, "maxHeight": 540, "everyNthFrame": 6})
        # 近寄る途中と、近寄り終えた後の、両方から歩き出す（--close なら、どれも近寄り終えてから）
        waits = [6500] * 5 if "--close" in sys.argv else [2300, 4500, 2300, 4500, 2300]
        for leg in range(1 if mode == "ask" else 5):
            await page.wait_for_timeout(waits[leg])
            start = await page.evaluate("window.__log.length")
            shots.clear()
            if mode == "ask":
                await page.mouse.move(400, 300)
                await page.get_by_role("button", name="あなたの肖像を描く").click()
            else:
                await page.keyboard.press("ArrowRight" if mode == "next" else "ArrowLeft")
            await page.wait_for_function("window.__tour.walking")
            await page.wait_for_function("!window.__tour.walking", timeout=30000)
            rows = await page.evaluate("(s) => window.__log.slice(s)", start)
            rows = [r for r in rows if r[4]]
            place = await page.evaluate("window.__tour.stopIds[window.__tour.approaching]")
            print(mode, leg, "→", place, json.dumps(judge(rows), ensure_ascii=False), flush=True)
            if mode == "ask":
                await page.wait_for_timeout(500)
                await page.screenshot(path=out / "ask-arrived.png")
            # 連続写真（0.4 秒ごと）
            begin, picked, at = shots[0][0], [], 0.0
            for stamp, data in shots:
                if stamp - begin >= at:
                    picked.append((stamp - begin, data))
                    at += 0.4
            # 大きいままの写真（0.2 秒ごと）。ピントや、動きの細かい所を見る
            if "--frames" in sys.argv:
                folder = out / f"{mode}-{leg}"
                folder.mkdir(exist_ok=True)
                at = 0.0
                for stamp, data in shots:
                    if stamp - begin >= at:
                        (folder / f"{stamp - begin:05.2f}.jpg").write_bytes(base64.b64decode(data))
                        at += 0.2
            columns = 5
            sheet = Image.new("RGB", (columns * 480, math.ceil(len(picked) / columns) * 270))
            for i, (t, data) in enumerate(picked):
                image = Image.open(io.BytesIO(base64.b64decode(data))).convert("RGB").resize((480, 270))
                ImageDraw.Draw(image).text((6, 4), f"{t:.1f}s", fill="yellow")
                sheet.paste(image, ((i % columns) * 480, (i // columns) * 270))
            sheet.save(out / f"{mode}-{leg}-{place}.jpg", quality=85)
        print(mode, "エラー", errors[:3])
        await browser.close()


asyncio.run(main())
