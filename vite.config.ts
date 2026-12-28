import { chmodSync } from "node:fs";
import { builtinModules } from "node:module";
import { resolve } from "node:path";

import { defineConfig } from "vite";

const nodeBuiltins = builtinModules.flatMap((moduleName) => {
    return [moduleName, `node:${moduleName}`];
});

export default defineConfig(({ mode }) => {
    return {
        resolve: {
            // The LSP Node entry needs the node condition; browser-safe asset modules (e.g. the unicode trie)
            // need the browser condition.
            conditions: ["node", "browser"],
        },
        plugins: [
            {
                name: "make-server-executable",
                writeBundle() {
                    chmodSync(resolve("out/server.mjs"), 0o755);
                },
            },
        ],
        build: {
            outDir: "out",
            target: "node24",
            minify: false,
            // Inline source maps work in debuggers without fetching the map via a separate file, which some consumers
            // cannot resolve. Production builds omit source maps entirely.
            sourcemap: mode === "debug" ? "inline" : false,
            lib: {
                entry: {
                    server: "src/server.ts",
                },
                formats: ["es"],
                fileName: (_format, entryName) => {
                    return `${entryName}.mjs`;
                },
            },
            rollupOptions: {
                external: (id) => {
                    return nodeBuiltins.includes(id);
                },
                output: {
                    // Bundled CommonJS dependencies call require() for Node builtins. Define require in the ESM
                    // output via createRequire.
                    banner: "import { createRequire as __createRequire } from \"node:module\";\n"
                        + "const require = __createRequire(import.meta.url);",
                    chunkFileNames: "chunks/[name]-[hash].mjs",
                },
            },
        },
    };
});
