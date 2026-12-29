"use client";

import { useEffect, useRef, useState } from "react";
import {
  type CapturedPhoto,
  capture,
  fileSource,
} from "@/lib/portrait/capture";
import { costumes } from "@/lib/portrait/costume";
import { useTourStore } from "@/lib/tour/runtime";
import {
  startCameraInput,
  startPointerInput,
} from "@/lib/tracking/inputController";
import { openStudio, usePortraitStore } from "@/stores/portrait";
import { useViewerStore } from "@/stores/viewer";
import CameraView from "./CameraView";
import { FILE_ISSUES, NOT_PREPARED } from "./messages";

const button =
  "min-h-11 cursor-pointer border border-white/50 px-4 py-3 text-left disabled:cursor-default disabled:opacity-40";

// 肖像を頼む画面: 同意 → 撮影（または写真を選ぶ）。撮れたら閉じて、制作は展示室の裏で続く。
// 見た目は仮（後でユーザーが作る）
export default function PortraitPanel() {
  const close = usePortraitStore((state) => state.setPanelOpen);
  const start = usePortraitStore((state) => state.start);
  const hung = usePortraitStore((state) => state.hung !== null);
  // 額縁の前へ歩いている間は、後ろの展示室を暗くしすぎない
  const walking = useTourStore((state) => state.walking);
  const [step, setStep] = useState<"consent" | "camera">("consent");
  const [agreed, setAgreed] = useState(false);
  const [costumeId, setCostumeId] = useState(costumes[0].id);
  const [message, setMessage] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  // 画面を閉じた後に、読み込みの続きで写真を送らないための印
  const open = useRef(true);
  const file = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // 顔の検出の準備は、同意を読んでいる間に始める。
  // 鑑賞にカメラを使っていたら、撮影の間だけ譲る（同じカメラを 2 か所で開けない端末がある）
  useEffect(() => {
    open.current = true;
    openStudio();
    panel.current?.focus();
    const { source, starting } = useViewerStore.getState();
    const watching = source === "camera" || starting;
    if (watching) startPointerInput();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      open.current = false;
      window.removeEventListener("keydown", onKey);
      if (watching) void startCameraInput();
    };
  }, [close]);

  const send = ({ photo, points }: CapturedPhoto) => {
    if (!open.current) return;
    const costume = costumes.find((c) => c.id === costumeId) ?? costumes[0];
    void start(costume, photo, points);
    close(false);
  };

  const readFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    setReading(true);
    setMessage(null);
    const studio = openStudio();
    try {
      await studio.ready;
    } catch {
      setMessage(NOT_PREPARED);
      setReading(false);
      return;
    }
    try {
      const result = await capture(studio, await fileSource(chosen), "accept");
      if (result.issue === null) return send(result.captured);
      setMessage(`${FILE_ISSUES[result.issue]}。別の写真を選んでください`);
    } catch {
      setMessage("この写真は読み込めませんでした。別の写真を選んでください");
    }
    setReading(false);
  };

  return (
    <div
      className={`fixed inset-0 z-40 flex items-center justify-center px-4 transition-colors duration-1000 ${
        walking ? "bg-black/20" : "bg-black/60"
      }`}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="portrait-title"
        tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-sm flex-col gap-4 overflow-y-auto bg-[#10131c] p-6 text-white outline-none"
      >
        <h2 id="portrait-title" className="text-sm">
          あなたの肖像を描く
        </h2>
        {step === "consent" ? (
          <>
            <p className="text-sm leading-relaxed">
              正面の写真 1 枚をもとに、
              {costumes.find((c) => c.id === costumeId)?.label}
              の姿をしたあなたを油絵に描き、この美術館の額縁に掛けます。1〜4
              分かかります。待つ間は、ほかの絵を見て回れます。このページを閉じると、制作は止まります。
              {hung && "新しい絵が出来ると、今の絵は消えます。"}
            </p>
            {costumes.length > 1 && (
              <label className="flex flex-col gap-1 text-sm">
                仮装
                <select
                  value={costumeId}
                  disabled={reading}
                  onChange={(event) => setCostumeId(event.target.value)}
                  className="border border-white/50 bg-[#10131c] px-3 py-2"
                >
                  {costumes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <ul className="list-disc space-y-1 pl-5 text-white/70 text-xs leading-relaxed">
              <li>
                写真は、描ける写真かの確認と、絵を描くために、米国の OpenAI
                へ送ります。AI の学習には使われません
              </li>
              <li>
                写真と描いた絵は、不正利用の監視のため、OpenAI
                に残ることがあります。期間は通常、最長 30 日です
              </li>
              <li>この美術館のサーバーには、写真も絵も保存しません</li>
              <li>
                出来た絵は、このブラウザに保存します。ほかの来館者には見えません。ブラウザの絵は、額縁の前でいつでも消せます
              </li>
            </ul>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={agreed}
                disabled={reading}
                onChange={(event) => setAgreed(event.target.checked)}
                className="mt-1 h-4 w-4 shrink-0"
              />
              私は 18 歳以上です。自分だけが写った写真を、OpenAI
              へ送ることに同意します
            </label>
            {message && (
              <p className="text-sm" role="alert">
                {message}
              </p>
            )}
            <button
              type="button"
              className={button}
              disabled={!agreed || reading}
              onClick={() => {
                setMessage(null);
                setStep("camera");
              }}
            >
              カメラで撮る
              <span className="mt-1 block text-white/60 text-xs">
                顔が写ると自動で撮り、そのまま送ります。「撮る」を押しても撮れます
              </span>
            </button>
            <button
              type="button"
              className={button}
              disabled={!agreed || reading}
              onClick={() => file.current?.click()}
            >
              {reading ? "写真を読み込んでいます" : "写真を選ぶ"}
              <span className="mt-1 block text-white/60 text-xs">
                選んだ写真を、そのまま送ります
              </span>
            </button>
            <input
              ref={file}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(event) => {
                void readFile(event.target.files?.[0]);
                // 同じ写真をもう一度選べるように
                event.target.value = "";
              }}
            />
          </>
        ) : (
          <CameraView
            onCapture={send}
            onFail={(prepared) => {
              setMessage(
                prepared
                  ? "カメラを使えませんでした。ブラウザでカメラを許可するか、写真を選んでください"
                  : NOT_PREPARED,
              );
              setStep("consent");
            }}
          />
        )}
        <button
          type="button"
          className="min-h-11 cursor-pointer self-start text-sm text-white/60 hover:text-white"
          onClick={() => close(false)}
        >
          やめる
        </button>
      </div>
    </div>
  );
}
