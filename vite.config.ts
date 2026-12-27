import { chmodSync } from "node:fs";
import { builtinModules } from "node:module";
import { resolve } from "node:path";

import { defineConfig, esmExternalRequirePlugin } from "vite";

const nodeBuiltins = builtinModules.flatMap((moduleName) => {
    return [moduleName, `node:${moduleName}`];
});

export default defineConfig(({ mode }) => {
    return {
        plugins: [
            // Bundled CommonJS dependencies still call require() for Node builtins. Convert those calls into ESM
            // imports so the standalone output does not need a require function.
            esmExternalRequirePlugin({ external: nodeBuiltins }),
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
                    chunkFileNames: "chunks/[name]-[hash].mjs",
                },
            },
        },
    };
});
