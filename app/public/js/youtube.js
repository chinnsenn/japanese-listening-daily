// YouTube を player.js の形に合わせる。iframe は index.html に1つだけ置き、画面が変わっても作り直さない。
import { signal } from "./lib.js";
const NAMES = { "-1": "new", 0: "ended", 1: "play", 2: "pause", 3: "wait", 5: "new" };
export function youtubeEngine(id = "player") {
  const error = signal(""), ready = signal(false);
  let yt = null, video = "", made = "", at = 0, r = 1, fresh = true, want = false, fix = false, loading = null, halt = 0, cued = NaN;
  const state = () => { if (!yt || !ready.value) return "wait"; try { return NAMES[yt.getPlayerState()] || "wait"; } catch { return "wait"; } };
  const script = () => loading ||= new Promise((ok, no) => {
    if (window.YT?.Player) return ok(); window.onYouTubeIframeAPIReady = ok;
    const s = document.createElement("script"); s.src = "https://www.youtube.com/iframe_api"; s.onerror = no; document.head.append(s); setTimeout(() => window.YT?.Player ? ok() : no(), 15000);
  });
  const failed = () => { loading = null; want = false; error.value = "動画を読み込めませんでした。"; };
  function create() {
    if (yt || !video) return;
    script().then(() => {
      if (yt) return;
      made = video; cued = Math.floor(at); yt = new window.YT.Player(id, { host: "https://www.youtube-nocookie.com", videoId: video, width: "100%", height: "100%",
        playerVars: { start: Math.floor(at), rel: 0, cc_load_policy: 0, playsinline: 1 },
        events: {
          onReady: (e) => { ready.value = true; error.value = ""; try { e.target.unloadModule("captions"); } catch { /* 字幕が無い動画 */ } if (video !== made) line(at); if (want) api.play(); },
          onError: () => { want = false; error.value = "この動画は、ここでは再生できません。"; api.on?.("pause"); },
          onStateChange: (e) => { const s = NAMES[e.data];
            if (s === "play" && !want && performance.now() - halt < 900) yt.pauseVideo(); /* 止めた後に届いた、前の「再生中」 */
            else if (s === "play") { error.value = ""; fresh = false; if (fix) { fix = false; if (Math.abs(yt.getCurrentTime() - at) > 0.7) yt.seekTo(at, true); } try { yt.setPlaybackRate(r); } catch { /* 選べない速さ */ } if (!want) { want = true; api.on?.("play"); } }
            else if (s === "pause") api.on?.("pause"); else if (s === "ended") { fresh = true; cued = NaN; api.on?.("ended"); } },
          onAutoplayBlocked: () => { want = false; api.on?.("blocked"); },
        } });
    }).catch(failed);
  }
  const line = (t) => { cued = t; yt.cueVideoById({ videoId: video, startSeconds: t }); };
  const api = {
    on: null, error, ready, state,
    // まだ始まっていない動画は seekTo で動き出してしまうので、場所だけ覚えておく。
    now() { if (fresh || !yt || !ready.value) return at; try { return yt.getCurrentTime() || at; } catch { return at; } },
    load(v, t) { at = t; if (!v || v === video) { if (!yt) create(); return; } video = v; error.value = ""; fresh = true; want = false; if (yt && ready.value) line(t); else create(); },
    play() { want = true; if (!yt || !ready.value) { create(); return; } if (!fresh) { yt.playVideo(); return; }
      /* 用意した場所から始めるなら playVideo（スマホで一番確か）。場所が変わっていたら、その場所から読み直す */
      fresh = false; fix = true; if (Math.abs(cued - at) <= 1) yt.playVideo(); else yt.loadVideoById({ videoId: video, startSeconds: at }); },
    pause() { want = false; halt = performance.now(); if (yt && ready.value && !fresh) { at = api.now(); yt.pauseVideo(); } },
    seek(t) { at = t; if (!yt || !ready.value || fresh) return; if (state() === "new") fresh = true; else yt.seekTo(t, true); },
    rate(x) { r = x; try { yt?.setPlaybackRate(x); } catch { /* 選べない速さ */ } },
    retry() { error.value = ""; if (!yt) create(); else { fresh = true; line(at); } },
  };
  return api;
}
