import './style.css'
import RULES from 'virtual:pdfstencil-rules'
import { buildCombinedExport, rowsToCsv, runBestStencil } from '../runtimeLib.js'
import { openPdfDocument } from './pdfLoader.js'

const state = {
  ruleMode: 'auto', // 'auto' | <rule.id>
  includeMeta: false,
  bom: true,
  processing: false,
  progressText: '',
  records: [], // { id, fileName, size, pageCount, ruleId, extracted, transformed, validations, error, elapsedMs }
  activeTableId: null,
  previewMode: 'table', // 'table' | 'json'
}

let nextId = 1

function getCandidateRules() {
  if (state.ruleMode === 'auto') return RULES
  const found = RULES.find(r => r.id === state.ruleMode)
  return found ? [found] : RULES
}

async function processPdfFile(file) {
  const started = performance.now()
  const record = {
    id: nextId++,
    fileName: file.name,
    size: file.size,
    pageCount: 0,
    ruleId: null,
    extracted: null,
    transformed: null,
    validations: [],
    error: null,
    elapsedMs: 0,
  }

  let doc = null
  try {
    const data = new Uint8Array(await file.arrayBuffer())
    doc = await openPdfDocument(data)
    record.pageCount = doc.numPages

    const candidates = getCandidateRules()
    if (!candidates.length) {
      record.error = '利用可能なルールが登録されていません'
    } else {
      const best = await runBestStencil(doc, candidates, {
        minScore: state.ruleMode === 'auto' ? 0 : -Infinity,
      })
      if (!best) {
        record.error = '一致するルールが見つかりませんでした'
      } else {
        record.ruleId = best.ruleId
        record.extracted = best.extracted
        record.validations = best.validations
        record.transformed = best.transformed
      }
    }
  } catch (err) {
    record.error = err?.message ?? String(err)
  } finally {
    if (doc) {
      try { await doc.destroy() } catch { /* ignore */ }
    }
    record.elapsedMs = Math.round(performance.now() - started)
  }

  return record
}

async function handleFiles(fileList) {
  const pdfs = [...fileList].filter(f => f && f.name.toLowerCase().endsWith('.pdf'))
  if (!pdfs.length) return

  state.processing = true
  render()

  try {
    for (let i = 0; i < pdfs.length; i++) {
      state.progressText = `処理中 (${i + 1} / ${pdfs.length}): ${pdfs[i].name}`
      render()
      const rec = await processPdfFile(pdfs[i])
      state.records.push(rec)
    }
  } finally {
    state.processing = false
    state.progressText = ''
    render()
  }
}

async function collectDroppedFiles(dataTransfer) {
  const items = [...(dataTransfer.items ?? [])]
  const entries = items
    .map(item => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter(Boolean)

  if (!entries.length) {
    return [...(dataTransfer.files ?? [])]
  }

  const out = []
  const readEntry = async entry => {
    if (entry.isFile) {
      await new Promise(resolve => {
        entry.file(
          f => { out.push(f); resolve() },
          () => resolve()
        )
      })
    } else if (entry.isDirectory) {
      const reader = entry.createReader()
      const children = await new Promise(resolve => {
        const all = []
        const next = () => {
          reader.readEntries(
            batch => {
              if (!batch.length) resolve(all)
              else { all.push(...batch); next() }
            },
            () => resolve(all)
          )
        }
        next()
      })
      for (const child of children) {
        await readEntry(child)
      }
    }
  }

  for (const entry of entries) {
    await readEntry(entry)
  }
  return out
}

function downloadText(fileName, content, mimeType) {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function downloadTableCsv(table) {
  const csv = rowsToCsv(table.rows, table.columns, { bom: state.bom })
  downloadText(table.fileName, csv, 'text/csv;charset=utf-8')
}

async function downloadAllCsv(tables) {
  for (let i = 0; i < tables.length; i++) {
    downloadTableCsv(tables[i])
    if (i < tables.length - 1) {
      await new Promise(r => setTimeout(r, 180))
    }
  }
}

async function saveAllCsvToDirectory(tables) {
  if (typeof window.showDirectoryPicker !== 'function') return
  try {
    const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' })
    for (const table of tables) {
      const fileHandle = await dirHandle.getFileHandle(table.fileName, { create: true })
      const writable = await fileHandle.createWritable()
      const csv = rowsToCsv(table.rows, table.columns, { bom: state.bom })
      await writable.write(csv)
      await writable.close()
    }
    state.progressText = `${tables.length} 件の CSV をフォルダに保存しました`
    render()
    setTimeout(() => {
      if (state.progressText.endsWith('保存しました')) {
        state.progressText = ''
        render()
      }
    }, 3500)
  } catch (err) {
    if (err?.name !== 'AbortError') {
      alert('保存に失敗しました: ' + (err?.message ?? String(err)))
    }
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function render() {
  const root = document.getElementById('app')
  const { combinedJson, tables } = buildCombinedExport(state.records, {
    includeMeta: state.includeMeta,
  })

  if (tables.length && !tables.some(t => t.id === state.activeTableId)) {
    state.activeTableId = tables[0].id
  } else if (!tables.length) {
    state.activeTableId = null
  }
  const activeTable = tables.find(t => t.id === state.activeTableId) ?? null
  const canPickDir = typeof window.showDirectoryPicker === 'function'

  const okCount = state.records.filter(r => !r.error).length
  const errCount = state.records.length - okCount

  root.innerHTML = `
    <div class="client-shell">
      <header class="client-header">
        <div>
          <h1 class="client-title">PDFStencil バッチ抽出クライアント</h1>
          <p class="client-subtitle">内蔵ルール: ${RULES.length ? RULES.map(r => r.id).join(' / ') : 'なし'} — 複数 PDF の transform 結果を結合し、ルートプロパティごとに CSV 出力</p>
        </div>
        <div class="controls-bar">
          <label class="control-group">
            ルール:
            <select id="ruleModeSelect" ${state.processing ? 'disabled' : ''}>
              <option value="auto" ${state.ruleMode === 'auto' ? 'selected' : ''}>自動判定${RULES.length ? ` (${RULES.map(r => r.id).join(' / ')})` : ''}</option>
              ${RULES.map(r => `<option value="${r.id}" ${state.ruleMode === r.id ? 'selected' : ''}>${r.label} (${r.id})</option>`).join('')}
            </select>
          </label>
          <label class="control-group">
            <input type="checkbox" id="includeMetaToggle" ${state.includeMeta ? 'checked' : ''} />
            ファイル名・ルール列を含める
          </label>
          <label class="control-group">
            <input type="checkbox" id="bomToggle" ${state.bom ? 'checked' : ''} />
            Excel用 BOM 付き
          </label>
        </div>
      </header>

      <section id="dropzone" class="dropzone" tabindex="0" role="button" aria-label="PDF ファイルをドロップまたは選択">
        <p class="dropzone-title">PDF ファイルをここにドラッグ＆ドロップ</p>
        <p class="dropzone-hint">複数ファイル・フォルダ丸ごとドロップ対応（ブラウザ内のみで処理され、外部へは送信されません）</p>
        <div class="dropzone-actions">
          <button type="button" id="pickFilesBtn" class="btn btn-primary" ${state.processing ? 'disabled' : ''}>PDF を選択</button>
          <button type="button" id="clearAllBtn" class="btn" ${state.processing || !state.records.length ? 'disabled' : ''}>一覧をクリア</button>
        </div>
        <input type="file" id="fileInput" class="sr-only" accept=".pdf,application/pdf" multiple />
      </section>

      ${state.progressText ? `<div class="status-line" role="status">${escapeHtml(state.progressText)}</div>` : ''}

      <section class="card">
        <div class="section-head">
          <h2 class="section-title">取り込みファイル一覧（${state.records.length} 件 / 成功 ${okCount}${errCount ? ` / エラー ${errCount}` : ''}）</h2>
        </div>
        ${state.records.length ? `
          <div style="overflow-x:auto">
            <table class="file-list">
              <thead>
                <tr>
                  <th>ファイル名</th>
                  <th>ルール</th>
                  <th>ページ</th>
                  <th>検証</th>
                  <th>処理時間</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${state.records.map(r => {
                  const totalV = r.validations?.length ?? 0
                  const passV = r.validations?.filter(v => v.ok).length ?? 0
                  let badge = ''
                  if (r.error) {
                    badge = `<span class="badge badge-err" title="${escapeHtml(r.error)}">エラー: ${escapeHtml(r.error)}</span>`
                  } else if (totalV === 0) {
                    badge = `<span class="badge badge-ok">抽出完了</span>`
                  } else if (passV === totalV) {
                    badge = `<span class="badge badge-ok">OK (${passV}/${totalV})</span>`
                  } else {
                    badge = `<span class="badge badge-warn">一部不一致 (${passV}/${totalV})</span>`
                  }
                  return `
                    <tr>
                      <td><strong>${escapeHtml(r.fileName)}</strong> <span class="status-line">(${formatSize(r.size)})</span></td>
                      <td>${r.ruleId ? `<span class="badge badge-rule">${escapeHtml(r.ruleId)}</span>` : '—'}</td>
                      <td>${r.pageCount || '—'}</td>
                      <td>${badge}</td>
                      <td>${r.elapsedMs} ms</td>
                      <td><button type="button" class="btn btn-sm remove-file-btn" data-id="${r.id}" ${state.processing ? 'disabled' : ''}>削除</button></td>
                    </tr>
                  `
                }).join('')}
              </tbody>
            </table>
          </div>
        ` : `<div class="empty-state">まだ PDF が取り込まれていません。上のエリアに PDF をドロップするか「PDF を選択」してください。</div>`}
      </section>

      <section class="card">
        <div class="section-head">
          <h2 class="section-title">CSV 出力テーブル（${tables.length} 種）</h2>
          <div class="controls-bar">
            <button type="button" id="downloadAllCsvBtn" class="btn btn-primary" ${!tables.length ? 'disabled' : ''}>全 CSV を一括ダウンロード (${tables.length})</button>
            ${canPickDir ? `<button type="button" id="saveDirBtn" class="btn" ${!tables.length ? 'disabled' : ''}>フォルダに一括保存</button>` : ''}
            <button type="button" id="downloadJsonBtn" class="btn" ${!okCount ? 'disabled' : ''}>結合 JSON を保存</button>
          </div>
        </div>

        ${tables.length ? `
          <div class="table-cards">
            ${tables.map(t => `
              <div class="table-card ${t.id === state.activeTableId ? 'is-active' : ''}" data-table-id="${escapeHtml(t.id)}">
                <div class="table-card-head">
                  <span class="table-card-name">${escapeHtml(t.fileName)}</span>
                </div>
                <div class="table-card-meta">${t.rows.length} 行 × ${t.columns.length} 列</div>
                <div class="table-card-actions">
                  <span class="table-card-meta">${escapeHtml(t.label)}</span>
                  <button type="button" class="btn btn-sm download-one-csv-btn" data-table-id="${escapeHtml(t.id)}">CSV</button>
                </div>
              </div>
            `).join('')}
          </div>

          <div class="preview-tabs">
            <button type="button" id="tabTableBtn" class="btn btn-sm ${state.previewMode === 'table' ? 'btn-primary' : ''}">テーブルプレビュー</button>
            <button type="button" id="tabJsonBtn" class="btn btn-sm ${state.previewMode === 'json' ? 'btn-primary' : ''}">結合 JSON プレビュー</button>
          </div>

          <div class="preview-box">
            ${state.previewMode === 'table' && activeTable ? renderTablePreview(activeTable) : `<pre class="json-preview">${escapeHtml(JSON.stringify(combinedJson, null, 2))}</pre>`}
          </div>
        ` : `<div class="empty-state">PDF を取り込むと、結合した transform 結果から CSV 出力カードが生成されます。</div>`}
      </section>
    </div>
  `

  bindEvents(tables, combinedJson)
}

function renderTablePreview(table) {
  const maxRows = 200
  const slice = table.rows.slice(0, maxRows)
  return `
    <table class="data-table">
      <thead>
        <tr>
          ${table.columns.map(c => `<th>${escapeHtml(c)}</th>`).join('')}
        </tr>
      </thead>
      <tbody>
        ${slice.map(row => `
          <tr>
            ${table.columns.map(c => {
              const v = row?.[c]
              const text = v === null || v === undefined ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v))
              return `<td>${escapeHtml(text)}</td>`
            }).join('')}
          </tr>
        `).join('')}
      </tbody>
    </table>
    ${table.rows.length > maxRows ? `<div class="status-line" style="padding:8px 12px">先頭 ${maxRows} 行のみ表示しています（全 ${table.rows.length} 行が CSV に出力されます）</div>` : ''}
  `
}

function bindEvents(tables, combinedJson) {
  const fileInput = document.getElementById('fileInput')
  const dropzone = document.getElementById('dropzone')
  const pickFilesBtn = document.getElementById('pickFilesBtn')
  const clearAllBtn = document.getElementById('clearAllBtn')
  const ruleModeSelect = document.getElementById('ruleModeSelect')
  const includeMetaToggle = document.getElementById('includeMetaToggle')
  const bomToggle = document.getElementById('bomToggle')
  const downloadAllCsvBtn = document.getElementById('downloadAllCsvBtn')
  const saveDirBtn = document.getElementById('saveDirBtn')
  const downloadJsonBtn = document.getElementById('downloadJsonBtn')
  const tabTableBtn = document.getElementById('tabTableBtn')
  const tabJsonBtn = document.getElementById('tabJsonBtn')

  pickFilesBtn?.addEventListener('click', e => {
    e.stopPropagation()
    fileInput.click()
  })

  dropzone?.addEventListener('click', e => {
    if (e.target.closest('button')) return
    if (!state.processing) fileInput.click()
  })

  dropzone?.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && !state.processing) {
      e.preventDefault()
      fileInput.click()
    }
  })

  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.length) {
      handleFiles(fileInput.files)
      fileInput.value = ''
    }
  })

  dropzone?.addEventListener('dragover', e => {
    e.preventDefault()
    dropzone.classList.add('is-dragover')
  })

  dropzone?.addEventListener('dragleave', e => {
    if (!dropzone.contains(e.relatedTarget)) {
      dropzone.classList.remove('is-dragover')
    }
  })

  dropzone?.addEventListener('drop', async e => {
    e.preventDefault()
    dropzone.classList.remove('is-dragover')
    if (state.processing) return
    const files = await collectDroppedFiles(e.dataTransfer)
    await handleFiles(files)
  })

  clearAllBtn?.addEventListener('click', e => {
    e.stopPropagation()
    state.records = []
    state.activeTableId = null
    render()
  })

  ruleModeSelect?.addEventListener('change', () => {
    state.ruleMode = ruleModeSelect.value
    render()
  })

  includeMetaToggle?.addEventListener('change', () => {
    state.includeMeta = includeMetaToggle.checked
    render()
  })

  bomToggle?.addEventListener('change', () => {
    state.bom = bomToggle.checked
  })

  document.querySelectorAll('.remove-file-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.id)
      state.records = state.records.filter(r => r.id !== id)
      render()
    })
  })

  document.querySelectorAll('.table-card').forEach(card => {
    card.addEventListener('click', e => {
      if (e.target.closest('button')) return
      state.activeTableId = card.dataset.tableId
      state.previewMode = 'table'
      render()
    })
  })

  document.querySelectorAll('.download-one-csv-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation()
      const table = tables.find(t => t.id === btn.dataset.tableId)
      if (table) downloadTableCsv(table)
    })
  })

  downloadAllCsvBtn?.addEventListener('click', () => {
    downloadAllCsv(tables)
  })

  saveDirBtn?.addEventListener('click', () => {
    saveAllCsvToDirectory(tables)
  })

  downloadJsonBtn?.addEventListener('click', () => {
    downloadText('combined-result.json', JSON.stringify(combinedJson, null, 2), 'application/json;charset=utf-8')
  })

  tabTableBtn?.addEventListener('click', () => {
    state.previewMode = 'table'
    render()
  })

  tabJsonBtn?.addEventListener('click', () => {
    state.previewMode = 'json'
    render()
  })
}

// 画面外ドロップでブラウザが PDF を開いてしまうのを防止
window.addEventListener('dragover', e => e.preventDefault())
window.addEventListener('drop', async e => {
  e.preventDefault()
  if (e.target.closest('#dropzone') || state.processing) return
  const files = await collectDroppedFiles(e.dataTransfer)
  await handleFiles(files)
})

render()
