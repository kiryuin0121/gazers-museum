"""肖像の制作を、同意から展示まで画面で通し、視線とまばたきの確認用の画像も撮る。

画像の生成には費用が掛かるので、/api/portraits の応答だけを、前に描いた頭部の絵に差し替える。
使い方: python tools/review/portrait_flow.py <出力フォルダ> <写真.png> <描いた頭部.png> [--only-flow | --only-eyes[=down,up]]
"""

import asyncio
import base64
import json
import os
import sys
from pathlib import Path

from playwright.async_api import async_playwright

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
STOP = "stop=visitor-portrait"
CLOSE = f"clean&{STOP}&look=-5,19&cam=0,0"
SHOTS = {
    "face": f"{CLOSE},34&gaze=painted",
    "left": f"{CLOSE},22&gaze=-1,0",
    "painted": f"{CLOSE},22&gaze=painted",
    "right": f"{CLOSE},22&gaze=1,0",
    "up": f"{CLOSE},22&gaze=0,-1",
    "down": f"{CLOSE},22&gaze=0,1",
    "down-half": f"{CLOSE},22&gaze=0,0.5",
    "lid-70": f"{CLOSE},22&gaze=painted&lid=0.7",
    "lid-35": f"{CLOSE},22&gaze=painted&lid=0.35",
    "lid-00": f"{CLOSE},22&gaze=painted&lid=0",
}

FRAMES = """(n) => new Promise((done) => {
  const step = () => (n-- > 0 ? requestAnimationFrame(step) : done());
  step();
})"""


async def main():
    out, photo, head = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
    out.mkdir(parents=True, exist_ok=True)
    # 目元だけを撮る（=名前,名前 で絞る）
    eyes = next((a for a in sys.argv if a.startswith("--only-eyes")), "")
    only = eyes.partition("=")[2].split(",") if "=" in eyes else []
    lines = [{"type": "stage", "stage": s} for s in ("checking", "painting", "inspecting")]
    lines.append({"type": "painted", "image": base64.b64encode(head.read_bytes()).decode()})
    body = "".join(json.dumps(m) + "\n" for m in lines)
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=os.environ.get("CHROMIUM"),
            args=["--headless=new", "--enable-unsafe-webgpu", "--ignore-gpu-blocklist", "--use-angle=d3d11"],
        )
        context = await browser.new_context(viewport={"width": 1280, "height": 800})
        errors = []
        context.on("weberror", lambda e: errors.append(str(e.error)[:300]))
        context.on("console", lambda m: errors.append(m.text[:300]) if m.type == "error" else None)

        async def api(route):
            if route.request.method == "GET":
                return await route.fulfill(json={"enabled": True})
            await route.fulfill(body=body, content_type="application/x-ndjson")

        await context.route("**/api/portraits", api)
        page = await context.new_page()
        await page.goto(f"{BASE}/?{STOP}", wait_until="commit")
        await page.wait_for_selector("html[data-scene-ready]", timeout=60000, state="attached")
        await page.get_by_role("button", name="マウスで鑑賞する").click(timeout=15000)
        await page.wait_for_timeout(2500)
        await page.screenshot(path=out / "1-waiting.png")
        await page.get_by_role("button", name="あなたの肖像を描く").click()
        await page.screenshot(path=out / "2-consent.png")
        await page.get_by_role("checkbox").check()
        await page.locator("input[type=file]").set_input_files(photo)
        started = asyncio.get_event_loop().time()
        await page.get_by_text("額に入れています").wait_for(timeout=40000)
        await page.screenshot(path=out / "3-framing.png")
        await page.get_by_role("button", name="絵を外して消す").wait_for(timeout=60000)
        print("写真を選んでから額縁に掛かるまで", round(asyncio.get_event_loop().time() - started, 1), "秒")
        for i in range(0 if eyes else 24):
            await page.screenshot(path=out / f"4-reveal-{i:02}.png")
            await page.wait_for_timeout(100)
        await page.close()

        # 保存した絵を、開き直したページで読む（端末の中の保存の確認も兼ねる）
        gate = asyncio.Semaphore(2)

        async def shoot(name, query):
            async with gate:
                page = await context.new_page()
                await page.goto(f"{BASE}/?{query}", wait_until="commit")
                await page.wait_for_selector("html[data-scene-ready]", timeout=60000, state="attached")
                await page.wait_for_selector("html[data-visitor-shown]", timeout=60000, state="attached")
                # 負荷で描画が遅れると、前の画面が写る。秒数ではなく、描いたフレームの数で待つ
                await page.evaluate(FRAMES, 40)
                await page.screenshot(path=out / f"{name}.png")
                await page.close()

        if "--only-flow" not in sys.argv:
            await asyncio.gather(*(shoot(n, q) for n, q in SHOTS.items() if not only or n in only))
        print("エラー", errors[:6])
        await browser.close()


asyncio.run(main())
