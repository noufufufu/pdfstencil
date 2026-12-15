import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const VIRTUAL_ID = 'virtual:pdfstencil-rules'
const RESOLVED_ID = '\0' + VIRTUAL_ID

/**
 * 外部サンプルディレクトリ（PDFSTENCIL_RULES_DIR / PDFSTENCIL_SAMPLE_DIR / ../ubertax_sample）
 * 配下の `<format>/stencil-rule.json` を自動検出して仮想モジュールとして提供する Vite プラグイン。
 * ディレクトリが存在しない環境（公開リポジトリのクリーンビルド等）では空配列を返す。
 */
export function pdfstencilRulesPlugin(rootDir) {
  return {
    name: 'pdfstencil-rules',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID
    },
    load(id) {
      if (id !== RESOLVED_ID) return
      const candidates = [
        process.env.PDFSTENCIL_RULES_DIR,
        process.env.PDFSTENCIL_SAMPLE_DIR,
        resolve(rootDir, '..', 'ubertax_sample'),
      ].filter(Boolean)

      const rules = []
      const baseDir = candidates.find(dir => existsSync(dir))
      if (baseDir) {
        const entries = readdirSync(baseDir, { withFileTypes: true })
          .filter(e => e.isDirectory() && e.name !== 'extra')
          .sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
          const rulePath = join(baseDir, entry.name, 'stencil-rule.json')
          if (!existsSync(rulePath)) continue
          const rule = JSON.parse(readFileSync(rulePath, 'utf8'))
          const idName = entry.name.replace(/_pdf$/i, '')
          const label = idName.toUpperCase()
          rules.push({ id: idName, label, rule })
        }
      }
      return `export default ${JSON.stringify(rules)};\n`
    },
  }
}
