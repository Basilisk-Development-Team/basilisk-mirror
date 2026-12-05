/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

this.EXPORTED_SYMBOLS = ["ContextualIdentityService"];

const { classes: Cc, interfaces: Ci, utils: Cu, results: Cr } = Components;

Cu.import("resource://gre/modules/Services.jsm");
Cu.import("resource://gre/modules/XPCOMUtils.jsm");
Cu.import("resource://gre/modules/FileUtils.jsm");

XPCOMUtils.defineLazyModuleGetter(this, "JSONFile",
                                  "resource://gre/modules/JSONFile.jsm");

const CONTAINERS_FILE = "containers.json";
const CONTAINERS_VERSION = 1;

const PREF_ENABLED = "privacy.userContext.enabled";
const PREF_UI_ENABLED = "privacy.userContext.ui.enabled";
const PREF_LAST_CONTEXT_ID = "privacy.userContext.lastUserContextId";
const MAX_CONTEXT_ID = 0x7fffffff;

const DEFAULT_IDENTITIES = [
  { userContextId: 1, nameKey: "userContextPersonal.label", icon: "fingerprint", color: "blue" },
  { userContextId: 2, nameKey: "userContextWork.label", icon: "briefcase", color: "orange" },
  { userContextId: 3, nameKey: "userContextBanking.label", icon: "dollar", color: "green" },
  { userContextId: 4, nameKey: "userContextShopping.label", icon: "cart", color: "pink" },
];

const ICONS = [
  "fingerprint",
  "briefcase",
  "dollar",
  "cart",
  "circle",
];

const COLORS = [
  "blue",
  "turquoise",
  "green",
  "yellow",
  "orange",
  "red",
  "pink",
  "purple",
];

const COLOR_VALUES = {
  blue: "#37adff",
  turquoise: "#00c79a",
  green: "#51cd00",
  yellow: "#ffcb00",
  orange: "#ff9f00",
  red: "#ff613d",
  pink: "#ff4bda",
  purple: "#bf65ff",
};

const TOPIC_IDENTITY_ADDED = "contextual-identity-added";
const TOPIC_IDENTITY_UPDATED = "contextual-identity-updated";
const TOPIC_IDENTITY_REMOVED = "contextual-identity-removed";

XPCOMUtils.defineLazyGetter(this, "gContainersBundle", () =>
  Services.strings.createBundle("chrome://browser/locale/containers.properties")
);

function getString(name) {
  try {
    return gContainersBundle.GetStringFromName(name);
  } catch (ex) {
    return name;
  }
}

function cloneIdentity(identity) {
  return {
    userContextId: identity.userContextId,
    name: identity.name,
    icon: identity.icon,
    color: identity.color,
  };
}

var ContextualIdentityService = {
  _data: null,
  _file: null,

  get enabled() {
    return Services.prefs.getBoolPref(PREF_ENABLED, false);
  },

  set enabled(value) {
    Services.prefs.setBoolPref(PREF_ENABLED, !!value);
    Services.prefs.setBoolPref(PREF_UI_ENABLED, !!value);
  },

  get uiEnabled() {
    return Services.prefs.getBoolPref(PREF_UI_ENABLED, false);
  },

  getAvailableIcons() {
    return ICONS.slice();
  },

  getAvailableColors() {
    return COLORS.slice();
  },

  getColorCode(color) {
    return COLOR_VALUES[color] || color || "#000000";
  },

  getColorLabel(color) {
    return getString(`userContextColor.${color}.label`);
  },

  getIconLabel(icon) {
    return getString(`userContextIcon.${icon}.label`);
  },

  getPublicIdentities() {
    let data = this._getData();
    return data.identities.map(cloneIdentity);
  },

  getIdentityFromId(userContextId) {
    if (!userContextId) {
      return null;
    }
    let data = this._getData();
    for (let identity of data.identities) {
      if (identity.userContextId == userContextId) {
        return cloneIdentity(identity);
      }
    }
    return null;
  },

  createIdentity(name, icon, color) {
    let data = this._getData();
    let userContextId = data.lastUserContextId + 1;
    if (userContextId > MAX_CONTEXT_ID) {
      throw new Error("No contextual identity IDs are available.");
    }

    let identity = {
      userContextId,
      name: name || "",
      icon: ICONS.includes(icon) ? icon : "circle",
      color: COLORS.includes(color) ? color : "blue",
    };
    this._save(Object.assign({}, data, {
      lastUserContextId: userContextId,
      identities: data.identities.concat(identity),
    }));
    this._notify(TOPIC_IDENTITY_ADDED, userContextId);
    return cloneIdentity(identity);
  },

  updateIdentity(userContextId, { name, icon, color }) {
    let data = this._getData();
    let index = data.identities.findIndex(item => item.userContextId == userContextId);
    if (index == -1) {
      return null;
    }
    let identity = Object.assign({}, data.identities[index]);

    if (typeof name == "string") {
      identity.name = name;
    }
    if (icon && ICONS.includes(icon)) {
      identity.icon = icon;
    }
    if (color && COLORS.includes(color)) {
      identity.color = color;
    }

    let identities = data.identities.slice();
    identities[index] = identity;
    this._save(Object.assign({}, data, { identities }));
    this._notify(TOPIC_IDENTITY_UPDATED, userContextId);
    return cloneIdentity(identity);
  },

  removeIdentity(userContextId) {
    let data = this._getData();
    let index = data.identities.findIndex(item => item.userContextId == userContextId);
    if (index == -1 || this.hasOpenTabs(userContextId)) {
      return false;
    }

    let identities = data.identities.slice();
    identities.splice(index, 1);
    this._save(Object.assign({}, data, { identities }));
    this._notify(TOPIC_IDENTITY_REMOVED, userContextId);
    return true;
  },

  hasOpenTabs(userContextId) {
    let windows = Services.wm.getEnumerator("navigator:browser");
    while (windows.hasMoreElements()) {
      let win = windows.getNext();
      if (win.gBrowser && win.gBrowser.browsers) {
        for (let browser of win.gBrowser.browsers) {
          let docShell = browser.docShell;
          let id = docShell ? docShell.getOriginAttributes().userContextId :
            Number(browser.getAttribute("usercontextid"));
          if (id == userContextId) {
            return true;
          }
        }
      }
    }
    return false;
  },

  reserveUserContextId(userContextId) {
    if (userContextId === 0) {
      return;
    }
    if (!Number.isInteger(userContextId) ||
        userContextId < 0 || userContextId > MAX_CONTEXT_ID) {
      throw new Error("Invalid contextual identity ID");
    }
    let data = this._getData();
    if (userContextId > data.lastUserContextId) {
      this._save(Object.assign({}, data, { lastUserContextId: userContextId }));
    }
  },

  _notify(topic, userContextId) {
    Services.obs.notifyObservers(null, topic, String(userContextId));
  },

  _save(data) {
    // Definitions and the allocation counter must reach disk before an ID is
    // exposed to a tab or a deleted definition is removed from the UI.
    let converter = Cc["@mozilla.org/intl/scriptableunicodeconverter"]
                      .createInstance(Ci.nsIScriptableUnicodeConverter);
    converter.charset = "UTF-8";
    let bytes = converter.ConvertFromUnicode(JSON.stringify(data)) + converter.Finish();
    let stream = FileUtils.openSafeFileOutputStream(this._file);
    try {
      if (stream.write(bytes, bytes.length) != bytes.length) {
        throw new Error("Incomplete write to containers.json");
      }
      stream.QueryInterface(Ci.nsISafeOutputStream).finish();
    } catch (ex) {
      stream.close();
      throw ex;
    }
    this._data = data;
    this._rememberLastId(data.lastUserContextId);
  },

  _rememberLastId(lastId) {
    if (lastId > Services.prefs.getIntPref(PREF_LAST_CONTEXT_ID, 0)) {
      Services.prefs.setIntPref(PREF_LAST_CONTEXT_ID, lastId);
      Services.prefs.savePrefFile(null);
    }
  },

  _getData() {
    if (this._data) {
      return this._data;
    }

    let file = Services.dirsvc.get("ProfD", Ci.nsIFile);
    file.append(CONTAINERS_FILE);
    this._file = file;
    let hadFile = file.exists();

    let store = new JSONFile({
      path: file.path,
      dataPostProcessor: data => this._dataPostProcessor(data, hadFile),
    });
    store.ensureDataReady();
    if (!hadFile && !Services.prefs.getIntPref(PREF_LAST_CONTEXT_ID, 0)) {
      this._save(store.data);
    } else {
      this._data = store.data;
      this._rememberLastId(this._data.lastUserContextId);
    }
    return this._data;
  },

  _dataPostProcessor(data, hadFile) {
    if (!data || typeof data != "object") {
      data = {};
    }

    let lastId = Services.prefs.getIntPref(PREF_LAST_CONTEXT_ID, 0);
    if (!hadFile && !lastId) {
      data.identities = DEFAULT_IDENTITIES.map(identity => ({
        userContextId: identity.userContextId,
        name: getString(identity.nameKey),
        icon: identity.icon,
        color: identity.color,
      }));
      data.lastUserContextId = data.identities[data.identities.length - 1].userContextId;
    }

    if (!Array.isArray(data.identities)) {
      data.identities = [];
    }
    let ids = new Set();
    data.identities = data.identities.filter(identity => {
      if (!identity || !Number.isInteger(identity.userContextId) ||
          identity.userContextId <= 0 || identity.userContextId > MAX_CONTEXT_ID ||
          ids.has(identity.userContextId)) {
        return false;
      }
      ids.add(identity.userContextId);
      return true;
    });

    // An unreadable older profile may have used any ID. Without a saved
    // allocation counter we cannot safely give its storage to a new container.
    if (!Number.isInteger(data.lastUserContextId) ||
        data.lastUserContextId < 4 || data.lastUserContextId > MAX_CONTEXT_ID) {
      data.lastUserContextId = lastId || MAX_CONTEXT_ID;
    }
    for (let id of ids) {
      lastId = Math.max(lastId, id);
    }
    data.lastUserContextId = Math.max(data.lastUserContextId, lastId);

    data.version = CONTAINERS_VERSION;
    return data;
  },
};

