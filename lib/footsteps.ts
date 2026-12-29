import table from "@/data/footsteps.json";
import { ROOM, VIEWER_EYE_HEIGHT_CM } from "@/lib/galleryRoom";
import { roomBoundsAt } from "@/lib/nextRoom";

// 足音。重い革靴で、大きな部屋の木の床を歩いた 1 本の録音を使う（tools/audio/prepare_footsteps.py）。
// - かかとに体重が乗る低い音から、つま先へ移る音、床の鳴り、次の足の蹴り出しまで、1 歩を丸ごと鳴らす。
//   短く切った打撃音や、別々の録音の重ね合わせは使わない（軽く機械的に聞こえた。2026-12-28）
// - 続けて歩くときは録音の順番のまま次の歩を鳴らす（歩ごとの自然な違いと、左右の足の癖がそのまま出る）
// - 自分の足音なので、耳へまっすぐ届く音に、今いる所から見た四方の壁と天井の反射を足す
// いつ、どれだけの勢いで足が着くかは、体の動き（lib/tour/gait.ts、approach.ts）が決める

const URL = "/audio/footsteps.wav";
// 全体の大きさ。音楽が鳴っていても、歩いていることがはっきり分かるくらい（0.32 と 0.4 は小さすぎた。2026-12-28）
const VOLUME = 0.8;
// 1 歩を鳴らす長さ: かかとが着く前（秒）、次のかかとの手前まで、余韻を消す時間（秒）
const LEAD_S = 0.03;
const FADE_S = 0.18;
const LAST_STEP_S = 0.85;
// 弱く踏む歩ほど高い音が減る（この高さから上を、弱いとき・強いときに何 dB 下げるか）
const TONE_HZ = 700;
const TONE_DB: [number, number] = [-13, -4];
// これより間が空いたら（秒）、別の歩き出しとして録音の別の所から始める
const NEW_WALK_S = 2;
const PAN = 0.06;

// 反射: 布張りの壁と絵が高い音を吸うので、こもって返る。absorb は跳ね返る割合
const SOUND_CM_S = 34300;
const ECHO = { gain: 0.45, cutoffHz: 1400 };

type Step = { at: number; gain: number; end: number };
const RUNS: Step[][] = table.runs.map((run) =>
  run.map((step, i) => ({
    ...step,
    end: i + 1 < run.length ? run[i + 1].at - 0.04 : step.at + LAST_STEP_S,
  })),
);

// 足音を聞く人の位置（部屋の座標、cm）と、体の向き（y 軸まわり、ラジアン。+z を向くと 0）
export type Listener = { x: number; z: number; yaw: number };

type Echo = { delay: DelayNode; gain: GainNode; pan: StereoPannerNode };

let context: AudioContext | null = null;
let input: GainNode | null = null;
let echoes: Echo[] = [];
let buffer: AudioBuffer | null = null;
let loading = false;
let enabled = false;
let run = 0;
let index = -1;
let lastAt = Number.NEGATIVE_INFINITY;
let foot = 1;

function resume() {
  if (enabled && context && context.state !== "running")
    context.resume().catch(() => {});
}

async function load(ctx: AudioContext) {
  if (buffer || loading) return;
  loading = true;
  try {
    const response = await fetch(URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    buffer = await ctx.decodeAudioData(await response.arrayBuffer());
  } catch (error) {
    // 足音が無くても鑑賞はできる
    console.warn("足音を読み込めませんでした", error);
  } finally {
    loading = false;
  }
}

function build(ctx: AudioContext) {
  const master = ctx.createGain();
  master.gain.value = VOLUME;
  master.connect(ctx.destination);
  input = ctx.createGain();
  input.connect(master);
  const dull = ctx.createBiquadFilter();
  dull.type = "lowpass";
  dull.frequency.value = ECHO.cutoffHz;
  input.connect(dull);
  // 左・右・奥・手前の壁と、天井
  echoes = Array.from({ length: 5 }, () => {
    const echo = {
      delay: ctx.createDelay(0.1),
      gain: ctx.createGain(),
      pan: ctx.createStereoPanner(),
    };
    echo.gain.gain.value = 0;
    dull.connect(echo.delay).connect(echo.gain).connect(echo.pan);
    echo.pan.connect(master);
    return echo;
  });
}

// 今いる所から、壁と天井の反射の届く時間・大きさ・向きを決める（足元の音が 1 回跳ね返って耳へ届く道のり）
function placeEchoes(ctx: AudioContext, { x, z, yaw }: Listener) {
  const ear = VIEWER_EYE_HEIGHT_CM;
  const room = roomBoundsAt(z);
  const walls: [number, number, number][] = [
    [x - room.minX, -1, 0],
    [room.maxX - x, 1, 0],
    [z - room.minZ, 0, -1],
    [room.maxZ - z, 0, 1],
  ];
  const place = (echo: Echo, path: number, pan: number) => {
    const t = ctx.currentTime;
    echo.delay.delayTime.setTargetAtTime((path - ear) / SOUND_CM_S, t, 0.05);
    echo.gain.gain.setTargetAtTime((ECHO.gain * ear) / path, t, 0.05);
    echo.pan.pan.setTargetAtTime(pan, t, 0.05);
  };
  // 体の右の向き（前が (sin yaw, cos yaw) のとき）
  const rx = -Math.cos(yaw);
  const rz = Math.sin(yaw);
  walls.forEach(([distance, dx, dz], i) => {
    const path = Math.hypot(2 * Math.max(20, distance), ear);
    place(echoes[i], path, 0.7 * (dx * rx + dz * rz));
  });
  place(echoes[4], 2 * ROOM.height - ear, 0);
}

// 音のオン・オフ。ブラウザは操作の後でないと音を鳴らせないので、オンはユーザーの操作の直後に呼ぶ
export function setFootstepsEnabled(on: boolean) {
  enabled = on;
  if (!on) {
    // 鳴っている途中の足音も止める
    context?.suspend().catch(() => {});
    return;
  }
  if (!context) {
    if (typeof AudioContext === "undefined") return;
    context = new AudioContext();
    build(context);
    // スマホで別のアプリから戻った後など、止められていたら次の操作で再開する
    window.addEventListener("pointerup", resume);
    window.addEventListener("keydown", resume);
  }
  resume();
  void load(context);
}

// 次に鳴らす歩。続けて歩いている間は録音の順番のまま進み、区間の終わりまで来たら別の区間へ移る
function nextStep(now: number): Step {
  const fresh = now - lastAt > NEW_WALK_S;
  lastAt = now;
  index += 1;
  if (fresh || index >= RUNS[run].length) {
    run =
      (run + 1 + Math.floor(Math.random() * (RUNS.length - 1))) % RUNS.length;
    // 歩き出しは区間の前半のどこかから
    index = fresh ? Math.floor((Math.random() * RUNS[run].length) / 2) : 0;
  }
  return RUNS[run][index];
}

// 足が 1 歩着いた。force: 踏み込む勢い（0〜1。0 なら音はしない）
export function playFootstep(force: number, listener: Listener) {
  // 止められている間の分は溜めない（再開したときにまとめて鳴らさない）
  if (force < 0.05 || !enabled || !buffer || !input) return;
  if (context?.state !== "running") return;
  const f = Math.min(1, force);
  placeEchoes(context, listener);
  const step = nextStep(context.currentTime);
  foot = -foot;

  const source = context.createBufferSource();
  source.buffer = buffer;
  const tone = context.createBiquadFilter();
  tone.type = "highshelf";
  tone.frequency.value = TONE_HZ;
  tone.gain.value = TONE_DB[0] + (TONE_DB[1] - TONE_DB[0]) * f;
  const pan = context.createStereoPanner();
  pan.pan.value = PAN * foot;
  const gain = context.createGain();
  const from = Math.max(0, step.at - LEAD_S);
  const length = step.end - from;
  const now = context.currentTime;
  const level = step.gain * f;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(level, now + LEAD_S * 0.6);
  gain.gain.setValueAtTime(level, now + length - FADE_S);
  gain.gain.linearRampToValueAtTime(0, now + length);
  source.connect(tone).connect(gain).connect(pan).connect(input);
  source.start(now, from, length);
}
