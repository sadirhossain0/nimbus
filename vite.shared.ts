/** Build pieces shared by Nimbus and Nimbus TV. */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

/** GramJS (the Telegram client) expects a few Node built-ins. */
export const polyfills = () =>
  nodePolyfills({
    include: ["buffer", "util", "os", "events", "stream", "process", "path", "crypto", "net", "fs", "constants", "assert"],
    globals: { Buffer: true, process: true, global: true },
  });

/** List every built file so the service worker can cache the whole app (lazy chunks and WASM too). */
export const precacheList = (): Plugin => ({
  name: "nimbus-precache-list",
  apply: "build",
  generateBundle(_opts, bundle) {
    // Photo search's and people in photos' engines are only fetched by those who turn them on.
    const files = Object.keys(bundle).filter((f) => !f.endsWith(".map") && !/photoAI\.worker|people\.worker|ort-wasm/.test(f));
    this.emitFile({ type: "asset", fileName: "precache.json", source: JSON.stringify(files) });
  },
});

/** The app's RELEASE_NOTES.md, built in for "What's new": `import notes from "virtual:release-notes"`. */
export const releaseNotes = (): Plugin => {
  let root = process.cwd();
  let build = false;
  const id = "\0virtual:release-notes";
  return {
    name: "nimbus-release-notes",
    configResolved(c) {
      // Next to the app's vite.config.ts, wherever the build is started from.
      root = c.configFile ? dirname(c.configFile) : c.root;
      build = c.command === "build";
    },
    resolveId: (s) => (s === "virtual:release-notes" ? id : undefined),
    load(s) {
      if (s !== id) return;
      const file = resolve(root, "RELEASE_NOTES.md");
      this.addWatchFile(file);
      let md = "";
      try {
        md = readFileSync(file, "utf8");
      } catch {
        // A release without notes would show an empty "What's new": stop the build instead.
        if (build) this.error(`RELEASE_NOTES.md not found at ${file}`);
      }
      return `export default ${JSON.stringify(md)};`;
    },
  };
};

/** The small ONNX runtime loader that photo search's worker imports by URL (its WebAssembly is downloaded only when turned on). */
export const onnxGlue = (): Plugin => {
  const name = "ort/ort-wasm-simd-threaded.jsep.mjs";
  const file = () => readFileSync(resolve(process.cwd(), "node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs"));
  return {
    name: "nimbus-onnx-glue",
    buildStart() {
      if (this.meta.watchMode) return;
      this.emitFile({ type: "asset", fileName: name, source: file() });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.split("?")[0].endsWith("/" + name)) return next();
        res.setHeader("Content-Type", "text/javascript");
        res.end(file());
      });
    },
  };
};

/**
 * Content Security Policy for the built app (not the dev server, which injects inline scripts).
 * The point is that only the app's own code runs: no inline or remote scripts, no plugins, no
 * <base> tricks. Network access stays open (connect/img/media) because the app talks to Telegram,
 * TMDB, WebDAV servers the user chooses (any host, LAN included) and streams through blob: URLs.
 * WebAssembly (video engine, photo AI, text search) needs 'wasm-unsafe-eval', not full eval.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self' blob: 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "media-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob: https: http: wss: ws:",
  "frame-src 'self' blob: https://www.youtube-nocookie.com https://www.youtube.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

/**
 * node-unrar-js (RAR archives) names a function with new Function(), which the CSP blocks. Swap it
 * for a plain function with the same name; nothing else in the library builds code at run time.
 */
const UNRAR_EVAL = `return new Function("body","return function "+name+"() {\\n"+'    "use strict";'+"    return body.apply(this, arguments);\\n"+"};\\n")(body)`;
// Same behaviour as the generated invoker, built from closures (as newer Emscripten does).
const INVOKER = `function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc){
var argCount=argTypes.length;if(argCount<2){throwBindingError("argTypes array size mismatch! Must at least get return value and 'this' types!")}
var isClassMethodFunc=argTypes[1]!==null&&classType!==null;var needsDestructorStack=false;
for(var i=1;i<argTypes.length;++i){if(argTypes[i]!==null&&argTypes[i].destructorFunction===undefined){needsDestructorStack=true;break}}
var returns=argTypes[0].name!=="void";var expected=argCount-2;
return function(){
if(arguments.length!==expected){throwBindingError("function "+humanName+" called with "+arguments.length+" arguments, expected "+expected+" args!")}
var destructors=needsDestructorStack?[]:null;var wired=[cppTargetFunc];var thisWired;var argsWired=[];
if(isClassMethodFunc){thisWired=argTypes[1].toWireType(destructors,this);wired.push(thisWired)}
for(var i=0;i<expected;++i){argsWired[i]=argTypes[i+2].toWireType(destructors,arguments[i]);wired.push(argsWired[i])}
var rv=cppInvokerFunc.apply(null,wired);
if(needsDestructorStack){runDestructors(destructors)}else{for(var i=isClassMethodFunc?1:2;i<argTypes.length;++i){var p=i===1?thisWired:argsWired[i-2];if(argTypes[i].destructorFunction!==null){argTypes[i].destructorFunction(p)}}}
if(returns){return argTypes[0].fromWireType(rv)}
}}
`;
const unrarNoEval = (): Plugin => ({
  name: "nimbus-unrar-no-eval",
  enforce: "pre",
  transform(code, id) {
    if (!/node-unrar-js[\\/]esm[\\/]js[\\/]unrar\.js$/.test(id.split("?")[0])) return;
    if (!code.includes(UNRAR_EVAL)) this.error("node-unrar-js changed: check that it still works without eval (CSP)");
    const a = code.indexOf("function craftInvokerFunction(");
    const b = code.indexOf("function __embind_register_class_function(");
    if (a < 0 || b < a) this.error("node-unrar-js changed: craftInvokerFunction not found (CSP)");
    return (code.slice(0, a) + INVOKER + code.slice(b)).replace(UNRAR_EVAL, `var f=function(){return body.apply(this,arguments)};try{Object.defineProperty(f,"name",{value:name})}catch(e){}return f`);
  },
});

export const csp = (): Plugin[] => [unrarNoEval(), {
  name: "nimbus-csp",
  apply: "build",
  transformIndexHtml(html) {
    // Fail the build rather than ship without the policy if index.html changes shape.
    if (!/<meta charset="UTF-8" \/>/i.test(html)) throw new Error('nimbus-csp: index.html has no <meta charset="UTF-8" /> to put the policy after');
    return html.replace(/<meta charset="UTF-8" \/>/i, (m) => `${m}\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
  },
}];
