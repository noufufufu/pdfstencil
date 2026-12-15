export interface PageViewport {
  width: number
  height: number
}

export interface PdfPageLike {
  pageNumber: number
  recordedBBoxes?: unknown
  getViewport(params: { scale: number }): PageViewport
  getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[] }>
  getTextContent(): Promise<{ items: unknown[]; styles?: Record<string, unknown> }>
  render?(params: {
    canvas: HTMLCanvasElement
    viewport: PageViewport
    recordOperations?: boolean
  }): { promise: Promise<unknown>; cancel(): void }
  cleanup(): void
}

export interface PdfDocumentLike {
  numPages: number
  getPage(pageNumber: number): Promise<PdfPageLike>
}

export interface PageRawInput {
  strings: unknown[]
  graphics: unknown[]
  viewport: PageViewport
  pageNumber: number
}

export interface LayoutBox {
  id?: string
  kind: string
  label?: string
  left: number
  top: number
  right: number
  bottom: number
  text?: string
  valueType?: string
  children?: LayoutBox[]
  [key: string]: unknown
}

export type StencilValidationEntry =
  | string
  | { expr: string; label?: string; name?: string }
  | { [expr: string]: string | StencilValidations }

export type StencilValidations =
  | StencilValidationEntry[]
  | { [expr: string]: string | StencilValidations }

export interface StencilRule {
  id?: string
  name?: string
  version?: number
  gridSize?: number
  root: Record<string, unknown>
  computed?: Record<string, string>
  validations?: StencilValidations
  transform?: string | string[]
  [key: string]: unknown
}

export interface ValidationResult {
  expr: string
  label: string
  ok: boolean
  value: unknown
  error?: string
}

export interface ExtractPdfInputsOptions {
  signal?: AbortSignal
  concurrency?: number
}

export interface BuildLayoutOptions {
  gridSize?: number
}

export interface RunStencilOptions {
  signal?: AbortSignal
  totalPages?: number
}

export interface RunStencilResult<
  TExtracted = Record<string, unknown>,
  TTransformed = unknown,
> {
  pageCount: number
  extracted: TExtracted | null
  transformed: TTransformed | null
  validations: ValidationResult[]
  score: number
}

export type StencilCandidate =
  | { id?: string; rule: StencilRule }
  | StencilRule

export interface RunBestStencilOptions extends RunStencilOptions {
  minScore?: number
}

export interface RunBestStencilResult<
  TExtracted = Record<string, unknown>,
  TTransformed = unknown,
> extends RunStencilResult<TExtracted, TTransformed> {
  ruleId: string
  rule: StencilRule
}

export interface CombinedExportInput {
  fileName: string
  ruleId: string
  transformed: unknown
  error?: string | null
}

export interface BuildCombinedExportOptions {
  includeMeta?: boolean
  arrayFileName?: string
}

export interface CombinedExportTable {
  id: string
  fileName: string
  label: string
  columns: string[]
  rows: Record<string, unknown>[]
}

export interface CombinedExportResult {
  combinedJson: Record<string, Record<string, unknown>[]> | Record<string, unknown>[] | null
  tables: CombinedExportTable[]
}

export interface RowsToCsvOptions {
  bom?: boolean
}

export interface NormalizedTable {
  headers: string[] | null
  rows: unknown[][]
}

export declare const NO_MATCH: unique symbol

export declare function extractPageInput(
  page: PdfPageLike,
  signal?: AbortSignal,
): Promise<PageRawInput>

export declare function extractPdfInputs(
  doc: PdfDocumentLike,
  options?: ExtractPdfInputsOptions,
): Promise<PageRawInput[]>

export declare function buildLayout(
  rawStrings: unknown[],
  rawGraphics: unknown[],
  viewport: PageViewport,
  pageNumber: number,
  options?: BuildLayoutOptions,
): LayoutBox

export declare function buildPageLayouts(
  rawInputs: PageRawInput[],
  options?: BuildLayoutOptions,
): Map<number, LayoutBox>

export declare function evaluateStencil(
  stencil: StencilRule,
  pageRoots: Map<number, LayoutBox>,
  totalPages?: number,
): unknown

export declare function evaluateComputed<T = Record<string, unknown>>(
  data: T,
  computed?: Record<string, string> | null,
): Promise<T>

export declare function evaluateValidations(
  data: unknown,
  validations?: StencilValidations | null,
): Promise<ValidationResult[]>

export declare function evaluateTransform<T = unknown>(
  data: unknown,
  expression?: string | string[] | null,
): Promise<T>

export declare function runStencil<
  TExtracted = Record<string, unknown>,
  TTransformed = unknown,
>(
  input: PdfDocumentLike | PageRawInput[],
  rule: StencilRule,
  options?: RunStencilOptions,
): Promise<RunStencilResult<TExtracted, TTransformed>>

export declare function runBestStencil<
  TExtracted = Record<string, unknown>,
  TTransformed = unknown,
>(
  input: PdfDocumentLike | PageRawInput[],
  candidates: StencilCandidate[],
  options?: RunBestStencilOptions,
): Promise<RunBestStencilResult<TExtracted, TTransformed> | null>

export declare function scoreRuleMatch(
  extracted: unknown,
  validations?: ValidationResult[],
): number

export declare function buildCombinedExport(
  results: CombinedExportInput[],
  options?: BuildCombinedExportOptions,
): CombinedExportResult

export declare function collectColumns(rows: Record<string, unknown>[]): string[]

export declare function rowsToCsv(
  rows: Record<string, unknown>[],
  columns?: string[],
  options?: RowsToCsvOptions,
): string

export declare function sanitizeFileName(name?: string | null): string

export declare function normalizeTableRows(value: unknown): NormalizedTable

export declare function toCsv(value: unknown): string

export declare function parseDateToMs(
  value: unknown,
  base?: string | number | null,
): number | null
