// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.
(function () {
  "use strict";

  if (!window.PDFViewerApplication || !window.PDFViewerApplicationOptions ||
      !window.pdfjsLib) {
    return;
  }

  var pdfjsLib = window.pdfjsLib;
  var BaseExternalServices = window.PDFViewerApplication.externalServices.constructor;

  var FirefoxCom = function FirefoxComClosure() {
    return {
      requestSync: function (action, data) {
        var request = document.createTextNode("");
        document.documentElement.appendChild(request);
        var sender = document.createEvent("CustomEvent");
        sender.initCustomEvent("pdf.js.message", true, false, {
          action: action,
          data: data,
          sync: true
        });
        request.dispatchEvent(sender);
        var response = sender.detail.response;
        document.documentElement.removeChild(request);
        return response;
      },

      request: function (action, data, callback) {
        var request = document.createTextNode("");

        if (callback) {
          document.addEventListener("pdf.js.response", function listener(event) {
            var node = event.target;
            if (node !== request) {
              return;
            }
            var response = event.detail.response;
            document.documentElement.removeChild(node);
            document.removeEventListener("pdf.js.response", listener);
            return callback(response);
          });
        }

        document.documentElement.appendChild(request);
        var sender = document.createEvent("CustomEvent");
        sender.initCustomEvent("pdf.js.message", true, false, {
          action: action,
          data: data,
          sync: false,
          responseExpected: !!callback
        });
        return request.dispatchEvent(sender);
      }
    };
  }();

  class FirefoxComDataRangeTransport extends pdfjsLib.PDFDataRangeTransport {
    constructor(length, initialData, progressiveDone, filename) {
      super(length, initialData, progressiveDone, filename);
    }

    requestDataRange(begin, end) {
      FirefoxCom.request("requestDataRange", {
        begin: begin,
        end: end
      });
    }

    abort() {
      FirefoxCom.requestSync("abortLoading", null);
    }
  }

  class BasiliskExternalServices extends BaseExternalServices {
    updateFindControlState(data) {
      FirefoxCom.request("updateFindControlState", data);
    }

    updateFindMatchesCount(data) {
      FirefoxCom.request("updateFindMatchesCount", data);
    }

    updateEditorStates(data) {
      // No-op: avoid throwing in DefaultExternalServices.
    }

    reportTelemetry(data) {
      // No-op for Basilisk.
    }

    initPassiveLoading(callbacks) {
      var pdfDataRangeTransport = null;

      window.addEventListener("message", function windowMessage(event) {
        if (event.source !== null) {
          return;
        }

        var args = event.data;
        if (!args || typeof args !== "object" || !("pdfjsLoadAction" in args)) {
          return;
        }

        switch (args.pdfjsLoadAction) {
          case "supportsRangedLoading":
            if (args.data && !args.rangeEnabled && !args.streamingEnabled) {
              callbacks.onOpenWithData(args.data, args.filename);
              break;
            }
            pdfDataRangeTransport = new FirefoxComDataRangeTransport(
              args.length,
              args.data,
              args.progressiveDone,
              args.filename
            );
            callbacks.onOpenWithTransport(args.pdfUrl, args.length, pdfDataRangeTransport);
            break;
          case "range":
            if (pdfDataRangeTransport) {
              pdfDataRangeTransport.onDataRange(args.begin, args.chunk);
            }
            break;
          case "rangeProgress":
            // PDF.js 6 reports progress from received chunks itself.
            break;
          case "progressiveRead":
            if (pdfDataRangeTransport) {
              pdfDataRangeTransport.onDataProgressiveRead(args.chunk);
            }
            break;
          case "progressiveDone":
            if (pdfDataRangeTransport) {
              pdfDataRangeTransport.onDataProgressiveDone();
            }
            break;
          case "progress":
            callbacks.onProgress(args.loaded, args.total);
            break;
          case "complete":
            if (!args.data) {
              callbacks.onError(args.errorCode);
              break;
            }
            callbacks.onOpenWithData(args.data, args.filename);
            break;
        }
      });

      FirefoxCom.requestSync("initPassiveLoading", null);
    }

    get supportsIntegratedFind() {
      var support = false;
      try {
        support = !!FirefoxCom.requestSync("supportsIntegratedFind", null);
      } catch (e) {}
      return support;
    }

    get supportsDocumentFonts() {
      var support = true;
      try {
        support = FirefoxCom.requestSync("supportsDocumentFonts", null) !== false;
      } catch (e) {}
      return support;
    }

    get supportedMouseWheelZoomModifierKeys() {
      var support = {
        ctrlKey: true,
        metaKey: true
      };
      try {
        support = FirefoxCom.requestSync("supportedMouseWheelZoomModifierKeys", null) || support;
      } catch (e) {}
      return support;
    }
  }

  Object.defineProperty(window.PDFViewerApplication, "externalServices", {
    value: new BasiliskExternalServices(), configurable: true
  });

  window.PDFViewerApplication.initPassiveLoading = function () {
    var self = this;
    this.externalServices.initPassiveLoading({
      onOpenWithTransport: function (url, length, transport) {
        self.open({
          url: url,
          originalUrl: url,
          length: length,
          range: transport
        });
      },
      onOpenWithData: function (data, filename) {
        self.setTitleUsingUrl(document.location.href);
        self.open({
          data: data,
          filename: filename,
          url: document.location.href,
          originalUrl: document.location.href
        });
      },
      onOpenWithURL: function (url, length, originalUrl) {
        var args = {
          url: url
        };
        if (originalUrl) {
          args.originalUrl = originalUrl;
        }
        if (length !== undefined) {
          args.length = length;
        }
        self.open(args);
      },
      onError: function (err) {
        self._documentError("pdfjs-loading-error", {
          message: err && err.message ? err.message : err
        });
      },
      onProgress: function (loaded, total) {
        self.progress(total > 0 ? Math.round(loaded / total * 100) : NaN);
      }
    });
  };

  function wireIntegratedFind() {
    var app = window.PDFViewerApplication;
    if (!app || !app.supportsIntegratedFind || !app.eventBus ||
        app._basiliskIntegratedFindWired) {
      return;
    }
    app._basiliskIntegratedFindWired = true;

    var findEventTypes = {
      find: "",
      findagain: "again",
      findhighlightallchange: "highlightallchange",
      findcasesensitivitychange: "casesensitivitychange"
    };

    Object.keys(findEventTypes).forEach(function (eventName) {
      window.addEventListener(eventName, function (event) {
        var detail = event.detail || {};
        app.eventBus.dispatch("find", {
          source: window,
          type: findEventTypes[eventName],
          query: detail.query || "",
          caseSensitive: !!detail.caseSensitive,
          entireWord: !!detail.entireWord,
          highlightAll: !!detail.highlightAll,
          findPrevious: !!detail.findPrevious,
          matchDiacritics: false
        });
        event.preventDefault();
      });
    });

    window.addEventListener("keydown", function (event) {
      if (event.defaultPrevented || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || event.keyCode !== 70) {
        return;
      }
      FirefoxCom.request("openFindBar", null);
      event.preventDefault();
    }, true);
  }

  var originalOpen = window.PDFViewerApplication.open;
  window.PDFViewerApplication.open = function (args) {
    var nextArgs = null;
    if (typeof args === "string") {
      nextArgs = { url: args };
    } else if (args && args.byteLength) {
      nextArgs = { data: args };
    } else if (args && typeof args === "object") {
      nextArgs = Object.assign({}, args);
    } else {
      nextArgs = {};
    }
    nextArgs.isEvalSupported = false;
    nextArgs.enableScripting = false;
    nextArgs.enableXfa = false;
    return originalOpen.call(this, nextArgs);
  };

  var originalRun = window.PDFViewerApplication.run;
  window.PDFViewerApplication.run = async function (config) {
    window.PDFViewerApplicationOptions.set("defaultUrl", "");
    window.PDFViewerApplicationOptions.set("isEvalSupported", false);
    window.PDFViewerApplicationOptions.set("enableScripting", false);
    window.PDFViewerApplicationOptions.set("enableXfa", false);
    var options = window.PDFViewerApplicationOptions;
    options.set("isOffscreenCanvasSupported", false);
    options.set("disableWorkerRendering", true);
    options.set("enableWebGPU", false);
    options.set("supportsIntegratedFind", this.externalServices.supportsIntegratedFind);
    options.set("supportsDocumentFonts", this.externalServices.supportsDocumentFonts);
    var zoomKeys = this.externalServices.supportedMouseWheelZoomModifierKeys;
    options.set("supportsMouseWheelZoomCtrlKey", zoomKeys.ctrlKey);
    options.set("supportsMouseWheelZoomMetaKey", zoomKeys.metaKey);
    await originalRun.call(this, config);
    wireIntegratedFind();
    if (this.downloadManager) {
      this.downloadManager._getOpenDataUrl = function (blobUrl, filename, dest) {
        return "resource://pdf.js/web/viewer.html?file=" +
          encodeURIComponent(blobUrl + "#" + filename) +
          (dest ? "#" + encodeURIComponent(dest) : "");
      };
    }
    if (location.protocol !== "resource:" && this.downloadManager) {
      this.downloadManager._triggerDownload = function (blobUrl, originalUrl, filename, isAttachment) {
        FirefoxCom.request("download", {
          blobUrl: blobUrl,
          originalUrl: originalUrl || document.location.href,
          filename: filename,
          isAttachment: !!isAttachment
        }, function () {
          if (blobUrl) URL.revokeObjectURL(blobUrl);
        });
      };
    }
    if (location.protocol !== "resource:" || !/(?:^|[?&])file=/.test(document.location.search)) {
      this.initPassiveLoading();
    }
  };
})();
