import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const outDir = join(rootDir, 'dist', 'runtime-tmp')
const finalPath = join(rootDir, 'dist', 'pdfstencil-runtime.js')
const dtsSourcePath = resolve(rootDir, 'src/runtimeLib.d.ts')
const dtsFinalPath = join(rootDir, 'dist', 'pdfstencil-runtime.d.ts')

const result = await build({
  root: rootDir,
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir,
    emptyOutDir: true,
    minify: true,
    lib: {
      entry: resolve(rootDir, 'src/runtimeLib.js'),
      formats: ['es'],
      fileName: () => 'pdfstencil-runtime.js',
    },
    rollupOptions: {
      external: [/^pdfjs-dist(\/.*)?$/, /^jsonata(\/.*)?$/],
      output: {
        codeSplitting: false,
      },
    },
  },
})

const outputs = Array.isArray(result) ? result.flatMap(r => r.output) : result.output
const jsChunk = outputs.find(o => o.type === 'chunk')

if (!jsChunk) {
  throw new Error('Failed to generate pdfstencil-runtime.js')
}

await mkdir(join(rootDir, 'dist'), { recursive: true })
await writeFile(finalPath, jsChunk.code, 'utf8')
await copyFile(dtsSourcePath, dtsFinalPath)
await rm(outDir, { recursive: true, force: true })

const kb = (Buffer.byteLength(jsChunk.code, 'utf8') / 1024).toFixed(1)
console.log(`Built single-file runtime library:`)
console.log(`  - ${finalPath}  (${kb} KB)`)
console.log(`  - ${dtsFinalPath}`)
