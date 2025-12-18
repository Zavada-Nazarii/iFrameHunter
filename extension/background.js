const TAB_KEY_PREFIX = 'tab-';
const MAX_RECORDS_PER_TAB = 500;

const log = (...args) => console.debug('[iFrameHunter]', ...args);

function tabKey(tabId) {
  return `${TAB_KEY_PREFIX}${tabId}`;
}

async function readTabRecords(tabId) {
  const key = tabKey(tabId);
  const stored = await chrome.storage.session.get(key);
  return stored[key] ?? [];
}

async function writeTabRecords(tabId, records) {
  const key = tabKey(tabId);
  if (records.length === 0) {
    await chrome.storage.session.remove(key);
  } else {
    await chrome.storage.session.set({ [key]: records });
  }
}

async function appendRecord(tabId, record) {
  if (!tabId) return;
  const records = await readTabRecords(tabId);
  records.push(record);
  if (records.length > MAX_RECORDS_PER_TAB) {
    records.splice(0, records.length - MAX_RECORDS_PER_TAB);
  }
  await writeTabRecords(tabId, records);
}

async function clearTab(tabId) {
  if (!tabId) return;
  await chrome.storage.session.remove(tabKey(tabId));
}

function normalizeRecord(message) {
  const {
    payload = {},
    frame = {},
  } = message;

  return {
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    severity: payload.severity || 'info',
    eventType: payload.eventType || 'unknown',
    summary: payload.summary || '',
    details: payload.details || null,
    dataPreview: payload.dataPreview || null,
    frame: {
      id: frame.id,
      url: frame.url,
      title: frame.title,
      isTop: Boolean(frame.isTop),
    },
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;
  if (type === 'iframe-event') {
    const tabId = sender?.tab?.id ?? message.tabId;
    const record = normalizeRecord(message);
    appendRecord(tabId, record).catch((error) => log('Не вдалося зберегти подію', error));
    return false;
  }

  if (type === 'get-events') {
    const tabId = message.tabId || sender?.tab?.id;
    if (!tabId) {
      sendResponse({ error: 'Немає активної вкладки' });
      return false;
    }
    readTabRecords(tabId)
      .then((records) => sendResponse({ events: records }))
      .catch((error) => {
        log('Не вдалося прочитати дані', error);
        sendResponse({ error: error.message || 'Помилка зчитування даних' });
      });
    return true;
  }

  if (type === 'clear-events') {
    const tabId = message.tabId || sender?.tab?.id;
    if (!tabId) {
      sendResponse({ error: 'Немає активної вкладки' });
      return false;
    }
    clearTab(tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => {
        log('Не вдалося очистити дані', error);
        sendResponse({ error: error.message || 'Помилка очищення' });
      });
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTab(tabId).catch((error) => log('Не вдалося очистити після закриття вкладки', error));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    clearTab(tabId).catch((error) => log('Не вдалося почистити на перезавантажені', error));
  }
});
