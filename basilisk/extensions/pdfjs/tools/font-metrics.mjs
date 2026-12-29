// Keep PDF.js's Unicode annotation appearances without a worker 2D canvas.
// The viewer measures text; upstream still builds the PDF font and appearance.
export function patchFontMetrics(name, source, replace) {
  if (name === "build/pdf.mjs") {
    return replace(source, '    messageHandler.on("FetchBinaryData", async data => {', `    messageHandler.on("BasiliskMeasureText", ({ texts, fontFamily }) => {
      if (this.destroyed) throw new Error("Worker was destroyed.");
      if (!["sans-serif", "monospace"].includes(fontFamily) || !Array.isArray(texts)) {
        throw new Error("Invalid annotation font metrics request");
      }
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.font = "1000px " + fontFamily;
      return texts.map(text => [text, ctx.measureText(text).width]);
    });
    messageHandler.on("FetchBinaryData", async data => {`);
  }
  if (name !== "build/pdf.worker.mjs") return source;
  source = replace(source, '    BasePdfManager.#handlers.set(this, handler);',
    '    BasePdfManager.#handlers.set(this, handler);\n    this.basiliskHandler = handler;');
  source = replace(source, 'class FakeUnicodeFont {', `class FakeUnicodeFont {
  static basiliskMetrics = new WeakMap();
  static async prepare(xref, text, fontFamily, handler) {
    let fonts = this.basiliskMetrics.get(xref);
    if (!fonts) this.basiliskMetrics.set(xref, fonts = new Map());
    let metrics = fonts.get(fontFamily);
    if (!metrics) fonts.set(fontFamily, metrics = new Map());
    const texts = new Set([...(text || "").split(/\\r\\n?|\\n/), ...Array.from(text || ""), ...(text || "").split("")]);
    const missing = [...texts].filter(value => !metrics.has(value));
    if (missing.length) {
      const measured = await handler.sendWithPromise("BasiliskMeasureText", { texts: missing, fontFamily });
      for (const [value, width] of measured) metrics.set(value, width);
    }
  }`);
  source = replace(source, `    const canvas = new OffscreenCanvas(1, 1);
    this.ctxMeasure = canvas.getContext("2d", {
      willReadFrequently: true
    });`, `    const metrics = FakeUnicodeFont.basiliskMetrics.get(xref)?.get(fontFamily);
    if (metrics) {
      this.ctxMeasure = { measureText(text) {
        if (!metrics.has(text)) throw new Error("Missing annotation font metrics");
        return { width: metrics.get(text) };
      } };
    } else {
      this.ctxMeasure = new OffscreenCanvas(1, 1).getContext("2d");
    }`);
  source = replace(source, '  static _create(xref, ref, annotationGlobals,', '  static async _create(xref, ref, annotationGlobals,');
  source = replace(source, '    const id = ref instanceof Ref ? ref.toString() : `annot_${idFactory.createObjId()}`;', `    if (subtype === "FreeText" && !dict.has("AP")) {
      const contents = dict.get("Contents");
      await FakeUnicodeFont.prepare(xref, typeof contents === "string" ? stringToPDFString(contents) : "", "sans-serif", pdfManager.basiliskHandler);
    }
    const id = ref instanceof Ref ? ref.toString() : \`annot_\${idFactory.createObjId()}\`;`);
  source = replace(source, `    if (encodingError && this._isOffscreenCanvasSupported) {
      const fontFamily = this.data.comb ? "monospace" : "sans-serif";`, `    if (encodingError) {
      const fontFamily = this.data.comb ? "monospace" : "sans-serif";
      await FakeUnicodeFont.prepare(evaluator.xref, lines.join(""), fontFamily, evaluator.handler);`);
  source = replace(source, `      if (this._isOffscreenCanvasSupported) {
        const strokeAlpha`, `      if (this._isOffscreenCanvasSupported || FakeUnicodeFont.basiliskMetrics.has(xref)) {
        const strokeAlpha`);
  return source;
}
