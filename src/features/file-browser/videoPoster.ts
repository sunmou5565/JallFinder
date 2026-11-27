/**
 * 视频首帧缩略图：用 <video> + canvas 在渲染层截一帧。
 * 限制并发（Chromium 同时解码的视频数量有限），带内存缓存，失败返回 null 由调用方回退到图标。
 */
const posterCache = new Map<string, string | null>();
const POSTER_CACHE_LIMIT = 120;
const MAX_CONCURRENT = 2;
const pendingQueue: Array<() => void> = [];
let activeCount = 0;

function remember(filePath: string, data: string | null) {
  if (posterCache.size >= POSTER_CACHE_LIMIT) {
    const oldest = posterCache.keys().next().value;
    if (oldest !== undefined) posterCache.delete(oldest);
  }
  posterCache.set(filePath, data);
}

function captureFrame(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    let settled = false;
    const finish = (data: string | null) => {
      if (settled) return;
      settled = true;
      video.removeAttribute("src");
      video.load();
      resolve(data);
    };
    const failTimer = window.setTimeout(() => finish(null), 15000);

    video.muted = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.src = url;

    video.addEventListener("error", () => {
      window.clearTimeout(failTimer);
      finish(null);
    });

    video.addEventListener("loadeddata", () => {
      // 取 10% 处或第 2 秒，避开黑场开头的概率更高
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const target = duration > 2 ? Math.min(2, duration * 0.1) : 0;
      const draw = () => {
        try {
          const width = 360;
          const ratio = video.videoWidth > 0 ? video.videoHeight / video.videoWidth : 0.5625;
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = Math.max(1, Math.round(width * ratio));
          const context = canvas.getContext("2d");
          if (!context) {
            window.clearTimeout(failTimer);
            finish(null);
            return;
          }
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          window.clearTimeout(failTimer);
          finish(canvas.toDataURL("image/jpeg", 0.7));
        } catch {
          window.clearTimeout(failTimer);
          finish(null);
        }
      };
      if (target > 0) {
        video.addEventListener("seeked", draw, { once: true });
        video.currentTime = target;
      } else {
        draw();
      }
    }, { once: true });
  });
}

/** 排队取首帧；同一路径命中缓存直接返回 */
export function requestVideoPoster(filePath: string, url: string): Promise<string | null> {
  if (posterCache.has(filePath)) return Promise.resolve(posterCache.get(filePath) ?? null);
  return new Promise((resolve) => {
    const run = () => {
      activeCount += 1;
      void captureFrame(url)
        .then((data) => {
          remember(filePath, data);
          resolve(data);
        })
        .finally(() => {
          activeCount -= 1;
          const next = pendingQueue.shift();
          if (next) next();
        });
    };
    if (activeCount < MAX_CONCURRENT) run();
    else pendingQueue.push(run);
  });
}