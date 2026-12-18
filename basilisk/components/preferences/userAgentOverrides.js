/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const { classes: Cc, interfaces: Ci, utils: Cu } = Components;
Cu.import("resource://gre/modules/Services.jsm");

const PREF_BRANCH = "general.useragent.override.";

var gUserAgentOverrides = {
  init() {
    this._prefs = Services.prefs.getBranch(PREF_BRANCH);
    this._defaults = Services.prefs.getDefaultBranch(PREF_BRANCH);
    this._strings = document.getElementById("bundlePreferences");
    this._tree = document.getElementById("overridesTree");
    this._rows = document.getElementById("overrideRows");
    this._domain = document.getElementById("overrideDomain");
    this._userAgent = document.getElementById("overrideUserAgent");
    this._entries = [];
    this._selected = null;

    this._prefs.addObserver("", this, false);
    this.refresh();
  },

  uninit() {
    this._prefs.removeObserver("", this);
    clearTimeout(this._refreshTimer);
  },

  observe() {
    // Coalesce updates from bulk changes and changes made in about:config.
    clearTimeout(this._refreshTimer);
    this._refreshTimer = setTimeout(() => this.refresh(), 0);
  },

  readOverride(domain) {
    let locked = this._prefs.prefIsLocked(domain);
    let custom = this._prefs.prefHasUserValue(domain);
    let hasDefault = true;
    let value;
    // getPrefType also sees user values when called on the default branch.
    try {
      this._defaults.getCharPref(domain);
    } catch (ex) {
      hasDefault = false;
    }
    try {
      value = this._prefs.getComplexValue(domain, Ci.nsISupportsString).data;
    } catch (ex) {
      // A locked preference with only a user value has no effective value.
      value = "";
    }
    return { domain, value, locked, custom, hasDefault };
  },

  refresh(domain = this._selected && this._selected.domain) {
    clearTimeout(this._refreshTimer);

    let selectedIndex = -1;
    let firstVisibleRow = this._tree.treeBoxObject.getFirstVisibleRow();
    let rows = document.createDocumentFragment();
    this._entries = this._prefs.getChildList("").sort()
      .filter(name => name && this._prefs.getPrefType(name) == Ci.nsIPrefBranch.PREF_STRING)
      .map(name => this.readOverride(name));
    this._entries.forEach((entry, index) => {
      if (entry.domain == domain) {
        selectedIndex = index;
      }
      let sourceKey = entry.hasDefault
        ? (entry.custom && !entry.locked ? "userAgentOverrideModified" : "userAgentOverrideDefault")
        : "userAgentOverrideCustom";
      let source = this._strings.getString(sourceKey);
      if (entry.locked) {
        source = this._strings.getFormattedString("userAgentOverrideLocked", [source]);
      }
      let item = document.createElement("treeitem");
      let row = document.createElement("treerow");
      for (let label of [entry.domain, entry.value, source]) {
        let cell = document.createElement("treecell");
        cell.setAttribute("label", label);
        row.appendChild(cell);
      }
      item.appendChild(row);
      rows.appendChild(item);
    });

    this._rows.textContent = "";
    this._rows.appendChild(rows);
    if (selectedIndex >= 0) {
      this._tree.view.selection.select(selectedIndex);
    } else {
      this._tree.view.selection.clearSelection();
      this._tree.currentIndex = -1;
    }
    if (this._entries.length) {
      this._tree.treeBoxObject.scrollToRow(Math.min(firstVisibleRow, this._entries.length - 1));
    }
    if (selectedIndex >= 0) {
      this._tree.treeBoxObject.ensureRowIsVisible(selectedIndex);
    }
    this.selectOverride();
  },

  selectOverride() {
    let entry = this._entries[this._tree.currentIndex];
    if (this._tree.view.selection.count == 0) {
      entry = null;
    }
    if (entry || this._selected) {
      this._domain.value = entry ? entry.domain : "";
      if (!entry || !this._selected ||
          entry.domain != this._selected.domain || entry.value != this._selected.value) {
        this._userAgent.value = entry ? entry.value : "";
      }
    }
    this._selected = entry;
    this._domain.readOnly = !!entry;
    this._userAgent.readOnly = !!entry && entry.locked;
    this.updateButtons();
  },

  updateButtons() {
    let entry = this._selected;
    let value = this._userAgent.value;
    document.getElementById("newOverride").disabled = !entry;
    document.getElementById("saveOverride").disabled = !value.trim() ||
      (entry ? entry.locked || value == entry.value : !this._domain.value.trim());
    let canClear = entry && entry.custom && !entry.locked;
    document.getElementById("removeOverride").disabled = !canClear || entry.hasDefault;
    document.getElementById("restoreOverride").disabled = !canClear || !entry.hasDefault;
    document.getElementById("removeAllOverrides").disabled =
      !this._entries.some(override => override.custom && !override.locked);
  },

  newOverride() {
    this._tree.view.selection.clearSelection();
    this._tree.currentIndex = -1;
    this.selectOverride();
    this._domain.focus();
  },

  onEditorKeyPress(event) {
    if (event.key == "Enter" && !document.getElementById("saveOverride").disabled) {
      event.preventDefault();
      this.saveOverride();
    }
  },

  normalizeDomain(input) {
    let host = input.trim();
    // Accept a bare host (including bracketed IPv6), then use the same
    // canonical ASCII form that the override matcher reads from each URI.
    if (!host || /[\s/?#@%\\*]/.test(host) ||
        (host.includes(":") && !/^\[[a-f0-9:.]+\]$/i.test(host))) {
      return null;
    }
    try {
      let asciiHost = Services.io.newURI("http://" + host, null, null).asciiHost;
      if (host.startsWith("[") || /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?$/i.test(asciiHost)) {
        return asciiHost;
      }
    } catch (ex) {}
    return null;
  },

  saveOverride() {
    let entry = this._selected;
    let domain = entry ? entry.domain : this.normalizeDomain(this._domain.value);
    if (!domain) {
      this.showError("userAgentOverrideInvalidDomain", this._domain);
      return;
    }
    if (!entry && this._prefs.getPrefType(domain) != Ci.nsIPrefBranch.PREF_INVALID) {
      this.showError("userAgentOverrideDuplicateDomain", this._domain);
      return;
    }
    if (this._prefs.prefIsLocked(domain)) {
      this.refresh(domain);
      return;
    }

    let value = this._userAgent.value;
    try {
      if (!value.trim() || /[\r\n\0]/.test(value)) {
        throw new Error();
      }
      // The platform also accepts search#replacement. Reject a malformed
      // pattern before it reaches the preference observer.
      let [search, replacement] = value.split("#", 2);
      if (search && replacement) {
        new RegExp(search, "g");
      }
      let string = Cc["@mozilla.org/supports-string;1"].createInstance(Ci.nsISupportsString);
      string.data = value;
      this._prefs.setComplexValue(domain, Ci.nsISupportsString, string);
    } catch (ex) {
      this.showError("userAgentOverrideInvalidValue", this._userAgent);
      return;
    }
    this.refresh(domain);
    this._userAgent.focus();
  },

  showError(key, field) {
    Services.prompt.alert(window, document.title, this._strings.getString(key));
    field.focus();
  },

  removeOverride() {
    let entry = this._selected;
    if (entry && this._prefs.prefHasUserValue(entry.domain) &&
        !this._prefs.prefIsLocked(entry.domain)) {
      this._prefs.clearUserPref(entry.domain);
      this.refresh();
      if (this._selected) {
        this._tree.focus();
      } else {
        this._domain.focus();
      }
    }
  },

  removeAllOverrides() {
    if (!Services.prompt.confirm(window,
          this._strings.getString("userAgentOverrideRemoveAllTitle"),
          this._strings.getString("userAgentOverrideRemoveAllMessage"))) {
      return;
    }
    for (let { domain } of this._entries) {
      if (this._prefs.prefHasUserValue(domain) && !this._prefs.prefIsLocked(domain)) {
        this._prefs.clearUserPref(domain);
      }
    }
    this.refresh();
  },
};
