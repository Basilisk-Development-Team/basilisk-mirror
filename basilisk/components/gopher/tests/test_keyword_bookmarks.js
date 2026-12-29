/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

Cu.import("resource://gre/modules/Services.jsm");
Cu.import("resource://gre/modules/PlacesUtils.jsm");
Cu.import("resource://gre/modules/BrowserUtils.jsm");
Cu.import("resource://gre/modules/NetUtil.jsm");
Cu.importGlobalProperties(["URL"]);

add_task(function* keyword_bookmarks() {
  do_get_profile();

  // Exercise the legacy bookmark API as well as the keyword API used by
  // address-bar lookup and bookmark editing.
  let templates = [
    "gopher://gopherpedia.com/7/lookup?q=%s",
    "gopher://gopherpedia.com/7/lookup?q=%S",
    "gopher://gopherpedia.com/7/lookup%09%s",
  ];
  let ids = templates.map((spec, i) => {
    Assert.equal(Services.io.newURI(spec, null, null).spec, spec);
    Assert.equal(new URL(spec).href, spec);
    let id = PlacesUtils.bookmarks.insertBookmark(
      PlacesUtils.unfiledBookmarksFolderId,
      Services.io.newURI(spec, null, null),
      PlacesUtils.bookmarks.DEFAULT_INDEX, "Gopher search");
    PlacesUtils.bookmarks.setKeywordForBookmark(id, "gp" + i);
    return id;
  });

  for (let i = 0; i < templates.length; ++i) {
    let entry = yield PlacesUtils.keywords.fetch("gp" + i);
    Assert.equal(entry.url.href, templates[i]);
    let [url] = yield BrowserUtils.parseUrlAndPostData(entry.url.href, null,
                                                     "basilisk");
    Assert.equal(url, templates[i].replace(/%s/i, "basilisk"));
    Assert.equal(Services.io.newURI(url, null, null).spec, url);
    yield PlacesUtils.keywords.remove("gp" + i);
    Assert.equal(yield PlacesUtils.keywords.fetch("gp" + i), null);
    PlacesUtils.bookmarks.removeItem(ids[i]);
  }
});

add_task(function* malformed_requests() {
  // Parsing templates must not allow unresolved placeholders or malformed
  // escapes onto the wire. Validation must fail before connecting.
  for (let suffix of ["?q=%s", "?q=%S", "%09%s", "?q=%", "?q=%GG"]) {
    let channel = NetUtil.newChannel({
      uri: "gopher://localhost/7/lookup" + suffix,
      loadUsingSystemPrincipal: true,
    });
    Assert.throws(() => {
      channel.asyncOpen2({
        onStartRequest() { do_throw("Malformed request opened"); },
        onDataAvailable() { do_throw("Malformed request returned data"); },
        onStopRequest() {},
      });
    }, /NS_ERROR_MALFORMED_URI/);
  }
});
