// vite.config.ts
import { defineConfig } from "file:///M:/04-Coding/Projects/Telegram%20Bots/TelePlay/web/node_modules/vite/dist/node/index.js";

// scripts/compact-classes.mjs
import ts from "file:///M:/04-Coding/Projects/Telegram%20Bots/TelePlay/web/node_modules/typescript/lib/typescript.js";
import { readFile } from "node:fs/promises";

// postcss.config.js
import tailwindcss from "file:///M:/04-Coding/Projects/Telegram%20Bots/TelePlay/web/node_modules/tailwindcss/lib/index.js";
import autoprefixer from "file:///M:/04-Coding/Projects/Telegram%20Bots/TelePlay/web/node_modules/autoprefixer/lib/autoprefixer.js";
var variables = /* @__PURE__ */ new Map();
var compactVariable = (name) => {
  if (!variables.has(name)) variables.set(name, "--tw" + variables.size.toString(36));
  return variables.get(name);
};
var compactTailwind = {
  postcssPlugin: "compact-tailwind-variables",
  OnceExit(root) {
    root.walkDecls((declaration) => {
      if (declaration.prop.startsWith("--tw-")) declaration.prop = compactVariable(declaration.prop);
      declaration.value = declaration.value.replace(/--tw-[a-z0-9-]+/g, compactVariable);
    });
  }
};
var postcss_config_default = {
  plugins: [
    tailwindcss(),
    autoprefixer(),
    ...process.env.NODE_ENV === "production" ? [compactTailwind] : []
  ]
};

// scripts/compact-classes.mjs
function compactClasses(sourceFiles) {
  const counts = /* @__PURE__ */ new Map();
  const aliases = /* @__PURE__ */ new Map();
  const reservedNames = /* @__PURE__ */ new Set();
  const css = {
    postcssPlugin: "komod-utility-aliases",
    OnceExit(root) {
      if (!root.source.input.file?.replaceAll("\\", "/").endsWith("/src/index.css")) return;
      const candidates = [];
      root.walkRules((rule) => {
        for (const match2 of rule.selector.matchAll(/\.([\w-]+)/g)) reservedNames.add(match2[1]);
        if (rule.raws.tailwind?.layer !== "utilities") return;
        const match = /^\.((?:\\.|[\w-])+)(:[\w-]+)?$/.exec(rule.selector);
        if (!match) return;
        const token = match[1].replace(/\\(.)/g, "$1");
        if (counts.has(token)) candidates.push({ rule, token, pseudo: match[2] || "" });
      });
      candidates.sort((a, b) => counts.get(b.token) - counts.get(a.token));
      const alphabet = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"];
      const shortNames = [
        ...[...alphabet, ..."0123456789"].map((c) => "_" + c),
        ...alphabet.map((c) => c + "_"),
        ...alphabet.map((c) => "-" + c)
      ].filter((name) => !reservedNames.has(name));
      let nextLong = 36;
      function nextAlias() {
        if (shortNames.length) return shortNames.shift();
        while (reservedNames.has("_" + nextLong.toString(36))) nextLong++;
        return "_" + (nextLong++).toString(36);
      }
      let available = nextAlias();
      for (const { rule, token, pseudo } of candidates) {
        const existing = aliases.get(token);
        const alias = existing || available;
        if (!existing && (token.length - alias.length) * counts.get(token) <= alias.length + 2 + pseudo.length) continue;
        if (!existing) available = nextAlias();
        rule.selector += ",." + alias + pseudo;
        aliases.set(token, alias);
      }
    }
  };
  return {
    name: "komod-compact-utility-classes",
    apply: "build",
    config: () => ({ css: { postcss: { plugins: [...postcss_config_default.plugins, css] } } }),
    async buildStart() {
      counts.clear();
      aliases.clear();
      reservedNames.clear();
      const files = (await sourceFiles()).filter((file) => !file.includes(".test."));
      const sources = await Promise.all(files.map((file) => readFile(file, "utf8")));
      const reserved = sources.filter((_, i) => files[i].endsWith(".css")).join("\n");
      for (const text of sources) {
        for (const word of text.match(/[\w-]+/g) || []) {
          if (/^(_[a-zA-Z0-9]+|[a-zA-Z]_|-[a-zA-Z])$/.test(word)) reservedNames.add(word);
        }
        for (const token of text.match(/[\w.:[\]#/%-]+/g) || []) {
          if (token.length >= 3) counts.set(token, (counts.get(token) || 0) + 1);
        }
      }
      for (const [name, count] of counts) {
        if (count < 3 || reserved.includes("." + name)) counts.delete(name);
      }
    },
    renderChunk(code, chunk) {
      if (!code.includes("className") || !aliases.size) return;
      const file = ts.createSourceFile(chunk.fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      const literals = /* @__PURE__ */ new Map();
      const propNames = /* @__PURE__ */ new Map();
      const edits = [];
      function remember(node, value) {
        const edit = { start: node.getStart(file) + 1, end: node.end - 1, value };
        const quote = code[edit.start - 1];
        const quoted = quote + value + quote;
        if (!literals.has(quoted)) literals.set(quoted, []);
        literals.get(quoted).push(edit);
        edits.push(edit);
      }
      function literal(node) {
        const start = node.getStart(file) + 1;
        const end = node.end - (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) ? 2 : 1);
        const value = code.slice(start, end);
        if (value.includes("\\")) return;
        const compact = value.replace(/\S+/g, (word, i) => {
          if (i === 0 && (ts.isTemplateMiddle(node) || ts.isTemplateTail(node))) return word;
          if (i + word.length === value.length && (ts.isTemplateHead(node) || ts.isTemplateMiddle(node))) return word;
          return aliases.get(word) || word;
        });
        if (ts.isStringLiteralLike(node) && compact.length >= 3) remember(node, compact);
        else if (value !== compact) edits.push({ start, end, value: compact });
      }
      function expression(node) {
        if (ts.isStringLiteralLike(node)) literal(node);
        else if (ts.isConditionalExpression(node)) {
          expression(node.whenTrue);
          expression(node.whenFalse);
        } else if (ts.isTemplateExpression(node)) {
          literal(node.head);
          let previous = node.head;
          for (const span of node.templateSpans) {
            if (/\s$/.test(previous.text) && /^\s/.test(span.literal.text)) expression(span.expression);
            literal(span.literal);
            previous = span.literal;
          }
        }
      }
      const application = !chunk.name?.endsWith("-vendor") && chunk.name !== "markdown-parser";
      function property(key, start, end) {
        if (key.length < 5 || key === "__proto__") return;
        if (!propNames.has(key)) propNames.set(key, []);
        propNames.get(key).push({ start, end });
      }
      function visit(node) {
        if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
          const key = node.name.text;
          if (application || ["className", "children", "onClick", "disabled", "onChange"].includes(key))
            property(key, node.name.getStart(file), node.name.end);
        }
        if (application && ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) {
          const start = node.name.getStart(file) - (node.questionDotToken ? 0 : 1);
          if (!ts.isNumericLiteral(node.expression) && (node.questionDotToken || code[start] === "."))
            property(node.name.text, start, node.name.end);
        }
        if (ts.isPropertyAssignment(node) && node.name.text === "className") return expression(node.initializer);
        if (ts.isStringLiteral(node) && node.text.length >= 3) {
          const parent = node.parent;
          const property2 = ts.isPropertyAssignment(parent) && parent.initializer === node;
          const argument = ts.isCallExpression(parent) && parent.arguments.includes(node) && parent.expression.kind !== ts.SyntaxKind.ImportKeyword && parent.expression.getText(file) !== "require";
          if (property2 || argument) remember(node, code.slice(node.getStart(file) + 1, node.end - 1));
        }
        ts.forEachChild(node, visit);
      }
      visit(file);
      if (!edits.length) return;
      let prefix = "__komodClass";
      while (code.includes(prefix)) prefix += "_";
      const declarations = [];
      for (const [key, uses] of propNames) {
        if (uses.length < 4 || (key.length - 4) * uses.length <= key.length + 6) continue;
        const name = prefix + declarations.length;
        declarations.push(name + "=" + JSON.stringify(key));
        for (const use of uses) edits.push({ ...use, value: "[" + name + "]" });
      }
      for (const [quoted, uses] of literals) {
        if (uses.length < 2 || (Buffer.byteLength(quoted) - 2) * (uses.length - 1) <= 8) continue;
        const name = prefix + declarations.length;
        declarations.push(name + "=" + quoted);
        for (const edit of uses) {
          edit.start--;
          edit.end++;
          edit.value = name;
        }
      }
      const parts = [];
      if (declarations.length) parts.push("const " + declarations.join(",") + ";\n");
      let cursor = 0;
      for (const { start, end, value } of edits.sort((a, b) => a.start - b.start)) {
        parts.push(code.slice(cursor, start), value);
        cursor = end;
      }
      return { code: parts.join("") + code.slice(cursor), map: null };
    }
  };
}

// vite.config.ts
import react from "file:///M:/04-Coding/Projects/Telegram%20Bots/TelePlay/web/node_modules/@vitejs/plugin-react/dist/index.js";
import { readdir, readFile as readFile2, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
var __vite_injected_original_dirname = "M:\\04-Coding\\Projects\\Telegram Bots\\TelePlay\\web";
async function filesUnder(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(target) : [target];
  }));
  return nested.flat();
}
function injectOfflineBuildAssets() {
  let outputDirectory;
  return {
    name: "komod-offline-build-assets",
    apply: "build",
    configResolved(config) {
      outputDirectory = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const workerPath = path.join(outputDirectory, "sw.js");
      const assetsDirectory = path.join(outputDirectory, "assets");
      const manifestPath = path.join(outputDirectory, ".vite", "manifest.json");
      const indexPath = path.join(outputDirectory, "index.html");
      const builtFiles = await filesUnder(assetsDirectory).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (!builtFiles) return;
      const assets = builtFiles.map((file) => `/${path.relative(outputDirectory, file).replace(/\\/g, "/")}`).filter((file) => /\.(?:js|css|woff2|png|jpe?g|webp|svg)$/i.test(file)).sort();
      const manifest = JSON.parse(await readFile2(manifestPath, "utf8"));
      const core = /* @__PURE__ */ new Set();
      const visited = /* @__PURE__ */ new Set();
      const collectStaticImports = (key) => {
        if (visited.has(key)) return;
        visited.add(key);
        const chunk = manifest[key];
        if (!chunk) return;
        core.add(`/${chunk.file}`);
        chunk.css?.forEach((file) => core.add(`/${file}`));
        chunk.assets?.forEach((file) => core.add(`/${file}`));
        chunk.imports?.forEach(collectStaticImports);
      };
      Object.entries(manifest).filter(([, chunk]) => chunk.isEntry || chunk.name === "FileBrowser").forEach(([key]) => collectStaticImports(key));
      const coreAssets = [...core].filter((file) => assets.includes(file)).sort();
      const optionalAssets = assets.filter((file) => !core.has(file));
      const library = Object.values(manifest).find((chunk) => chunk.name === "FileBrowser");
      const indexHtml = (await readFile2(indexPath, "utf8")).replace(
        "</head>",
        library ? `    <meta name="komod-library-module" content="/${library.file}" />
  </head>` : "</head>"
      );
      const integrity = Object.fromEntries(await Promise.all(assets.map(async (file) => [file, "sha256-" + createHash("sha256").update(await readFile2(path.join(outputDirectory, file))).digest("base64")])));
      const worker = (await readFile2(workerPath, "utf8")).replace("/*__KOMOD_INTEGRITY__*/ {}", JSON.stringify(integrity));
      const fallbackPath = path.join(outputDirectory, "offline.html");
      const tokens = await Promise.all(["themes", "tokens"].map((name) => readFile2(path.resolve(__vite_injected_original_dirname, "src/notionyar", name + ".css"), "utf8")));
      const fallback = (await readFile2(fallbackPath, "utf8")).replace("/*__NY_OFFLINE_TOKENS__*/", tokens.join("\n"));
      await writeFile(fallbackPath, fallback, "utf8");
      const buildId = createHash("sha256").update(indexHtml).update(await readFile2(path.join(outputDirectory, "boot.js"))).update(fallback).update(await readFile2(path.join(outputDirectory, "offline.js"))).update(worker).update(assets.join("\n")).digest("hex").slice(0, 12);
      const packageInfo = JSON.parse(await readFile2(path.resolve(__vite_injected_original_dirname, "package.json"), "utf8"));
      await writeFile(indexPath, indexHtml.replace("</head>", `    <meta name="komod-build-id" content="${buildId}" />
  </head>`), "utf8");
      await writeFile(path.join(outputDirectory, "build-info.json"), JSON.stringify({ version: packageInfo.version, build_id: buildId }), "utf8");
      await writeFile(
        workerPath,
        worker.replace("__KOMOD_BUILD_ID__", buildId).replace("/*__KOMOD_CORE_BUILD_ASSETS__*/ []", JSON.stringify(coreAssets)).replace("/*__KOMOD_OPTIONAL_BUILD_ASSETS__*/ []", JSON.stringify(optionalAssets)),
        "utf8"
      );
    }
  };
}
var vite_config_default = defineConfig({
  plugins: [react({
    // Give Rollup named ESM bindings for repeated JSX calls in production.
    jsxImportSource: process.env.NODE_ENV === "production" ? "/src/lib/compact-jsx" : "react"
  }), compactClasses(async () => (await filesUnder(path.resolve(__vite_injected_original_dirname, "src"))).filter((file) => /\.(?:tsx?|css)$/.test(file))), injectOfflineBuildAssets()],
  // Consolidate identical license notices (notably one per Lucide icon).
  // Keep native optional chaining instead of expanding every null check.
  // All of the module build targets support this syntax.
  esbuild: { legalComments: "eof", supported: { "optional-chain": true } },
  build: {
    manifest: true,
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom", "react-router-dom"],
          "data-vendor": ["axios", "@tanstack/react-query", "zustand"],
          "interaction-vendor": ["@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities"],
          "markdown-vendor": ["katex"],
          "markdown-parser": ["react-markdown", "remark-gfm", "remark-breaks"],
          "icons-vendor": ["lucide-react"]
        }
      }
    }
  },
  server: {
    // 3000 is commonly occupied by local VPN/proxy software on Windows.
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true
      }
    }
  }
});
export {
  vite_config_default as default
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsidml0ZS5jb25maWcudHMiLCAic2NyaXB0cy9jb21wYWN0LWNsYXNzZXMubWpzIiwgInBvc3Rjc3MuY29uZmlnLmpzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSA9IFwiTTpcXFxcMDQtQ29kaW5nXFxcXFByb2plY3RzXFxcXFRlbGVncmFtIEJvdHNcXFxcVGVsZVBsYXlcXFxcd2ViXCI7Y29uc3QgX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lID0gXCJNOlxcXFwwNC1Db2RpbmdcXFxcUHJvamVjdHNcXFxcVGVsZWdyYW0gQm90c1xcXFxUZWxlUGxheVxcXFx3ZWJcXFxcdml0ZS5jb25maWcudHNcIjtjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsID0gXCJmaWxlOi8vL006LzA0LUNvZGluZy9Qcm9qZWN0cy9UZWxlZ3JhbSUyMEJvdHMvVGVsZVBsYXkvd2ViL3ZpdGUuY29uZmlnLnRzXCI7aW1wb3J0IHsgZGVmaW5lQ29uZmlnLCB0eXBlIFJlc29sdmVkQ29uZmlnIH0gZnJvbSAndml0ZSdcbmltcG9ydCB7IGNvbXBhY3RDbGFzc2VzIH0gZnJvbSAnLi9zY3JpcHRzL2NvbXBhY3QtY2xhc3Nlcy5tanMnXG5pbXBvcnQgcmVhY3QgZnJvbSAnQHZpdGVqcy9wbHVnaW4tcmVhY3QnXG5pbXBvcnQgeyByZWFkZGlyLCByZWFkRmlsZSwgd3JpdGVGaWxlIH0gZnJvbSAnbm9kZTpmcy9wcm9taXNlcydcbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tICdub2RlOmNyeXB0bydcbmltcG9ydCBwYXRoIGZyb20gJ25vZGU6cGF0aCdcblxuYXN5bmMgZnVuY3Rpb24gZmlsZXNVbmRlcihkaXJlY3Rvcnk6IHN0cmluZyk6IFByb21pc2U8c3RyaW5nW10+IHtcbiAgICBjb25zdCBlbnRyaWVzID0gYXdhaXQgcmVhZGRpcihkaXJlY3RvcnksIHsgd2l0aEZpbGVUeXBlczogdHJ1ZSB9KVxuICAgIGNvbnN0IG5lc3RlZCA9IGF3YWl0IFByb21pc2UuYWxsKGVudHJpZXMubWFwKGFzeW5jIGVudHJ5ID0+IHtcbiAgICAgICAgY29uc3QgdGFyZ2V0ID0gcGF0aC5qb2luKGRpcmVjdG9yeSwgZW50cnkubmFtZSlcbiAgICAgICAgcmV0dXJuIGVudHJ5LmlzRGlyZWN0b3J5KCkgPyBmaWxlc1VuZGVyKHRhcmdldCkgOiBbdGFyZ2V0XVxuICAgIH0pKVxuICAgIHJldHVybiBuZXN0ZWQuZmxhdCgpXG59XG5cbmZ1bmN0aW9uIGluamVjdE9mZmxpbmVCdWlsZEFzc2V0cygpIHtcbiAgICBsZXQgb3V0cHV0RGlyZWN0b3J5OiBzdHJpbmdcbiAgICByZXR1cm4ge1xuICAgICAgICBuYW1lOiAna29tb2Qtb2ZmbGluZS1idWlsZC1hc3NldHMnLFxuICAgICAgICBhcHBseTogJ2J1aWxkJyBhcyBjb25zdCxcbiAgICAgICAgY29uZmlnUmVzb2x2ZWQoY29uZmlnOiBSZXNvbHZlZENvbmZpZykge1xuICAgICAgICAgICAgb3V0cHV0RGlyZWN0b3J5ID0gcGF0aC5yZXNvbHZlKGNvbmZpZy5yb290LCBjb25maWcuYnVpbGQub3V0RGlyKVxuICAgICAgICB9LFxuICAgICAgICBhc3luYyBjbG9zZUJ1bmRsZSgpIHtcbiAgICAgICAgICAgIGNvbnN0IHdvcmtlclBhdGggPSBwYXRoLmpvaW4ob3V0cHV0RGlyZWN0b3J5LCAnc3cuanMnKVxuICAgICAgICAgICAgY29uc3QgYXNzZXRzRGlyZWN0b3J5ID0gcGF0aC5qb2luKG91dHB1dERpcmVjdG9yeSwgJ2Fzc2V0cycpXG4gICAgICAgICAgICBjb25zdCBtYW5pZmVzdFBhdGggPSBwYXRoLmpvaW4ob3V0cHV0RGlyZWN0b3J5LCAnLnZpdGUnLCAnbWFuaWZlc3QuanNvbicpXG4gICAgICAgICAgICBjb25zdCBpbmRleFBhdGggPSBwYXRoLmpvaW4ob3V0cHV0RGlyZWN0b3J5LCAnaW5kZXguaHRtbCcpXG4gICAgICAgICAgICAvLyBjbG9zZUJ1bmRsZSBhbHNvIHJ1bnMgYWZ0ZXIgYSBmYWlsZWQgUm9sbHVwIGJ1aWxkLiBJbiB0aGF0IGNhc2VcbiAgICAgICAgICAgIC8vIGRpc3QvYXNzZXRzIGRvZXMgbm90IGV4aXN0IGFuZCB0aGlzIGhlbHBlciBtdXN0IG5vdCBoaWRlIHRoZSByZWFsXG4gICAgICAgICAgICAvLyBjb21waWxlciBlcnJvciB3aXRoIGEgc2Vjb25kYXJ5IEVOT0VOVC5cbiAgICAgICAgICAgIGNvbnN0IGJ1aWx0RmlsZXMgPSBhd2FpdCBmaWxlc1VuZGVyKGFzc2V0c0RpcmVjdG9yeSkuY2F0Y2goKGVycm9yOk5vZGVKUy5FcnJub0V4Y2VwdGlvbikgPT4ge1xuICAgICAgICAgICAgICAgIGlmIChlcnJvci5jb2RlID09PSAnRU5PRU5UJykgcmV0dXJuIG51bGxcbiAgICAgICAgICAgICAgICB0aHJvdyBlcnJvclxuICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIGlmICghYnVpbHRGaWxlcykgcmV0dXJuXG4gICAgICAgICAgICBjb25zdCBhc3NldHMgPSBidWlsdEZpbGVzXG4gICAgICAgICAgICAgICAgLm1hcChmaWxlID0+IGAvJHtwYXRoLnJlbGF0aXZlKG91dHB1dERpcmVjdG9yeSwgZmlsZSkucmVwbGFjZSgvXFxcXC9nLCAnLycpfWApXG4gICAgICAgICAgICAgICAgLy8gTW9kZXJuIGJyb3dzZXJzIHN1cHBvcnRlZCBieSB0aGUgUFdBIHVzZSBXT0ZGMi4gRG8gbm90XG4gICAgICAgICAgICAgICAgLy8gcHJlY2FjaGUgZHVwbGljYXRlIFdPRkYgZmFsbGJhY2tzIGZvciBldmVyeSBLYVRlWCBmb250LlxuICAgICAgICAgICAgICAgIC5maWx0ZXIoZmlsZSA9PiAvXFwuKD86anN8Y3NzfHdvZmYyfHBuZ3xqcGU/Z3x3ZWJwfHN2ZykkL2kudGVzdChmaWxlKSlcbiAgICAgICAgICAgICAgICAuc29ydCgpXG4gICAgICAgICAgICB0eXBlIE1hbmlmZXN0Q2h1bmsgPSB7XG4gICAgICAgICAgICAgICAgZmlsZTogc3RyaW5nXG4gICAgICAgICAgICAgICAgbmFtZT86IHN0cmluZ1xuICAgICAgICAgICAgICAgIGNzcz86IHN0cmluZ1tdXG4gICAgICAgICAgICAgICAgYXNzZXRzPzogc3RyaW5nW11cbiAgICAgICAgICAgICAgICBpbXBvcnRzPzogc3RyaW5nW11cbiAgICAgICAgICAgICAgICBpc0VudHJ5PzogYm9vbGVhblxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgY29uc3QgbWFuaWZlc3QgPSBKU09OLnBhcnNlKGF3YWl0IHJlYWRGaWxlKG1hbmlmZXN0UGF0aCwgJ3V0ZjgnKSkgYXMgUmVjb3JkPHN0cmluZywgTWFuaWZlc3RDaHVuaz5cbiAgICAgICAgICAgIGNvbnN0IGNvcmUgPSBuZXcgU2V0PHN0cmluZz4oKVxuICAgICAgICAgICAgY29uc3QgdmlzaXRlZCA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgICAgICAgICBjb25zdCBjb2xsZWN0U3RhdGljSW1wb3J0cyA9IChrZXk6IHN0cmluZykgPT4ge1xuICAgICAgICAgICAgICAgIGlmICh2aXNpdGVkLmhhcyhrZXkpKSByZXR1cm5cbiAgICAgICAgICAgICAgICB2aXNpdGVkLmFkZChrZXkpXG4gICAgICAgICAgICAgICAgY29uc3QgY2h1bmsgPSBtYW5pZmVzdFtrZXldXG4gICAgICAgICAgICAgICAgaWYgKCFjaHVuaykgcmV0dXJuXG4gICAgICAgICAgICAgICAgY29yZS5hZGQoYC8ke2NodW5rLmZpbGV9YClcbiAgICAgICAgICAgICAgICBjaHVuay5jc3M/LmZvckVhY2goZmlsZSA9PiBjb3JlLmFkZChgLyR7ZmlsZX1gKSlcbiAgICAgICAgICAgICAgICBjaHVuay5hc3NldHM/LmZvckVhY2goZmlsZSA9PiBjb3JlLmFkZChgLyR7ZmlsZX1gKSlcbiAgICAgICAgICAgICAgICBjaHVuay5pbXBvcnRzPy5mb3JFYWNoKGNvbGxlY3RTdGF0aWNJbXBvcnRzKVxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgLy8gRmlsZUJyb3dzZXIgaXMgdGhlIGF1dGhlbnRpY2F0ZWQgYXBwIHNoZWxsIGV2ZW4gdGhvdWdoIFJlYWN0XG4gICAgICAgICAgICAvLyBsb2FkcyBpdCBkeW5hbWljYWxseSB0byBrZWVwIGxvZ2luL3B1YmxpYyByb3V0ZXMgZmFzdC5cbiAgICAgICAgICAgIE9iamVjdC5lbnRyaWVzKG1hbmlmZXN0KVxuICAgICAgICAgICAgICAgIC5maWx0ZXIoKFssIGNodW5rXSkgPT4gY2h1bmsuaXNFbnRyeSB8fCBjaHVuay5uYW1lID09PSAnRmlsZUJyb3dzZXInKVxuICAgICAgICAgICAgICAgIC5mb3JFYWNoKChba2V5XSkgPT4gY29sbGVjdFN0YXRpY0ltcG9ydHMoa2V5KSlcbiAgICAgICAgICAgIGNvbnN0IGNvcmVBc3NldHMgPSBbLi4uY29yZV0uZmlsdGVyKGZpbGUgPT4gYXNzZXRzLmluY2x1ZGVzKGZpbGUpKS5zb3J0KClcbiAgICAgICAgICAgIGNvbnN0IG9wdGlvbmFsQXNzZXRzID0gYXNzZXRzLmZpbHRlcihmaWxlID0+ICFjb3JlLmhhcyhmaWxlKSlcbiAgICAgICAgICAgIGNvbnN0IGxpYnJhcnkgPSBPYmplY3QudmFsdWVzKG1hbmlmZXN0KS5maW5kKGNodW5rID0+IGNodW5rLm5hbWUgPT09ICdGaWxlQnJvd3NlcicpXG4gICAgICAgICAgICBjb25zdCBpbmRleEh0bWwgPSAoYXdhaXQgcmVhZEZpbGUoaW5kZXhQYXRoLCAndXRmOCcpKS5yZXBsYWNlKFxuICAgICAgICAgICAgICAgICc8L2hlYWQ+JywgbGlicmFyeSA/IGAgICAgPG1ldGEgbmFtZT1cImtvbW9kLWxpYnJhcnktbW9kdWxlXCIgY29udGVudD1cIi8ke2xpYnJhcnkuZmlsZX1cIiAvPlxcbiAgPC9oZWFkPmAgOiAnPC9oZWFkPicsXG4gICAgICAgICAgICApXG4gICAgICAgICAgICBjb25zdCBpbnRlZ3JpdHkgPSBPYmplY3QuZnJvbUVudHJpZXMoYXdhaXQgUHJvbWlzZS5hbGwoYXNzZXRzLm1hcChhc3luYyBmaWxlID0+XG4gICAgICAgICAgICAgICAgW2ZpbGUsICdzaGEyNTYtJyArIGNyZWF0ZUhhc2goJ3NoYTI1NicpLnVwZGF0ZShhd2FpdCByZWFkRmlsZShwYXRoLmpvaW4ob3V0cHV0RGlyZWN0b3J5LGZpbGUpKSkuZGlnZXN0KCdiYXNlNjQnKV0pKSlcbiAgICAgICAgICAgIGNvbnN0IHdvcmtlciA9IChhd2FpdCByZWFkRmlsZSh3b3JrZXJQYXRoLCAndXRmOCcpKVxuICAgICAgICAgICAgICAgIC5yZXBsYWNlKCcvKl9fS09NT0RfSU5URUdSSVRZX18qLyB7fScsIEpTT04uc3RyaW5naWZ5KGludGVncml0eSkpXG4gICAgICAgICAgICAvLyBLZWVwIHRoZSBlbWVyZ2VuY3kgZmFsbGJhY2sgaW5kZXBlbmRlbnQgb2YgUmVhY3QgYW5kIGhhc2hlZCBzdHlsZXMuXG4gICAgICAgICAgICBjb25zdCBmYWxsYmFja1BhdGggPSBwYXRoLmpvaW4ob3V0cHV0RGlyZWN0b3J5LCAnb2ZmbGluZS5odG1sJylcbiAgICAgICAgICAgIGNvbnN0IHRva2VucyA9IGF3YWl0IFByb21pc2UuYWxsKFsndGhlbWVzJywgJ3Rva2VucyddLm1hcChuYW1lID0+XG4gICAgICAgICAgICAgICAgcmVhZEZpbGUocGF0aC5yZXNvbHZlKF9fZGlybmFtZSwgJ3NyYy9ub3Rpb255YXInLCBuYW1lICsgJy5jc3MnKSwgJ3V0ZjgnKSkpXG4gICAgICAgICAgICBjb25zdCBmYWxsYmFjayA9IChhd2FpdCByZWFkRmlsZShmYWxsYmFja1BhdGgsICd1dGY4JykpLnJlcGxhY2UoJy8qX19OWV9PRkZMSU5FX1RPS0VOU19fKi8nLCB0b2tlbnMuam9pbignXFxuJykpXG4gICAgICAgICAgICBhd2FpdCB3cml0ZUZpbGUoZmFsbGJhY2tQYXRoLCBmYWxsYmFjaywgJ3V0ZjgnKVxuICAgICAgICAgICAgY29uc3QgYnVpbGRJZCA9IGNyZWF0ZUhhc2goJ3NoYTI1NicpXG4gICAgICAgICAgICAgICAgLnVwZGF0ZShpbmRleEh0bWwpXG4gICAgICAgICAgICAgICAgLnVwZGF0ZShhd2FpdCByZWFkRmlsZShwYXRoLmpvaW4ob3V0cHV0RGlyZWN0b3J5LCAnYm9vdC5qcycpKSlcbiAgICAgICAgICAgICAgICAudXBkYXRlKGZhbGxiYWNrKVxuICAgICAgICAgICAgICAgIC51cGRhdGUoYXdhaXQgcmVhZEZpbGUocGF0aC5qb2luKG91dHB1dERpcmVjdG9yeSwgJ29mZmxpbmUuanMnKSkpXG4gICAgICAgICAgICAgICAgLnVwZGF0ZSh3b3JrZXIpXG4gICAgICAgICAgICAgICAgLnVwZGF0ZShhc3NldHMuam9pbignXFxuJykpXG4gICAgICAgICAgICAgICAgLmRpZ2VzdCgnaGV4JylcbiAgICAgICAgICAgICAgICAuc2xpY2UoMCwgMTIpXG4gICAgICAgICAgICBjb25zdCBwYWNrYWdlSW5mbyA9IEpTT04ucGFyc2UoYXdhaXQgcmVhZEZpbGUocGF0aC5yZXNvbHZlKF9fZGlybmFtZSwgJ3BhY2thZ2UuanNvbicpLCAndXRmOCcpKSBhcyB7dmVyc2lvbjpzdHJpbmd9XG4gICAgICAgICAgICBhd2FpdCB3cml0ZUZpbGUoaW5kZXhQYXRoLCBpbmRleEh0bWwucmVwbGFjZSgnPC9oZWFkPicsIGAgICAgPG1ldGEgbmFtZT1cImtvbW9kLWJ1aWxkLWlkXCIgY29udGVudD1cIiR7YnVpbGRJZH1cIiAvPlxcbiAgPC9oZWFkPmApLCAndXRmOCcpXG4gICAgICAgICAgICBhd2FpdCB3cml0ZUZpbGUocGF0aC5qb2luKG91dHB1dERpcmVjdG9yeSwgJ2J1aWxkLWluZm8uanNvbicpLCBKU09OLnN0cmluZ2lmeSh7dmVyc2lvbjpwYWNrYWdlSW5mby52ZXJzaW9uLCBidWlsZF9pZDpidWlsZElkfSksICd1dGY4JylcbiAgICAgICAgICAgIGF3YWl0IHdyaXRlRmlsZShcbiAgICAgICAgICAgICAgICB3b3JrZXJQYXRoLFxuICAgICAgICAgICAgICAgIHdvcmtlclxuICAgICAgICAgICAgICAgICAgICAucmVwbGFjZSgnX19LT01PRF9CVUlMRF9JRF9fJywgYnVpbGRJZClcbiAgICAgICAgICAgICAgICAgICAgLnJlcGxhY2UoJy8qX19LT01PRF9DT1JFX0JVSUxEX0FTU0VUU19fKi8gW10nLCBKU09OLnN0cmluZ2lmeShjb3JlQXNzZXRzKSlcbiAgICAgICAgICAgICAgICAgICAgLnJlcGxhY2UoJy8qX19LT01PRF9PUFRJT05BTF9CVUlMRF9BU1NFVFNfXyovIFtdJywgSlNPTi5zdHJpbmdpZnkob3B0aW9uYWxBc3NldHMpKSxcbiAgICAgICAgICAgICAgICAndXRmOCcsXG4gICAgICAgICAgICApXG4gICAgICAgIH0sXG4gICAgfVxufVxuXG5leHBvcnQgZGVmYXVsdCBkZWZpbmVDb25maWcoe1xuICAgIHBsdWdpbnM6IFtyZWFjdCh7XG4gICAgICAgIC8vIEdpdmUgUm9sbHVwIG5hbWVkIEVTTSBiaW5kaW5ncyBmb3IgcmVwZWF0ZWQgSlNYIGNhbGxzIGluIHByb2R1Y3Rpb24uXG4gICAgICAgIGpzeEltcG9ydFNvdXJjZTogcHJvY2Vzcy5lbnYuTk9ERV9FTlYgPT09ICdwcm9kdWN0aW9uJyA/ICcvc3JjL2xpYi9jb21wYWN0LWpzeCcgOiAncmVhY3QnLFxuICAgIH0pLCBjb21wYWN0Q2xhc3Nlcyhhc3luYyAoKSA9PiAoYXdhaXQgZmlsZXNVbmRlcihwYXRoLnJlc29sdmUoX19kaXJuYW1lLCdzcmMnKSkpLmZpbHRlcihmaWxlPT4vXFwuKD86dHN4P3xjc3MpJC8udGVzdChmaWxlKSkpLCBpbmplY3RPZmZsaW5lQnVpbGRBc3NldHMoKV0sXG4gICAgLy8gQ29uc29saWRhdGUgaWRlbnRpY2FsIGxpY2Vuc2Ugbm90aWNlcyAobm90YWJseSBvbmUgcGVyIEx1Y2lkZSBpY29uKS5cbiAgICAvLyBLZWVwIG5hdGl2ZSBvcHRpb25hbCBjaGFpbmluZyBpbnN0ZWFkIG9mIGV4cGFuZGluZyBldmVyeSBudWxsIGNoZWNrLlxuICAgIC8vIEFsbCBvZiB0aGUgbW9kdWxlIGJ1aWxkIHRhcmdldHMgc3VwcG9ydCB0aGlzIHN5bnRheC5cbiAgICBlc2J1aWxkOiB7IGxlZ2FsQ29tbWVudHM6ICdlb2YnLCBzdXBwb3J0ZWQ6IHsgJ29wdGlvbmFsLWNoYWluJzogdHJ1ZSB9IH0sXG4gICAgYnVpbGQ6IHtcbiAgICAgICAgbWFuaWZlc3Q6IHRydWUsXG4gICAgICAgIHJvbGx1cE9wdGlvbnM6IHtcbiAgICAgICAgICAgIG91dHB1dDoge1xuICAgICAgICAgICAgICAgIG1hbnVhbENodW5rczoge1xuICAgICAgICAgICAgICAgICAgICAncmVhY3QtdmVuZG9yJzogWydyZWFjdCcsICdyZWFjdC1kb20nLCAncmVhY3Qtcm91dGVyLWRvbSddLFxuICAgICAgICAgICAgICAgICAgICAnZGF0YS12ZW5kb3InOiBbJ2F4aW9zJywgJ0B0YW5zdGFjay9yZWFjdC1xdWVyeScsICd6dXN0YW5kJ10sXG4gICAgICAgICAgICAgICAgICAgICdpbnRlcmFjdGlvbi12ZW5kb3InOiBbJ0BkbmQta2l0L2NvcmUnLCAnQGRuZC1raXQvc29ydGFibGUnLCAnQGRuZC1raXQvdXRpbGl0aWVzJ10sXG4gICAgICAgICAgICAgICAgICAgICdtYXJrZG93bi12ZW5kb3InOiBbJ2thdGV4J10sXG4gICAgICAgICAgICAgICAgICAgICdtYXJrZG93bi1wYXJzZXInOiBbJ3JlYWN0LW1hcmtkb3duJywgJ3JlbWFyay1nZm0nLCAncmVtYXJrLWJyZWFrcyddLFxuICAgICAgICAgICAgICAgICAgICAnaWNvbnMtdmVuZG9yJzogWydsdWNpZGUtcmVhY3QnXSxcbiAgICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgfSxcbiAgICAgICAgfSxcbiAgICB9LFxuICAgIHNlcnZlcjoge1xuICAgICAgICAvLyAzMDAwIGlzIGNvbW1vbmx5IG9jY3VwaWVkIGJ5IGxvY2FsIFZQTi9wcm94eSBzb2Z0d2FyZSBvbiBXaW5kb3dzLlxuICAgICAgICBwb3J0OiA1MTczLFxuICAgICAgICBwcm94eToge1xuICAgICAgICAgICAgJy9hcGknOiB7XG4gICAgICAgICAgICAgICAgdGFyZ2V0OiAnaHR0cDovL2xvY2FsaG9zdDo4MDAwJyxcbiAgICAgICAgICAgICAgICBjaGFuZ2VPcmlnaW46IHRydWUsXG4gICAgICAgICAgICB9LFxuICAgICAgICB9LFxuICAgIH0sXG59KVxuIiwgImNvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lID0gXCJNOlxcXFwwNC1Db2RpbmdcXFxcUHJvamVjdHNcXFxcVGVsZWdyYW0gQm90c1xcXFxUZWxlUGxheVxcXFx3ZWJcXFxcc2NyaXB0c1wiO2NvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSA9IFwiTTpcXFxcMDQtQ29kaW5nXFxcXFByb2plY3RzXFxcXFRlbGVncmFtIEJvdHNcXFxcVGVsZVBsYXlcXFxcd2ViXFxcXHNjcmlwdHNcXFxcY29tcGFjdC1jbGFzc2VzLm1qc1wiO2NvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwgPSBcImZpbGU6Ly8vTTovMDQtQ29kaW5nL1Byb2plY3RzL1RlbGVncmFtJTIwQm90cy9UZWxlUGxheS93ZWIvc2NyaXB0cy9jb21wYWN0LWNsYXNzZXMubWpzXCI7aW1wb3J0IHRzIGZyb20gJ3R5cGVzY3JpcHQnXG5pbXBvcnQge3JlYWRGaWxlfSBmcm9tICdub2RlOmZzL3Byb21pc2VzJ1xuaW1wb3J0IHBvc3Rjc3NDb25maWcgZnJvbSAnLi4vcG9zdGNzcy5jb25maWcuanMnXG5cbi8vIEtlZXAgcHVibGljIHNlbGVjdG9ycyBhbmQgZHluYW1pY2FsbHkgY29uc3RydWN0ZWQgY2xhc3NlcyB3b3JraW5nLiBPbmx5XG4vLyBzaG9ydGVuIHdob2xlIGNsYXNzIHRva2VucyBpbiBjbGFzc05hbWUgZXhwcmVzc2lvbnMsIHdpdGggbm8gZGVjb2RlciBhdCBydW4gdGltZS5cbmV4cG9ydCBmdW5jdGlvbiBjb21wYWN0Q2xhc3Nlcyhzb3VyY2VGaWxlcykge1xuICAgIGNvbnN0IGNvdW50cyA9IG5ldyBNYXAoKVxuICAgIGNvbnN0IGFsaWFzZXMgPSBuZXcgTWFwKClcbiAgICBjb25zdCByZXNlcnZlZE5hbWVzID0gbmV3IFNldCgpXG4gICAgY29uc3QgY3NzID0ge1xuICAgICAgICBwb3N0Y3NzUGx1Z2luOidrb21vZC11dGlsaXR5LWFsaWFzZXMnLFxuICAgICAgICBPbmNlRXhpdChyb290KSB7XG4gICAgICAgICAgICBpZiAoIXJvb3Quc291cmNlLmlucHV0LmZpbGU/LnJlcGxhY2VBbGwoJ1xcXFwnLCcvJykuZW5kc1dpdGgoJy9zcmMvaW5kZXguY3NzJykpIHJldHVyblxuICAgICAgICAgICAgY29uc3QgY2FuZGlkYXRlcz1bXVxuICAgICAgICAgICAgcm9vdC53YWxrUnVsZXMocnVsZSA9PiB7XG4gICAgICAgICAgICAgICAgZm9yKGNvbnN0IG1hdGNoIG9mIHJ1bGUuc2VsZWN0b3IubWF0Y2hBbGwoL1xcLihbXFx3LV0rKS9nKSkgcmVzZXJ2ZWROYW1lcy5hZGQobWF0Y2hbMV0pXG4gICAgICAgICAgICAgICAgaWYgKHJ1bGUucmF3cy50YWlsd2luZD8ubGF5ZXIgIT09ICd1dGlsaXRpZXMnKSByZXR1cm5cbiAgICAgICAgICAgICAgICAvLyBTaW5nbGUgY2xhc3MsIG9wdGlvbmFsbHkgd2l0aCBhIHBzZXVkby1jbGFzcy4gRXhjbHVkZVxuICAgICAgICAgICAgICAgIC8vIGRlc2NlbmRhbnQgc2VsZWN0b3JzLCBhcmJpdHJhcnkgY29tYmluYXRvcnMgYW5kIGNvbXBvdW5kIHJ1bGVzLlxuICAgICAgICAgICAgICAgIGNvbnN0IG1hdGNoID0gL15cXC4oKD86XFxcXC58W1xcdy1dKSspKDpbXFx3LV0rKT8kLy5leGVjKHJ1bGUuc2VsZWN0b3IpXG4gICAgICAgICAgICAgICAgaWYgKCFtYXRjaCkgcmV0dXJuXG4gICAgICAgICAgICAgICAgY29uc3QgdG9rZW4gPSBtYXRjaFsxXS5yZXBsYWNlKC9cXFxcKC4pL2csJyQxJylcbiAgICAgICAgICAgICAgICBpZihjb3VudHMuaGFzKHRva2VuKSkgY2FuZGlkYXRlcy5wdXNoKHtydWxlLHRva2VuLHBzZXVkbzptYXRjaFsyXXx8Jyd9KVxuICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIC8vIFByZWZlciB0aGUgc2hvcnRlc3QgYWxpYXNlcyBmb3IgdGhlIG1vc3QgY29tbW9uIHV0aWxpdGllcy5cbiAgICAgICAgICAgIGNhbmRpZGF0ZXMuc29ydCgoYSxiKT0+Y291bnRzLmdldChiLnRva2VuKS1jb3VudHMuZ2V0KGEudG9rZW4pKVxuICAgICAgICAgICAgLy8gVXNlIHR3by1jaGFyYWN0ZXIgQ1NTIGlkZW50aWZpZXJzIGZpcnN0LiBBdm9pZCBuYW1lcyBhbHJlYWR5IHVzZWRcbiAgICAgICAgICAgIC8vIGJ5IGNvbXBvbmVudHMsIGF1dGhvcmVkIENTUywgb3Igb3RoZXIgc2VsZWN0b3JzIGluIHRoaXMgc3R5bGVzaGVldC5cbiAgICAgICAgICAgIGNvbnN0IGFscGhhYmV0PVsuLi4nYWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXpBQkNERUZHSElKS0xNTk9QUVJTVFVWV1hZWiddXG4gICAgICAgICAgICBjb25zdCBzaG9ydE5hbWVzPVtcbiAgICAgICAgICAgICAgICAuLi5bLi4uYWxwaGFiZXQsLi4uJzAxMjM0NTY3ODknXS5tYXAoYz0+J18nK2MpLFxuICAgICAgICAgICAgICAgIC4uLmFscGhhYmV0Lm1hcChjPT5jKydfJyksXG4gICAgICAgICAgICAgICAgLi4uYWxwaGFiZXQubWFwKGM9PictJytjKSxcbiAgICAgICAgICAgIF0uZmlsdGVyKG5hbWU9PiFyZXNlcnZlZE5hbWVzLmhhcyhuYW1lKSlcbiAgICAgICAgICAgIGxldCBuZXh0TG9uZz0zNlxuICAgICAgICAgICAgZnVuY3Rpb24gbmV4dEFsaWFzKCl7XG4gICAgICAgICAgICAgICAgaWYoc2hvcnROYW1lcy5sZW5ndGgpcmV0dXJuIHNob3J0TmFtZXMuc2hpZnQoKVxuICAgICAgICAgICAgICAgIHdoaWxlKHJlc2VydmVkTmFtZXMuaGFzKCdfJytuZXh0TG9uZy50b1N0cmluZygzNikpKW5leHRMb25nKytcbiAgICAgICAgICAgICAgICByZXR1cm4gJ18nKyhuZXh0TG9uZysrKS50b1N0cmluZygzNilcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGxldCBhdmFpbGFibGU9bmV4dEFsaWFzKClcbiAgICAgICAgICAgIGZvcihjb25zdCB7cnVsZSx0b2tlbixwc2V1ZG99IG9mIGNhbmRpZGF0ZXMpe1xuICAgICAgICAgICAgICAgIGNvbnN0IGV4aXN0aW5nPWFsaWFzZXMuZ2V0KHRva2VuKVxuICAgICAgICAgICAgICAgIGNvbnN0IGFsaWFzPWV4aXN0aW5nIHx8IGF2YWlsYWJsZVxuICAgICAgICAgICAgICAgIGlmKCFleGlzdGluZyAmJiAodG9rZW4ubGVuZ3RoLWFsaWFzLmxlbmd0aCkqY291bnRzLmdldCh0b2tlbik8PWFsaWFzLmxlbmd0aCsyK3BzZXVkby5sZW5ndGgpIGNvbnRpbnVlXG4gICAgICAgICAgICAgICAgaWYoIWV4aXN0aW5nKWF2YWlsYWJsZT1uZXh0QWxpYXMoKVxuICAgICAgICAgICAgICAgIHJ1bGUuc2VsZWN0b3IrPScsLicrYWxpYXMrcHNldWRvXG4gICAgICAgICAgICAgICAgYWxpYXNlcy5zZXQodG9rZW4sYWxpYXMpXG4gICAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIHtcbiAgICAgICAgbmFtZTona29tb2QtY29tcGFjdC11dGlsaXR5LWNsYXNzZXMnLFxuICAgICAgICBhcHBseTonYnVpbGQnLFxuICAgICAgICBjb25maWc6KCk9Pih7Y3NzOntwb3N0Y3NzOntwbHVnaW5zOlsuLi5wb3N0Y3NzQ29uZmlnLnBsdWdpbnMsY3NzXX19fSksXG4gICAgICAgIGFzeW5jIGJ1aWxkU3RhcnQoKXtcbiAgICAgICAgICAgIGNvdW50cy5jbGVhcigpXG4gICAgICAgICAgICBhbGlhc2VzLmNsZWFyKClcbiAgICAgICAgICAgIHJlc2VydmVkTmFtZXMuY2xlYXIoKVxuICAgICAgICAgICAgY29uc3QgZmlsZXMgPSAoYXdhaXQgc291cmNlRmlsZXMoKSkuZmlsdGVyKGZpbGUgPT4gIWZpbGUuaW5jbHVkZXMoJy50ZXN0LicpKVxuICAgICAgICAgICAgY29uc3Qgc291cmNlcyA9IGF3YWl0IFByb21pc2UuYWxsKGZpbGVzLm1hcChmaWxlID0+IHJlYWRGaWxlKGZpbGUsJ3V0ZjgnKSkpXG4gICAgICAgICAgICBjb25zdCByZXNlcnZlZCA9IHNvdXJjZXMuZmlsdGVyKChfLGkpID0+IGZpbGVzW2ldLmVuZHNXaXRoKCcuY3NzJykpLmpvaW4oJ1xcbicpXG4gICAgICAgICAgICBmb3IgKGNvbnN0IHRleHQgb2Ygc291cmNlcykge1xuICAgICAgICAgICAgICAgIGZvcihjb25zdCB3b3JkIG9mIHRleHQubWF0Y2goL1tcXHctXSsvZyl8fFtdKXtcbiAgICAgICAgICAgICAgICAgICAgaWYoL14oX1thLXpBLVowLTldK3xbYS16QS1aXV98LVthLXpBLVpdKSQvLnRlc3Qod29yZCkpIHJlc2VydmVkTmFtZXMuYWRkKHdvcmQpXG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIGZvciAoY29uc3QgdG9rZW4gb2YgdGV4dC5tYXRjaCgvW1xcdy46W1xcXSMvJS1dKy9nKSB8fCBbXSkge1xuICAgICAgICAgICAgICAgICAgICBpZih0b2tlbi5sZW5ndGggPj0gMykgY291bnRzLnNldCh0b2tlbiwoY291bnRzLmdldCh0b2tlbil8fDApKzEpXG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgZm9yKGNvbnN0IFtuYW1lLGNvdW50XSBvZiBjb3VudHMpe1xuICAgICAgICAgICAgICAgIGlmKGNvdW50PDMgfHwgcmVzZXJ2ZWQuaW5jbHVkZXMoJy4nK25hbWUpKWNvdW50cy5kZWxldGUobmFtZSlcbiAgICAgICAgICAgIH1cbiAgICAgICAgfSxcbiAgICAgICAgcmVuZGVyQ2h1bmsoY29kZSxjaHVuaykge1xuICAgICAgICAgICAgaWYgKCFjb2RlLmluY2x1ZGVzKCdjbGFzc05hbWUnKSB8fCAhYWxpYXNlcy5zaXplKSByZXR1cm5cbiAgICAgICAgICAgIGNvbnN0IGZpbGUgPSB0cy5jcmVhdGVTb3VyY2VGaWxlKGNodW5rLmZpbGVOYW1lLGNvZGUsdHMuU2NyaXB0VGFyZ2V0LkxhdGVzdCx0cnVlLHRzLlNjcmlwdEtpbmQuSlMpXG4gICAgICAgICAgICBjb25zdCBsaXRlcmFscyA9IG5ldyBNYXAoKVxuICAgICAgICAgICAgY29uc3QgcHJvcE5hbWVzID0gbmV3IE1hcCgpXG4gICAgICAgICAgICBjb25zdCBlZGl0cyA9IFtdXG4gICAgICAgICAgICAvLyBJbnRlcm4gc3RhdGljIEpTWCB0YWcgbmFtZXMgYW5kIHByb3AgdmFsdWVzIGFsb25nIHdpdGggY2xhc3MgbGlzdHMuXG4gICAgICAgICAgICAvLyBUaGVzZSBhcmUgc3RyaW5nIHZhbHVlcyBvbmx5LCBuZXZlciBvYmplY3Qga2V5cyBvciBpbXBvcnQgc3BlY2lmaWVycy5cbiAgICAgICAgICAgIGZ1bmN0aW9uIHJlbWVtYmVyKG5vZGUsIHZhbHVlKSB7XG4gICAgICAgICAgICAgICAgY29uc3QgZWRpdCA9IHtzdGFydDogbm9kZS5nZXRTdGFydChmaWxlKSsxLCBlbmQ6IG5vZGUuZW5kLTEsIHZhbHVlfVxuICAgICAgICAgICAgICAgIGNvbnN0IHF1b3RlID0gY29kZVtlZGl0LnN0YXJ0LTFdXG4gICAgICAgICAgICAgICAgY29uc3QgcXVvdGVkID0gcXVvdGUrdmFsdWUrcXVvdGVcbiAgICAgICAgICAgICAgICBpZighbGl0ZXJhbHMuaGFzKHF1b3RlZCkpbGl0ZXJhbHMuc2V0KHF1b3RlZCxbXSlcbiAgICAgICAgICAgICAgICBsaXRlcmFscy5nZXQocXVvdGVkKS5wdXNoKGVkaXQpXG4gICAgICAgICAgICAgICAgZWRpdHMucHVzaChlZGl0KVxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgZnVuY3Rpb24gbGl0ZXJhbChub2RlKSB7XG4gICAgICAgICAgICAgICAgY29uc3Qgc3RhcnQ9bm9kZS5nZXRTdGFydChmaWxlKSsxXG4gICAgICAgICAgICAgICAgY29uc3QgZW5kPW5vZGUuZW5kLSh0cy5pc1RlbXBsYXRlSGVhZChub2RlKXx8dHMuaXNUZW1wbGF0ZU1pZGRsZShub2RlKT8yOjEpXG4gICAgICAgICAgICAgICAgY29uc3QgdmFsdWU9Y29kZS5zbGljZShzdGFydCxlbmQpXG4gICAgICAgICAgICAgICAgaWYodmFsdWUuaW5jbHVkZXMoJ1xcXFwnKSkgcmV0dXJuXG4gICAgICAgICAgICAgICAgY29uc3QgY29tcGFjdD12YWx1ZS5yZXBsYWNlKC9cXFMrL2csKHdvcmQsaSk9PntcbiAgICAgICAgICAgICAgICAgICAgaWYoaT09PTAgJiYgKHRzLmlzVGVtcGxhdGVNaWRkbGUobm9kZSl8fHRzLmlzVGVtcGxhdGVUYWlsKG5vZGUpKSkgcmV0dXJuIHdvcmRcbiAgICAgICAgICAgICAgICAgICAgaWYoaSt3b3JkLmxlbmd0aD09PXZhbHVlLmxlbmd0aCAmJiAodHMuaXNUZW1wbGF0ZUhlYWQobm9kZSl8fHRzLmlzVGVtcGxhdGVNaWRkbGUobm9kZSkpKSByZXR1cm4gd29yZFxuICAgICAgICAgICAgICAgICAgICByZXR1cm4gYWxpYXNlcy5nZXQod29yZCkgfHwgd29yZFxuICAgICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgICAgaWYodHMuaXNTdHJpbmdMaXRlcmFsTGlrZShub2RlKSAmJiBjb21wYWN0Lmxlbmd0aD49MylyZW1lbWJlcihub2RlLGNvbXBhY3QpXG4gICAgICAgICAgICAgICAgZWxzZSBpZih2YWx1ZSE9PWNvbXBhY3QpZWRpdHMucHVzaCh7c3RhcnQsZW5kLHZhbHVlOmNvbXBhY3R9KVxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgZnVuY3Rpb24gZXhwcmVzc2lvbihub2RlKXtcbiAgICAgICAgICAgICAgICBpZih0cy5pc1N0cmluZ0xpdGVyYWxMaWtlKG5vZGUpKSBsaXRlcmFsKG5vZGUpXG4gICAgICAgICAgICAgICAgZWxzZSBpZih0cy5pc0NvbmRpdGlvbmFsRXhwcmVzc2lvbihub2RlKSl7XG4gICAgICAgICAgICAgICAgICAgIGV4cHJlc3Npb24obm9kZS53aGVuVHJ1ZSlcbiAgICAgICAgICAgICAgICAgICAgZXhwcmVzc2lvbihub2RlLndoZW5GYWxzZSlcbiAgICAgICAgICAgICAgICB9IGVsc2UgaWYodHMuaXNUZW1wbGF0ZUV4cHJlc3Npb24obm9kZSkpe1xuICAgICAgICAgICAgICAgICAgICBsaXRlcmFsKG5vZGUuaGVhZClcbiAgICAgICAgICAgICAgICAgICAgbGV0IHByZXZpb3VzPW5vZGUuaGVhZFxuICAgICAgICAgICAgICAgICAgICBmb3IoY29uc3Qgc3BhbiBvZiBub2RlLnRlbXBsYXRlU3BhbnMpe1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYoL1xccyQvLnRlc3QocHJldmlvdXMudGV4dCkmJi9eXFxzLy50ZXN0KHNwYW4ubGl0ZXJhbC50ZXh0KSlleHByZXNzaW9uKHNwYW4uZXhwcmVzc2lvbilcbiAgICAgICAgICAgICAgICAgICAgICAgIGxpdGVyYWwoc3Bhbi5saXRlcmFsKVxuICAgICAgICAgICAgICAgICAgICAgICAgcHJldmlvdXM9c3Bhbi5saXRlcmFsXG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICAvLyBTaGFyZSBmcmVxdWVudCBwcm9wZXJ0eSBuYW1lcyB3aXRoaW4gYXBwbGljYXRpb24gY2h1bmtzLiBLZWVwXG4gICAgICAgICAgICAvLyB2ZW5kb3IgaW5pdGlhbGl6YXRpb24gYW5kIHB1YmxpYyBvYmplY3Qgc2hhcGVzIHVuY2hhbmdlZC5cbiAgICAgICAgICAgIGNvbnN0IGFwcGxpY2F0aW9uID0gIWNodW5rLm5hbWU/LmVuZHNXaXRoKCctdmVuZG9yJykgJiYgY2h1bmsubmFtZSE9PSdtYXJrZG93bi1wYXJzZXInXG4gICAgICAgICAgICBmdW5jdGlvbiBwcm9wZXJ0eShrZXksc3RhcnQsZW5kKSB7XG4gICAgICAgICAgICAgICAgaWYoa2V5Lmxlbmd0aDw1IHx8IGtleT09PSdfX3Byb3RvX18nKXJldHVyblxuICAgICAgICAgICAgICAgIGlmKCFwcm9wTmFtZXMuaGFzKGtleSkpcHJvcE5hbWVzLnNldChrZXksW10pXG4gICAgICAgICAgICAgICAgcHJvcE5hbWVzLmdldChrZXkpLnB1c2goe3N0YXJ0LGVuZH0pXG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBmdW5jdGlvbiB2aXNpdChub2RlKXtcbiAgICAgICAgICAgICAgICBpZih0cy5pc1Byb3BlcnR5QXNzaWdubWVudChub2RlKSAmJiAodHMuaXNJZGVudGlmaWVyKG5vZGUubmFtZSl8fHRzLmlzU3RyaW5nTGl0ZXJhbChub2RlLm5hbWUpKSl7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IGtleT1ub2RlLm5hbWUudGV4dFxuICAgICAgICAgICAgICAgICAgICBpZihhcHBsaWNhdGlvbiB8fCBbJ2NsYXNzTmFtZScsJ2NoaWxkcmVuJywnb25DbGljaycsJ2Rpc2FibGVkJywnb25DaGFuZ2UnXS5pbmNsdWRlcyhrZXkpKVxuICAgICAgICAgICAgICAgICAgICAgICAgcHJvcGVydHkoa2V5LG5vZGUubmFtZS5nZXRTdGFydChmaWxlKSxub2RlLm5hbWUuZW5kKVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBpZihhcHBsaWNhdGlvbiAmJiB0cy5pc1Byb3BlcnR5QWNjZXNzRXhwcmVzc2lvbihub2RlKSAmJiB0cy5pc0lkZW50aWZpZXIobm9kZS5uYW1lKSl7XG4gICAgICAgICAgICAgICAgICAgIC8vIG9iai5rZXkgLT4gb2JqW2tdLCBvYmo/LmtleSAtPiBvYmo/LltrXS4gTGVhdmUgY29tbWVudHMsXG4gICAgICAgICAgICAgICAgICAgIC8vIG51bWVyaWMgcmVjZWl2ZXJzIGFuZCBub25zdGFuZGFyZCBwdW5jdHVhdGlvbiBhbG9uZS5cbiAgICAgICAgICAgICAgICAgICAgY29uc3Qgc3RhcnQ9bm9kZS5uYW1lLmdldFN0YXJ0KGZpbGUpLShub2RlLnF1ZXN0aW9uRG90VG9rZW4/MDoxKVxuICAgICAgICAgICAgICAgICAgICBpZighdHMuaXNOdW1lcmljTGl0ZXJhbChub2RlLmV4cHJlc3Npb24pICYmIChub2RlLnF1ZXN0aW9uRG90VG9rZW4gfHwgY29kZVtzdGFydF09PT0nLicpKVxuICAgICAgICAgICAgICAgICAgICAgICAgcHJvcGVydHkobm9kZS5uYW1lLnRleHQsc3RhcnQsbm9kZS5uYW1lLmVuZClcbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgaWYodHMuaXNQcm9wZXJ0eUFzc2lnbm1lbnQobm9kZSkgJiYgbm9kZS5uYW1lLnRleHQ9PT0nY2xhc3NOYW1lJykgcmV0dXJuIGV4cHJlc3Npb24obm9kZS5pbml0aWFsaXplcilcbiAgICAgICAgICAgICAgICBpZih0cy5pc1N0cmluZ0xpdGVyYWwobm9kZSkgJiYgbm9kZS50ZXh0Lmxlbmd0aD49Myl7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHBhcmVudD1ub2RlLnBhcmVudFxuICAgICAgICAgICAgICAgICAgICBjb25zdCBwcm9wZXJ0eSA9IHRzLmlzUHJvcGVydHlBc3NpZ25tZW50KHBhcmVudCkgJiYgcGFyZW50LmluaXRpYWxpemVyPT09bm9kZVxuICAgICAgICAgICAgICAgICAgICAvLyBJbmNsdWRlIHJlcGVhdGVkIHN0cmluZyBhcmd1bWVudHMgKEpTWCB0YWdzLCBldmVudCBuYW1lcyxcbiAgICAgICAgICAgICAgICAgICAgLy8gc3RvcmFnZSBrZXlzKS4gTGVhdmUgaW1wb3J0KCkgYW5kIHJlcXVpcmUoKSBpbnRhY3QuXG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IGFyZ3VtZW50ID0gdHMuaXNDYWxsRXhwcmVzc2lvbihwYXJlbnQpICYmIHBhcmVudC5hcmd1bWVudHMuaW5jbHVkZXMobm9kZSlcbiAgICAgICAgICAgICAgICAgICAgICAgICYmIHBhcmVudC5leHByZXNzaW9uLmtpbmQhPT10cy5TeW50YXhLaW5kLkltcG9ydEtleXdvcmRcbiAgICAgICAgICAgICAgICAgICAgICAgICYmIHBhcmVudC5leHByZXNzaW9uLmdldFRleHQoZmlsZSkhPT0ncmVxdWlyZSdcbiAgICAgICAgICAgICAgICAgICAgaWYocHJvcGVydHkgfHwgYXJndW1lbnQpcmVtZW1iZXIobm9kZSxjb2RlLnNsaWNlKG5vZGUuZ2V0U3RhcnQoZmlsZSkrMSxub2RlLmVuZC0xKSlcbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgdHMuZm9yRWFjaENoaWxkKG5vZGUsdmlzaXQpXG4gICAgICAgICAgICB9XG4gICAgICAgICAgICB2aXNpdChmaWxlKVxuICAgICAgICAgICAgaWYoIWVkaXRzLmxlbmd0aClyZXR1cm5cbiAgICAgICAgICAgIC8vIFJldXNlIHJlcGVhdGVkIHN0YXRpYyBzdHJpbmdzIHdpdGhpbiBlYWNoIGNodW5rLiBUaGVcbiAgICAgICAgICAgIC8vIG1pbmlmaWVyIHNob3J0ZW5zIHRoZXNlIGxvY2FsIGJpbmRpbmdzIHdpdGhvdXQgYSBydW50aW1lIGxvb2t1cC5cbiAgICAgICAgICAgIGxldCBwcmVmaXg9J19fa29tb2RDbGFzcydcbiAgICAgICAgICAgIHdoaWxlKGNvZGUuaW5jbHVkZXMocHJlZml4KSlwcmVmaXgrPSdfJ1xuICAgICAgICAgICAgY29uc3QgZGVjbGFyYXRpb25zPVtdXG4gICAgICAgICAgICBmb3IoY29uc3QgW2tleSx1c2VzXSBvZiBwcm9wTmFtZXMpe1xuICAgICAgICAgICAgICAgIGlmKHVzZXMubGVuZ3RoPDQgfHwgKGtleS5sZW5ndGgtNCkqdXNlcy5sZW5ndGg8PWtleS5sZW5ndGgrNiljb250aW51ZVxuICAgICAgICAgICAgICAgIGNvbnN0IG5hbWU9cHJlZml4K2RlY2xhcmF0aW9ucy5sZW5ndGhcbiAgICAgICAgICAgICAgICBkZWNsYXJhdGlvbnMucHVzaChuYW1lKyc9JytKU09OLnN0cmluZ2lmeShrZXkpKVxuICAgICAgICAgICAgICAgIGZvcihjb25zdCB1c2Ugb2YgdXNlcyllZGl0cy5wdXNoKHsuLi51c2UsdmFsdWU6J1snK25hbWUrJ10nfSlcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGZvcihjb25zdCBbcXVvdGVkLHVzZXNdIG9mIGxpdGVyYWxzKXtcbiAgICAgICAgICAgICAgICBpZih1c2VzLmxlbmd0aDwyIHx8IChCdWZmZXIuYnl0ZUxlbmd0aChxdW90ZWQpLTIpKih1c2VzLmxlbmd0aC0xKTw9OCljb250aW51ZVxuICAgICAgICAgICAgICAgIGNvbnN0IG5hbWU9cHJlZml4K2RlY2xhcmF0aW9ucy5sZW5ndGhcbiAgICAgICAgICAgICAgICBkZWNsYXJhdGlvbnMucHVzaChuYW1lKyc9JytxdW90ZWQpXG4gICAgICAgICAgICAgICAgZm9yKGNvbnN0IGVkaXQgb2YgdXNlcyl7XG4gICAgICAgICAgICAgICAgICAgIGVkaXQuc3RhcnQtLVxuICAgICAgICAgICAgICAgICAgICBlZGl0LmVuZCsrXG4gICAgICAgICAgICAgICAgICAgIGVkaXQudmFsdWU9bmFtZVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGNvbnN0IHBhcnRzPVtdXG4gICAgICAgICAgICBpZihkZWNsYXJhdGlvbnMubGVuZ3RoKXBhcnRzLnB1c2goJ2NvbnN0ICcrZGVjbGFyYXRpb25zLmpvaW4oJywnKSsnO1xcbicpXG4gICAgICAgICAgICBsZXQgY3Vyc29yPTBcbiAgICAgICAgICAgIGZvcihjb25zdCB7c3RhcnQsZW5kLHZhbHVlfSBvZiBlZGl0cy5zb3J0KChhLGIpPT5hLnN0YXJ0LWIuc3RhcnQpKXtcbiAgICAgICAgICAgICAgICBwYXJ0cy5wdXNoKGNvZGUuc2xpY2UoY3Vyc29yLHN0YXJ0KSx2YWx1ZSlcbiAgICAgICAgICAgICAgICBjdXJzb3I9ZW5kXG4gICAgICAgICAgICB9XG4gICAgICAgICAgICByZXR1cm4ge2NvZGU6cGFydHMuam9pbignJykrY29kZS5zbGljZShjdXJzb3IpLG1hcDpudWxsfVxuICAgICAgICB9LFxuICAgIH1cbn1cbiIsICJjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSA9IFwiTTpcXFxcMDQtQ29kaW5nXFxcXFByb2plY3RzXFxcXFRlbGVncmFtIEJvdHNcXFxcVGVsZVBsYXlcXFxcd2ViXCI7Y29uc3QgX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lID0gXCJNOlxcXFwwNC1Db2RpbmdcXFxcUHJvamVjdHNcXFxcVGVsZWdyYW0gQm90c1xcXFxUZWxlUGxheVxcXFx3ZWJcXFxccG9zdGNzcy5jb25maWcuanNcIjtjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsID0gXCJmaWxlOi8vL006LzA0LUNvZGluZy9Qcm9qZWN0cy9UZWxlZ3JhbSUyMEJvdHMvVGVsZVBsYXkvd2ViL3Bvc3Rjc3MuY29uZmlnLmpzXCI7aW1wb3J0IHRhaWx3aW5kY3NzIGZyb20gJ3RhaWx3aW5kY3NzJ1xuaW1wb3J0IGF1dG9wcmVmaXhlciBmcm9tICdhdXRvcHJlZml4ZXInXG5cbi8vIFRhaWx3aW5kJ3MgcHJpdmF0ZSB2YXJpYWJsZXMgYXJlIHJlcGVhdGVkIHRocm91Z2hvdXQgdGhlIGdlbmVyYXRlZCB1dGlsaXRpZXMuXG4vLyBLZWVwIG9uZSBtYXBwaW5nIHBlciBidWlsZCBhY3Jvc3MgYWxsIHN0eWxlc2hlZXRzLCBsZWF2aW5nIHRoZW1lIGFuZCBwdWJsaWNcbi8vIGN1c3RvbSBwcm9wZXJ0aWVzIHVuY2hhbmdlZC5cbmNvbnN0IHZhcmlhYmxlcyA9IG5ldyBNYXAoKVxuY29uc3QgY29tcGFjdFZhcmlhYmxlID0gbmFtZSA9PiB7XG4gICAgaWYgKCF2YXJpYWJsZXMuaGFzKG5hbWUpKSB2YXJpYWJsZXMuc2V0KG5hbWUsICctLXR3JyArIHZhcmlhYmxlcy5zaXplLnRvU3RyaW5nKDM2KSlcbiAgICByZXR1cm4gdmFyaWFibGVzLmdldChuYW1lKVxufVxuXG5jb25zdCBjb21wYWN0VGFpbHdpbmQgPSB7XG4gICAgcG9zdGNzc1BsdWdpbjogJ2NvbXBhY3QtdGFpbHdpbmQtdmFyaWFibGVzJyxcbiAgICBPbmNlRXhpdChyb290KSB7XG4gICAgICAgIHJvb3Qud2Fsa0RlY2xzKGRlY2xhcmF0aW9uID0+IHtcbiAgICAgICAgICAgIGlmIChkZWNsYXJhdGlvbi5wcm9wLnN0YXJ0c1dpdGgoJy0tdHctJykpIGRlY2xhcmF0aW9uLnByb3AgPSBjb21wYWN0VmFyaWFibGUoZGVjbGFyYXRpb24ucHJvcClcbiAgICAgICAgICAgIGRlY2xhcmF0aW9uLnZhbHVlID0gZGVjbGFyYXRpb24udmFsdWUucmVwbGFjZSgvLS10dy1bYS16MC05LV0rL2csIGNvbXBhY3RWYXJpYWJsZSlcbiAgICAgICAgfSlcbiAgICB9LFxufVxuXG5leHBvcnQgZGVmYXVsdCB7XG4gICAgcGx1Z2luczogW1xuICAgICAgICB0YWlsd2luZGNzcygpLFxuICAgICAgICBhdXRvcHJlZml4ZXIoKSxcbiAgICAgICAgLi4uKHByb2Nlc3MuZW52Lk5PREVfRU5WID09PSAncHJvZHVjdGlvbicgPyBbY29tcGFjdFRhaWx3aW5kXSA6IFtdKSxcbiAgICBdLFxufVxuIl0sCiAgIm1hcHBpbmdzIjogIjtBQUFnVixTQUFTLG9CQUF5Qzs7O0FDQWQsT0FBTyxRQUFRO0FBQ25ZLFNBQVEsZ0JBQWU7OztBQ0QrVCxPQUFPLGlCQUFpQjtBQUM5VyxPQUFPLGtCQUFrQjtBQUt6QixJQUFNLFlBQVksb0JBQUksSUFBSTtBQUMxQixJQUFNLGtCQUFrQixVQUFRO0FBQzVCLE1BQUksQ0FBQyxVQUFVLElBQUksSUFBSSxFQUFHLFdBQVUsSUFBSSxNQUFNLFNBQVMsVUFBVSxLQUFLLFNBQVMsRUFBRSxDQUFDO0FBQ2xGLFNBQU8sVUFBVSxJQUFJLElBQUk7QUFDN0I7QUFFQSxJQUFNLGtCQUFrQjtBQUFBLEVBQ3BCLGVBQWU7QUFBQSxFQUNmLFNBQVMsTUFBTTtBQUNYLFNBQUssVUFBVSxpQkFBZTtBQUMxQixVQUFJLFlBQVksS0FBSyxXQUFXLE9BQU8sRUFBRyxhQUFZLE9BQU8sZ0JBQWdCLFlBQVksSUFBSTtBQUM3RixrQkFBWSxRQUFRLFlBQVksTUFBTSxRQUFRLG9CQUFvQixlQUFlO0FBQUEsSUFDckYsQ0FBQztBQUFBLEVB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
