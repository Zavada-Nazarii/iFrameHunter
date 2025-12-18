const state = {
  events: [],
  filterText: '',
  severity: 'all',
};

const MAX_RENDERED_EVENTS = 200;
const DEFAULT_FONT_SIZE = 14;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 20;
const DEFAULT_POPUP_HEIGHT = 520;
const MIN_POPUP_HEIGHT = 420;
const MAX_POPUP_HEIGHT = 900;

const preferences = {
  fontSize: DEFAULT_FONT_SIZE,
  popupHeight: DEFAULT_POPUP_HEIGHT,
};

const params = new URLSearchParams(window.location.search);
const viewMode = params.get('view') || 'popup';
const isPanelView = viewMode === 'panel';
const rawTabId = params.get('tabId');
let pinnedTabId = null;
if (rawTabId !== null && rawTabId !== '') {
  const parsed = Number(rawTabId);
  if (!Number.isNaN(parsed)) {
    pinnedTabId = parsed;
  }
}
document.documentElement.dataset.view = viewMode;

const refs = {
  frameCounter: document.getElementById('frameCounter'),
  eventCounter: document.getElementById('eventCounter'),
  warningCounter: document.getElementById('warningCounter'),
  eventList: document.getElementById('eventList'),
  emptyState: document.getElementById('emptyState'),
  filterInput: document.getElementById('filterInput'),
  severityFilter: document.getElementById('severityFilter'),
  refreshBtn: document.getElementById('refreshBtn'),
  clearBtn: document.getElementById('clearBtn'),
  statusMessage: document.getElementById('statusMessage'),
  eventTemplate: document.getElementById('eventTemplate'),
  fontSizeControl: document.getElementById('fontSizeControl'),
  fontSizeLabel: document.getElementById('fontSizeLabel'),
  resizeHandle: document.getElementById('resizeHandle'),
  detachBtn: document.getElementById('detachBtn'),
};

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function formatTime(timestamp) {
  const date = new Date(timestamp);
  return `${date.toLocaleTimeString()} · ${date.toLocaleDateString()}`;
}

function formatDetails(details) {
  if (details == null) {
    return 'Немає додаткових даних';
  }
  if (typeof details === 'string') {
    return details;
  }
  try {
    return JSON.stringify(details, null, 2);
  } catch (error) {
    return String(details);
  }
}

function describeFrame(frame = {}) {
  if (!frame) return 'Невідомий фрейм';
  const base = frame.isTop ? 'Головне вікно' : 'Iframe';
  const url = frame.url ? ` · ${frame.url}` : '';
  return `${base}${url}`;
}

async function getActiveTabId() {
  if (pinnedTabId !== null) {
    return pinnedTabId;
  }
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
      if (chrome.runtime.lastError) {
        reject(chrome.runtime.lastError);
        return;
      }
      resolve(tabs[0]?.id);
    });
  });
}

async function talkToBackground(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(chrome.runtime.lastError);
        return;
      }
      resolve(response);
    });
  });
}

function applyFilters(events) {
  return events.filter((event) => {
    if (state.severity !== 'all' && event.severity !== state.severity) {
      return false;
    }
    if (!state.filterText) {
      return true;
    }
    const haystack = `${event.summary} ${event.eventType} ${event.dataPreview ?? ''}`.toLowerCase();
    return haystack.includes(state.filterText.toLowerCase());
  });
}

function render() {
  const events = applyFilters(state.events).sort((a, b) => b.timestamp - a.timestamp);
  const limited = events.slice(0, MAX_RENDERED_EVENTS);

  refs.eventCounter.textContent = state.events.length;
  refs.warningCounter.textContent = state.events.filter((e) => e.severity !== 'info').length;
  const frameSet = new Set(state.events.map((event) => event.frame?.id || 'unknown'));
  refs.frameCounter.textContent = frameSet.size;

  refs.eventList.innerHTML = '';
  if (limited.length === 0) {
    refs.eventList.appendChild(refs.emptyState);
    refs.emptyState.hidden = false;
    return;
  }
  refs.emptyState.hidden = true;

  const fragment = document.createDocumentFragment();
  limited.forEach((event) => {
    const node = refs.eventTemplate.content.firstElementChild.cloneNode(true);
    node.dataset.severity = event.severity;
    node.querySelector('[data-field="severity"]').textContent = event.severity.toUpperCase();
    node.querySelector('[data-field="eventType"]').textContent = event.eventType;
    node.querySelector('[data-field="timestamp"]').textContent = formatTime(event.timestamp);
    node.querySelector('[data-field="summary"]').textContent = event.summary;
    node.querySelector('[data-field="frame"]').textContent = describeFrame(event.frame);
    node.querySelector('[data-field="details"]').textContent = formatDetails(event.details);
    fragment.appendChild(node);
  });

  refs.eventList.appendChild(fragment);
}

function setStatus(message, isError = false) {
  refs.statusMessage.textContent = message;
  refs.statusMessage.style.color = isError ? '#f87171' : '#94a3b8';
}

function setFontSize(size, { persist = false } = {}) {
  const normalized = clamp(Number(size) || DEFAULT_FONT_SIZE, MIN_FONT_SIZE, MAX_FONT_SIZE);
  preferences.fontSize = normalized;
  document.documentElement.style.setProperty('--base-font-size', `${normalized}px`);
  if (refs.fontSizeControl && refs.fontSizeControl.value !== String(normalized)) {
    refs.fontSizeControl.value = normalized;
  }
  if (refs.fontSizeLabel) {
    refs.fontSizeLabel.textContent = `${normalized}px`;
  }
  if (persist) {
    chrome.storage.local.set({ fontSize: normalized });
  }
}

function setPopupHeight(height, { persist = false } = {}) {
  const normalized = clamp(Number(height) || DEFAULT_POPUP_HEIGHT, MIN_POPUP_HEIGHT, MAX_POPUP_HEIGHT);
  preferences.popupHeight = normalized;
  if (isPanelView) {
    document.documentElement.style.removeProperty('--popup-height');
    document.documentElement.style.height = '100%';
    document.body.style.height = '100%';
  } else {
    document.documentElement.style.setProperty('--popup-height', `${normalized}px`);
    document.documentElement.style.height = `${normalized}px`;
    document.body.style.height = `${normalized}px`;
    try {
      const width = window.outerWidth || document.documentElement.clientWidth;
      window.resizeTo(width, normalized);
    } catch (error) {
      // window.resizeTo може бути недоступним
    }
  }
  if (persist) {
    chrome.storage.local.set({ popupHeight: normalized });
  }
}

async function refresh() {
  try {
    setStatus('Завантажуємо...');
    const tabId = await getActiveTabId();
    if (!tabId) {
      setStatus('Не знайдено активної вкладки', true);
      return;
    }
    const response = await talkToBackground({ type: 'get-events', tabId });
    if (response?.error) {
      setStatus(response.error, true);
      return;
    }
    state.events = response?.events ?? [];
    setStatus(`Отримано ${state.events.length} подій`);
    render();
  } catch (error) {
    setStatus(error.message || 'Помилка оновлення', true);
  }
}

async function clearLog() {
  try {
    const tabId = await getActiveTabId();
    if (!tabId) {
      setStatus('Не знайдено активної вкладки', true);
      return;
    }
    const response = await talkToBackground({ type: 'clear-events', tabId });
    if (response?.error) {
      setStatus(response.error, true);
      return;
    }
    state.events = [];
    render();
    setStatus('Лог очищено');
  } catch (error) {
    setStatus(error.message || 'Помилка очищення', true);
  }
}

async function loadPreferences() {
  try {
    const stored = await chrome.storage.local.get({
      fontSize: DEFAULT_FONT_SIZE,
      popupHeight: DEFAULT_POPUP_HEIGHT,
    });
    setFontSize(stored.fontSize);
    setPopupHeight(stored.popupHeight);
  } catch (error) {
    setFontSize(DEFAULT_FONT_SIZE);
    setPopupHeight(DEFAULT_POPUP_HEIGHT);
  }
}

function attachResizeHandle() {
  if (!refs.resizeHandle || isPanelView) return;
  refs.resizeHandle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = preferences.popupHeight;

    function onMove(moveEvent) {
      const delta = moveEvent.clientY - startY;
      setPopupHeight(startHeight + delta);
    }

    function onUp() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      chrome.storage.local.set({ popupHeight: preferences.popupHeight });
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

async function openDetachedView() {
  try {
    const tabId = await getActiveTabId();
    if (!tabId) {
      setStatus('Спершу відкрийте попап на вкладці, де є дані', true);
      return;
    }
    const url = new URL(chrome.runtime.getURL('popup.html'));
    url.searchParams.set('view', 'panel');
    url.searchParams.set('tabId', String(tabId));
    chrome.windows.create(
      {
        url: url.href,
        type: 'popup',
        width: 560,
        height: clamp(preferences.popupHeight + 80, 600, 900),
        focused: true,
      },
      () => chrome.runtime.lastError && undefined,
    );
  } catch (error) {
    setStatus(error.message || 'Не вдалося відкрити окреме вікно', true);
  }
}

refs.filterInput.addEventListener('input', (event) => {
  state.filterText = event.target.value.trim();
  render();
});

refs.severityFilter.addEventListener('change', (event) => {
  state.severity = event.target.value;
  render();
});

refs.refreshBtn.addEventListener('click', refresh);
refs.clearBtn.addEventListener('click', clearLog);

refs.fontSizeControl.addEventListener('input', (event) => {
  setFontSize(event.target.value, { persist: true });
});

if (refs.detachBtn) {
  if (isPanelView) {
    refs.detachBtn.disabled = true;
    refs.detachBtn.title = 'Попап уже відкрито в окремому вікні';
  } else {
    refs.detachBtn.addEventListener('click', openDetachedView);
  }
}

attachResizeHandle();

async function init() {
  await loadPreferences();
  refresh();
}

init();
