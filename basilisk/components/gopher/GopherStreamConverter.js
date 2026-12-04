/*

This code is issued under a disjunctive tri-license giving you the choice of
one of the three following sets of free software/open source licensing terms:

    * Mozilla Public License, version 1.1
    * GNU General Public License, version 2.0
    * GNU Lesser General Public License, version 2.1

For users under the Mozilla Public License:

The contents of this file are subject to the Mozilla Public License
Version 1.1 (the "License"); you may not use this file except in
compliance with the License. You may obtain a copy of the License at
http://www.mozilla.org/MPL/

Software distributed under the License is distributed on an "AS IS"
basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the
License for the specific language governing rights and limitations
under the License.

The Original Code is the OverbiteFF Gopher addon.

The Initial Developer of the Original Code is Cameron Kaiser.
Portions created by Cameron Kaiser are Copyright (C) 2008-2016
Cameron Kaiser. All Rights Reserved. Copyright (C) 2008-2016 Contributors
to the Overbite Project.

For users under the GNU Public License:

OverbiteFF Gopher/CSO Firefox addon
Copyright (C) 2008-2016 Cameron Kaiser
Copyright (C) 2008-2016 Contributors to the Overbite Project

This program is free software; you can redistribute it and/or
modify it under the terms of the GNU General Public License
as published by the Free Software Foundation; version 2.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program; if not, write to the Free Software
Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301, USA.
[ or http://www.gnu.org/licenses/gpl-2.0.html ]

For users under the GNU Lesser General Public License:

OverbiteFF Gopher/CSO Firefox addon
Copyright (C) 2008-2016 Cameron Kaiser
Copyright (C) 2008-2016 Contributors to the Overbite Project

This library is free software; you can redistribute it and/or
modify it under the terms of the GNU Lesser General Public
License as published by the Free Software Foundation; version 2.1.

This library is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
Lesser General Public License for more details.

You should have received a copy of the GNU Lesser General Public
License along with this library; if not, write to the Free Software
Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301, USA.
[ or http://www.gnu.org/licenses/lgpl-2.1.html ]

*/

"use strict";

const { classes: Cc, interfaces: Ci, results: Cr, utils: Cu } = Components;
Cu.import("resource://gre/modules/Services.jsm");
Cu.import("resource://gre/modules/XPCOMUtils.jsm");

const MENU = "application/x-gopher-menu";
const SEARCH = "application/x-gopher-search";
const TEXT = "application/x-gopher-text";
const CAPS = "application/x-gopher-caps";
const MAX_MENU_LINE = 65536;
const MAX_CAPS_ENTRIES = 128;
const capsDelimiters = new Map();

const THEME = "chrome://browser/content/gopher/";
const strings = Services.strings.createBundle("chrome://browser/locale/gopher.properties");
const menuPolicy = "default-src 'none'; base-uri 'none'; " +
                   "script-src " + THEME + "previews.js; " +
                   "img-src gopher:; frame-src gopher:; form-action gopher:";

const MENU_ICONS = {
  "0": ["icn0.png", "Text document"],
  "1": ["icn1.png", "Gopher menu"],
  "2": ["icn2.png", "CSO search"],
  "3": ["icn3.png", "Gopher error"],
  "4": ["icn4.png", "BinHex archive"],
  "5": ["icn9.png", "Binary archive"],
  "6": ["icn9.png", "UUencoded archive"],
  "7": ["icn7.png", "Gopher search"],
  "8": ["icn8.png", "Telnet connection"],
  "9": ["icn9.png", "Binary file"],
  "T": ["icn8.png", "TN3270 connection"],
  "g": ["icnI.png", "GIF image"],
  "I": ["icnI.png", "Image"],
  "h": ["icnh.png", "HTML document"],
  "p": ["icnI.png", "PNG image"],
  "s": ["icns.png", "Sound file"],
  "d": ["icn.png", "PDF document"],
  ";": ["icn.png", "Video"],
};

function menuIcon(icon) {
  let [file, label] = icon;
  return '<img src="' + THEME + file + '" width="20" height="21" alt="' + label + '">';
}

function escapeHTML(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;")
              .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
              .replace(/'/g, "&#39;");
}

// Preserve the exact wire bytes from the menu, including literal percent
// signs and slashes that would otherwise be interpreted by nsStandardURL.
function escapeSelector(selector) {
  return selector.replace(/[^A-Za-z0-9_.~-]/g, byte =>
    "%" + ("0" + byte.charCodeAt(0).toString(16)).slice(-2));
}

function menuLink(type, selector, host, port) {
  if (!/^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/i.test(host) ||
      !/^[0-9]{1,5}$/.test(port) || port < 1 || port > 65535 ||
      /[\x00-\x1f\x7f]/.test(selector) || !/^[!-~]$/.test(type)) {
    return "";
  }

  let spec;
  let allowedSchemes;
  if (type === "8" || type === "T") {
    return "telnet://" + host + ":" + port + "/" + escapeSelector(selector);
  } else if (type === "h" && /^\/?URL:/.test(selector)) {
    spec = selector.replace(/^\/?URL:/, "");
    allowedSchemes = ["http", "https", "ftp", "gopher"];
  } else if (type === "h" && port >= 80 && /^[A-Z]+(?:%20| )/.test(selector)) {
    spec = "http://" + host + ":" + port + "/" +
           selector.replace(/^[A-Z]+(?:%20| )\/?/, "");
    allowedSchemes = ["http"];
  } else {
    spec = "gopher://" + host + ":" + port + "/" + escapeSelector(type + selector);
    allowedSchemes = ["gopher"];
  }

  try {
    let uri = Services.io.newURI(spec, null, null);
    return allowedSchemes.includes(uri.scheme) && uri.host && !uri.userPass ?
           uri.asciiSpec : "";
  } catch (e) {
    return "";
  }
}

function searchForm(action, requireTerms = false) {
  return '<form method="get" action="' + escapeHTML(action) + '">' +
         '<label>' + escapeHTML(strings.GetStringFromName("searchTerms")) +
         ' <input name="q" type="search"' + (requireTerms ? " required" : "") +
         '></label> ' +
         '<button type="submit">' + escapeHTML(strings.GetStringFromName("searchButton")) +
         '</button></form>';
}

// CAPS delimiters and selectors are wire bytes, not JavaScript Unicode strings.
function selectorBytes(path) {
  return path.slice(1).replace(/%([0-9a-f]{2})/gi, (match, hex) =>
    String.fromCharCode(parseInt(hex, 16))).slice(1);
}

function parseCaps(bytes) {
  let [header, ...lines] = bytes.split(/\r?\n/);
  if (header !== "CAPS") {
    return new Map();
  }

  let caps = new Map();
  for (let line of lines) {
    if (line === ".") {
      break;
    }
    let field = /^([A-Za-z][A-Za-z0-9]*)=(.*)$/.exec(line);
    if (field) {
      caps.set(field[1], field[2]);
    }
  }
  return caps;
}

function capsKey(channel, hostPort) {
  const attrs = channel.loadInfo && channel.loadInfo.originAttributes;
  // Keep capability lookups partitioned. Private windows do not cache them.
  return attrs && !attrs.privateBrowsingId ?
         hostPort + " " + JSON.stringify(attrs) : null;
}

function parentSelector(selector, delimiter) {
  if (!delimiter) {
    return "";
  }
  let end = selector.lastIndexOf(delimiter);
  if (end === selector.length - delimiter.length) {
    end = selector.slice(0, end).lastIndexOf(delimiter);
  }
  return end < 0 ? "" : selector.slice(0, end);
}

function GopherStreamConverter() {}

GopherStreamConverter.prototype = {
  classID: Components.ID("{9fa5882f-f8fe-4fc0-bd46-17e5d44ccce1}"),
  QueryInterface: XPCOMUtils.generateQI([Ci.nsIStreamConverter, Ci.nsIStreamListener]),

  convert() {
    throw Cr.NS_ERROR_NOT_IMPLEMENTED;
  },

  asyncConvertData(fromType, toType, listener) {
    this.fromType = fromType;
    this.listener = listener;
    this.buffer = "";
    this.offset = 0;
    this.ended = false;
    this.rows = 0;
    this.input = Cc["@mozilla.org/scriptableinputstream;1"]
                   .createInstance(Ci.nsIScriptableInputStream);
    this.encoding = Cc["@mozilla.org/intl/scriptableunicodeconverter"]
                      .createInstance(Ci.nsIScriptableUnicodeConverter);
    this.encoding.charset = "UTF-8";
  },

  emit(request, context, bytes) {
    if (bytes.length) {
      let stream = Cc["@mozilla.org/io/string-input-stream;1"]
                     .createInstance(Ci.nsIStringInputStream);
      stream.setData(bytes, bytes.length);
      this.listener.onDataAvailable(request, context, stream, this.offset, bytes.length);
      this.offset += bytes.length;
    }
  },

  emitHTML(request, context, html) {
    this.emit(request, context, this.encoding.ConvertFromUnicode(html) + this.encoding.Finish());
  },

  onStartRequest(request, context) {
    let channel = request.QueryInterface(Ci.nsIChannel);
    if (this.fromType !== TEXT) {
      channel.contentCharset = "UTF-8";
    }
    this.listener.onStartRequest(request, context);
  },

  startHTML(request, context, redirect = "") {
    if (this.offset) {
      return;
    }
    let channel = request.QueryInterface(Ci.nsIChannel);
    let uri = channel.URI;
    let title = this.fromType === SEARCH ? "Gopher search" :
                this.fromType === CAPS ? "Gopher capabilities" : "Gopher menu";
    let address = uri.asciiSpec.replace(/(?:\?|%09).*$/i, "?…");
    let root = "";
    if (this.fromType !== CAPS && !["", "/", "/1", "/1/"].includes(uri.path)) {
      let origin = "gopher://" + uri.asciiHostPort;
      let key = capsKey(channel, uri.asciiHostPort);
      let delimiter = capsDelimiters.get(key);
      let parentIcon = "";
      if (delimiter !== "") {
        let selector = selectorBytes(uri.filePath);
        let path = delimiter === undefined ? escapeSelector(selector) + "?caps=parent" :
                                             escapeSelector(parentSelector(selector, delimiter));
        parentIcon = this.navIcon(origin + "/1" + path, "up.png", "parentMenu");
      }
      root = '<nav class="gopher-root">' + parentIcon +
             this.navIcon(origin + "/", "root.png", "rootMenu") + '</nav>';
    }

    let head = '<!doctype html><html><head><meta charset="utf-8">' +
               '<meta http-equiv="Content-Security-Policy" content="' +
               escapeHTML(menuPolicy) + '">' +
               '<title>' + title + ' - ' + escapeHTML(uri.hostPort) + '</title>' +
               '<link rel="stylesheet" href="' + THEME + 'gopher.css">';
    if (this.fromType === MENU) {
      head += '<script defer src="' + THEME + 'previews.js"></script>';
    } else if (redirect) {
      head += '<meta http-equiv="refresh" content="0; url=' +
              escapeHTML(redirect) + '">';
    }

    this.emitHTML(request, context,
      head + '</head><body><div class="gopher-page"><header class="gopher-header">' +
      '<span class="gopher-url">' + escapeHTML(address) + '</span>' + root +
      '</header><main class="gopher-content">');
    if (this.fromType === SEARCH) {
      this.emitHTML(request, context,
        '<div class="gopher-query"><h1>Gopher search</h1>' + searchForm(uri.asciiSpec, /^\/(?:2|%32)/i.test(uri.filePath)) + '</div>');
    } else if (this.fromType === MENU) {
      this.emitHTML(request, context, '<ul class="gopher-menu">');
    }
  },

  navIcon(url, icon, label) {
    return '<a href="' + escapeHTML(url) + '">' +
           '<img src="' + THEME + icon + '" width="30" height="30" alt="' +
           escapeHTML(strings.GetStringFromName(label)) + '"></a>';
  },

  finishCaps(request, context) {
    let channel = request.QueryInterface(Ci.nsIChannel);
    let uri = channel.URI.clone();
    let caps = parseCaps(this.buffer);
    let path = selectorBytes(uri.filePath);
    let alias = uri.asciiHost.endsWith(".caps");
    if (alias) {
      uri.host = uri.asciiHost.slice(0, -5);
    }

    let delimiter = caps.get("PathDelimiter") || caps.get("PathDelimeter") || "";
    let key = capsKey(channel, uri.asciiHostPort);
    if (key !== null) {
      if (!capsDelimiters.has(key) && capsDelimiters.size >= MAX_CAPS_ENTRIES) {
        capsDelimiters.delete(capsDelimiters.keys().next().value);
      }
      capsDelimiters.set(key, delimiter);
    }

    if (alias && path.endsWith("caps.txt")) {
      this.startHTML(request, context);
      let content = '<dl>';
      for (let [name, value] of caps) {
        content += '<dt>' + escapeHTML(name) + '</dt><dd>' +
                   escapeHTML(value) + '</dd>';
      }
      this.emitHTML(request, context, content + '</dl>');
      return;
    }

    let parent = parentSelector(path, delimiter);
    let location = "gopher://" + uri.asciiHostPort + "/1" + escapeSelector(parent);
    this.startHTML(request, context, location);
    this.emitHTML(request, context,
      '<a href="' + escapeHTML(location) + '">' +
      escapeHTML(strings.GetStringFromName("parentMenu")) + '</a>');
  },

  menuRow(line) {
    let type = line.charAt(0);
    let [label, selector, host, port] = line.slice(1).split("\t");
    let display;
    try {
      display = this.encoding.ConvertToUnicode(label);
    } catch (e) {
      display = label;
    }
    display = '<span class="gopher-label">' +
              escapeHTML(display.replace(/[\x00-\x1f\x7f]/g, "\uFFFD")) + '</span>';
    if (type === "i" || type === "3") {
      this.rows++;
      return type === "i" ? '<li class="gopher-info">' + display + '</li>' :
        '<li class="gopher-error">' + menuIcon(MENU_ICONS["3"]) + display + '</li>';
    }
    let link = selector !== undefined && host !== undefined && port !== undefined &&
               menuLink(type, selector, host, port);
    if (!link) {
      return "";
    }

    let icon = MENU_ICONS[type] || ["icn.png", "File"];
    let style = "";
    if (type === "7" || type === "2") {
      style = ' class="gopher-search"';
    } else if (type === "8" || type === "T") {
      style = ' class="gopher-telnet"';
    } else if (type === "h" && (/^\/?URL:/.test(selector) || !link.startsWith("gopher:"))) {
      style = ' class="gopher-external"';
      icon = ["icnhURL.png", "External URL"];
    }

    let preview = "";
    if (link.startsWith("gopher:")) {
      if (type === "7" || (type === "2" && (!selector || selector === "/"))) {
        preview = "search";
      } else if (type === "g" || type === "I" || type === "p") {
        preview = "image";
      } else if (type === "0" || (type === "h" && icon === MENU_ICONS.h)) {
        preview = "frame";
      }
    }
    let toggle = preview ?
      '<button type="button" class="gopher-preview-toggle" aria-expanded="false" title="' +
      escapeHTML(strings.GetStringFromName("linkPreview")) +
      '" data-preview="' + preview + '">+</button>' : "";
    let form = preview === "search" ? '<template>' + searchForm(link, type === "2") + '</template>' : "";

    this.rows++;
    return '<li' + style + '><div class="gopher-entry">' + toggle +
           '<a href="' + escapeHTML(link) + '">' + menuIcon(icon) + display +
           '</a></div>' + form + '</li>';
  },

  menuData(request, context, bytes, atEnd) {
    if (this.ended) {
      return;
    }
    this.buffer += bytes;
    let lines = this.buffer.split("\n");
    this.buffer = lines.pop();
    if (atEnd && this.buffer) {
      lines.push(this.buffer);
      this.buffer = "";
    }
    let html = "";
    for (let line of lines) {
      if (line.length > MAX_MENU_LINE) {
        throw Cr.NS_ERROR_CORRUPTED_CONTENT;
      }
      line = line.replace(/\r$/, "");
      if (line === ".") {
        this.ended = true;
        break;
      }
      html += this.menuRow(line);
    }
    if (this.buffer.length > MAX_MENU_LINE) {
      throw Cr.NS_ERROR_CORRUPTED_CONTENT;
    }
    if (html) {
      this.startHTML(request, context);
      this.emitHTML(request, context, html);
    }
  },

  onDataAvailable(request, context, stream, offset, count) {
    this.input.init(stream);
    let bytes = this.input.readBytes(count);
    if (this.fromType === MENU) {
      this.menuData(request, context, bytes, false);
    } else if (this.fromType === CAPS) {
      if (this.buffer.length + bytes.length > MAX_MENU_LINE) {
        throw Cr.NS_ERROR_CORRUPTED_CONTENT;
      }
      this.buffer += bytes;
    } else if (this.fromType === TEXT) {
      // OverbiteFF kept the last chunk to remove the dot terminator. A
      // fixed tail also handles terminators split across socket segments.
      let data = this.buffer + bytes;
      let end = Math.max(0, data.length - 5);
      this.buffer = data.slice(end);
      this.emit(request, context, data.slice(0, end));
    }
  },

  onStopRequest(request, context, status) {
    try {
      if (Components.isSuccessCode(status)) {
        if (this.fromType === TEXT) {
          let end = /(^|\n)\.(?:\r?\n)?$/.exec(this.buffer);
          if (end && (end[1] || end.index || !this.offset)) {
            this.buffer = this.buffer.slice(0, end.index + end[1].length);
          }
          this.emit(request, context, this.buffer);
        } else {
          if (this.fromType === MENU) {
            this.menuData(request, context, "", true);
            if (!this.rows && !this.ended) {
              throw Cr.NS_ERROR_CORRUPTED_CONTENT;
            }
          }
          if (this.fromType === CAPS) {
            this.finishCaps(request, context);
          } else {
            this.startHTML(request, context);
          }
          this.emitHTML(request, context, (this.fromType === MENU ? "</ul>" : "") +
                                         "</main></div></body></html>");
        }
      }
    } catch (e) {
      status = e.result || (typeof e === "number" ? e : Cr.NS_ERROR_FAILURE);
      request.cancel(status);
    }
    this.listener.onStopRequest(request, context, status);
    this.listener = null;
    this.input = null;
  },
};

var NSGetFactory = XPCOMUtils.generateNSGetFactory([GopherStreamConverter]);
