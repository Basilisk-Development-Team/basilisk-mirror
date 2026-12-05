/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

function handleRequest(request, response) {
  if (/^seed=[0-9]+$/.test(request.queryString)) {
    let value = request.queryString.slice("seed=".length);
    response.setHeader("Set-Cookie", "restoreTest=" + value + "; Path=/", false);
  }
  response.setHeader("Content-Type", "text/plain; charset=utf-8", false);
  response.setHeader("Cache-Control", "no-store", false);
  response.write(request.hasHeader("Cookie") ? request.getHeader("Cookie") : "");
}
