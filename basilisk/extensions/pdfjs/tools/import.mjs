// Rebuild Basilisk's classic-script distribution from the upstream legacy zip.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transformAsync } from "@babel/core";
import presetEnv from "@babel/preset-env";
import postcss from "postcss";
import presetCSS from "postcss-preset-env";
import { patchFontMetrics } from "./font-metrics.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (!process.argv[2]) throw new Error("Usage: node tools/import.mjs <unpacked legacy distribution>");
const upstream = path.resolve(process.argv[2]);
const content = path.join(root, "content");
const compat = await fs.readFile(path.join(root, "tools/compat.js"), "utf8");
const main = await fs.readFile(path.join(upstream, "build/pdf.mjs"), "utf8");
if (!main.includes('const api_version = "6.5.438"')) {
  throw new Error("Expected the v6.5.438 legacy distribution");
}
function replace(source, before, after) {
  if (!source.includes(before)) throw new Error(`Missing upstream patch context: ${before}`);
  return source.replace(before, after);
}
async function javascript(name) {
  let source = await fs.readFile(path.join(upstream, name), "utf8");
  const output = name.replace(/\.mjs$/, ".js");
  // Each upstream bundle already publishes its API on globalThis. Keep each
  // bundle's lexical bindings isolated, as they were in an ES module.
  source = source.replace(/^export \{[^\n]*\};?$/gm, "");
  source = source.replace(/\/\/# sourceMappingURL=.*$/gm, "");
  source = source.replace(/import\.meta\.url/g, JSON.stringify("resource://pdf.js/" + output));
  source = source.replace(/\bimport\s*\(/g, "BasiliskPDFJS.importScript(");
  source = source.replace(/\.mjs\b/g, ".js");
  source = source.replaceAll('selection.setPosition(', 'selection?.collapse(');
  if (name === "web/viewer.mjs") {
    source = source.replaceAll('new OffscreenCanvas(', 'BasiliskPDFJS.createCanvas(');
    source = source.replaceAll('return canvas.transferToImageBitmap();', 'return createImageBitmap(canvas);');
    // Preserve user preferences, but never let stored preferences or URL debug
    // options re-enable features intentionally excluded from this port.
    source = replace(source, 'userOpt = options[name];',
      'userOpt = name in BasiliskPDFJS.fixedOptions ? BasiliskPDFJS.fixedOptions[name] : options[name];');
    source = source.replaceAll('if (selection.rangeCount === 0) {', 'if (!selection || selection.rangeCount === 0) {');
    source = replace(source, 'document.getSelection().empty();', 'document.getSelection()?.removeAllRanges();');
    source = replace(source, 'selection.containsNode(this.#hiddenCopyElement)', 'selection.containsNode(this.#hiddenCopyElement, false)');
    source = replace(source, 'const promise = container.requestFullscreen();', 'const promise = BasiliskPDFJS.requestFullscreen(container);');
    source = replace(source, 'file = params.get("file") ?? AppOptions.get("defaultUrl");',
      'file = location.protocol === "resource:" ? (params.get("file") ?? AppOptions.get("defaultUrl")) : "";');
  }
  if (name === "build/pdf.mjs") {
    source = replace(source, 'const wrapper = `await BasiliskPDFJS.importScript("${new URL(src, window.location).href}");`;',
      'const wrapper = `importScripts(${JSON.stringify(new URL(src, document.baseURI).href)});`;');
    source = source.replaceAll('type: "module"', 'type: "classic"');
    source = replace(source, 'const enableXfa = src.enableXfa === true;', 'const enableXfa = false; // Basilisk security policy.');
    source = replace(source, 'selection.empty();', 'selection.removeAllRanges();');
    source = replace(source, 'this._editToolbar = new EditorToolbar(this);', 'const toolbar = this._editToolbar = new EditorToolbar(this);');
    source = replace(source, 'await this._editToolbar.addButton(name, tool);',
      'await toolbar.addButton(name, tool);\n        if (this._editToolbar !== toolbar) return this._editToolbar;');
    source = replace(source, 'this._editToolbar.hide();', 'if (!this._editToolbar) return;\n        this._editToolbar.hide();');
    source = source.replaceAll('new OffscreenCanvas(', 'BasiliskPDFJS.createCanvas(');
    source = replace(source, 'transfer.push(value.bitmap);', 'transfer.push(value.bitmap.data ? value.bitmap.data.buffer : value.bitmap);');
    source = replace(source, 'return structuredClone(this.#bitmap);', 'return BasiliskPDFJS.serializeBitmap(this.#bitmap);');
    source = replace(source, 'return offscreen.transferToImageBitmap();\n    }\n    return BasiliskPDFJS.serializeBitmap',
      'return BasiliskPDFJS.serializeBitmap(offscreen);\n    }\n    return BasiliskPDFJS.serializeBitmap');
    source = replace(source, 'prevData.serialized.bitmap.close();', 'prevData.serialized.bitmap.close?.();');
    source = replace(source, `      for (const pageInfo of infos) {
        if (pageInfo?.image instanceof ImageBitmapCtor) {
          (transfer ||= []).push(pageInfo.image);
        }
      }`, `      params.pageInfos = infos.map(pageInfo => {
        if (!(pageInfo?.image instanceof ImageBitmapCtor)) return pageInfo;
        const image = BasiliskPDFJS.serializeBitmap(pageInfo.image);
        (transfer ||= []).push(image.data.buffer);
        return { ...pageInfo, image };
      });`);
  }
  if (name === "build/pdf.worker.mjs") {
    // Transfer RGBA pixels for stamp annotations. Canvas work is performed in
    // the viewer; the worker embeds lossless RGB and alpha image streams.
    source = replace(source, `    if (!isOffscreenCanvasSupported) {
      warn("generateImages: OffscreenCanvas is not supported, cannot save or print some annotations with images.");
      return null;
    }`, "");
    for (const guard of ['options.isOffscreenCanvasSupported', 'isOffscreenCanvasSupported']) {
      source = replace(source, guard + ' ? await imagePromises?.get(annotation.bitmapId) : null', 'await imagePromises?.get(annotation.bitmapId)');
    }
    source = replace(source, `  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", {
    alpha: true,
    willReadFrequently: true
  });
  let data;
  try {
    ctx.drawImage(bitmap, 0, 0);
    data = ctx.getImageData(0, 0, width, height).data;
  } finally {
    if (closeBitmap) {
      bitmap.close?.();
    }
  }`, `  const canvas = bitmap.data ? null : new OffscreenCanvas(width, height);
  let data = bitmap.data;
  if (!data) {
    const ctx = canvas.getContext("2d", { alpha: true, willReadFrequently: true });
    try {
      ctx.drawImage(bitmap, 0, 0);
      data = ctx.getImageData(0, 0, width, height).data;
    } finally {
      if (closeBitmap) bitmap.close?.();
    }
  } else if (!(data instanceof Uint8ClampedArray) || data.length !== width * height * 4) {
    throw new Error("Invalid Basilisk annotation image data");
  }`);
    source = replace(source, 'if (hasAlpha) {\n    useFlate = true;', 'if (hasAlpha || bitmap.data) {\n    useFlate = true;');
  }
  if (name === "web/debugger.mjs") {
    source = replace(source, 'globalThis.pdfjsLib || (await BasiliskPDFJS.importScript("pdfjs-lib"))', 'globalThis.pdfjsLib');
    source = replace(source, 'const { url } = import.meta;', 'const url = "resource://pdf.js/web/debugger.js";');
    source += '\nglobalThis.BasiliskPDFJS.modules["debugger.js"] = { PDFBug };\n';
  }
  if (name.includes("nowasm_fallback")) {
    source = replace(source, "export default function", 'globalThis.BasiliskPDFJS.modules[' + JSON.stringify(path.basename(name)) + '] = { default: function');
    source += "\n};\n";
  }
  source = patchFontMetrics(name, source, replace);
  const result = await transformAsync(source, {
    filename: output, sourceType: "script", babelrc: false, configFile: false,
    presets: [[presetEnv, { targets: { firefox: "60" }, modules: false }]],
    comments: true, compact: false,
  });
  await fs.writeFile(path.join(content, output), compat + '\n(function () {\n"use strict";\n' + result.code + "\n})();\n");
}
await fs.copyFile(path.join(upstream, "LICENSE"), path.join(root, "LICENSE"));
for (const dir of ["cmaps", "standard_fonts", "images", "locale", "iccs", "wasm"]) {
  await fs.rm(path.join(content, "web", dir), { recursive: true, force: true });
  await fs.cp(path.join(upstream, "web", dir), path.join(content, "web", dir), { recursive: true });
}
for (const name of ["build/pdf.mjs", "build/pdf.worker.mjs", "build/pdf.renderer.mjs", "web/viewer.mjs", "web/debugger.mjs", "web/wasm/jbig2_nowasm_fallback.js", "web/wasm/openjpeg_nowasm_fallback.js"]) {
  await javascript(name);
}
// PDF scripting stays disabled: do not ship an executable scripting engine.
await fs.rm(path.join(content, "build/pdf.sandbox.js"), { force: true });
for (const name of ["quickjs-eval.js", "quickjs-eval.wasm"]) {
  await fs.rm(path.join(content, "web/wasm", name), { force: true });
}
for (const name of ["viewer.css", "debugger.css"]) {
  let css = await fs.readFile(path.join(upstream, "web", name), "utf8");
  if (name === "viewer.css") {
    // Retain Basilisk's range-control sizing fix from the previous port.
    css = replace(css, "flex: 0 1 0;", "flex: 1 1 auto;\n        min-width: 90px;");
  }
  const result = await postcss([presetCSS({ stage: 0, browsers: "Firefox 60", features: {
    "custom-properties": false,
    "logical-properties-and-values": false,
  } })]).process(css, { from: undefined });
  await fs.writeFile(path.join(content, "web", name), result.css);
}
let html = await fs.readFile(path.join(upstream, "web/viewer.html"), "utf8");
html = replace(html, "<!-- This snippet is used in production (included from viewer.html) -->", '<!-- Basilisk resource base: the document URL remains the original PDF URL. -->\n<base href="resource://pdf.js/web/" />');
html = html.replaceAll('.mjs" type="module"', '.js"');
html = replace(html, '<script src="viewer.js"></script>', '<script src="viewer.js"></script>\n  <script src="basiliskcom.js"></script>');
html = replace(html, "script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' resource: 'wasm-unsafe-eval'");
html = replace(html, "worker-src 'self' blob:", "worker-src 'self' resource: blob:");
html = replace(html, "style-src 'self'", "style-src 'self' resource: 'unsafe-inline'");
html = replace(html, "img-src 'self' blob: data:", "img-src 'self' resource: blob: data:");
html = replace(html, "font-src 'self' data:", "font-src 'self' resource: data: blob:");
html = replace(html, "connect-src * blob: data:", "connect-src * resource: blob: data:");
html = replace(html, "base-uri 'none'", "base-uri resource:");
await fs.writeFile(path.join(content, "web/viewer.html"), html);
