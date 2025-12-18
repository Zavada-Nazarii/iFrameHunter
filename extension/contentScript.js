(function attachIFrameHunter() {
  if (window.__IFRAME_HUNTER__) {
    return;
  }
  window.__IFRAME_HUNTER__ = true;

  const frameInfo = {
    id: (() => {
      try {
        return crypto.randomUUID();
      } catch (error) {
        return `frame-${Math.random().toString(16).slice(2)}`;
      }
    })(),
    url: (() => {
      try {
        return window.location.href;
      } catch (error) {
        return 'Невідомий URL';
      }
    })(),
    title: document.title,
    isTop: window === window.top,
  };

  function sendPayload(payload = {}) {
    try {
      chrome.runtime.sendMessage(
        {
          type: 'iframe-event',
          frame: frameInfo,
          payload,
        },
        () => chrome.runtime.lastError && undefined,
      );
    } catch (error) {
      // ignored: Chrome tab was closed
    }
  }

  function truncate(value, limit = 2000) {
    if (typeof value !== 'string' || value.length <= limit) {
      return value;
    }
    return `${value.slice(0, limit)}… (${value.length - limit} символів обрізано)`;
  }

  function safeSerialize(value) {
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'string') return truncate(value);
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    if (typeof value === 'function') {
      return `[Function ${value.name || 'anonymous'}]`;
    }
    if (typeof value === 'bigint') {
      return `${value.toString()}n`;
    }

    try {
      const seen = new WeakSet();
      const json = JSON.stringify(
        value,
        (key, val) => {
          if (typeof val === 'symbol') {
            return val.toString();
          }
          if (typeof val === 'function') {
            return `[Function ${val.name || 'anonymous'}]`;
          }
          if (typeof val === 'bigint') {
            return `${val.toString()}n`;
          }
          if (typeof val === 'object' && val !== null) {
            if (seen.has(val)) {
              return '[Circular]';
            }
            seen.add(val);
          }
          return val;
        },
        2,
      );
      return truncate(json);
    } catch (error) {
      reportIssue('Не вдалося серіалізувати дані', error.message);
      return '[Недоступні дані: помилка серіалізації]';
    }
  }

  function describeNode(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) {
      return node?.nodeName || 'невідомий елемент';
    }
    const element = node;
    const id = element.id ? `#${element.id}` : '';
    const classes = element.classList?.length ? `.${[...element.classList].join('.')}` : '';
    const name = element.tagName ? element.tagName.toLowerCase() : 'element';
    return `${name}${id}${classes}`;
  }

  function reportIssue(summary, details) {
    sendPayload({
      eventType: 'issue',
      summary,
      details,
      severity: 'error',
    });
  }

  function reportWarning(summary, details) {
    sendPayload({
      eventType: 'warning',
      summary,
      details,
      severity: 'warning',
    });
  }

  function logLifecycle(eventType, summary, extraDetails = null) {
    sendPayload({
      eventType,
      summary,
      details: extraDetails,
      severity: 'info',
    });
  }

  function handleDomEvent(event) {
    const summary = `${event.type} на ${describeNode(event.target)}`;
    const details = {
      type: event.type,
      timestamp: event.timeStamp,
    };
    if (event.type === 'input' || event.type === 'change') {
      details.value = event.target?.value?.slice?.(0, 200) || null;
    }
    sendPayload({
      eventType: `dom:${event.type}`,
      summary,
      details,
      severity: 'info',
    });
  }

  function handleMessageEvent(event) {
    const preview = safeSerialize(event.data);
    sendPayload({
      eventType: 'message:incoming',
      summary: `Повідомлення з ${event.origin || 'невідомого походження'}`,
      details: {
        origin: event.origin,
        data: preview,
        isTrusted: event.isTrusted,
      },
      dataPreview: preview,
      severity: 'info',
    });
  }

  function instrumentPostMessage() {
    const original = window.postMessage;
    if (typeof original !== 'function') {
      return;
    }
    function wrapped(message, targetOrigin, transfer) {
      const preview = safeSerialize(message);
      sendPayload({
        eventType: 'message:outgoing',
        summary: `Відправлено postMessage до ${targetOrigin || 'усіх походжень'}`,
        details: {
          targetOrigin,
          transferCount: Array.isArray(transfer) ? transfer.length : 0,
          data: preview,
        },
        dataPreview: preview,
        severity: 'info',
      });
      return original.apply(this, arguments);
    }
    wrapped.toString = () => original.toString();
    try {
      Object.defineProperty(wrapped, 'name', { value: original.name, configurable: true });
    } catch (error) {
      // ignore inability to mirror name
    }
    window.postMessage = wrapped;
  }

  function probeIframeAccess(iframe) {
    const src = iframe.getAttribute('src') || 'inline frame';
    try {
      const href = iframe.contentWindow?.location?.href;
      logLifecycle('iframe:access', `Фрейм доступний: ${src}`, { href });
    } catch (error) {
      reportWarning(`Немає доступу до фрейму: ${src}`, error.message);
    }
  }

  function scanIframesOnce() {
    try {
      const list = Array.from(document.getElementsByTagName('iframe'));
      list.forEach((iframe) => probeIframeAccess(iframe));
      if (list.length === 0) {
        logLifecycle('iframe:scan', 'На сторінці немає iframe');
      }
    } catch (error) {
      reportIssue('Не вдалося проаналізувати iframe', error.message);
    }
  }

  function observeIframeChanges() {
    try {
      const observer = new MutationObserver((mutations) => {
        mutations.forEach((mutation) => {
          mutation.addedNodes.forEach((node) => {
            if (node.tagName?.toLowerCase() === 'iframe') {
              logLifecycle('iframe:detected', `Додано iframe ${node.getAttribute('src') || 'без src'}`);
              probeIframeAccess(node);
            }
          });
        });
      });
      observer.observe(document.documentElement || document, { childList: true, subtree: true });
    } catch (error) {
      reportIssue('Не вдалося відстежувати DOM', error.message);
    }
  }

  function handleGlobalError(event) {
    reportIssue(`Помилка у фреймі`, `${event.message || 'невідомо'} (${event.filename}:${event.lineno})`);
  }

  function handlePromiseRejection(event) {
    const reason = safeSerialize(event.reason);
    reportWarning('Unhandled promise rejection', reason);
  }

  function init() {
    logLifecycle('frame:attached', frameInfo.isTop ? 'Активовано у головному вікні' : 'Активовано у вкладеному фреймі', {
      url: frameInfo.url,
    });

    ;['click', 'submit', 'change', 'input'].forEach((eventName) => {
      document.addEventListener(eventName, handleDomEvent, true);
    });
    window.addEventListener('message', handleMessageEvent, true);
    window.addEventListener('error', handleGlobalError, true);
    window.addEventListener('unhandledrejection', handlePromiseRejection, true);

    instrumentPostMessage();
    scanIframesOnce();
    observeIframeChanges();

    if (document.readyState === 'complete') {
      logLifecycle('document:ready', 'Документ повністю завантажено');
    } else {
      window.addEventListener('load', () => logLifecycle('document:ready', 'Документ повністю завантажено'), { once: true });
    }
  }

  init();
})();
