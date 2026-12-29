/* Privileged harness, loaded only by tests/run.py in a disposable profile. */
(function () {
  const { classes: Cc, interfaces: Ci, utils: Cu } = Components;
  const config = PDFJS_TEST_CONFIG;
  const report = result => dump("PDFJS_TEST_RESULT " + JSON.stringify(result) + "\n");
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(predicate, message) {
    for (let i = 0; i < 300; i++) {
      if (await predicate()) return;
      await delay(100);
    }
    throw new Error("Timed out: " + message);
  }
  function screenshot(w) {
    const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = w.innerWidth; canvas.height = w.innerHeight;
    canvas.getContext("2d").drawWindow(w, 0, 0, w.innerWidth, w.innerHeight, "white");
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(config.screenshot);
    const stream = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(Ci.nsIFileOutputStream);
    stream.init(file, 0x02 | 0x08 | 0x20, 384, 0);
    const data = atob(canvas.toDataURL("image/png").split(",")[1]);
    stream.write(data, data.length); stream.close();
  }
  const handler = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
  handler.setSubstitution("pdf.js", Services.io.newURI(config.content, null, null));
  handler.setSubstitution("pdfjs-tests", Services.io.newURI(config.tests, null, null));
  Services.console.registerListener({ observe(message) {
    if (/pdf\.js|pdfjs|viewer\.js|basiliskcom/i.test(message.message)) {
      dump("PDFJS_TEST_CONSOLE " + message.message + "\n");
    }
  }});
  async function open(url) {
    const tab = gBrowser.addTab(url);
    gBrowser.selectedTab = tab;
    await until(() => {
      const w = tab.linkedBrowser.contentWindow.wrappedJSObject;
      const app = w.PDFViewerApplication;
      return app?.pdfDocument && app.pdfViewer.getPageView(0)?.renderingState === 3;
    }, "loading " + url);
    return { tab, w: tab.linkedBrowser.contentWindow.wrappedJSObject };
  }
  (async function () {
    const { tab, w } = await open(config.base + "/sample.pdf");
    screenshot(w);
    w.PDFJS_TEST_BASE = config.base;
    w.PDFJS_TEST_FILTER = config.filter;
    await new Promise(resolve => {
      w.addEventListener("pdfjs-test-result", event => report(JSON.parse(event.detail)));
      w.addEventListener("pdfjs-test-done", resolve, false);
      const script = w.document.createElement("script");
      script.src = "resource://pdfjs-tests/runtime.js";
      w.document.head.appendChild(script);
    });
    if (!config.filter || /download/.test(config.filter)) {
      const mime = Cc["@mozilla.org/mime;1"].getService(Ci.nsIMIMEService)
        .getFromTypeAndExtension("application/pdf", "pdf");
      const handlers = Cc["@mozilla.org/uriloader/handler-service;1"].getService(Ci.nsIHandlerService);
      const previousAction = mime.preferredAction;
      const previousAsk = mime.alwaysAskBeforeHandling;
      try {
        mime.preferredAction = Ci.nsIHandlerInfo.saveToDisk;
        mime.alwaysAskBeforeHandling = false;
        handlers.store(mime);
        const { Downloads } = Cu.import("resource://gre/modules/Downloads.jsm", {});
        const list = await Downloads.getList(Downloads.ALL);
        await w.PDFViewerApplication.download();
        await until(async () => (await list.getAll()).some(download =>
          download.succeeded && download.target.path.startsWith(config.downloads)
        ), "native PDF download");
        const download = (await list.getAll()).find(item => item.succeeded);
        const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
        file.initWithPath(download.target.path);
        if (file.fileSize !== config.length) throw new Error("Downloaded PDF length differs");
        report({ name: "native PDF download", pass: true });
      } catch (error) { report({ name: "native PDF download", pass: false, error: String(error) }); }
      finally {
        mime.preferredAction = previousAction;
        mime.alwaysAskBeforeHandling = previousAsk;
        handlers.store(mime);
      }
    }
    gBrowser.removeTab(tab);
    if (!config.filter) {
      for (const [name, url] of [
        ["local PDF", config.local],
        ["range loading", config.base + "/range.pdf#disableStream=true"],
        ["progressive loading", config.base + "/slow.pdf"],
        ["fully buffered loading", config.base + "/sample.pdf#disableRange=true&disableStream=true"],
        ["PDF URL containing a file query", config.base + "/sample.pdf?file=unrelated.pdf"]
      ]) {
        let opened;
        try {
          opened = await open(url);
          const app = opened.w.PDFViewerApplication;
          const { length } = await app.pdfDocument.getDownloadInfo();
          if (app.pagesCount !== 14 || length !== config.length) throw new Error("Incomplete PDF");
          if (!(app.pdfLoadingTask._worker.port instanceof opened.w.Worker)) throw new Error("Worker unavailable");
          report({ name, pass: true });
        } catch (error) { report({ name, pass: false, error: String(error) }); }
        finally { if (opened) gBrowser.removeTab(opened.tab); }
      }
    }
    dump("PDFJS_TEST_DONE\n");
  })().catch(error => report({ name: "browser harness", pass: false, error: String(error) + "\n" + error.stack }))
    .then(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit));
})();
