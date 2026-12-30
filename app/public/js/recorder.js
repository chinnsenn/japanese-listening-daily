// 録音と文字起こし。押している間だけ。文字起こしが無いブラウザでは text は空で、長さと音だけ返る。
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
export const canRecord = () => Boolean(navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined");
export const canHear = () => Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
export async function record({ max = 60, onTick = () => {}, onLimit = () => {}, cancelled = () => false }) {
  if (!canRecord()) throw new Error("このブラウザでは録音できません。ChromeかSafariで開いてください。");
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { throw new Error("マイクを使えませんでした。ブラウザの設定でマイクを許可して、もう一度試してください。"); }
  const free = () => stream.getTracks().forEach((t) => t.stop());
  if (cancelled()) { free(); return null; } // 準備の間に指を離した
  const mime = TYPES.find((m) => MediaRecorder.isTypeSupported(m)) || "", rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined), chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition; let sr = null, done = "", part = "", ended = null; const over = new Promise((r) => { ended = r; });
  if (SR) try {
    sr = new SR(); sr.lang = "ja-JP"; sr.continuous = true; sr.interimResults = true;
    sr.onresult = (e) => { part = ""; for (let i = e.resultIndex; i < e.results.length; i++) { const x = e.results[i][0]?.transcript || ""; if (e.results[i].isFinal) done += x; else part += x; } };
    sr.onerror = () => {}; sr.onend = () => ended(); sr.start();
  } catch { sr = null; }
  const at = performance.now(); let iv = 0;
  const stopped = new Promise((ok) => { rec.onstop = async () => {
    clearInterval(iv); free(); const ms = performance.now() - at, type = (rec.mimeType || mime || "audio/webm").split(";")[0];
    if (sr) { try { sr.stop(); } catch { /* もう止まっている */ } await Promise.race([over, new Promise((r) => setTimeout(r, 900))]); } // 最後の言葉が届くまで少し待つ
    ok({ ms, sec: Math.min(max, Math.max(1, Math.round(ms / 1000))), text: (done + part).trim(), blob: new Blob(chunks, { type }), type });
  }; });
  rec.start(); onTick(0);
  iv = setInterval(() => { const s = Math.floor((performance.now() - at) / 1000); onTick(s); if (s >= max && rec.state === "recording") { rec.stop(); onLimit(); } }, 200);
  return { stop() { if (rec.state === "recording") rec.stop(); return stopped; }, stopped };
}
// 自分の声を聞く。1つだけ鳴らす。
let audio = null;
export function playAudio(src, { onEnd = () => {}, onError = () => {} } = {}) {
  stopAudio(); const own = src instanceof Blob, url = own ? URL.createObjectURL(src) : src, a = new Audio(url); let fin = false;
  const end = (f) => { if (fin) return; fin = true; if (own) URL.revokeObjectURL(url); if (audio === h) audio = null; f(); };
  const h = { stop: () => { a.pause(); end(onEnd); } }; audio = h; a.onended = () => end(onEnd); a.onerror = () => end(() => { onError(); onEnd(); }); a.play().catch(() => a.onerror()); return h;
}
export function stopAudio() { audio?.stop(); }
export function beep() { try { const C = window.AudioContext || window.webkitAudioContext, c = (beep.c ||= new C()), o = c.createOscillator(), g = c.createGain(); c.resume?.(); o.frequency.value = 880; g.gain.setValueAtTime(0.06, c.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.18); o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + 0.2); } catch { /* 音が出せない時は何もしない */ } }
