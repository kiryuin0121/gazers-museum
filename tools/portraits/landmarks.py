"""画像の顔の点（MediaPipe の 478 点）を、本番と同じブラウザの推論で取り、px の並び [x0, y0, x1, y1, ...] の JSON に書く。

使い方: python tools/portraits/landmarks.py <画像>:<出力.json> ...
開発サーバーが動いていること（モデルを /models/face_landmarker.task から読む）。
"""

import base64
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0"
SETUP = """async (cdn) => {
  const { FaceLandmarker, FilesetResolver } = await import(cdn + "/vision_bundle.mjs");
  const files = await FilesetResolver.forVisionTasks(cdn + "/wasm");
  window.detector = await FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: "/models/face_landmarker.task", delegate: "CPU" },
    runningMode: "IMAGE", numFaces: 2,
  });
}"""
DETECT = """async (url) => {
  const image = new Image(); image.src = url; await image.decode();
  const { faceLandmarks } = window.detector.detect(image);
  return faceLandmarks.map((f) => f.flatMap((p) => [p.x * image.naturalWidth - 0.5, p.y * image.naturalHeight - 0.5]));
}"""

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM"))
    page = browser.new_page()
    page.goto(f"{BASE}/icon.png")
    page.evaluate(SETUP, CDN)
    for job in sys.argv[1:]:
        # Windows のドライブ名の「:」と混ざらないよう、右側から分ける
        source, target = job.rsplit(":", 1)
        data = base64.b64encode(Path(source).read_bytes()).decode()
        faces = page.evaluate(DETECT, f"data:image/png;base64,{data}")
        print(source, "顔", len(faces))
        if faces:
            Path(target).write_text(json.dumps([round(v, 3) for v in faces[0]]))
    browser.close()
