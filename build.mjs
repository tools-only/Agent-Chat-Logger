// build.mjs — esbuild bundler for Chat Logger
import esbuild from 'esbuild';
import { cpSync, rmSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, 'out');

// Clean old tsc output subdirectories (keep only bundled output)
for (const sub of ['providers', 'exporter', 'utils']) {
  const d = join(outDir, sub);
  if (existsSync(d)) rmSync(d, { recursive: true, force: true });
}
// Remove old extension.js/extension.js.map if they exist
for (const f of ['extension.js', 'extension.js.map']) {
  const p = join(outDir, f);
  if (existsSync(p)) rmSync(p, { force: true });
}

await esbuild.build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: join(outDir, 'extension.js'),
  external: ['vscode'],           // vscode API provided by host
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  minify: false,
  sourcemap: true,
  logLevel: 'info',
});

// Copy sql.js WASM file to out/ so it's found at runtime
cpSync(
  join(__dirname, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'),
  join(outDir, 'sql-wasm.wasm')
);

console.log('✅ Build complete. WASM copied to out/');
