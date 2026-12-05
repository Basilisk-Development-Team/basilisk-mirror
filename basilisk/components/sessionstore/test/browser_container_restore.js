/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const ROOT = "http://example.com/browser/basilisk/components/sessionstore/test/";
const ECHO = ROOT + "file_container_echo.sjs";
const {SessionCookies} =
  Cu.import("resource:///modules/sessionstore/SessionCookies.jsm", {});
const {TabStateFlusher} =
  Cu.import("resource:///modules/sessionstore/TabStateFlusher.jsm", {});

add_task(function* emptyIdentityFileStaysEmpty() {
  let data = ContextualIdentityService._dataPostProcessor({
    version: 1,
    lastUserContextId: 20,
    identities: [],
  }, true);
  is(data.identities.length, 0, "An existing empty registry does not get default identities");
  ok(data.lastUserContextId >= 20, "The registry retains its allocation counter");
});

function stateFor(url, userContextId) {
  return {
    entries: [{url}],
    attributes: userContextId ? {usercontextid: String(userContextId)} : {},
  };
}

function checkContext(tab, id) {
  is(tab.linkedBrowser.docShell.getOriginAttributes().userContextId, id,
     "The docshell uses the requested context");
}

function* checkLoaded(tab, id) {
  checkContext(tab, id);
  let actual = yield ContentTask.spawn(tab.linkedBrowser, null, function() {
    return {
      context: content.document.nodePrincipal.originAttributes.userContextId,
      firstRequest: content.document.body.textContent.trim(),
    };
  });
  is(actual.context, id, "The loaded document uses the requested context");
  ok(actual.firstRequest.split("; ").includes("restoreTest=" + id),
     "The server received the expected value on the document request");
}

add_task(function* restoreContainerTabs() {
  yield SpecialPowers.pushPrefEnv({set: [
    ["privacy.userContext.enabled", true],
    ["browser.sessionstore.restore_on_demand", true],
    ["browser.sessionstore.privacy_level", 0],
  ]});
  let identity = ContextualIdentityService.createIdentity("Restore test", "cart", "purple");
  let id = identity.userContextId;
  registerCleanupFunction(() => {
    Services.cookies.remove("example.com", "restoreTest", "/", false, {});
    Services.cookies.removeCookiesWithOriginAttributes(JSON.stringify({userContextId: id}));
    ContextualIdentityService.removeIdentity(id);
  });

  for (let context of [0, id]) {
    let uri = ECHO + "?seed=" + context;
    let tab = gBrowser.addTab(uri, {userContextId: context});
    yield BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, uri);
    gBrowser.removeTab(tab);
  }

  let uri = ECHO + "?restore";
  let pending = gBrowser.addTab("about:blank");
  SessionStore.setTabState(pending, JSON.stringify(stateFor(uri, id)));
  ok(pending.hasAttribute("pending"), "The background tab is pending");
  checkContext(pending, id);

  let win = yield BrowserTestUtils.openNewBrowserWindow();
  try {
    let moved = win.gBrowser.adoptTab(pending, 1, false);
    ok(moved.hasAttribute("pending"), "The moved tab is still pending");
    checkContext(moved, id);
    let loaded = BrowserTestUtils.browserLoaded(moved.linkedBrowser, false, uri);
    win.gBrowser.selectedTab = moved;
    yield loaded;
    yield* checkLoaded(moved, id);
    yield TabStateFlusher.flush(moved.linkedBrowser);

    win.gBrowser.removeTab(moved);
    let reopened = SessionStore.undoCloseTab(win, 0);
    yield BrowserTestUtils.browserLoaded(reopened.linkedBrowser, false, uri);
    yield* checkLoaded(reopened, id);
    for (let tab of Array.slice(win.gBrowser.tabs)) {
      if (tab != reopened) {
        win.gBrowser.removeTab(tab);
      }
    }

    let windowState = {windows: [{tabs: [stateFor(ECHO + "?overwrite", 0)],
                                  selected: 1}]};
    SessionStore.setWindowState(win, JSON.stringify(windowState), true);
    let normal = win.gBrowser.selectedTab;
    yield BrowserTestUtils.browserLoaded(normal.linkedBrowser, false, ECHO + "?overwrite");
    yield* checkLoaded(normal, 0);
  } finally {
    yield BrowserTestUtils.closeWindow(win);
  }

  let windows = [
    {tabs: [stateFor(ECHO, 0)]},
    {tabs: [stateFor(ECHO, id)]},
  ];
  SessionCookies.update(windows);
  for (let [index, context] of [0, id].entries()) {
    let cookies = windows[index].cookies.filter(cookie => cookie.name == "restoreTest");
    is(cookies.length, 1, "The window saved only its own restore test value");
    is(cookies[0] && cookies[0].value, String(context), "The saved value matches the context");
  }
});

add_task(function* restoreDeletedAndInvalidContainerIds() {
  let identity = ContextualIdentityService.createIdentity("Retired test", "cart", "purple");
  let id = identity.userContextId;
  let seed = ECHO + "?seed=" + id;
  let original = gBrowser.addTab(seed, {userContextId: id});
  yield BrowserTestUtils.browserLoaded(original.linkedBrowser, false, seed);
  ok(!ContextualIdentityService.removeIdentity(id), "An open container cannot be deleted");
  gBrowser.removeTab(original);
  ok(ContextualIdentityService.removeIdentity(id), "A closed container can be deleted");

  let next = ContextualIdentityService.createIdentity("New test", "circle", "blue");
  ok(next.userContextId > id, "Deleting an identity does not free its ID for reuse");
  registerCleanupFunction(() => {
    ContextualIdentityService.removeIdentity(next.userContextId);
    Services.cookies.removeCookiesWithOriginAttributes(JSON.stringify({userContextId: id}));
  });

  let url = ECHO + "?retired";
  let tab = gBrowser.addTab("about:blank");
  gBrowser.selectedTab = tab;
  let loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  SessionStore.setTabState(tab, JSON.stringify(stateFor(url, id)));
  yield loaded;
  yield* checkLoaded(tab, id);
  is(ContextualIdentityService.getIdentityFromId(id), null,
     "Restoring the old context did not recreate its definition");
  gBrowser.removeTab(tab);

  let blank = gBrowser.addTab("about:blank", {userContextId: id});
  yield TabStateFlusher.flush(blank.linkedBrowser);
  gBrowser.removeTab(blank);
  blank = SessionStore.undoCloseTab(window, 0);
  checkContext(blank, id);
  is(blank.linkedBrowser.currentURI.spec, "about:blank",
     "An empty container tab can be reopened");
  gBrowser.removeTab(blank);

  tab = gBrowser.addTab("about:blank");
  gBrowser.selectedTab = tab;
  let invalid = stateFor(ECHO + "?invalid", id + "invalid");
  SessionStore.setTabState(tab, JSON.stringify(invalid));
  is(tab.linkedBrowser.currentURI.spec, "about:blank",
     "An invalid ID does not navigate in the default context");
  let saved = JSON.parse(SessionStore.getTabState(tab));
  is(saved.attributes.usercontextid, invalid.attributes.usercontextid,
     "The unusable ID is preserved in saved state");
  is(saved.entries[0].url, invalid.entries[0].url,
     "The unusable tab's history is preserved in saved state");
  gBrowser.removeTab(tab);
});

add_task(function* clearedValueStaysClearedWhenReopeningWindow() {
  let identity = ContextualIdentityService.createIdentity("Clear test", "circle", "blue");
  let id = identity.userContextId;
  let url = ECHO + "?seed=" + id;
  let win = yield BrowserTestUtils.openNewBrowserWindow();
  let tab = win.gBrowser.addTab(url, {userContextId: id});
  win.gBrowser.selectedTab = tab;
  yield BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);

  // Navigate to the echo endpoint without setting another value.
  let echo = ECHO + "?closed-window";
  let loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, echo);
  tab.linkedBrowser.loadURI(echo);
  yield loaded;
  yield* checkLoaded(tab, id);
  yield TabStateFlusher.flush(tab.linkedBrowser);
  yield BrowserTestUtils.closeWindow(win);

  Services.cookies.remove("example.com", "restoreTest", "/", false, {userContextId: id});
  let reopened = SessionStore.undoCloseWindow(0);
  try {
    yield BrowserTestUtils.firstBrowserLoaded(reopened, false);
    tab = reopened.gBrowser.selectedTab;
    checkContext(tab, id);
    let text = yield ContentTask.spawn(tab.linkedBrowser, null, function() {
      return content.document.body.textContent;
    });
    ok(!text.includes("restoreTest="), "Reopening the window did not bring back the cleared value");
  } finally {
    yield BrowserTestUtils.closeWindow(reopened);
    ContextualIdentityService.removeIdentity(id);
  }
});

add_task(function* clearSiteDataWithContainerStorage() {
  let identity = ContextualIdentityService.createIdentity("Storage test", "circle", "blue");
  let id = identity.userContextId;
  let tabs = [];
  function openDatabase(cleanup) {
    return new Promise((resolve, reject) => {
      let created = false;
      let request = content.indexedDB.open("basilisk-container-clear-test", 1);
      request.onupgradeneeded = () => {
        created = true;
        request.result.createObjectStore("data");
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        request.result.close();
        if (cleanup) {
          content.indexedDB.deleteDatabase("basilisk-container-clear-test");
        }
        resolve(created);
      };
    });
  }

  try {
    for (let context of [0, id]) {
      let tab = gBrowser.addTab(ECHO, {userContextId: context});
      tabs.push(tab);
      yield BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, ECHO);
      yield ContentTask.spawn(tab.linkedBrowser, false, openDatabase);
    }

    let scope = {};
    Services.scriptloader.loadSubScript("chrome://browser/content/sanitize.js", scope);
    yield new scope.Sanitizer().items.offlineApps.clear();

    for (let tab of tabs) {
      let created = yield ContentTask.spawn(tab.linkedBrowser, true, openDatabase);
      ok(created, "The old database was cleared in this context");
    }
  } finally {
    for (let tab of tabs) {
      gBrowser.removeTab(tab);
    }
    ContextualIdentityService.removeIdentity(id);
  }
});
