"""肖像の機能の動作の確認（生成は仮の応答。費用は掛からない）。

- カメラ: 架空の人物の画像を映像にして流し、条件がそろうと自動で撮れるか
- 送った物: JPEG で、撮影の情報（EXIF）が無く、顔のまわりだけか
- 失敗の案内、制作の取りやめ、開き直しても残るか、外して消せるか
- 最初に立つのはモナリザの前で、どの絵の前でも、ボタンを押すと額縁の前まで歩いて行くか
- 撮影の画面を開いている間、矢印キーで歩き出さないか
- 描ける写真（顔が小さめ、少し傾いた写真など）を断らないか

使い方: python tools/review/portrait_checks.py <写真.png> <描いた頭部.png>
"""

import asyncio
import base64
import io
import json
import os
import sys
import tempfile
from pathlib import Path

from PIL import Image
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
FAILURES = {
    "minor": "自動の年齢確認を通らなかった",
    "photo": "この写真からは描けませんでした",
    "likeness": "似た絵になりませんでした",
    "limit": "今日の受け付けは終わりました",
    "closed": "受け付けていません",
    "failed": "途中で止まってしまいました",
}


def report(name, ok, note=""):
    print("OK " if ok else "NG ", name, note, flush=True)


def video(photo: str, folder: str) -> str:
    person = Image.open(photo).convert("RGB").resize((768, 960))
    frame = Image.new("RGB", (1280, 960), (120, 116, 110))
    frame.paste(person, (256, 0))
    data = io.BytesIO()
    frame.save(data, "JPEG", quality=95)
    file = Path(folder) / "camera.mjpeg"
    file.write_bytes(data.getvalue() * 30)
    return str(file)


async def main():
    photo, head = sys.argv[1], Path(sys.argv[2])
    painted = {"type": "painted", "image": base64.b64encode(head.read_bytes()).decode()}
    reply = {"lines": [], "wait": 0}
    sent = []

    async def api(route):
        if route.request.method == "GET":
            return await route.fulfill(json={"enabled": True})
        sent.append(route.request.post_data_buffer)
        await asyncio.sleep(reply["wait"])
        try:
            await route.fulfill(body="".join(json.dumps(m) + "\n" for m in reply["lines"]), content_type="application/x-ndjson")
        except Exception:
            pass  # 取りやめた要求

    with tempfile.TemporaryDirectory() as folder:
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
                    f"--use-file-for-fake-video-capture={video(photo, folder)}",
                ],
            )
            context = await browser.new_context(viewport={"width": 1280, "height": 800}, permissions=["camera"])
            await context.route("**/api/portraits", api)
            page = await context.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)[:300]))

            async def enter(query="perf&stop=visitor-portrait"):
                await page.goto(f"{BASE}/?{query}", wait_until="commit")
                await page.wait_for_selector("html[data-scene-ready]", timeout=60000, state="attached")
                await page.get_by_role("button", name="マウスで鑑賞する").click(timeout=15000)

            async def ask():
                await page.get_by_role("button", name="肖像を描く").or_(page.get_by_role("button", name="描き直す")).click()
                await page.get_by_role("checkbox").check()

            place = "() => window.__tour.walking ? null : window.__tour.stopIds[window.__tour.approaching]"
            arrived = "() => !window.__tour.walking && window.__tour.stopIds[window.__tour.approaching] === 'visitor-portrait'"

            # 最初はモナリザの前。ボタンを押すと、画面が開き、後ろで額縁の前まで歩く
            await enter("perf")
            report("最初に立つのはモナリザの前", await page.evaluate(place) == "mona-lisa")
            await page.mouse.move(300, 300)
            await page.get_by_role("button", name="あなたの肖像を描く").click()
            await page.wait_for_timeout(500)
            report("押すと画面が開き、歩き出す", await page.get_by_role("dialog").is_visible() and await page.evaluate("window.__tour.walking"))
            await page.keyboard.press("ArrowRight")
            await page.wait_for_function(arrived, timeout=20000)
            await page.wait_for_timeout(400)
            report("額縁の前に着く（途中の矢印キーは効かない）", await page.evaluate(place) == "visitor-portrait" and await page.get_by_role("dialog").is_visible())
            await page.keyboard.press("Escape")

            # 撮影の画面を開いている間は歩き出さない
            await ask()
            await page.keyboard.press("ArrowRight")
            await page.wait_for_timeout(600)
            report("画面を開いている間は歩かない", await page.get_by_role("dialog").is_visible() and not await page.evaluate("window.__tour.walking"))
            await page.keyboard.press("Escape")
            await page.wait_for_timeout(300)
            report("Escape で閉じ、その場に居る", await page.get_by_role("button", name="あなたの肖像を描く").is_visible())

            # 失敗の案内
            for reason, text in FAILURES.items():
                reply.update(lines=[{"type": "rejected", "reason": reason}])
                await ask()
                await page.locator("input[type=file]").set_input_files(photo)
                try:
                    await page.get_by_text(text).wait_for(timeout=15000)
                    report(f"失敗の案内 {reason}", True)
                except Exception:
                    report(f"失敗の案内 {reason}", False)

            # 顔の無い写真は送らない
            count = len(sent)
            await ask()
            blank = Path(folder) / "blank.png"
            Image.new("RGB", (900, 1200), (90, 110, 90)).save(blank)
            await page.locator("input[type=file]").set_input_files(str(blank))
            await page.get_by_text("顔が見つかりません").wait_for(timeout=15000)
            report("顔の無い写真は、送らずに断る", len(sent) == count)
            await page.get_by_role("button", name="やめる").click()

            # 描ける写真は断らない: 顔が小さい、傾いている、暗い、奥に別の人がいる
            person = Image.open(photo).convert("RGB")
            wide = Image.new("RGB", (2400, 3000), (120, 116, 110))
            wide.paste(person.resize((640, 800)), (880, 700))
            crowd = Image.new("RGB", (1600, 1280), (120, 116, 110))
            crowd.paste(person.resize((1024, 1280)), (0, 0))
            crowd.paste(person.resize((400, 500)), (1150, 200))
            casual = {
                "顔が小さい": wide,
                "傾いた": person.rotate(16, fillcolor=(120, 116, 110)),
                "暗い": person.point(lambda v: int(v * 0.35)),
                "奥に人がいる": crowd,
            }
            reply.update(lines=[{"type": "rejected", "reason": "failed"}])
            for name, image in casual.items():
                file = Path(folder) / "casual.png"
                image.save(file)
                count = len(sent)
                await ask()
                await page.locator("input[type=file]").set_input_files(str(file))
                try:
                    await page.get_by_role("dialog").wait_for(state="hidden", timeout=10000)
                    await page.wait_for_timeout(300)
                    report(f"{name}写真も受け付ける", len(sent) == count + 1)
                except Exception:
                    report(f"{name}写真も受け付ける", False, await page.get_by_role("alert").inner_text())
                    await page.keyboard.press("Escape")

            # 自分で撮る
            count = len(sent)
            await ask()
            await page.get_by_role("button", name="カメラで撮る").click()
            await page.get_by_role("button", name="撮る", exact=True).click(timeout=20000)
            await page.get_by_role("dialog").wait_for(state="hidden", timeout=5000)
            await page.wait_for_timeout(500)
            report("「撮る」を押して撮れる", len(sent) == count + 1)

            # 取りやめ
            reply.update(lines=[painted], wait=4)
            await ask()
            await page.locator("input[type=file]").set_input_files(photo)
            await page.get_by_role("button", name="制作をやめる").click(timeout=15000)
            await page.wait_for_timeout(5000)
            report("取りやめると、絵は掛からない", not await page.get_by_role("button", name="絵を外して消す").is_visible())

            # カメラで自動撮影 → 展示
            reply.update(lines=[painted], wait=0)
            await ask()
            count = len(sent)
            await page.get_by_role("button", name="カメラで撮る").click()
            try:
                await page.get_by_role("button", name="絵を外して消す").wait_for(timeout=45000)
                report("カメラで自動で撮り、額縁に掛かる", len(sent) == count + 1)
            except Exception:
                report("カメラで自動で撮り、額縁に掛かる", False, await page.locator("body").inner_text())
            body = sent[-1]
            start = body.find(b"\xff\xd8\xff")
            jpeg = Image.open(io.BytesIO(body[start:]))
            report("送った写真に撮影の情報が無い", len(jpeg.getexif()) == 0 and b"Exif" not in body, f"{jpeg.size} {len(body) // 1024}KB")

            # ほかの絵の前からは、見に行ける
            await enter("perf")
            await page.mouse.move(300, 300)
            await page.get_by_role("button", name="あなたの肖像を見に行く").click(timeout=15000)
            await page.wait_for_function(arrived, timeout=20000)
            report("「見に行く」で額縁の前へ歩く", await page.get_by_role("dialog").count() == 0)

            # 開き直しても残る → 外して消す → もう出ない
            await enter()
            button = page.get_by_role("button", name="絵を外して消す")
            await button.wait_for(timeout=15000)
            report("開き直しても残る", True)

            # 額に入れている途中でやめると、前の絵が残る
            ids = """async (change) => new Promise((done) => {
              const open = indexedDB.open("gazers-museum");
              open.onsuccess = () => { const t = open.result.transaction("portraits", "readwrite"); const s = t.objectStore("portraits"); const out = [];
                s.getAll().onsuccess = (e) => { for (const r of e.target.result) { out.push(r.id);
                  if (change === "broken") r.files.base = new Blob(["x"]);
                  if (change === "old") r.version = 0;
                  if (change) s.put(r); } };
                t.oncomplete = () => { open.result.close(); done(out); }; }; })"""
            before = await page.evaluate(ids, "")
            await ask()
            await page.locator("input[type=file]").set_input_files(photo)
            await page.get_by_text("額に入れています").wait_for(timeout=20000)
            await page.get_by_role("button", name="制作をやめる").click()
            await page.wait_for_timeout(6000)
            report("額に入れる途中でやめると、前の絵が残る", before == await page.evaluate(ids, "") and await button.is_visible())

            # 素材を展開している一瞬にやめても、制作中のまま固まらない（その一瞬を引き伸ばして試す）
            await page.evaluate("""() => { const real = window.createImageBitmap.bind(window);
              window.createImageBitmap = async (...a) => { const made = await real(...a);
                if (document.body.innerText.includes("額に入れています")) await new Promise((r) => setTimeout(r, 2000));
                return made; }; }""")
            await ask()
            await page.locator("input[type=file]").set_input_files(photo)
            await page.get_by_text("額に入れています").wait_for(timeout=20000)
            await page.wait_for_timeout(700)
            await page.get_by_role("button", name="制作をやめる").click()
            try:
                await button.wait_for(timeout=8000)
                report("額に入れ始めにやめても固まらない", before == await page.evaluate(ids, ""))
            except Exception:
                report("額に入れ始めにやめても固まらない", False)
                await enter()

            report("ページのエラーが無い", not errors, str(errors[:3]))
            errors.clear()

            # 開けない絵が残っていても、展示室は開き、消せる
            for change, name in (("broken", "画像の壊れた絵"), ("old", "前の版の絵")):
                await page.evaluate(ids, change)
                await enter()
                try:
                    await page.get_by_text("絵を表示できませんでした" if change == "broken" else "前に描いた絵を開けませんでした").wait_for(timeout=20000)
                    report(f"{name}があっても展示室が開く", await page.locator("canvas").first.is_visible() and await button.is_visible())
                except Exception:
                    report(f"{name}があっても展示室が開く", False)

            count = """async () => { const out = [];
                for (const { name } of await indexedDB.databases()) await new Promise((done) => {
                  const open = indexedDB.open(name);
                  open.onsuccess = () => { const db = open.result; const stores = [...db.objectStoreNames];
                    if (!stores.length) return done(); const t = db.transaction(stores);
                    for (const s of stores) t.objectStore(s).count().onsuccess = (e) => out.push(`${name}/${s}:${e.target.result}`);
                    t.oncomplete = done; };
                }); return out; }"""

            async def take_down(name):
                await button.click()
                await button.wait_for(state="hidden", timeout=10000)
                await page.wait_for_timeout(1000)
                left = await page.evaluate(count)
                report(name, bool(left) and all(x.endswith(":0") for x in left), str(left))

            await take_down("開けない絵も、端末から消せる")
            # わざと壊した画像を読めなかった知らせのほかに、エラーが無い
            other = [e for e in errors if "Could not load blob:" not in e]
            report("開けない絵でほかのエラーが無い", not other, str(other[:3]))
            errors.clear()
            await ask()
            await page.locator("input[type=file]").set_input_files(photo)
            await button.wait_for(timeout=60000)
            await take_down("外すと、端末からも消える")
            await page.wait_for_timeout(6000)
            report("外した後もエラーが無い", not errors, str(errors[:3]))
            await browser.close()


asyncio.run(main())
