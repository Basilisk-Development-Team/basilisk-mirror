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
