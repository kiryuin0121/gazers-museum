"""肖像の機能の、通信や端末の失敗の確認（生成は仮の応答。費用は掛からない）。portrait_checks.py と並行して動かせる。

- 組み立ての素材を読めないときは、制作を頼まない（費用を使わない）
- 下描きの素材だけ読めなくても、出来た肖像が出る
- 表面の素材を読めなくても絵のデータは残り、読み込み直すと出る
- 顔の検出の準備の失敗を、写真のせいにしない
- 端末に保存できなかったことを知らせる
- カメラの準備中に撮影の画面を開いても、カメラが 2 つ同時に動かない

使い方: python tools/review/portrait_failures.py <写真.png> <描いた頭部.png> [画像を残すフォルダ]
環境変数 ONLY に項目の名前の一部を入れると、その項目だけを確かめる。
"""

import asyncio
import base64
import json
import os
import sys
import time
from pathlib import Path

from playwright.async_api import async_playwright

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
SHOWN = "html[data-visitor-shown]"
# 動いているカメラの数の、いまの値と最大を数える
COUNT_CAMERAS = """(() => { const live = new Set(); window.__cameras = { live, most: 0 };
  const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => { await new Promise((r) => setTimeout(r, 1500));
    const s = await open(c);
    for (const t of s.getVideoTracks()) { live.add(t); const stop = t.stop.bind(t); t.stop = () => { live.delete(t); stop(); }; }
    window.__cameras.most = Math.max(window.__cameras.most, live.size); return s; }; })()"""


def report(name, ok, note=""):
    print("OK " if ok else "NG ", name, note, flush=True)


async def main():
    photo, head = sys.argv[1], Path(sys.argv[2])
    shots = Path(sys.argv[3]) if len(sys.argv) > 3 else None
    painted = {"type": "painted", "image": base64.b64encode(head.read_bytes()).decode()}
    gate = asyncio.Semaphore(2)
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=os.environ.get("CHROMIUM"),
            args=[
                "--headless=new",
                "--enable-unsafe-webgpu",
                "--ignore-gpu-blocklist",
                "--use-angle=d3d11",
                "--use-fake-ui-for-media-stream",
                "--use-fake-device-for-media-stream",
            ],
        )

        class Visit:
            async def open(self, block=None, init=None):
                self.sent = 0
                self.context = await browser.new_context(viewport={"width": 1280, "height": 800}, permissions=["camera"])
                if init:
                    await self.context.add_init_script(init)

                async def api(route):
                    if route.request.method == "GET":
                        return await route.fulfill(json={"enabled": True})
                    self.sent += 1
                    await route.fulfill(body=json.dumps(painted) + "\n", content_type="application/x-ndjson")

                await self.context.route("**/api/portraits", api)
                if block:
                    await self.context.route(block, lambda route: route.abort())
                self.page = await self.context.new_page()
                self.errors = []
                self.page.on("pageerror", lambda e: self.errors.append(str(e)[:200]))
                await self.load()

            async def load(self, button="マウスで鑑賞する"):
                await self.page.goto(f"{BASE}/?stop=visitor-portrait", wait_until="commit")
                await self.page.wait_for_selector("html[data-scene-ready]", timeout=60000, state="attached")
                if button:
                    await self.page.get_by_role("button", name=button).click(timeout=15000)

            async def ask(self):
                await self.page.get_by_role("button", name="あなたの肖像を描く").click(timeout=15000)
                await self.page.get_by_role("checkbox").check()
                await self.page.locator("input[type=file]").set_input_files(photo)

            async def says(self, text, timeout=40000):
                await self.page.get_by_text(text).wait_for(timeout=timeout)

            async def shoot(self, name):
                if shots:
                    shots.mkdir(parents=True, exist_ok=True)
                    await self.page.screenshot(path=shots / f"{name}.png")

        async def no_parts(v):
            await v.open("**/costumes/*/mask.webp")
            await v.ask()
            await v.says("途中で止まってしまいました")
            return v.sent == 0

        async def no_under(v):
            await v.open("**/costumes/*/reveal.webp")
            await v.ask()
            await v.page.wait_for_selector(SHOWN, timeout=50000, state="attached")
            await v.page.wait_for_timeout(1500)
            await v.shoot("no-under")
            return all("Could not load" in e for e in v.errors)

        async def no_surface(v):
            block = "**/costumes/*/craquelure-normal.webp"
            await v.open(block)
            await v.ask()
            await v.says("ページを読み込み直してください", 60000)
            await v.context.unroute(block)
            await v.load()
            await v.page.wait_for_selector(SHOWN, timeout=50000, state="attached")
            await v.page.wait_for_timeout(1000)
            await v.shoot("reloaded")
            return True

        async def no_model(v):
            await v.open("**/*.task")
            await v.ask()
            await v.says("写真を確かめる準備ができませんでした")
            return v.sent == 0

        async def no_storage(v):
            await v.open(init="IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); }")
            await v.ask()
            await v.says("保存できませんでした")
            return True

        async def one_camera(v):
            await v.open(init=COUNT_CAMERAS)
            await v.load("カメラで鑑賞する")
            # 準備の途中で撮影の画面を開いて撮り始め、閉じて、すぐ開き直す
            for _ in range(2):
                await v.page.get_by_role("button", name="あなたの肖像を描く").click(timeout=15000)
                await v.page.get_by_role("checkbox").check()
                await v.page.get_by_role("button", name="カメラで撮る").click()
                await v.page.wait_for_timeout(2500)
                await v.page.keyboard.press("Escape")
            await v.page.wait_for_function("window.__cameras.live.size === 1", timeout=20000)
            most = await v.page.evaluate("window.__cameras.most")
            return most == 1

        cases = {
            "組み立ての素材を読めないときは、制作を頼まない": no_parts,
            "下描きの素材だけ読めなくても、肖像が出る": no_under,
            "表面の素材を読めなくても絵は残り、読み込み直すと出る": no_surface,
            "顔の検出の準備の失敗を、写真のせいにしない": no_model,
            "保存できなかったことを知らせる": no_storage,
            "カメラが 2 つ同時に動かない": one_camera,
        }

        async def run(name, case):
            async with gate:
                visit = Visit()
                started = time.monotonic()
                try:
                    ok = await case(visit)
                    report(name, ok, f"{time.monotonic() - started:.0f} 秒 {visit.errors[:2] or ''}")
                except Exception as e:
                    body = await visit.page.locator("body").inner_text()
                    report(name, False, f"{str(e)[:160]} / {body[-200:]!r} / {visit.errors[:2]}")
                await visit.context.close()

        await asyncio.gather(*(run(n, c) for n, c in cases.items() if os.environ.get("ONLY", "") in n))
        await browser.close()


asyncio.run(main())
