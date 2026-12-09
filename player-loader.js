// hls.js 默认 XHR loader 的错误信息偏少，这里保留一个 fetch loader 用于播放诊断。
// 注意：Referer/User-Agent 不能在这里设置——浏览器禁止脚本写这两个头，
// fetch 的 referrer 选项对跨源 URL 也会被忽略。真正改写由后台的
// declarativeNetRequest session 规则完成（见 background/playback-headers.js）。

function makeStats() {
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
}

export function createRefererLoader() {
  return class RefererLoader {
    constructor() {
      this.controller = null;
      this.response = null;
      this.stats = makeStats();
      this.context = null;
      this.callbacks = null;
      this.timer = 0;
    }

    destroy() {
      this.abortInternal();
      this.response = null;
      this.context = null;
      this.callbacks = null;
    }

    abortInternal() {
      if (this.controller && !this.stats.loading.end) {
        this.stats.aborted = true;
        this.controller.abort();
      }
      clearTimeout(this.timer);
    }

    abort() {
      this.abortInternal();
      if (this.callbacks && this.callbacks.onAbort) {
        this.callbacks.onAbort(this.stats, this.context, this.response);
      }
    }

    getCacheAge() {
      const raw = this.response && this.response.headers.get('age');
      const value = Number(raw);
      return raw && Number.isFinite(value) ? value : null;
    }

    getResponseHeader(name) {
      return this.response ? this.response.headers.get(name) : null;
    }

    load(context, config, callbacks) {
      const stats = makeStats();
      this.stats = stats;
      this.context = context;
      this.callbacks = callbacks;
      this.controller = new AbortController();
      stats.loading.start = performance.now();

      const timeout = Math.max(
        8000,
        Number(config && config.loadPolicy && config.loadPolicy.maxLoadTimeMs) || 30000,
      );
      this.timer = setTimeout(() => {
        this.abortInternal();
        callbacks.onTimeout(stats, context, this.response);
      }, timeout);

      const headers = new Headers();
      if (context.headers && typeof context.headers === 'object') {
        for (const [key, value] of Object.entries(context.headers)) headers.set(key, value);
      }
      fetch(context.url, {
        method: 'GET',
        headers,
        signal: this.controller.signal,
        credentials: 'omit',
        cache: 'default',
      })
        .then((response) => {
          this.response = response;
          if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
          stats.loading.first = performance.now();
          if (context.responseType === 'arraybuffer') return response.arrayBuffer();
          if (context.responseType === 'json') return response.json();
          return response.text();
        })
        .then((data) => {
          clearTimeout(this.timer);
          stats.loading.end = performance.now();
          const size = data && (data.byteLength || data.length);
          if (size) stats.loaded = stats.total = size;
          callbacks.onSuccess(
            { url: this.response.url || context.url, data, code: this.response.status },
            stats,
            context,
            this.response,
          );
        })
        .catch((error) => {
          clearTimeout(this.timer);
          if (stats.aborted) return;
          callbacks.onError(
            { code: 0, text: error && error.message ? error.message : '网络错误' },
            context,
            error,
            stats,
          );
        });
    }
  };
}
