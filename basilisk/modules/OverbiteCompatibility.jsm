/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

this.EXPORTED_SYMBOLS = ["OverbiteCompatibility"];

const {utils: Cu} = Components;
Cu.import("resource://gre/modules/Services.jsm");
Cu.import("resource://gre/modules/AddonManager.jsm");

const NOTICE_PENDING_PREF = "browser.overbiteFF.disabledNoticePending";

this.OverbiteCompatibility = {
  ID: "overbiteff@floodgap.com",

  showDisabledNotice(window) {
    if (!Services.prefs.getBoolPref(NOTICE_PENDING_PREF, false)) {
      return;
    }

    const box = window.document.getElementById("high-priority-global-notificationbox");
    const strings = Services.strings.createBundle("chrome://browser/locale/browser.properties");
    const message = strings.GetStringFromName("overbiteFF.disabledOnStartup");
    box.appendNotification(message, "overbiteff-disabled", null, box.PRIORITY_INFO_LOW, []);
    Services.prefs.clearUserPref(NOTICE_PENDING_PREF);
  },

  init() {
    const id = this.ID;
    const {AddonInternal, XPIProvider} =
      Cu.import("resource://gre/modules/addons/XPIProvider.jsm", {});

    // The legacy XPI provider has no application compatibility callback.
    // Its target lookup gates both compatibility and the appDisabled state,
    // including when the user turns ordinary version checking off.
    const target = Object.getOwnPropertyDescriptor(AddonInternal.prototype,
                                                   "matchingTargetApplication");
    const getTarget = target.get;
    target.get = function() {
      return this.id === id ? null : getTarget.call(this);
    };
    Object.defineProperty(AddonInternal.prototype, "matchingTargetApplication", target);

    const checkForChanges = XPIProvider.checkForChanges;
    XPIProvider.checkForChanges = function(appChanged, oldAppVersion, oldPlatformVersion) {
      // Reconcile the active manifest list on a same-version replacement too.
      // XRE loads extensions.ini immediately after the provider starts.
      const prefix = encodeURIComponent(id) + ":";
      const wasEnabled = Services.prefs.getCharPref("extensions.enabledAddons", "")
                                .split(",").some(entry => entry.startsWith(prefix));
      const changed = checkForChanges.call(this, wasEnabled ? true : appChanged,
                                           oldAppVersion, oldPlatformVersion);
      const disabled = AddonManager.STARTUP_CHANGE_DISABLED;
      if (AddonManager.getStartupChanges(disabled).includes(id)) {
        Services.prefs.setBoolPref(NOTICE_PENDING_PREF, true);
      }
      // This intentional incompatibility has no update to check for.
      AddonManagerPrivate.removeStartupChange(disabled, id);
      return changed;
    };

    // The provider can stage an incompatible XPI when called directly.
    // Disallow the install before it writes anything to the profile.
    AddonManager.addInstallListener({
      onInstallStarted(install) {
        return !install.addon || install.addon.id !== id;
      },
    });
  },
};
