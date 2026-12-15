import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'
import { pdfstencilRulesPlugin } from './rulesPlugin.mjs'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const pkg = JSON.parse(await readFile(join(rootDir, 'package.json'), 'utf8'))
const pdfjsVersion = String(pkg.dependencies['pdfjs-dist'] ?? '6.5.438').replace(/^[^0-9]*/, '')
const pdfjsCdnEntry = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsVersion}/build/pdf.min.mjs`

const outDir = join(rootDir, 'dist', 'client-tmp')
const finalHtmlPath = join(rootDir, 'dist', 'pdfstencil-client.html')

const result = await build({
  root: rootDir,
  configFile: false,
  logLevel: 'warn',
  plugins: [pdfstencilRulesPlugin(rootDir)],
  resolve: {
    alias: {
      './pdfLoader.js': resolve(rootDir, 'src/client/pdfLoaderCdn.js'),
    },
  },
  build: {
    outDir,
    emptyOutDir: true,
    minify: true,
    cssCodeSplit: false,
    lib: {
      entry: resolve(rootDir, 'src/client/main.js'),
      formats: ['es'],
      fileName: () => 'client.js',
    },
    rollupOptions: {
      external: ['pdfjs-dist'],
      output: {
        codeSplitting: false,
      },
    },
  },
})

const outputs = Array.isArray(result) ? result.flatMap(r => r.output) : result.output
const jsChunk = outputs.find(o => o.type === 'chunk')
const cssAsset = outputs.find(o => o.type === 'asset' && o.fileName.endsWith('.css'))

if (!jsChunk) {
  throw new Error('Failed to generate client JS bundle')
}

const jsCode = jsChunk.code
const cssCode = cssAsset ? String(cssAsset.source) : ''

const importMap = JSON.stringify({ imports: { 'pdfjs-dist': pdfjsCdnEntry } })

// 圧縮自己展開単一 HTML（gzip + Base64、DecompressionStream で展開）
const gzPayload = gzipSync(Buffer.from(jsCode, 'utf8'), { level: 9 }).toString('base64')
const compactHtml = `<!doctype html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PDFStencil Batch Client</title>
  <script type="importmap">${importMap}</script>
  <style>${cssCode}</style>
</head>
<body>
  <div id="app"><div style="padding:24px;font-family:system-ui,sans-serif;color:#5a6578">読み込み中...</div></div>
  <script type="module">
const b64 = "${gzPayload}";
const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const ds = new DecompressionStream('gzip');
const text = await new Response(new Blob([bin]).stream().pipeThrough(ds)).text();
const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
await import(url);
URL.revokeObjectURL(url);
  </script>
</body>
</html>
`

await mkdir(join(rootDir, 'dist'), { recursive: true })
await writeFile(finalHtmlPath, compactHtml, 'utf8')
await rm(outDir, { recursive: true, force: true })

const kb = n => (Buffer.byteLength(n, 'utf8') / 1024).toFixed(1) + ' KB'
console.log(`Built compact single-HTML client (pdfjs-dist@${pdfjsVersion} via CDN):`)
console.log(`  - ${finalHtmlPath}  (${kb(compactHtml)})`)
