// esbuild does not rename bindings in a raw banner. Keep injected import names
// distinct from normal application/CLI imports (notably B's fileURLToPath).
export const nodeBanner = "import{createRequire as __fdeCreateRequire}from'node:module';const require=__fdeCreateRequire(import.meta.url);import{fileURLToPath as __fdeFileURLToPath}from'node:url';import{dirname as __fdeDirname}from'node:path';const __filename=__fdeFileURLToPath(import.meta.url);const __dirname=__fdeDirname(__filename);";
