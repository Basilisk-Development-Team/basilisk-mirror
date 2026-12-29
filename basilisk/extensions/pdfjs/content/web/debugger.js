/* Basilisk compatibility for PDF.js. MPL-2.0. Source: tools/compat.js. */
(function (global) {
  "use strict";
  if (global.BasiliskPDFJS) return;
  if (typeof Blob !== "undefined" && typeof FileReader !== "undefined") {
    ["arrayBuffer", "text"].forEach(function (method) {
      if (Blob.prototype[method]) return;
      Blob.prototype[method] = function () {
        var blob = this;
        return new Promise(function (resolve, reject) {
          var reader = new FileReader();
          reader.onload = function () { resolve(reader.result); };
          reader.onerror = function () { reject(reader.error); };
          if (method === "arrayBuffer") reader.readAsArrayBuffer(blob);
          else reader.readAsText(blob, "UTF-8");
        });
      };
    });
  }
  if (typeof Element !== "undefined") {
    // Reflection is also used by the viewer's CSS to show and hide menus.
    ["role", "ariaControls", "ariaCurrent", "ariaExpanded", "ariaHasPopup",
      "ariaHidden", "ariaLabel", "ariaLabelledBy", "ariaModal", "ariaMultiSelectable",
      "ariaOrientation", "ariaSelected", "ariaValueMax", "ariaValueMin", "ariaValueNow"
    ].forEach(function (property) {
      if (property in Element.prototype) return;
      var attribute = property === "role" ? "role" : "aria-" + property.slice(4).toLowerCase();
      Object.defineProperty(Element.prototype, property, {
        configurable: true, enumerable: true,
        get: function () { return this.getAttribute(attribute); },
        set: function (value) {
          if (value === null) this.removeAttribute(attribute);
          else this.setAttribute(attribute, String(value));
        }
      });
    });
    if (!("ariaControlsElements" in Element.prototype)) {
      var nextAriaId = 0;
      Object.defineProperty(Element.prototype, "ariaControlsElements", {
        configurable: true,
        get: function () {
          var doc = this.ownerDocument;
          return Object.freeze((this.getAttribute("aria-controls") || "").split(/\s+/)
            .map(function (id) { return doc.getElementById(id); }).filter(Boolean));
        },
        set: function (elements) {
          if (elements === null) { this.removeAttribute("aria-controls"); return; }
          this.setAttribute("aria-controls", Array.from(elements, function (element) {
            if (!element.id) {
              var id;
              do { id = "pdfjs-aria-" + nextAriaId++; } while (element.ownerDocument.getElementById(id));
              element.id = id;
            }
            return element.id;
          }).join(" "));
        }
      });
    }
  }
  if (typeof AbortSignal !== "undefined" && !AbortSignal.any) {
    AbortSignal.any = function (signals) {
      var controller = new AbortController();
      var listeners = [];
      function abort(signal) {
        controller.abort(signal.reason);
        listeners.forEach(function (entry) { entry[0].removeEventListener("abort", entry[1]); });
        listeners.length = 0;
      }
      for (var signal of signals) {
        if (signal.aborted) { abort(signal); break; }
        var listener = abort.bind(null, signal);
        signal.addEventListener("abort", listener, { once: true });
        listeners.push([signal, listener]);
      }
      return controller.signal;
    };
  }
  // UXP accepts listener options but does not implement the signal member.
  if (typeof EventTarget !== "undefined") {
    var nativeAdd = EventTarget.prototype.addEventListener;
    var nativeRemove = EventTarget.prototype.removeEventListener;
    var supportsSignal = false;
    var probe = new EventTarget();
    probe.addEventListener("pdfjs-signal-probe", function () {}, {
      get signal() { supportsSignal = true; return undefined; }
    });
    if (!supportsSignal) {
      var registrations = new WeakMap();
      function captureOf(options) {
        return typeof options === "boolean" ? options : !!(options && options.capture);
      }
      function remove(target, record) {
        nativeRemove.call(target, record.type, record.wrapped, record.capture);
        if (record.signal) nativeRemove.call(record.signal, "abort", record.abort);
        var records = registrations.get(target);
        if (!records) return;
        var index = records.indexOf(record);
        if (index >= 0) records.splice(index, 1);
        if (!records.length) registrations.delete(target);
      }
      EventTarget.prototype.addEventListener = function (type, listener, options, wantsUntrusted) {
        if (!listener) return nativeAdd.call(this, type, listener, options, wantsUntrusted);
        var signal = options && options.signal;
        if (signal && signal.aborted) return;
        var capture = captureOf(options);
        var records = registrations.get(this);
        if (!records) registrations.set(this, records = []);
        // Re-registering the same listener must not change its abort signal.
        if (records.some(function (record) {
          return record.type === type && record.listener === listener && record.capture === capture;
        })) return;
        var target = this;
        var record = { type: type, listener: listener, capture: capture, signal: signal };
        record.wrapped = options && options.once ? function (event) {
          remove(target, record);
          if (typeof listener === "function") listener.call(this, event);
          else listener.handleEvent(event);
        } : listener;
        record.abort = function () { remove(target, record); };
        nativeAdd.call(this, type, record.wrapped, options, wantsUntrusted);
        records.push(record);
        if (signal) nativeAdd.call(signal, "abort", record.abort, { once: true });
      };
      EventTarget.prototype.removeEventListener = function (type, listener, options) {
        var capture = captureOf(options);
        var records = registrations.get(this);
        var record = records && records.find(function (entry) {
          return entry.type === type && entry.listener === listener && entry.capture === capture;
        });
        if (record) remove(this, record);
        else nativeRemove.call(this, type, listener, options);
      };
    }
  }

  if (typeof document !== "undefined" && typeof CanvasPattern !== "undefined") {
    var pattern = document.createElement("canvas").getContext("2d").createPattern(document.createElement("canvas"), "repeat");
    try { pattern.setTransform(new DOMMatrix()); } catch (error) {
      var setPatternTransform = CanvasPattern.prototype.setTransform;
      CanvasPattern.prototype.setTransform = function (matrix) {
        var svgMatrix = document.createElementNS("http://www.w3.org/2000/svg", "svg").createSVGMatrix();
        for (var key of ["a", "b", "c", "d", "e", "f"]) svgMatrix[key] = matrix[key];
        return setPatternTransform.call(this, svgMatrix);
      };
    }
  }
  var modules = Object.create(null);
  var pending = Object.create(null);
  global.BasiliskPDFJS = {
    // Main-thread replacement only; never advertise worker OffscreenCanvas.
    createCanvas: function (width, height) {
      var canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      var getContext = canvas.getContext.bind(canvas);
      canvas.getContext = function (type, options) {
        if (type === "bitmaprenderer") {
          return { transferFromImageBitmap: function (bitmap) {
            getContext("2d").drawImage(bitmap, 0, 0);
          } };
        }
        return getContext(type, options);
      };
      canvas.convertToBlob = function (options) {
        options = options || {};
        return new Promise(function (resolve, reject) {
          canvas.toBlob(function (blob) {
            if (blob) resolve(blob); else reject(new Error("Canvas encoding failed"));
          }, options.type, options.quality);
        });
      };
      canvas.transferToImageBitmap = function () {
        var copy = document.createElement("canvas");
        copy.width = canvas.width; copy.height = canvas.height;
        copy.getContext("2d").drawImage(canvas, 0, 0);
        copy.close = function () { copy.width = copy.height = 0; };
        getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
        return copy;
      };
      return canvas;
    },
    serializeBitmap: function (bitmap) {
      var canvas = document.createElement("canvas");
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      var ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      return { width: canvas.width, height: canvas.height,
        data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
    },
    // UXP's requestFullscreen returns void and reports failures with events.
    requestFullscreen: function (element) {
      return new Promise(function (resolve, reject) {
        var doc = element.ownerDocument;
        function cleanup() {
          doc.removeEventListener("fullscreenchange", changed);
          doc.removeEventListener("fullscreenerror", failed);
        }
        function changed() {
          if (doc.fullscreenElement === element) { cleanup(); resolve(); }
        }
        function failed() { cleanup(); reject(new Error("Fullscreen request failed")); }
        doc.addEventListener("fullscreenchange", changed);
        doc.addEventListener("fullscreenerror", failed);
        try {
          var promise = element.requestFullscreen();
          if (promise && promise.then) promise.then(function () { cleanup(); resolve(); }, failed);
        } catch (error) { cleanup(); reject(error); }
      });
    },
    modules: modules,
    fixedOptions: Object.freeze({ enableScripting: false, enableXfa: false,
      isEvalSupported: false, isOffscreenCanvasSupported: false,
      disableWorkerRendering: true, enableWebGPU: false }),
    importScript: function (url) {
      url = String(url);
      var name = url.slice(url.lastIndexOf("/") + 1);
      if (name === "pdf.worker.js" && global.pdfjsWorker) return Promise.resolve(global.pdfjsWorker);
      if (modules[name]) return Promise.resolve(modules[name]);
      if (pending[url]) return pending[url];
      return pending[url] = new Promise(function (resolve, reject) {
        function done() { resolve(name === "pdf.worker.js" ? global.pdfjsWorker : modules[name]); }
        if (typeof importScripts === "function") {
          try { importScripts(url); done(); } catch (e) { reject(e); }
        } else {
          var script = document.createElement("script");
          script.src = url;
          script.onload = done;
          script.onerror = function () { reject(new Error("Unable to load " + url)); };
          document.head.appendChild(script);
        }
      });
    }
  };
})(globalThis);

(function () {
"use strict";
function _defineProperty(e, r, t) { return (r = _toPropertyKey(r)) in e ? Object.defineProperty(e, r, { value: t, enumerable: !0, configurable: !0, writable: !0 }) : e[r] = t, e; }
function _toPropertyKey(t) { var i = _toPrimitive(t, "string"); return "symbol" == typeof i ? i : i + ""; }
function _toPrimitive(t, e) { if ("object" != typeof t && "function" != typeof t || !t) return t; for (var i, o, r = _toPrimitive.call, n = "undefined" != typeof Symbol && null != (i = t[Symbol.toPrimitive]), f = n ? 1 : 2; f--;) if ((n || "function" == typeof (i = "string" === e == !f ? t.valueOf : t.toString)) && ("object" != typeof (o = n ? r.call(i, t, e || "default") : r.call(i, t)) && "function" != typeof o || !o)) return o; throw new TypeError(n ? "@@toPrimitive must return a primitive value." : "Cannot convert object to primitive value"); }
function _classPrivateMethodInitSpec(e, a) { _checkPrivateRedeclaration(e, a), a.add(e); }
function _checkPrivateRedeclaration(e, t) { if (t.has(e)) throw new TypeError("Cannot initialize the same private elements twice on an object"); }
function _assertClassBrand(e, t, n) { if ("function" == typeof e ? e === t : e.has(t)) return arguments.length < 3 ? t : n; throw new TypeError("Private element is not present on this object"); }
/* Copyright 2012 Mozilla Foundation
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

const {
  makeSet,
  OPS
} = globalThis.pdfjsLib;
const opMap = Object.create(null);
for (const key in OPS) {
  opMap[OPS[key]] = key;
}
const FontInspector = function FontInspectorClosure() {
  let fonts;
  let active = false;
  const fontAttribute = "data-font-name";
  function removeSelection() {
    const divs = document.querySelectorAll(`span[${fontAttribute}]`);
    for (const div of divs) {
      div.className = "";
    }
  }
  function resetSelection() {
    const divs = document.querySelectorAll(`span[${fontAttribute}]`);
    for (const div of divs) {
      div.className = "debuggerHideText";
    }
  }
  function selectFont(fontName, show) {
    const divs = document.querySelectorAll(`span[${fontAttribute}=${fontName}]`);
    for (const div of divs) {
      div.className = show ? "debuggerShowText" : "debuggerHideText";
    }
  }
  function textLayerClick(e) {
    if (!e.target.dataset.fontName || e.target.tagName.toUpperCase() !== "SPAN") {
      return;
    }
    const fontName = e.target.dataset.fontName;
    const selects = document.getElementsByTagName("input");
    for (const select of selects) {
      if (select.dataset.fontName !== fontName) {
        continue;
      }
      select.checked = !select.checked;
      selectFont(fontName, select.checked);
      select.scrollIntoView();
    }
  }
  return {
    // Properties/functions needed by PDFBug.
    id: "FontInspector",
    name: "Font Inspector",
    panel: null,
    manager: null,
    init() {
      const panel = this.panel;
      const tmp = document.createElement("button");
      tmp.addEventListener("click", resetSelection);
      tmp.textContent = "Refresh";
      panel.append(tmp);
      fonts = document.createElement("div");
      panel.append(fonts);
    },
    cleanup() {
      fonts.textContent = "";
    },
    enabled: false,
    get active() {
      return active;
    },
    set active(value) {
      active = value;
      if (active) {
        document.body.addEventListener("click", textLayerClick, true);
        resetSelection();
      } else {
        document.body.removeEventListener("click", textLayerClick, true);
        removeSelection();
      }
    },
    // FontInspector specific functions.
    fontAdded(fontObj, url) {
      function properties(obj, list) {
        const moreInfo = document.createElement("table");
        for (const entry of list) {
          const tr = document.createElement("tr");
          const td1 = document.createElement("td");
          td1.textContent = entry;
          tr.append(td1);
          const td2 = document.createElement("td");
          td2.textContent = obj[entry].toString();
          tr.append(td2);
          moreInfo.append(tr);
        }
        return moreInfo;
      }
      const moreInfo = fontObj.css ? properties(fontObj, ["baseFontName"]) : properties(fontObj, ["name", "type"]);
      const fontName = fontObj.loadedName;
      const font = document.createElement("div");
      const name = document.createElement("span");
      name.textContent = fontName;
      let download;
      if (!fontObj.css) {
        download = document.createElement("a");
        if (url) {
          url = /url\(['"]?([^)"']+)/.exec(url);
          download.href = url[1];
        } else if (fontObj.data) {
          download.href = URL.createObjectURL(new Blob([fontObj.data], {
            type: fontObj.mimetype
          }));
        }
        download.textContent = "Download";
      }
      const logIt = document.createElement("a");
      logIt.href = "";
      logIt.textContent = "Log";
      logIt.addEventListener("click", function (event) {
        event.preventDefault();
        console.log(fontObj);
      });
      const select = document.createElement("input");
      select.setAttribute("type", "checkbox");
      select.dataset.fontName = fontName;
      select.addEventListener("click", function () {
        selectFont(fontName, select.checked);
      });
      if (download) {
        font.append(select, name, " ", download, " ", logIt, moreInfo);
      } else {
        font.append(select, name, " ", logIt, moreInfo);
      }
      fonts.append(font);
      // Somewhat of a hack, should probably add a hook for when the text layer
      // is done rendering.
      setTimeout(() => {
        if (this.active) {
          resetSelection();
        }
      }, 2000);
    }
  };
}();

// Manages all the page steppers.
const StepperManager = function StepperManagerClosure() {
  let steppers = [];
  let stepperDiv = null;
  let stepperControls = null;
  let stepperChooser = null;
  let breakPoints = Object.create(null);
  return {
    // Properties/functions needed by PDFBug.
    id: "Stepper",
    name: "Stepper",
    panel: null,
    manager: null,
    init() {
      const self = this;
      stepperControls = document.createElement("div");
      stepperChooser = document.createElement("select");
      stepperChooser.addEventListener("change", function (event) {
        self.selectStepper(this.value);
      });
      stepperControls.append(stepperChooser);
      stepperDiv = document.createElement("div");
      this.panel.append(stepperControls, stepperDiv);
      if (sessionStorage.getItem("pdfjsBreakPoints")) {
        breakPoints = JSON.parse(sessionStorage.getItem("pdfjsBreakPoints"));
      }
    },
    cleanup() {
      stepperChooser.textContent = "";
      stepperDiv.textContent = "";
      steppers = [];
    },
    enabled: false,
    active: false,
    // Stepper specific functions.
    create(pageIndex) {
      const pageContainer = document.querySelector(`#viewer div[data-page-number="${pageIndex + 1}"]`);
      const debug = document.createElement("div");
      debug.id = "stepper" + pageIndex;
      debug.hidden = true;
      debug.className = "stepper";
      stepperDiv.append(debug);
      const b = document.createElement("option");
      b.textContent = "Page " + (pageIndex + 1);
      b.value = pageIndex;
      stepperChooser.append(b);
      const initBreakPoints = breakPoints[pageIndex] || [];
      const stepper = new Stepper(debug, pageIndex, initBreakPoints, pageContainer);
      steppers.push(stepper);
      if (steppers.length === 1) {
        this.selectStepper(pageIndex, false);
      }
      return stepper;
    },
    selectStepper(pageIndex, selectPanel) {
      pageIndex |= 0;
      if (selectPanel) {
        this.manager.selectPanel(this);
      }
      for (const stepper of steppers) {
        stepper.panel.hidden = stepper.pageIndex !== pageIndex;
      }
      for (const option of stepperChooser.options) {
        option.selected = (option.value | 0) === pageIndex;
      }
    },
    saveBreakPoints(pageIndex, bps) {
      breakPoints[pageIndex] = bps;
      sessionStorage.setItem("pdfjsBreakPoints", JSON.stringify(breakPoints));
    }
  };
}();

// The stepper for each page's operatorList.
let Stepper = /*#__PURE__*/(() => {
  "use strict";

  var _Stepper_brand = /*#__PURE__*/new WeakSet();
  class Stepper {
    constructor(panel, pageIndex, initialBreakPoints, pageContainer) {
      // Shorter way to create element and optionally set textContent.
      _classPrivateMethodInitSpec(this, _Stepper_brand);
      this.panel = panel;
      this.breakPoint = 0;
      this.nextBreakPoint = null;
      this.pageIndex = pageIndex;
      this.breakPoints = initialBreakPoints;
      this.currentIdx = -1;
      this.operatorListIdx = 0;
      this.indentLevel = 0;
      this.operatorsGroups = null;
      this.pageContainer = pageContainer;
    }
    init(operatorList) {
      const panel = this.panel;
      const content = _assertClassBrand(_Stepper_brand, this, _c).call(this, "div", "c=continue, s=step");
      const showBoxesToggle = _assertClassBrand(_Stepper_brand, this, _c).call(this, "label", "Show bounding boxes");
      const showBoxesCheckbox = _assertClassBrand(_Stepper_brand, this, _c).call(this, "input");
      showBoxesCheckbox.type = "checkbox";
      showBoxesToggle.prepend(showBoxesCheckbox);
      content.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "br"), showBoxesToggle);
      const table = _assertClassBrand(_Stepper_brand, this, _c).call(this, "table");
      content.append(table);
      table.cellSpacing = 0;
      const headerRow = _assertClassBrand(_Stepper_brand, this, _c).call(this, "tr");
      table.append(headerRow);
      headerRow.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "th", "Break"), _assertClassBrand(_Stepper_brand, this, _c).call(this, "th", "Idx"), _assertClassBrand(_Stepper_brand, this, _c).call(this, "th", "fn"), _assertClassBrand(_Stepper_brand, this, _c).call(this, "th", "args"));
      panel.append(content);
      this.table = table;
      this.updateOperatorList(operatorList);
      const hoverStyle = _assertClassBrand(_Stepper_brand, this, _c).call(this, "style");
      this.hoverStyle = hoverStyle;
      content.prepend(hoverStyle);
      table.addEventListener("mouseover", _assertClassBrand(_Stepper_brand, this, _handleStepHover).bind(this));
      table.addEventListener("mouseleave", e => {
        hoverStyle.innerText = "";
      });
      showBoxesCheckbox.addEventListener("change", () => {
        this.pageContainer.classList.toggle("showDebugBoxes", showBoxesCheckbox.checked);
      });
    }
    updateOperatorList(operatorList) {
      const self = this;
      function cboxOnClick() {
        const x = +this.dataset.idx;
        if (this.checked) {
          self.breakPoints.push(x);
        } else {
          self.breakPoints.splice(self.breakPoints.indexOf(x), 1);
        }
        StepperManager.saveBreakPoints(self.pageIndex, self.breakPoints);
      }
      const MAX_OPERATORS_COUNT = 15000;
      if (this.operatorListIdx > MAX_OPERATORS_COUNT) {
        return;
      }
      const chunk = document.createDocumentFragment();
      const operatorsToDisplay = Math.min(MAX_OPERATORS_COUNT, operatorList.fnArray.length);
      for (let i = this.operatorListIdx; i < operatorsToDisplay; i++) {
        const line = _assertClassBrand(_Stepper_brand, this, _c).call(this, "tr");
        line.className = "line";
        line.dataset.idx = i;
        chunk.append(line);
        const checked = this.breakPoints.includes(i);
        const args = operatorList.argsArray[i] || [];
        const breakCell = _assertClassBrand(_Stepper_brand, this, _c).call(this, "td");
        const cbox = _assertClassBrand(_Stepper_brand, this, _c).call(this, "input");
        cbox.type = "checkbox";
        cbox.className = "points";
        cbox.checked = checked;
        cbox.dataset.idx = i;
        cbox.onclick = cboxOnClick;
        breakCell.append(cbox);
        line.append(breakCell, _assertClassBrand(_Stepper_brand, this, _c).call(this, "td", i.toString()));
        const fn = opMap[operatorList.fnArray[i]];
        let decArgs = args;
        if (fn === "showText") {
          const glyphs = args[0];
          const charCodeRow = _assertClassBrand(_Stepper_brand, this, _c).call(this, "tr");
          const fontCharRow = _assertClassBrand(_Stepper_brand, this, _c).call(this, "tr");
          const unicodeRow = _assertClassBrand(_Stepper_brand, this, _c).call(this, "tr");
          for (const glyph of glyphs) {
            if (typeof glyph === "object" && glyph !== null) {
              charCodeRow.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "td", glyph.originalCharCode));
              fontCharRow.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "td", glyph.fontChar));
              unicodeRow.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "td", glyph.unicode));
            } else {
              // null or number
              const advanceEl = _assertClassBrand(_Stepper_brand, this, _c).call(this, "td", glyph);
              advanceEl.classList.add("advance");
              charCodeRow.append(advanceEl);
              fontCharRow.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "td"));
              unicodeRow.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "td"));
            }
          }
          decArgs = _assertClassBrand(_Stepper_brand, this, _c).call(this, "td");
          const table = _assertClassBrand(_Stepper_brand, this, _c).call(this, "table");
          table.classList.add("showText");
          decArgs.append(table);
          table.append(charCodeRow, fontCharRow, unicodeRow);
        } else if (fn === "constructPath") {
          const [op, [path], minMax] = args;
          decArgs = _assertClassBrand(_Stepper_brand, this, _c).call(this, "td");
          decArgs.append(JSON.stringify(_assertClassBrand(_Stepper_brand, this, _simplifyArgs).call(this, path)));
          decArgs.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "br"));
          decArgs.append(`minMax: ${JSON.stringify(_assertClassBrand(_Stepper_brand, this, _simplifyArgs).call(this, minMax))}`);
          decArgs.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "br"));
          decArgs.append(`→ ${opMap[op]}`);
        } else if (fn === "restore" && this.indentLevel > 0) {
          this.indentLevel--;
        }
        line.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "td", " ".repeat(this.indentLevel * 2) + fn));
        if (fn === "save") {
          this.indentLevel++;
        }
        if (decArgs instanceof HTMLElement) {
          line.append(decArgs);
        } else {
          line.append(_assertClassBrand(_Stepper_brand, this, _c).call(this, "td", JSON.stringify(_assertClassBrand(_Stepper_brand, this, _simplifyArgs).call(this, decArgs))));
        }
      }
      if (operatorsToDisplay < operatorList.fnArray.length) {
        const lastCell = _assertClassBrand(_Stepper_brand, this, _c).call(this, "td", "...");
        lastCell.colspan = 4;
        chunk.append(lastCell);
      }
      this.operatorListIdx = operatorList.fnArray.length;
      this.table.append(chunk);
    }
    setOperatorBBoxes(bboxes, metadata) {
      let boxesContainer = this.pageContainer.querySelector(".pdfBugGroupsLayer");
      if (!boxesContainer) {
        boxesContainer = _assertClassBrand(_Stepper_brand, this, _c).call(this, "div");
        boxesContainer.classList.add("pdfBugGroupsLayer");
        this.pageContainer.append(boxesContainer);
        boxesContainer.addEventListener("click", _assertClassBrand(_Stepper_brand, this, _handleDebugBoxClick).bind(this));
        boxesContainer.addEventListener("mouseover", _assertClassBrand(_Stepper_brand, this, _handleDebugBoxHover).bind(this));
      }
      boxesContainer.innerHTML = "";
      const dependents = new Map();
      for (const [dependentIdx, {
        dependencies: ownDependencies
      }] of metadata) {
        for (const dependencyIdx of ownDependencies) {
          dependents.getOrInsertComputed(dependencyIdx, makeSet).add(dependentIdx);
        }
      }
      const groups = Array.from({
        length: bboxes.length
      }, (_, i) => {
        var _metadata$get$depende, _metadata$get, _dependents$get, _metadata$get$isRende, _metadata$get2;
        let minX = null;
        let minY = null;
        let maxX = null;
        let maxY = null;
        if (!bboxes.isEmpty(i)) {
          minX = bboxes.minX(i);
          minY = bboxes.minY(i);
          maxX = bboxes.maxX(i);
          maxY = bboxes.maxY(i);
        }
        return {
          minX,
          minY,
          maxX,
          maxY,
          dependencies: Array.from((_metadata$get$depende = (_metadata$get = metadata.get(i)) === null || _metadata$get === void 0 ? void 0 : _metadata$get.dependencies) !== null && _metadata$get$depende !== void 0 ? _metadata$get$depende : []).sort(),
          dependents: Array.from((_dependents$get = dependents.get(i)) !== null && _dependents$get !== void 0 ? _dependents$get : []).sort(),
          isRenderingOperation: (_metadata$get$isRende = (_metadata$get2 = metadata.get(i)) === null || _metadata$get2 === void 0 ? void 0 : _metadata$get2.isRenderingOperation) !== null && _metadata$get$isRende !== void 0 ? _metadata$get$isRende : false,
          idx: i
        };
      });
      this.operatorsGroups = groups;
      const operatorsGroupsByZindex = groups.toSorted((a, b) => {
        if (a.minX === null) {
          return b.minX === null ? 0 : 1;
        }
        if (b.minX === null) {
          return -1;
        }
        const diffs = [a.minY - b.minY, a.minX - b.minX, b.maxY - a.maxY, b.maxX - a.maxX];
        for (const diff of diffs) {
          if (Math.abs(diff) > 0.01) {
            return Math.sign(diff);
          }
        }
        for (const diff of diffs) {
          if (Math.abs(diff) > 0.0001) {
            return Math.sign(diff);
          }
        }
        return 0;
      });
      for (const group of operatorsGroupsByZindex) {
        if (group.minX !== null) {
          const el = _assertClassBrand(_Stepper_brand, this, _c).call(this, "div");
          el.style.left = `${group.minX * 100}%`;
          el.style.top = `${group.minY * 100}%`;
          el.style.width = `${(group.maxX - group.minX) * 100}%`;
          el.style.height = `${(group.maxY - group.minY) * 100}%`;
          el.dataset.idx = group.idx;
          boxesContainer.append(el);
        }
      }
    }
    getNextBreakPoint() {
      var _this$breakPoints$fin;
      this.breakPoints.sort((a, b) => a - b);
      return (_this$breakPoints$fin = this.breakPoints.find(idx => idx > this.currentIdx)) !== null && _this$breakPoints$fin !== void 0 ? _this$breakPoints$fin : null;
    }
    breakIt(idx, callback) {
      StepperManager.selectStepper(this.pageIndex, true);
      this.currentIdx = idx;
      const listener = evt => {
        switch (evt.keyCode) {
          case 83:
            // step
            document.removeEventListener("keydown", listener);
            this.nextBreakPoint = this.currentIdx + 1;
            this.goTo(-1);
            callback();
            break;
          case 67:
            // continue
            document.removeEventListener("keydown", listener);
            this.nextBreakPoint = this.getNextBreakPoint();
            this.goTo(-1);
            callback();
            break;
        }
      };
      document.addEventListener("keydown", listener);
      this.goTo(idx);
    }
    shouldSkip(idx) {
      return false;
    }
    goTo(idx) {
      const allRows = this.panel.getElementsByClassName("line");
      for (const row of allRows) {
        if ((row.dataset.idx | 0) === idx) {
          row.style.backgroundColor = "rgb(251,250,207)";
          row.scrollIntoView();
        } else {
          row.style.backgroundColor = null;
        }
      }
    }
  }
  function _c(tag, textContent) {
    const d = document.createElement(tag);
    if (textContent) {
      d.textContent = textContent;
    }
    return d;
  }
  function _simplifyArgs(args) {
    if (typeof args === "string") {
      const MAX_STRING_LENGTH = 75;
      return args.length <= MAX_STRING_LENGTH ? args : args.substring(0, MAX_STRING_LENGTH) + "...";
    }
    if (typeof args !== "object" || args === null) {
      return args;
    }
    if ("length" in args) {
      // array
      const MAX_ITEMS = 10,
        simpleArgs = [];
      let i, ii;
      for (i = 0, ii = Math.min(MAX_ITEMS, args.length); i < ii; i++) {
        simpleArgs.push(_assertClassBrand(_Stepper_brand, this, _simplifyArgs).call(this, args[i]));
      }
      if (i < args.length) {
        simpleArgs.push("...");
      }
      return simpleArgs;
    }
    const simpleObj = {};
    for (const key in args) {
      simpleObj[key] = _assertClassBrand(_Stepper_brand, this, _simplifyArgs).call(this, args[key]);
    }
    return simpleObj;
  }
  function _handleStepHover(e) {
    const tr = e.target.closest("tr");
    if (!tr || tr.dataset.idx === undefined) {
      return;
    }
    const index = +tr.dataset.idx;
    _assertClassBrand(_Stepper_brand, this, _highlightStepsGroup).call(this, index);
  }
  function _handleDebugBoxHover(e) {
    if (e.target.dataset.idx === undefined) {
      return;
    }
    const idx = Number(e.target.dataset.idx);
    _assertClassBrand(_Stepper_brand, this, _highlightStepsGroup).call(this, idx);
  }
  function _handleDebugBoxClick(e) {
    if (e.target.dataset.idx === undefined) {
      return;
    }
    const idx = Number(e.target.dataset.idx);
    this.table.childNodes[idx].scrollIntoView();
  }
  function _highlightStepsGroup(index) {
    var _this$operatorsGroups;
    const group = (_this$operatorsGroups = this.operatorsGroups) === null || _this$operatorsGroups === void 0 ? void 0 : _this$operatorsGroups[index];
    if (!group) {
      return;
    }
    const renderingColor = `rgba(0, 0, 0, 0.1)`;
    const dependencyColor = `rgba(0, 255, 255, 0.1)`;
    const dependentColor = `rgba(255, 0, 0, 0.1)`;
    const solid = color => `background-color: ${color}`;
    // Used for operations that have an empty bounding box
    const striped = color => `
      background-image: repeating-linear-gradient(
        -45deg,
        white,
        white 10px,
        ${color} 10px,
        ${color} 20px
      )
    `;
    const select = idx => `#${this.panel.id} tr[data-idx="${idx}"]`;
    const selectN = idxs => idxs.length === 0 ? "q:not(q)" : idxs.map(select).join(", ");
    const isEmpty = idx => !this.operatorsGroups[idx] || this.operatorsGroups[idx].minX === null;
    const selfColor = group.isRenderingOperation ? renderingColor : dependentColor;
    this.hoverStyle.innerText = `${select(index)} {
      ${group.minX === null ? striped(selfColor) : solid(selfColor)}
    }`;
    if (group.dependencies.length > 0) {
      this.hoverStyle.innerText += `
        ${selectN(group.dependencies.filter(idx => !isEmpty(idx)))} {
          ${solid(dependencyColor)}
        }
        ${selectN(group.dependencies.filter(isEmpty))} {
          ${striped(dependencyColor)}
        }`;
    }
    if (group.dependents.length > 0) {
      this.hoverStyle.innerText += `
        ${selectN(group.dependents.filter(idx => !isEmpty(idx)))} {
          ${solid(dependentColor)}
        }
        ${selectN(group.dependents.filter(isEmpty))} {
          ${striped(dependentColor)}
        }`;
    }
    this.hoverStyle.innerText += `
      #viewer [data-page-number="${this.pageIndex + 1}"] .pdfBugGroupsLayer [data-idx="${index}"] {
        background-color: var(--hover-background-color);
        outline-style: var(--hover-outline-style);
      }
    `;
  }
  return Stepper;
})();
const Stats = function () {
  let stats = [];
  function clear(node) {
    node.textContent = ""; // Remove any `node` contents from the DOM.
  }
  return {
    // Properties/functions needed by PDFBug.
    id: "Stats",
    name: "Stats",
    panel: null,
    manager: null,
    init() {},
    enabled: false,
    active: false,
    // Stats specific functions.
    add(pageNumber, stat) {
      if (!stat) {
        return;
      }
      const statsIndex = stats.findIndex(s => s.pageNumber === pageNumber);
      if (statsIndex !== -1) {
        stats[statsIndex].div.remove();
        stats.splice(statsIndex, 1);
      }
      const wrapper = document.createElement("div");
      wrapper.className = "stats";
      const title = document.createElement("div");
      title.className = "title";
      title.textContent = "Page: " + pageNumber;
      const statsDiv = document.createElement("div");
      statsDiv.textContent = stat.toString();
      wrapper.append(title, statsDiv);
      stats.push({
        pageNumber,
        div: wrapper
      });
      stats.sort((a, b) => a.pageNumber - b.pageNumber);
      clear(this.panel);
      for (const entry of stats) {
        this.panel.append(entry.div);
      }
    },
    cleanup() {
      stats = [];
      clear(this.panel);
    }
  };
}();

// Manages all the debugging tools.
class PDFBug {
  static enable(ids) {
    const all = ids.length === 1 && ids[0] === "all";
    const tools = this.tools;
    for (const tool of tools) {
      if (all || ids.includes(tool.id)) {
        tool.enabled = true;
      }
    }
    if (!all) {
      // Sort the tools by the order they are enabled.
      tools.sort(function (a, b) {
        let indexA = ids.indexOf(a.id);
        indexA = indexA < 0 ? tools.length : indexA;
        let indexB = ids.indexOf(b.id);
        indexB = indexB < 0 ? tools.length : indexB;
        return indexA - indexB;
      });
    }
  }
  static init(container, ids) {
    this.loadCSS();
    this.enable(ids);
    /*
     * Basic Layout:
     * PDFBug
     *  Controls
     *  Panels
     *    Panel
     *    Panel
     *    ...
     */
    const ui = document.createElement("div");
    ui.id = "PDFBug";
    const controls = document.createElement("div");
    controls.setAttribute("class", "controls");
    ui.append(controls);
    const panels = document.createElement("div");
    panels.setAttribute("class", "panels");
    ui.append(panels);
    container.append(ui);
    container.style.right = "var(--panel-width)";

    // Initialize all the debugging tools.
    for (const tool of this.tools) {
      const panel = document.createElement("div");
      const panelButton = document.createElement("button");
      panelButton.textContent = tool.name;
      panelButton.addEventListener("click", event => {
        event.preventDefault();
        this.selectPanel(tool);
      });
      controls.append(panelButton);
      panels.append(panel);
      tool.panel = panel;
      tool.manager = this;
      if (tool.enabled) {
        tool.init();
      } else {
        panel.textContent = `${tool.name} is disabled. To enable add "${tool.id}" to ` + "the pdfBug parameter and refresh (separate multiple by commas).";
      }
      _assertClassBrand(PDFBug, this, _buttons)._.push(panelButton);
    }
    this.selectPanel(0);
  }
  static loadCSS() {
    const url = "resource://pdf.js/web/debugger.js";
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = url.replace(/\.js$/, ".css");
    document.head.append(link);
  }
  static cleanup() {
    for (const tool of this.tools) {
      if (tool.enabled) {
        tool.cleanup();
      }
    }
  }
  static selectPanel(index) {
    if (typeof index !== "number") {
      index = this.tools.indexOf(index);
    }
    if (index === _assertClassBrand(PDFBug, this, _activePanel)._) {
      return;
    }
    _activePanel._ = _assertClassBrand(PDFBug, this, index);
    for (const [j, tool] of this.tools.entries()) {
      const isActive = j === index;
      _assertClassBrand(PDFBug, this, _buttons)._[j].classList.toggle("active", isActive);
      tool.active = isActive;
      tool.panel.hidden = !isActive;
    }
  }
}
var _buttons = {
  _: []
};
var _activePanel = {
  _: null
};
_defineProperty(PDFBug, "tools", [FontInspector, StepperManager, Stats]);
globalThis.FontInspector = FontInspector;
globalThis.StepperManager = StepperManager;
globalThis.Stats = Stats;
globalThis.BasiliskPDFJS.modules["debugger.js"] = {
  PDFBug
};
})();
