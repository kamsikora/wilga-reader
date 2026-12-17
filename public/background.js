const MENU_ID = 'wilga-read-selection';
const PANEL_PORT = 'wilga-selection';
const HANDOFF_TIMEOUT_MS = 10_000;
const pendingByWindow = new Map();
const panelsByWindow = new Map();
const observesPanelLifecycle = Boolean(
  chrome.sidePanel?.onOpened && chrome.sidePanel?.onClosed,
);

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Czytaj zaznaczenie',
    contexts: ['selection'],
  });
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const { windowId } = tab ?? {};
  const text = info.selectionText;
  if (
    info.menuItemId !== MENU_ID ||
    typeof text !== 'string' ||
    !text.trim() ||
    !Number.isSafeInteger(windowId) ||
    windowId < 0 ||
    !chrome.sidePanel?.open
  )
    return;

  const attempt = {
    id: crypto.randomUUID(),
    text,
    panel: panelsByWindow.get(windowId),
    openedAt: null,
    shown: false,
    delivered: false,
  };
  const pending = pendingByWindow.get(windowId) ?? new Map();
  pendingByWindow.set(windowId, pending);
  pending.set(attempt.id, attempt);
  attempt.timer = setTimeout(() => {
    forgetSelection(windowId, attempt);
    deliverSelections(windowId);
  }, HANDOFF_TIMEOUT_MS);
  try {
    await chrome.sidePanel.open({ windowId });
  } catch (error) {
    forgetSelection(windowId, attempt);
    deliverSelections(windowId);
    console.error('Nie można otworzyć panelu Wilga Reader:', error);
    return;
  }
  if (pendingByWindow.get(windowId)?.get(attempt.id) !== attempt) return;
  attempt.openedAt = performance.timeOrigin + performance.now();
  deliverSelections(windowId);
  if (!attempt.panel) requestPanelConnection(windowId);
});

function requestPanelConnection(windowId) {
  // Otwarty panel może stracić port po uśpieniu workera.
  void chrome.runtime
    .sendMessage({ type: 'SELECTION_CONNECT', windowId })
    .catch(() => {
      // Nowy dokument połączy się sam, gdy zakończy ładowanie.
    });
}

function forgetSelection(windowId, attempt) {
  const pending = pendingByWindow.get(windowId);
  if (pending?.get(attempt.id) !== attempt) return;
  clearTimeout(attempt.timer);
  pending.delete(attempt.id);
  if (!pending.size) pendingByWindow.delete(windowId);
}

function deliverSelections(windowId) {
  const panel = panelsByWindow.get(windowId);
  if (!panel) return;
  for (const attempt of pendingByWindow.get(windowId)?.values() ?? []) {
    if (attempt.delivered) continue;
    // Bez zdarzeń otwarcia i zamknięcia późne połączenie może dotyczyć tylko
    // dokumentu, którego nawigacja trwała już przy potwierdzaniu otwarcia.
    if (
      !attempt.panel &&
      attempt.openedAt !== null &&
      panel.started >= attempt.openedAt &&
      !attempt.shown
    ) {
      if (observesPanelLifecycle) break;
      forgetSelection(windowId, attempt);
      continue;
    }
    attempt.panel ??= panel;
    if (attempt.panel !== panel) {
      forgetSelection(windowId, attempt);
      continue;
    }
    if (attempt.openedAt === null) break;
    try {
      panel.port.postMessage({
        type: 'SELECTION_TEXT',
        windowId,
        sessionId: panel.sessionId,
        selectionId: attempt.id,
        text: attempt.text,
      });
      attempt.delivered = true;
      attempt.text = null;
    } catch {
      forgetSelection(windowId, attempt);
    }
  }
}

function releasePanel(windowId, panel) {
  if (panelsByWindow.get(windowId) === panel) panelsByWindow.delete(windowId);
  for (const attempt of pendingByWindow.get(windowId)?.values() ?? []) {
    if (attempt.panel === panel) forgetSelection(windowId, attempt);
  }
}

chrome.runtime.onConnect.addListener((port) => {
  const { sender } = port;
  // Natywny panel może nie mieć identyfikatora dokumentu w metadanych portu.
  if (
    port.name !== PANEL_PORT ||
    sender?.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL('sidepanel.html') ||
    sender.tab
  )
    return;

  let windowId;
  let panel;
  port.onMessage.addListener((message) => {
    if (message?.type === 'SELECTION_REGISTER' && !panel) {
      const { windowId: owner, sessionId, started } = message;
      if (
        !Number.isSafeInteger(owner) ||
        owner < 0 ||
        typeof sessionId !== 'string' ||
        !sessionId ||
        !Number.isFinite(started) ||
        started <= 0
      )
        return;
      windowId = owner;
      panel = { sessionId, started, port };
      const previous = panelsByWindow.get(windowId);
      if (previous) releasePanel(windowId, previous);
      panelsByWindow.set(windowId, panel);
      deliverSelections(windowId);
      return;
    }
    if (
      message?.type !== 'SELECTION_ACK' ||
      panelsByWindow.get(windowId) !== panel ||
      message.windowId !== windowId ||
      message.sessionId !== panel?.sessionId
    )
      return;
    const attempt = pendingByWindow.get(windowId)?.get(message.selectionId);
    if (attempt?.panel === panel && attempt.delivered)
      forgetSelection(windowId, attempt);
  });
  port.onDisconnect.addListener(() => {
    if (panel) releasePanel(windowId, panel);
  });
});

if (observesPanelLifecycle) {
  chrome.sidePanel.onOpened.addListener(({ windowId, tabId }) => {
    if (tabId != null) return;
    for (const attempt of pendingByWindow.get(windowId)?.values() ?? []) {
      attempt.shown = true;
    }
    deliverSelections(windowId);
    if (pendingByWindow.has(windowId) && !panelsByWindow.has(windowId))
      requestPanelConnection(windowId);
  });
}

chrome.sidePanel?.onClosed?.addListener(({ windowId, tabId }) => {
  if (tabId != null) return;
  const panel = panelsByWindow.get(windowId);
  if (panel) {
    releasePanel(windowId, panel);
    panel.port.disconnect();
  }
  for (const attempt of pendingByWindow.get(windowId)?.values() ?? []) {
    forgetSelection(windowId, attempt);
  }
});
