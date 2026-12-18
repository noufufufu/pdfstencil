import { PT } from './tolerances.js'
import { near } from './axis.js'

export const UNPAINTED_KINDS = new Set(['whitespace', 'gap', 'bbox', 'clip', 'text-clip'])
export const EXPLICIT_BOUNDARY_KINDS = new Set(['rect', 'frame', 'thick-line', 'rule'])
export const WHITESPACE_CONTAINER_KINDS = new Set(['page', 'rect', 'cell', 'td', 'frame', 'hbox', 'table', 'tr', 'repeat', 'group'])
export const ENTITY_KINDS = new Set(['string', 'text', 'image', 'path'])

export class Box {
  constructor(props) {
    Object.assign(this, props)
  }

  static from(node) {
    return node instanceof Box ? node : new Box(node)
  }

  static fromTree(node) {
    if (!node) return node
    const children = node.children ? node.children.map(child => Box.fromTree(child)) : undefined
    if (node instanceof Box) {
      return children ? node.with({ children }) : node
    }
    return children ? new Box({ ...node, children }) : new Box(node)
  }

  static unionBounds(boxes) {
    let { left, top, right, bottom } = boxes[0]
    for (let i = 1; i < boxes.length; i++) {
      const box = boxes[i]
      if (box.left < left) left = box.left
      if (box.top < top) top = box.top
      if (box.right > right) right = box.right
      if (box.bottom > bottom) bottom = box.bottom
    }
    return { left, top, right, bottom }
  }

  static readingOrder(a, b) {
    return a.top - b.top || a.left - b.left
  }

  static byLeft(a, b) {
    return a.left - b.left || a.top - b.top
  }

  /** Array.prototype.find / filter 向け述語: target とほぼ同じ外接矩形か */
  static sameBoundsAs(target, tolerance = PT.SAME_BOUNDS) {
    return box => box.sameBounds(target, tolerance)
  }

  /** Array.prototype.filter 向け述語: container の内側に含まれるか */
  static containedIn(container, tolerance = 0) {
    return box => container.contains(box, tolerance)
  }

  get width() {
    return this.right - this.left
  }

  get height() {
    return this.bottom - this.top
  }

  get area() {
    return this.width * this.height
  }

  get em() {
    return this.emHeight ?? this.lineHeight ?? this.height
  }

  get thickness() {
    return Math.min(this.width, this.height)
  }

  get isHorizontal() {
    return this.width > this.height
  }

  get centerX() {
    return (this.left + this.right) / 2
  }

  get centerY() {
    return (this.top + this.bottom) / 2
  }

  get isThickLine() {
    return this.kind === 'thick-line' || (this.kind === 'rect' && this.label === '太線')
  }

  get isBorderLine() {
    return this.kind === 'rule' || this.isThickLine
  }

  get isVBox() {
    return this.layout === 'VBox'
  }

  get isUnpainted() {
    return UNPAINTED_KINDS.has(this.kind)
  }

  get hasExplicitBoundary() {
    return EXPLICIT_BOUNDARY_KINDS.has(this.kind)
  }

  get isWhitespaceContainer() {
    return WHITESPACE_CONTAINER_KINDS.has(this.kind)
  }

  get hasStyleAttributes() {
    return Boolean(
      this.border ||
      this.edges ||
      (this.fillColor !== undefined && this.fillColor !== null) ||
      (this.strokeColor !== undefined && this.strokeColor !== null)
    )
  }

  get tag() {
    return this.kind === 'string' && this.valueType ? this.valueType : this.kind
  }

  /** 指定した辺または中央の座標を返す（'left' | 'right' | 'top' | 'bottom' | 'center'） */
  anchor(side) {
    return side === 'center' ? this.centerX : this[side]
  }

  /** 軸の直交方向（帯の厚み方向）の中心座標 */
  crossCenter(axis) {
    return (this[axis.crossStart] + this[axis.crossEnd]) / 2
  }

  /** other までの縦方向ギャップ（正=隙間、0=接触、負=重なり） */
  verticalGapTo(other) {
    return other.top - this.bottom
  }

  /** other までの横方向ギャップ（正=隙間、0=接触、負=重なり） */
  horizontalGapTo(other) {
    return other.left - this.right
  }

  /** 指定軸方向の other までのギャップ（正=隙間、0=接触、負=重なり） */
  gapTo(other, axis) {
    return other[axis.start] - this[axis.end]
  }

  /** 非描画要素（余白・クリップ等）を除いた子要素一覧 */
  occupiedChildren() {
    return (this.children ?? []).filter(node => !node.isUnpainted)
  }

  /** 非描画要素を除いた子要素の外接矩形（なければ null） */
  occupiedBounds() {
    const occupied = this.occupiedChildren()
    if (!occupied.length) return null
    return { ...Box.unionBounds(occupied), occupied }
  }

  contains(other, tolerance = 0) {
    return (
      this.left - tolerance <= other.left &&
      this.top - tolerance <= other.top &&
      this.right + tolerance >= other.right &&
      this.bottom + tolerance >= other.bottom
    )
  }

  sameBounds(other, tolerance = PT.SAME_BOUNDS) {
    return (
      near(this.left, other.left, tolerance) &&
      near(this.top, other.top, tolerance) &&
      near(this.right, other.right, tolerance) &&
      near(this.bottom, other.bottom, tolerance)
    )
  }

  touches(other, tolerance = PT.CONTACT) {
    return (
      this.left <= other.right + tolerance &&
      other.left <= this.right + tolerance &&
      this.top <= other.bottom + tolerance &&
      other.top <= this.bottom + tolerance
    )
  }

  overlaps(other) {
    return (
      this.right > other.left &&
      this.left < other.right &&
      this.bottom > other.top &&
      this.top < other.bottom
    )
  }

  styleAttributes() {
    const attrs = {}
    if (this.border) attrs.border = this.border
    if (this.edges) attrs.edges = this.edges
    if ('fillColor' in this) attrs.fillColor = this.fillColor
    if ('strokeColor' in this) attrs.strokeColor = this.strokeColor
    return attrs
  }

  with(patch) {
    return new Box({ ...this, ...patch })
  }
}
