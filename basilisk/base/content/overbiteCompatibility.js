/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

{
  const {OverbiteCompatibility} =
    Components.utils.import("resource:///modules/OverbiteCompatibility.jsm", {});
  document.addEventListener("ViewChanged", event => {
    if (event.target.id === "detail-view" && gDetailView._addon &&
        gDetailView._addon.id === OverbiteCompatibility.ID &&
        gDetailView.node.getAttribute("notification") === "warning") {
      const strings = Services.strings.createBundle("chrome://browser/locale/browser.properties");
      document.getElementById("detail-warning").textContent =
        strings.GetStringFromName("overbiteFF.incompatible");
    }
  });
}
