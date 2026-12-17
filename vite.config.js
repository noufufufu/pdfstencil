import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { viteStaticCopy } from 'vite-plugin-static-copy'
import { pdfstencilRulesPlugin } from './scripts/rulesPlugin.mjs'

const rootDir = fileURLToPath(new URL('.', import.meta.url))
const srcDir = resolve(rootDir, 'src')

export default defineConfig({
  root: srcDir,
  base: './',
  build: {
    outDir: resolve(rootDir, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(srcDir, 'index.html'),
        client: resolve(srcDir, 'client.html'),
      },
    },
  },
  plugins: [
    vue(),
    pdfstencilRulesPlugin(rootDir),
    viteStaticCopy({
      targets: ['cmaps', 'standard_fonts', 'wasm', 'iccs'].map(name => ({
        src: '../node_modules/pdfjs-dist/' + name + '/*',
        dest: 'pdf-assets/' + name,
        rename: { stripBase: true },
      })),
    }),
  ],
})
