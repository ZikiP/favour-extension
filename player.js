import { createRefererLoader } from './player-loader.js';
import { loadSubtitleFile, cueAt } from './player-subtitles.js';
import { createSpritePreview, formatTime } from './player-sprite.js';
import { versionOf, workKeyOf } from './shared/versions.js';
import { originPatternOf } from './shared/guard.js';
import {
  getHighlightRecord,
  setHighlight,
  deleteHighlight,
  pushHighlight,
  reconcileHighlight,
} from './player-highlights.js';

const $ = (id) => document.getElementById(id);
const els = {
  stage: $('stage'),
  video: $('video'),
  poster: $('poster'),
  posterImg: $('posterImg'),
  status: $('status'),
  title: $('title'),
  versionLabel: $('versionLabel'),
  backBtn: $('backBtn'),
  closeBtn: $('closeBtn'),
  settingsBtn: $('settingsBtn'),
  settingsDrawer: $('settingsDrawer'),
  settingsClose: $('settingsClose'),
  settingsHighlightTime: $('settingsHighlightTime'),
  highlightDelete: $('highlightDelete'),
  topSubBtn: $('topSubBtn'),
  centerPlay: $('centerPlay'),
  controls: $('controls'),
  topbar: $('topbar'),
  playBtn: $('playBtn'),
  back10: $('back10'),
  forward10: $('forward10'),
  time: $('time'),
  seek: $('seek'),
  buffered: $('buffered'),
  played: $('played'),
  seekThumb: $('seekThumb'),
  seekHighlight: $('seekHighlight'),
  highlightBtn: $('highlightBtn'),
  highlightTime: $('highlightTime'),
  toast: $('toast'),
  volume: $('volume'),
  speedBtn: $('speedBtn'),
  subBtn: $('subBtn'),
  pipBtn: $('pipBtn'),
  fullBtn: $('fullBtn'),
  sprite: $('sprite'),
  spriteCanvas: $('spriteCanvas'),
  spriteTime: $('spriteTime'),
  subtitleOverlay: $('subtitleOverlay'),
  subtitlePanel: $('subtitlePanel'),
  subClose: $('subClose'),
  subFile: $('subFile'),
  subStatus: $('subStatus'),
  subSize: $('subSize'),
  subColor: $('subColor'),
  subBg: $('subBg'),
  subAlpha: $('subAlpha'),
  subPos: $('subPos'),
  subBold: $('subBold'),
  offsetLabel: $('offsetLabel'),
  subClear: $('subClear'),
  subDone: $('subDone'),
  error: $('error'),
  errorText: $('errorText'),
  authRetryBtn: $('authRetryBtn'),
  copyError: $('copyError'),
  retryBtn: $('retryBtn'),
  errorOpen: $('errorOpen'),
};

const SPEEDS = [0.75, 1, 1.25, 1.5, 2, 3];
const state = {
  item: null,
  resolved: null,
  hls: null,
  sprite: null,
  cues: [],
  subtitleName: '',
  offset: 0,
  style: { size: 24, color: '#ffffff', bg: '#000000', alpha: 0.55, pos: 12, bold: false },
  speedIndex: 1,
  dragging: false,
  idleTimer: 0,
  busy: false,
  ignoreVideoError: false,
  workKey: '',
  mediaOrigin: '',
  highlight: 0,
  highlightStamp: 0,
  toastTimer: 0,
};

function setStatus(text) {
  els.status.textContent = text || '';
  els.status.hidden = !text;
}

function showToast(text) {
  els.toast.textContent = text;
  els.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2200);
}

function updateHighlightUI() {
  const has = state.highlight > 0;
  const label = has ? formatTime(state.highlight) : '记录';
  els.highlightTime.textContent = label;
  els.highlightBtn.title = has ? `跳转到高光 ${label}` : '把当前位置记为高光';
  els.highlightBtn.classList.toggle('has-highlight', has);
  els.settingsHighlightTime.textContent = has ? label : '未记录';
  els.highlightDelete.hidden = !has;

  const duration = Number.isFinite(els.video.duration) ? els.video.duration : 0;
  els.seekHighlight.hidden = !has || !duration;
  if (has && duration) {
    els.seekHighlight.style.left = `${Math.min(1, state.highlight / duration) * 100}%`;
    els.seekHighlight.title = `高光 ${label}`;
  }
}

async function loadHighlight() {
  const record = await getHighlightRecord(state.workKey);
  state.highlight = record && record.at > 0 ? record.at : 0;
  state.highlightStamp = record?.clientUpdatedAt || 0;
  updateHighlightUI();
}

function jumpToHighlight() {
  if (!(state.highlight > 0)) return;
  const duration = Number.isFinite(els.video.duration) ? els.video.duration : 0;
  els.video.currentTime = duration && state.highlight > duration ? duration : state.highlight;
  els.video.play().catch(() => {});
  wake();
}

async function toggleHighlight() {
  if (!state.workKey) return;
  if (state.highlight > 0) {
    jumpToHighlight();
    showToast(`已跳转高光 ${formatTime(state.highlight)}`);
    return;
  }
  const at = els.video.currentTime || 0;
  if (!(at > 0)) {
    showToast('先播放到想记的位置');
    return;
  }
  const stamp = Date.now();
  const record = await setHighlight(state.workKey, at, stamp);
  state.highlight = record?.at || 0;
  state.highlightStamp = stamp;
  updateHighlightUI();
  const result = await pushHighlight(state.workKey, state.highlight, stamp);
  showToast(
    result.failed
      ? `已记录高光 ${formatTime(state.highlight)}，同步失败`
      : `已记录高光 ${formatTime(state.highlight)}`,
  );
}

function openSettings(open) {
  els.settingsDrawer.hidden = !open;
  wake();
}

function hideError() {
  els.error.hidden = true;
  els.errorText.textContent = '';
}

function showError(error) {
  const detail = error && error.stack ? error.stack : String(error || '未知错误');
  const info = [
    detail,
    state.item ? `收藏地址：${state.item.url}` : '',
    state.resolved ? `播放地址：${state.resolved.masterUrl}` : '',
    state.resolved ? `解析规则：${state.resolved.ruleId || 'default'}` : '',
  ].filter(Boolean).join('\n');
  els.errorText.textContent = info;
  els.error.hidden = false;
  setStatus('');
}

function updatePlayButton() {
  const icon = els.video.paused ? '▶' : '❚❚';
  els.playBtn.textContent = icon;
  els.centerPlay.textContent = icon;
  els.centerPlay.hidden = !els.video.paused;
}

function updateTime() {
  const current = els.video.currentTime || 0;
  const duration = Number.isFinite(els.video.duration) ? els.video.duration : 0;
  els.time.textContent = `${formatTime(current)} / ${duration ? formatTime(duration) : '--:--'}`;
  const ratio = duration ? Math.min(1, current / duration) : 0;
  els.played.style.width = `${ratio * 100}%`;
  els.seekThumb.style.left = `${ratio * 100}%`;
  const buffered = els.video.buffered;
  if (buffered && buffered.length && duration) {
    let end = 0;
    for (let i = 0; i < buffered.length; i += 1) {
      if (buffered.start(i) <= current && buffered.end(i) >= current) end = buffered.end(i);
    }
    els.buffered.style.width = `${Math.min(1, end / duration) * 100}%`;
  }
  renderSubtitle();
  updateHighlightUI();
}

function renderSubtitle() {
  const cue = cueAt(state.cues, (els.video.currentTime || 0) * 1000 + state.offset * 1000);
  if (!cue) {
    els.subtitleOverlay.hidden = true;
    return;
  }
  els.subtitleOverlay.textContent = cue.text;
  els.subtitleOverlay.hidden = false;
}

function applySubtitleStyle() {
  const style = state.style;
  els.subtitleOverlay.style.fontSize = `${style.size}px`;
  els.subtitleOverlay.style.color = style.color;
  els.subtitleOverlay.style.fontWeight = style.bold ? '600' : '400';
  els.subtitleOverlay.style.bottom = `${style.pos}%`;
  const hex = style.bg.replace('#', '');
  const r = parseInt(hex.slice(0, 2), 16) || 0;
  const g = parseInt(hex.slice(2, 4), 16) || 0;
  const b = parseInt(hex.slice(4, 6), 16) || 0;
  els.subtitleOverlay.style.backgroundColor = `rgba(${r}, ${g}, ${b}, ${style.alpha})`;
  els.subtitleOverlay.style.padding = style.alpha > 0 ? '2px 8px' : '0';
  els.subtitleOverlay.style.borderRadius = '4px';
  renderSubtitle();
}

async function closeTab() {
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab && tab.id != null) await chrome.tabs.remove(tab.id);
    else window.close();
  } catch {
    window.close();
  }
}

function destroyHls() {
  if (state.hls) {
    state.hls.destroy();
    state.hls = null;
  }
  state.ignoreVideoError = true;
  els.video.removeAttribute('src');
  els.video.load();
  setTimeout(() => { state.ignoreVideoError = false; }, 0);
}

async function start() {
  if (state.busy) return;
  state.busy = true;
  hideError();
  destroyHls();
  setStatus('正在解析页面…');
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'favour.resolve-stream',
      url: state.item.url,
    });
    if (!response || !response.ok) throw new Error(response && response.error ? response.error : '解析失败');

    const resolved = response.result;
    state.resolved = resolved;
    state.mediaOrigin = originPatternOf(resolved.masterUrl);

    // 拉流域名和页面域名通常不是同一个（如 c.surrit.com vs missav.live）。
    // 扩展页 fetch 跨域资源同样要 host permission，缺权限时 hls.js 只会报 manifestLoadError。
    if (chrome.permissions && state.mediaOrigin) {
      let granted = false;
      try {
        granted = await chrome.permissions.contains({ origins: [state.mediaOrigin] });
      } catch {
        granted = false;
      }
      if (!granted) {
        const host = state.mediaOrigin.replace('/*', '').replace(/^https?:\/\//, '');
        throw new Error(`还需要允许访问播放域名 ${host}。点错误面板的「授权并重试」即可。`);
      }
    }
    if (response.headers && !response.headers.ok) {
      throw new Error(response.headers.error || '无法设置播放请求头，CDN 可能拒绝拉流');
    }

    els.title.textContent = resolved.title || state.item.title || new URL(state.item.url).host;
    els.versionLabel.textContent = versionOf(state.item).label || '';
    if (state.item.cover) els.posterImg.src = state.item.cover;

    state.sprite = createSpritePreview({
      node: els.sprite,
      canvas: els.spriteCanvas,
      label: els.spriteTime,
      sprite: resolved.sprite,
      urlTemplate: resolved.spriteUrlTemplate,
    });

    setStatus('正在载入视频…');
    if (window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls({
        // Referer/UA 由后台的 declarativeNetRequest session 规则按标签页改写，
        // fetch 的 referrer 选项对跨源地址会被浏览器忽略，不能靠它带防盗链头。
        loader: createRefererLoader(),
        enableWorker: true,
        maxBufferLength: 30,
        capLevelToPlayerSize: false,
      });
      hls.on(window.Hls.Events.ERROR, (_event, data) => {
        if (!data || !data.fatal) return;
        const extra = [];
        if (data.response && data.response.code) extra.push(`HTTP ${data.response.code}`);
        if (data.response && data.response.text) extra.push(data.response.text);
        const network = data.networkDetails || data.error || data.err;
        if (network && (network.message || network.text)) extra.push(network.message || network.text);
        showError(new Error(`播放出错：${data.details || '未知错误'}${extra.length ? ` · ${extra.join(' · ')}` : ''}`));
      });
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        els.video.play().catch(() => {});
      });
      hls.loadSource(resolved.masterUrl);
      hls.attachMedia(els.video);
      state.hls = hls;
    } else if (els.video.canPlayType('application/vnd.apple.mpegurl')) {
      els.video.src = resolved.masterUrl;
      els.video.play().catch(() => {});
    } else {
      throw new Error('当前浏览器不支持 HLS 播放（需要 MSE）');
    }
  } catch (error) {
    showError(error);
  } finally {
    state.busy = false;
  }
}

function togglePlay() {
  if (els.video.paused) els.video.play().catch(() => {});
  else els.video.pause();
  wake();
}

function seekBy(delta) {
  if (!Number.isFinite(els.video.duration)) return;
  els.video.currentTime = Math.max(0, Math.min(els.video.duration, els.video.currentTime + delta));
  wake();
}

function seekRatio(event) {
  const rect = els.seek.getBoundingClientRect();
  if (!rect.width) return 0;
  return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
}

async function previewSeek(event) {
  const ratio = seekRatio(event);
  const duration = Number.isFinite(els.video.duration) ? els.video.duration : 0;
  const stageRect = els.stage.getBoundingClientRect();
  const left = Math.max(96, Math.min(stageRect.width - 96, event.clientX - stageRect.left));
  els.sprite.style.left = `${left}px`;
  if (state.sprite && duration) await state.sprite.showAt(ratio * duration, duration);
}

function wake() {
  els.stage.classList.remove('idle');
  clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    if (!els.video.paused && els.subtitlePanel.hidden && els.error.hidden) {
      els.stage.classList.add('idle');
    }
  }, 2600);
}

function openSubtitlePanel(open) {
  els.subtitlePanel.hidden = !open;
  wake();
}

function bind() {
  els.backBtn.addEventListener('click', closeTab);
  els.closeBtn.addEventListener('click', closeTab);
  els.playBtn.addEventListener('click', togglePlay);
  els.centerPlay.addEventListener('click', togglePlay);
  els.video.addEventListener('click', togglePlay);
  els.back10.addEventListener('click', () => seekBy(-10));
  els.forward10.addEventListener('click', () => seekBy(10));

  els.video.addEventListener('play', () => {
    setStatus('');
    els.poster.hidden = true;
    updatePlayButton();
    wake();
  });
  els.video.addEventListener('pause', updatePlayButton);
  els.video.addEventListener('loadedmetadata', updateTime);
  els.video.addEventListener('timeupdate', updateTime);
  els.video.addEventListener('progress', updateTime);
  els.video.addEventListener('error', () => {
    if (state.ignoreVideoError) return;
    const code = els.video.error && els.video.error.code ? `（code ${els.video.error.code}）` : '';
    showError(new Error(`视频加载失败${code}`));
  });

  els.seek.addEventListener('pointerdown', (event) => {
    state.dragging = true;
    els.seek.classList.add('dragging');
    els.seek.setPointerCapture(event.pointerId);
    previewSeek(event);
  });
  els.seek.addEventListener('pointermove', (event) => {
    previewSeek(event);
    if (state.dragging && Number.isFinite(els.video.duration)) {
      els.video.currentTime = seekRatio(event) * els.video.duration;
    }
  });
  const endDrag = (event) => {
    if (!state.dragging) return;
    state.dragging = false;
    els.seek.classList.remove('dragging');
    if (Number.isFinite(els.video.duration)) els.video.currentTime = seekRatio(event) * els.video.duration;
    if (state.sprite) state.sprite.hide();
  };
  els.seek.addEventListener('pointerup', endDrag);
  els.seek.addEventListener('pointercancel', endDrag);
  els.seek.addEventListener('pointerleave', () => {
    if (!state.dragging && state.sprite) state.sprite.hide();
  });
  els.seekHighlight.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
    jumpToHighlight();
  });

  els.volume.addEventListener('input', () => {
    els.video.volume = Number(els.volume.value);
    els.video.muted = els.video.volume === 0;
  });

  els.speedBtn.addEventListener('click', () => {
    state.speedIndex = (state.speedIndex + 1) % SPEEDS.length;
    els.video.playbackRate = SPEEDS[state.speedIndex];
    els.speedBtn.textContent = `${SPEEDS[state.speedIndex].toFixed(2).replace(/0$/, '')}×`;
  });

  els.fullBtn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else els.stage.requestFullscreen && els.stage.requestFullscreen();
  });
  document.addEventListener('fullscreenchange', () => {
    els.stage.classList.toggle('fullscreen', !!document.fullscreenElement);
  });
  els.pipBtn.addEventListener('click', () => {
    if (document.pictureInPictureElement) document.exitPictureInPicture();
    else if (els.video.requestPictureInPicture) els.video.requestPictureInPicture().catch(() => {});
  });

  els.highlightBtn.addEventListener('click', toggleHighlight);
  els.settingsBtn.addEventListener('click', () => openSettings(true));
  els.settingsClose.addEventListener('click', () => openSettings(false));
  els.highlightDelete.addEventListener('click', async () => {
    const stamp = Date.now();
    await deleteHighlight(state.workKey, stamp);
    state.highlight = 0;
    state.highlightStamp = stamp;
    updateHighlightUI();
    const result = await pushHighlight(state.workKey, 0, stamp);
    showToast(result.failed ? '已删除高光，同步失败' : '已删除高光');
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.highlights && state.workKey) loadHighlight();
  });

  els.subBtn.addEventListener('click', () => openSubtitlePanel(true));
  els.topSubBtn.addEventListener('click', () => openSubtitlePanel(true));
  els.subClose.addEventListener('click', () => openSubtitlePanel(false));
  els.subDone.addEventListener('click', () => openSubtitlePanel(false));
  els.subFile.addEventListener('change', async () => {
    const file = els.subFile.files && els.subFile.files[0];
    if (!file) return;
    try {
      const loaded = await loadSubtitleFile(file);
      state.cues = loaded.cues;
      state.subtitleName = loaded.name;
      els.subStatus.textContent = loaded.cues.length
        ? `${loaded.name} · ${loaded.cues.length} 句`
        : `${loaded.name} · 没解析出字幕，检查文件是否为 srt/vtt/ass`;
      renderSubtitle();
    } catch (error) {
      els.subStatus.textContent = `字幕读取失败：${error && error.message ? error.message : '未知错误'}`;
    }
  });
  els.subClear.addEventListener('click', () => {
    state.cues = [];
    els.subtitleName = '';
    els.subFile.value = '';
    els.subtitleOverlay.hidden = true;
    els.subStatus.textContent = '已清除字幕';
  });
  els.subtitlePanel.querySelectorAll('[data-offset]').forEach((button) => {
    button.addEventListener('click', () => {
      state.offset = Math.round((state.offset + Number(button.dataset.offset)) * 10) / 10;
      els.offsetLabel.textContent = `${state.offset >= 0 ? '+' : ''}${state.offset.toFixed(1)}s`;
      renderSubtitle();
    });
  });
  const styleBindings = [
    [els.subSize, 'size', (v) => Number(v)],
    [els.subColor, 'color', (v) => v],
    [els.subBg, 'bg', (v) => v],
    [els.subAlpha, 'alpha', (v) => Number(v)],
    [els.subPos, 'pos', (v) => Number(v)],
    [els.subBold, 'bold', (v) => !!v],
  ];
  for (const [input, key, convert] of styleBindings) {
    input.addEventListener('input', () => {
      state.style[key] = convert(input.value);
      applySubtitleStyle();
    });
  }

  els.authRetryBtn.addEventListener('click', async () => {
    if (!state.item || !chrome.permissions) return;
    const origins = [originPatternOf(state.item.url), state.mediaOrigin].filter(Boolean);
    if (!origins.length) {
      showToast('当前页面无法申请站点权限');
      return;
    }
    try {
      const granted = await chrome.permissions.request({ origins: [...new Set(origins)] });
      if (!granted) {
        showToast('未获得所需权限，播放无法继续');
        return;
      }
      start();
    } catch {
      showToast('申请权限失败，请回管理页再点一次播放');
    }
  });
  els.retryBtn.addEventListener('click', start);
  els.copyError.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.errorText.textContent);
      els.copyError.textContent = '已复制';
      setTimeout(() => { els.copyError.textContent = '复制诊断'; }, 1600);
    } catch {
      els.copyError.textContent = '复制失败';
    }
  });
  els.errorOpen.addEventListener('click', () => {
    if (state.item) chrome.runtime.sendMessage({ type: 'favour.open-private', url: state.item.url });
  });

  els.stage.addEventListener('mousemove', wake);
  els.stage.addEventListener('pointerdown', wake);
  document.addEventListener('keydown', (event) => {
    if (event.target instanceof HTMLInputElement) return;
    if (event.key === ' ' || event.key === 'k') {
      event.preventDefault();
      togglePlay();
    } else if (event.key === 'ArrowLeft') seekBy(-5);
    else if (event.key === 'ArrowRight') seekBy(5);
    else if (event.key === 'Escape') {
      if (!els.settingsDrawer.hidden) openSettings(false);
      else if (!els.subtitlePanel.hidden) openSubtitlePanel(false);
      else closeTab();
    } else if (event.key === 'f') els.fullBtn.click();
  });
}

async function init() {
  bind();
  applySubtitleStyle();
  updatePlayButton();
  const itemId = new URLSearchParams(location.search).get('itemId');
  const stored = await chrome.storage.local.get('items');
  const item = (Array.isArray(stored.items) ? stored.items : []).find((entry) => entry.id === itemId);
  if (!item || !item.url) {
    showError(new Error('找不到这条收藏，可能已经被删除'));
    return;
  }
  state.item = item;
  state.workKey = workKeyOf(item) || item.id;
  await reconcileHighlight(state.workKey);
  await loadHighlight();
  els.title.textContent = item.title || item.url;
  if (item.cover) els.posterImg.src = item.cover;
  await start();
}

init().catch((error) => showError(error));
