"""批評・比較用に、決まった構図の画面を撮る。

使い方: python tools/review/shoot.py <出力フォルダ> <名前>=<URL の引数> ...
例: python tools/review/shoot.py out/before mona="clean&cam=0,0,60&gaze=0.6,0"
開発サーバー（既定 http://localhost:3000、環境変数 BASE_URL で変更）が動いていること。
目が動く絵へ入れ替わるまで待ってから撮る。
"""

import asyncio
import os
import sys
from pathlib import Path

from playwright.async_api import async_playwright

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
PARALLEL = int(os.environ.get("SHOOT_PARALLEL", "2"))


async def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    jobs = [a.split("=", 1) for a in sys.argv[2:]]
    gate = asyncio.Semaphore(PARALLEL)
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            # 入っている Chromium の版が playwright の版と違うときは、環境変数 CHROMIUM で場所を渡す
            executable_path=os.environ.get("CHROMIUM"),
            channel=None if "CHROMIUM" in os.environ else "chromium",
            args=[
                "--headless=new",
                "--enable-unsafe-webgpu",
                "--ignore-gpu-blocklist",
                "--use-angle=d3d11",
            ],
        )

        async def shoot(name, query):
            async with gate:
                page = await browser.new_page(viewport={"width": 1280, "height": 800})
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)[:200]))
                page.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" else None)
                await page.goto(f"{BASE}/?{query}", wait_until="commit")
                try:
                    await page.wait_for_selector("html[data-scene-ready]", timeout=60000, state="attached")
                    # 目元の層は 1 枚ずつ裏で読まれるので、そろうまで待つ
                    await page.wait_for_timeout(int(os.environ.get("SHOOT_WAIT", "9000")))
                    await page.screenshot(path=out / f"{name}.png")
                    print(name, "撮影", errors[:3], flush=True)
                except Exception as e:
                    print(name, "失敗", str(e)[:200], errors[:5], flush=True)
                await page.close()

        await asyncio.gather(*(shoot(n, q) for n, q in jobs))
        await browser.close()


asyncio.run(main())
