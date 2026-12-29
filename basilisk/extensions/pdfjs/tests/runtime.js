/* Run inside the viewer by the isolated Basilisk runtime harness. MPL-2.0. */
(async function () {
  const app = window.PDFViewerApplication;
  const lib = window.pdfjsLib;
  const options = window.PDFViewerApplicationOptions;
  const results = [];
  function report(name, error) {
    results.push({ name, pass: !error, error: error && String(error) + "\n" + (error.stack || "") });
    window.dispatchEvent(new CustomEvent("pdfjs-test-result", { detail: JSON.stringify(results[results.length - 1]) }));
  }
  function assert(condition, message) { if (!condition) throw new Error(message); }
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(predicate, message) {
    for (let n = 0; n < 100; n++) { if (predicate()) return; await delay(100); }
    throw new Error("Timed out: " + message);
  }
  async function editorLayer() {
    await until(() => app.pdfViewer.getPageView(0)?.annotationEditorLayer?.annotationEditorLayer &&
      app.pdfViewer.getPageView(0).renderingState === 3, "ready annotation editor layer");
    return app.pdfViewer.getPageView(0).annotationEditorLayer.annotationEditorLayer;
  }
  async function changeMode(mode) {
    if (app.pdfViewer.annotationEditorMode === mode) return;
    let listener;
    const ready = new Promise(resolve => {
      listener = event => { if (event.mode === mode) resolve(); };
      app.eventBus.on("annotationeditormodechanged", listener);
    });
    try {
      app.pdfViewer.annotationEditorMode = { mode };
      await Promise.race([ready, delay(10000).then(() => { throw new Error("Editor mode did not change"); })]);
    } finally { app.eventBus.off("annotationeditormodechanged", listener); }
  }
  async function test(name, callback) {
    if (window.PDFJS_TEST_FILTER && !new RegExp(window.PDFJS_TEST_FILTER).test(name)) return;
    try { await callback(); report(name); } catch (error) { report(name, error); }
  }
  function params(url) {
    return Object.assign(options.getAll(4), { url, enableXfa: false,
      isOffscreenCanvasSupported: false, disableWorkerRendering: true,
      enableWebGPU: false, cMapUrl: "resource://pdf.js/web/cmaps/",
      standardFontDataUrl: "resource://pdf.js/web/standard_fonts/",
      wasmUrl: "resource://pdf.js/web/wasm/", iccUrl: "resource://pdf.js/web/iccs/" });
  }
  await test("Blob byte and text readers", async () => {
    const blob = new Blob(["Basilisk 世界"]);
    assert(await blob.text() === "Basilisk 世界", "UTF-8 Blob text");
    assert(new TextDecoder().decode(await blob.bytes()) === "Basilisk 世界", "Blob bytes");
    assert((await blob.arrayBuffer()).byteLength === blob.size, "Blob array buffer");
  });
  await test("abortable listener cleanup and duplicate registrations", async () => {
    const target = new EventTarget(), first = new AbortController(), second = new AbortController();
    let calls = 0;
    const listener = () => calls++;
    target.addEventListener("test", listener, {signal: first.signal});
    target.addEventListener("test", listener, {signal: second.signal});
    second.abort(); target.dispatchEvent(new Event("test"));
    assert(calls === 1, "Duplicate registration retains the original signal");
    first.abort(); target.dispatchEvent(new Event("test"));
    assert(calls === 1, "Aborted listener removed");
    target.addEventListener("test", listener, {once: true});
    target.dispatchEvent(new Event("test")); target.dispatchEvent(new Event("test"));
    assert(calls === 2, "Once listener removed");
    target.addEventListener("test", listener); target.removeEventListener("test", listener);
    target.dispatchEvent(new Event("test")); assert(calls === 2, "Explicit removal");
    const a = new AbortController(), b = new AbortController();
    const combined = AbortSignal.any([a.signal, b.signal]);
    b.abort("reason"); assert(combined.aborted && combined.reason === "reason", "Combined abort reason");
  });
  await test("latest version, real worker, security restrictions", async () => {
    assert(lib.version === "6.5.438", lib.version);
    assert(app.pdfLoadingTask._worker.port instanceof Worker, "Must use a real worker");
    options.set("enableScripting", true);
    options.set("enableXfa", true);
    assert(options.get("enableScripting") === false, "Scripting must stay disabled");
    assert(options.get("enableXfa") === false, "XFA must stay disabled");
    assert(app.pdfDocument.loadingParams.enableXfa === false, "XFA API restriction");
  });
  await test("text extraction and integrated find", async () => {
    const text = await (await app.pdfDocument.getPage(1)).getTextContent();
    assert(text.items.some(item => /Trace/.test(item.str)), "Extracted page text");
    window.dispatchEvent(new CustomEvent("find", { detail: {query: "Trace", highlightAll: true} }));
    await until(() => app.findController.pageMatches.some(matches => matches.length), "find matches");
  });
  await test("zoom, rotation, page navigation", async () => {
    app.pdfViewer.currentScaleValue = "page-fit";
    app.rotatePages(90);
    app.page = 2;
    await until(() => app.pdfViewer.getPageView(1).renderingState === 3, "rotated page render");
    assert(app.pdfViewer.pagesRotation === 90, "rotation");
    app.rotatePages(-90); app.page = 1;
  });
  await test("fullscreen presentation and exit", async () => {
    assert(await app.pdfPresentationMode.request(), "Presentation request accepted");
    await until(() => app.pdfViewer.isInPresentationMode, "presentation mode");
    document.exitFullscreen();
    await until(() => !app.pdfViewer.isInPresentationMode, "presentation exit");
    assert(!document.fullscreenElement, "Fullscreen exited");
    await delay(200); // Let the native fullscreen resize finish before UI tests.
    await until(() => app.pdfViewer.getPageView(0)?.renderingState === 3, "page after fullscreen exit");
  });
  await test("document properties dialog", async () => {
    await app.pdfDocumentProperties.open();
    assert(document.getElementById("documentPropertiesDialog").open, "Dialog visible");
    app.pdfDocumentProperties.close();
  });
  await test("print layout and cleanup", async () => {
    await app.pdfViewer.pagesPromise;
    app.beforePrint();
    assert(app.printService, "Print service created");
    try { await app.printService.renderPages();
    assert(document.querySelectorAll("#printContainer img").length === app.pagesCount, "All print pages rendered");
    } finally { app.afterPrint(); }
    assert(!app.printService, "Print service destroyed");
  });
  await test("localized Fluent strings and RTL direction", async () => {
    const previous = options.get("localeProperties");
    try {
      options.set("localeProperties", { lang: "de" });
      let l10n = await app.externalServices.createL10n();
      assert(await l10n.get("pdfjs-next-button-label") === "Vor", "German localization");
      await l10n.destroy();
      options.set("localeProperties", { lang: "ar" });
      l10n = await app.externalServices.createL10n();
      assert(l10n.getDirection() === "rtl", "Arabic direction");
      assert(await l10n.get("pdfjs-next-button-label") === "التالية", "Arabic localization");
      await l10n.destroy();
    } finally { options.set("localeProperties", previous); }
  });
  await test("thumbnail sidebar and scroll/spread modes", async () => {
    app.viewsManager.open();
    await until(() => app.viewsManager.isOpen, "sidebar open");
    await until(() => app.pdfThumbnailViewer.getThumbnail(0)?.renderingState === 3, "thumbnail render");
    const selector = document.getElementById("viewsManagerSelectorButton");
    selector.click();
    assert(selector.getAttribute("aria-expanded") === "true", "Menu ARIA state reflected");
    assert(getComputedStyle(document.getElementById("viewsManagerSelectorOptions")).visibility === "visible", "Menu visible");
    selector.click();
    assert(selector.getAttribute("aria-expanded") === "false", "Menu closed");
    app.pdfViewer.scrollMode = 1;
    assert(app.pdfViewer.scrollMode === 1, "Horizontal scrolling");
    app.pdfViewer.scrollMode = 0;
    app.pdfViewer.spreadMode = 1;
    assert(document.querySelector(".spread"), "Spread layout");
    app.pdfViewer.spreadMode = 0;
    app.viewsManager.close();
  });
  await test("Unicode free-text appearance without worker canvas", async () => {
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Annots [4 0 R] >>",
      "<< /Type /Annot /Subtype /FreeText /Rect [10 40 280 160] /F 4 /Contents <FEFF00480065006C006C006F00204E16754C> /DA (/Helv 20 Tf 0 g) >>"
    ];
    let source = "%PDF-1.7\n";
    const offsets = [0];
    objects.forEach((body, i) => { offsets.push(source.length); source += (i + 1) + " 0 obj\n" + body + "\nendobj\n"; });
    const start = source.length;
    source += "xref\n0 5\n0000000000 65535 f \n";
    offsets.slice(1).forEach(offset => { source += String(offset).padStart(10, "0") + " 00000 n \n"; });
    source += "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF\n";
    const task = lib.getDocument(Object.assign(params(), {data: new TextEncoder().encode(source)}));
    try {
      const page = await (await task.promise).getPage(1);
      const ops = await page.getOperatorList({intent: "print"});
      assert(ops.fnArray.includes(lib.OPS.showText), "Unicode annotation has a printable text appearance");
      const viewport = page.getViewport({scale: 1});
      const canvas = document.createElement("canvas"); canvas.width = 300; canvas.height = 200;
      await page.render({canvasContext: canvas.getContext("2d"), viewport, intent: "print"}).promise;
    } finally { await task.destroy(); }
  });
  await test("signature text extraction", async () => {
    const contour = lib.SignatureExtractor.extractContoursFromText("Basilisk", {
      fontFamily: "sans-serif", fontStyle: "normal", fontWeight: "normal"
    }, 612, 792, 0, 5);
    assert(contour, "Signature contours created");
  });
  const fixtures = [
    "standard_fonts.pdf", "simpletype3font.pdf", "ArabicCIDTrueType.pdf",
    "annotation-button-widget.pdf", "annotation-choice-widget.pdf", "annotation-text-widget.pdf",
    "annotation-fileattachment.pdf", "annotation-highlight.pdf", "annotation-stamp.pdf",
    "annotation-ink-without-appearance.pdf", "annotation-freetext.pdf",
    "tiling_patterns_variations.pdf", "tiling-pattern-box.pdf",
    "perf_codecs_jbig2.pdf", "perf_codecs_jpeg_cmyk.pdf", "perf_codecs_jpeg_gray_progressive.pdf",
    "perf_images_cmyk.pdf", "jbig2_file_header.pdf", "jbig2_symbol_offset.pdf",
    "perf_codecs_jpx.pdf", "jpx_subsampling.pdf", "perf_shadings_colorspaces.pdf",
    "perf_shadings_mesh_triangles.pdf", "perf_shadings_mesh_patches.pdf", "function_based_shading_cmyk.pdf"
  ];
  for (const filename of fixtures) {
    await test("render " + filename, async () => {
      const task = lib.getDocument(params((window.PDFJS_TEST_BASE || "http://127.0.0.1:8769") + "/fixtures/" + filename));
      try {
        const pdf = await task.promise;
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 1 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
        await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        await page.getAnnotations();
        await page.getTextContent();
        const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        let ink = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 240 || pixels[i + 1] < 240 || pixels[i + 2] < 240) ink++;
        assert(ink > 10, "Rendered nonempty page: " + ink);
      } finally { await task.destroy(); }
    });
  }
  await test("form edits survive saving and reopening", async () => {
    const task = lib.getDocument(params((window.PDFJS_TEST_BASE || "http://127.0.0.1:8769") + "/fixtures/annotation-text-widget.pdf"));
    let reopened;
    try {
      const pdf = await task.promise;
      const annotations = await (await pdf.getPage(1)).getAnnotations();
      const field = annotations.find(a => a.fieldType === "Tx");
      assert(field, "Text field present");
      pdf.annotationStorage.setValue(field.id, { value: "Basilisk PDF.js 6.5.438" });
      const bytes = await pdf.saveDocument();
      reopened = lib.getDocument(Object.assign(params(), { data: bytes }));
      const saved = await reopened.promise;
      const fields = await (await saved.getPage(1)).getAnnotations();
      assert(fields.some(a => a.fieldValue === "Basilisk PDF.js 6.5.438"), "Saved field value");
    } finally { if (reopened) await reopened.destroy(); await task.destroy(); }
  });
  await test("free text editor creation and saving", async () => {
    await changeMode(lib.AnnotationEditorType.FREETEXT);
    await until(() => app.pdfViewer.getPageView(0).annotationEditorLayer?.annotationEditorLayer, "editor layer");
    const layer = await editorLayer();
    const editor = layer.createAndAddNewEditor({ offsetX: 100, offsetY: 150 }, false);
    assert(editor, "Editor created");
    const slider = document.getElementById("editorFreeTextFontSize");
    assert(slider.getBoundingClientRect().width >= 90, "Editor range control has usable width");
    editor.editorDiv.textContent = "Basilisk free text";
    editor.editorDiv.dispatchEvent(new Event("input", { bubbles: true }));
    editor.commit();
    assert(editor.serialize()?.value === "Basilisk free text", "Editor serialized");
    const bytes = await app.pdfDocument.saveDocument();
    const task = lib.getDocument(Object.assign(params(), { data: bytes }));
    try {
      const annotations = await (await (await task.promise).getPage(1)).getAnnotations();
      assert(annotations.some(a => a.subtype === "FreeText"), "FreeText saved");
    } finally { await task.destroy(); }
    editor.remove();
  });
  await test("stamp editor image insertion and saving", async () => {
    await changeMode(lib.AnnotationEditorType.STAMP);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "red"; ctx.fillRect(0, 0, 16, 32);
    ctx.fillStyle = "blue"; ctx.fillRect(16, 0, 16, 16);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const file = new File([blob], "stamp.png", { type: "image/png" });
    const layer = await editorLayer();
    const editor = layer.createAndAddNewEditor({ offsetX: 120, offsetY: 180 }, false, { bitmapFile: file });
    await until(() => editor.serialize()?.bitmapId && editor.div.querySelector("canvas"), "stamp image loaded");
    editor.commit();
    const bytes = await app.pdfDocument.saveDocument();
    const task = lib.getDocument(Object.assign(params(), { data: bytes }));
    try {
      const page = await (await task.promise).getPage(1);
      assert((await page.getAnnotations()).some(a => a.subtype === "Stamp"), "Stamp saved");
      const operations = await page.getOperatorList();
      assert(operations.fnArray.includes(lib.OPS.paintImageXObject), "Saved stamp image present");
    } finally { await task.destroy(); }
    editor.remove();
    app.pdfViewer.annotationEditorMode = { mode: lib.AnnotationEditorType.NONE };
  });
  await test("ink drawing, highlighting, undo and redo", async () => {
    const ui = app.pdfViewer._layerProperties.annotationEditorUIManager;
    await changeMode(lib.AnnotationEditorType.INK);
    const pageView = app.pdfViewer.getPageView(0);
    const layer = await editorLayer();
    const rect = layer.div.getBoundingClientRect();
    const pointer = (name, x, y, buttons) => new PointerEvent(name, {
      bubbles: true, pointerId: 1, pointerType: "mouse", button: 0, buttons,
      clientX: rect.x + x, clientY: rect.y + y
    });
    assert(layer.div.classList.contains("inkEditing"), "Ink layer enabled");
    layer.div.dispatchEvent(pointer("pointerdown", 100, 200, 1));
    assert(layer.div.classList.contains("drawing"), "Pointer started an ink drawing");
    for (let i = 1; i < 10; i++) layer.div.dispatchEvent(pointer("pointermove", 100 + i * 5, 200 + i * 2, 1));
    layer.div.dispatchEvent(pointer("pointerup", 150, 220, 0));
    layer.endDrawingSession();
    const hasInk = () => Array.from(app.pdfDocument.annotationStorage.serializable.map?.values() || [])
      .some(value => value.annotationType === lib.AnnotationEditorType.INK && !value.deleted);
    assert(hasInk(), "Ink serialized");
    ui.undo(); assert(!hasInk(), "Undo removed stroke");
    ui.redo(); assert(hasInk(), "Redo restored stroke");
    await changeMode(lib.AnnotationEditorType.HIGHLIGHT);
    const span = Array.from(pageView.textLayer.div.querySelectorAll("span")).find(node => node.textContent.length > 5);
    const range = document.createRange(); range.selectNodeContents(span);
    const selection = document.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    ui.highlightSelection("test");
    await until(() => Array.from(app.pdfDocument.annotationStorage.serializable.map?.values() || [])
      .some(value => value.annotationType === lib.AnnotationEditorType.HIGHLIGHT), "highlight serialized");
    const data = await app.pdfDocument.saveDocument();
    const task = lib.getDocument(Object.assign(params(), { data }));
    try {
      const annotations = await (await (await task.promise).getPage(1)).getAnnotations();
      assert(annotations.some(a => a.subtype === "Ink"), "Ink saved");
      assert(annotations.some(a => a.subtype === "Highlight"), "Highlight saved");
    } finally { await task.destroy(); }
    app.pdfViewer.annotationEditorMode = { mode: lib.AnnotationEditorType.NONE };
  });
  for (const filename of ["perf_codecs_jpx.pdf", "perf_codecs_jbig2.pdf"]) {
    await test("JavaScript image decoder fallback " + filename, async () => {
      const task = lib.getDocument(Object.assign(params((window.PDFJS_TEST_BASE || "http://127.0.0.1:8769") + "/fixtures/" + filename), {useWasm: false}));
      try {
        const page = await (await task.promise).getPage(1);
        const viewport = page.getViewport({scale: 1});
        const canvas = document.createElement("canvas"); canvas.width = viewport.width; canvas.height = viewport.height;
        await page.render({canvasContext: canvas.getContext("2d"), viewport}).promise;
        const ops = await page.getOperatorList();
        assert(ops.fnArray.includes(lib.OPS.paintImageXObject), "Image decoded without WebAssembly");
      } finally { await task.destroy(); }
    });
  }
  await test("page extraction", async () => {
    const data = await app.pdfDocument.extractPages([{ document: null, includePages: [0] }]);
    assert(data.length, "Extracted PDF bytes");
  });
  await test("merge and image page insertion", async () => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 40;
    canvas.getContext("2d").fillRect(0, 0, 40, 40);
    const bitmap = await createImageBitmap(canvas);
    const data = await app.pdfDocument.extractPages([
      { document: null, includePages: [0] }, { image: bitmap }
    ]);
    const task = lib.getDocument(Object.assign(params(), { data }));
    try {
      const pdf = await task.promise;
      assert(pdf.numPages === 2, "Image added as a second page");
      const ops = await (await pdf.getPage(2)).getOperatorList();
      assert(ops.fnArray.includes(lib.OPS.paintImageXObject), "Inserted image page has image operators");
    } finally { await task.destroy(); bitmap.close(); }
  });
  await test("password dialog and opening an encrypted PDF", async () => {
    const opening = app.open({url: (window.PDFJS_TEST_BASE || "http://127.0.0.1:8769") + "/fixtures/pr6531_1.pdf"});
    await until(() => app.passwordPrompt.dialog.open, "password prompt");
    app.passwordPrompt.input.value = "asdfasdf"; // Published upstream fixture password.
    app.passwordPrompt.submitButton.click();
    await opening;
    assert(app.pagesCount > 0, "Password-protected document loaded");
    assert(!app.passwordPrompt.dialog.open, "Password dialog closed");
    await until(() => app.pdfViewer.getPageView(0)?.renderingState === 3, "encrypted PDF render");
    await app.open({url: (window.PDFJS_TEST_BASE || "http://127.0.0.1:8769") + "/sample.pdf"});
    await until(() => app.pdfViewer.getPageView(0)?.renderingState === 3, "restored sample render");
  });
  window.dispatchEvent(new CustomEvent("pdfjs-test-done", { detail: JSON.stringify(results) }));
})();
