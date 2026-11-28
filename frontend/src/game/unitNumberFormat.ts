/**
 * 零外部依赖的中文万进制通用数值格式化核心模块。
 * 同时供前端 React/UI 组件（经 format.ts 重导出）与 Node 纯函数单测 / 斗法记录格式化器共享。
 */

/**
 * 中文万进制大数阶梯单位数组 (万、亿、兆、京、垓、秭、穰、沟、涧、正、载、极)
 */
export const CHINESE_SECTION_UNITS = [
  '',
  '万',
  '亿',
  '兆',
  '京',
  '垓',
  '秭',
  '穰',
  '沟',
  '涧',
  '正',
  '载',
  '极',
] as const

/**
 * 单位数值格式化选项
 */
export interface FormatUnitOptions {
  /** 是否显示小数（默认 true）；为 false 时原始数值先按 roundMode 取整（<1万与悬停四位分段不显示小数点，≥1万进位到万/亿仍可按 maxDecimals 保留紧凑小数） */
  showDecimals?: boolean
  /** 小数点后最多位数（默认 2）；整数部分达到 3 位时小数自动不再显示；为 0 时即使进位后也不显示小数 */
  maxDecimals?: number
  /** 数字最大字符数（包含整数和小数，不含符号与单位），默认 6 */
  maxDigits?: number
  /** 取整模式：'round'(四舍五入) | 'floor'(向下截断, 默认) | 'ceil'(向上取整) */
  roundMode?: 'round' | 'floor' | 'ceil'
  /** 是否强制保留小数位数（默认 false，即去除末尾多余 0） */
  padDecimals?: boolean
}

/**
 * 解析后的数值结构拆解
 */
export interface ParsedNumericParts {
  sign: string
  intStr: string
  decStr: string
  isZero: boolean
}

/**
 * 将任意数值/大数解析为符号、整数部分、小数部分
 */
export function parseNumericParts(value: number | bigint | string): ParsedNumericParts {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value === 0) {
      return { sign: '', intStr: '0', decStr: '', isZero: true }
    }
    const isNeg = value < 0
    const absVal = isNeg ? -value : value
    if (Number.isInteger(absVal) && absVal < 1e15) {
      return {
        sign: isNeg ? '-' : '',
        intStr: String(absVal),
        decStr: '',
        isZero: false,
      }
    }
  }

  if (typeof value === 'bigint') {
    const isNeg = value < 0n
    const absBig = isNeg ? -value : value
    return {
      sign: isNeg ? '-' : '',
      intStr: absBig.toString(),
      decStr: '',
      isZero: value === 0n,
    }
  }

  const rawStr = String(value).trim()
  if (!rawStr || rawStr === 'NaN' || rawStr === 'undefined' || rawStr === 'null') {
    return { sign: '', intStr: '0', decStr: '', isZero: true }
  }

  let normalized = rawStr
  if (rawStr.includes('e') || rawStr.includes('E')) {
    const num = Number(rawStr)
    if (!Number.isFinite(num)) {
      return { sign: '', intStr: '0', decStr: '', isZero: true }
    }
    normalized = num.toLocaleString('fullwide', { useGrouping: false })
  }

  let sign = ''
  let rest = normalized
  if (rest.startsWith('-')) {
    sign = '-'
    rest = rest.slice(1)
  } else if (rest.startsWith('+')) {
    rest = rest.slice(1)
  }

  const [rawInt = '0', rawDec = ''] = rest.split('.')
  const intStr = rawInt.replace(/^0+(?=\d)/, '') || '0'
  const decStr = rawDec.replace(/0+$/, '')
  const isZero = intStr === '0' && (!decStr || decStr === '')

  return {
    sign: isZero ? '' : sign,
    intStr,
    decStr,
    isZero,
  }
}

/** 中文万进制分段格式化的精度与取整选项 */
export interface FormatChineseSplitOptions {
  /** 是否显示小数（默认 true）；为 false 时强制不显示小数位 */
  showDecimals?: boolean
  /** 小数点后最多位数，默认 2 */
  maxDecimals?: number
  /** 取整模式：'round'(四舍五入, 默认) | 'floor'(向下截断) | 'ceil'(向上取整) */
  roundMode?: 'round' | 'floor' | 'ceil'
  /** 是否强制保留小数位数（默认 false，即去除末尾多余 0） */
  padDecimals?: boolean
}

/**
 * 将整数字符串按万进制拆分并加上中文单位（如 12345678 -> "1234万 5678"）
 */
function splitIntegerIntoChineseSections(intStr: string): string {
  const cleanInt = intStr.replace(/^0+(?=\d)/, '') || '0'
  if (cleanInt === '0') return '0'

  const sections: { val: number; unit: string }[] = []
  let remaining = cleanInt
  let unitIdx = 0

  while (remaining.length > 0) {
    const start = Math.max(0, remaining.length - 4)
    const chunk = remaining.slice(start)
    remaining = remaining.slice(0, start)

    const numVal = parseInt(chunk, 10)
    const unit = CHINESE_SECTION_UNITS[unitIdx] ?? ''
    sections.push({ val: numVal, unit })
    unitIdx++
  }

  const nonZeroSections: string[] = []
  for (let i = sections.length - 1; i >= 0; i--) {
    const sec = sections[i]
    if (sec.val > 0) {
      nonZeroSections.push(`${sec.val}${sec.unit}`)
    }
  }

  return nonZeroSections.length === 0 ? '0' : nonZeroSections.join(' ')
}

/**
 * 按照指定小数位与取整模式四舍五入/向下截断/向上取整
 */
function roundToMaxDecimals(
  val: number,
  maxDecimals: number,
  mode: 'round' | 'floor' | 'ceil',
  padDecimals: boolean
): string {
  const factor = Math.pow(10, maxDecimals)
  let rounded: number
  if (mode === 'floor') {
    rounded = Math.floor(val * factor + 1e-9) / factor
  } else if (mode === 'ceil') {
    rounded = Math.ceil(val * factor - 1e-9) / factor
  } else {
    rounded = Math.round(val * factor) / factor
  }

  if (padDecimals) {
    return rounded.toFixed(maxDecimals)
  }

  const str = rounded.toFixed(maxDecimals)
  return str.includes('.') ? str.replace(/\.?0+$/, '') : str
}

/** 按取整模式将非负数值收敛为整数 */
function roundUnsignedInteger(val: number, mode: 'round' | 'floor' | 'ceil'): number {
  if (mode === 'floor') return Math.floor(val + 1e-9)
  if (mode === 'ceil') return Math.ceil(val - 1e-9)
  return Math.round(val)
}

/**
 * 完整数字中文四位分段格式化（通用的完整数值悬浮展示，最多展示小数点后两位）
 * 例如：
 * 123477775211 -> "1234亿 7777万 5211"
 * 2000000000 -> "20亿"
 * 200005211 -> "2亿 5211"
 * 5211 -> "5211"
 * 10.5 -> "10.5"
 * 12345.678 -> "1万 2345.68"
 * 0 -> "0"
 * -123477775211 -> "-1234亿 7777万 5211"
 */
export function formatChineseSplitNumber(
  value: number | bigint | string,
  options?: FormatChineseSplitOptions | number
): string {
  const opts: FormatChineseSplitOptions =
    typeof options === 'number' ? { maxDecimals: options } : options ?? {}
  const { showDecimals = true, maxDecimals = 2, roundMode = 'round', padDecimals = false } = opts
  const effectiveDecimals = showDecimals ? maxDecimals : 0
  const effectivePad = showDecimals ? padDecimals : false

  if (typeof value === 'bigint') {
    const isNeg = value < 0n
    const absBig = isNeg ? -value : value
    if (absBig === 0n) return '0'
    return `${isNeg ? '-' : ''}${splitIntegerIntoChineseSections(absBig.toString())}`
  }

  const rawStr = String(value).trim()
  if (!rawStr || rawStr === 'NaN' || rawStr === 'undefined' || rawStr === 'null') {
    return '0'
  }

  const num = typeof value === 'number' ? value : Number(rawStr)
  if (isNaN(num)) return '0'
  if (!isFinite(num)) return num > 0 ? '∞' : '-∞'
  if (num === 0) return '0'

  const isNeg = num < 0
  const absVal = Math.abs(num)

  const roundedStr = roundToMaxDecimals(absVal, effectiveDecimals, roundMode, effectivePad)
  const [rawInt = '0', rawDec = ''] = roundedStr.split('.')
  const sectionStr = splitIntegerIntoChineseSections(rawInt)
  const decStr = effectivePad ? rawDec : rawDec.replace(/0+$/, '')

  const decPart = decStr ? `.${decStr}` : ''
  if (sectionStr === '0' && !decPart) return '0'
  return `${isNeg ? '-' : ''}${sectionStr}${decPart}`
}

/** 统计格式化文本中的数字字符数（不含符号、小数点与中文单位后缀） */
function countNumericDigits(text: string): number {
  let count = 0
  for (const char of text) {
    if (char >= '0' && char <= '9') count += 1
  }
  return count
}

/**
 * 在数字位数上限内格式化：智能精度——整数部分达到 3 位后不再显示小数（如 1447.89 → 1447），
 * 不足 3 位时保留最多 maxDecimals 位小数（如 1.06 → 1.06、9.999 → 9.99）；
 * 若数字位数仍超出 maxDigits 则逐位降低小数精度兜底。
 */
function formatWithinDigitLimit(
  val: number,
  maxDecimals: number,
  maxDigits: number,
  roundMode: 'round' | 'floor' | 'ceil',
  padDecimals: boolean,
): string {
  let decimals = val >= 100 ? 0 : maxDecimals
  let formatted = roundToMaxDecimals(val, decimals, roundMode, padDecimals)
  while (countNumericDigits(formatted) > maxDigits && decimals > 0) {
    decimals -= 1
    formatted = roundToMaxDecimals(val, decimals, roundMode, padDecimals)
  }
  return formatted
}

/**
 * 自动改后缀单位格式化：
 * 1. 智能精度——整数部分达到 3 位后不再显示小数（如 1447.89 → 1447、106万 → 106万），
 *    不足 3 位时最多保留 maxDecimals 位（默认 2，如 1.06万、9.99万）；
 * 2. 支持 showDecimals 开关：为 false 时原始数值先按 roundMode 取整（<1万不显示小数点，
 *    ≥1万进位到万/亿仍可按 maxDecimals 保留紧凑小数，若需连进位后也无小数可再传 maxDecimals=0）；
 * 3. 数字最多六个字符 (maxDigits=6) 兜底；
 * 4. 满万、亿、兆、京等阶梯自动进位改后缀，默认向下取整 (floor)
 */
export function formatUnitNumber(
  value: number | bigint | string,
  options?: FormatUnitOptions
): string {
  // 快路径：无格式化选项的非负小整数直接输出，跳过选项解析与阶梯计算（渲染热点优化）。
  if (options === undefined && typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 10000) {
    return String(value)
  }

  const {
    showDecimals = true,
    maxDecimals = 2,
    maxDigits = 6,
    roundMode = 'floor',
    padDecimals = false,
  } = options ?? {}

  const num = typeof value === 'number' ? value : Number(value)
  if (isNaN(num)) return '0'
  if (!isFinite(num)) return num > 0 ? '∞' : '-∞'
  if (num === 0) return '0'

  const isNeg = num < 0
  let absVal = Math.abs(num)

  // showDecimals=false：原始值先按取整模式规整为整数，保证 <1万 与悬停精确值绝不出现小数点；
  // 进位到万/亿后仍按 maxDecimals 保留紧凑小数（如 18500 → "1.85万"）。
  if (!showDecimals) {
    absVal = roundUnsignedInteger(absVal, roundMode)
    if (absVal === 0) return '0'
  }

  // 小于 10000，直接展示数值
  if (absVal < 10000) {
    const subDecimals = showDecimals ? maxDecimals : 0
    const subPad = showDecimals ? padDecimals : false
    const formatted = formatWithinDigitLimit(absVal, subDecimals, maxDigits, roundMode, subPad)
    if (Number(formatted) === 0) return formatted
    return `${isNeg ? '-' : ''}${formatted}`
  }

  // 匹配万进制阶梯
  let unitIndex = 0
  let scale = 1
  while (unitIndex < CHINESE_SECTION_UNITS.length - 1 && absVal >= scale * 10000) {
    scale *= 10000
    unitIndex++
  }

  let scaled = absVal / scale
  let formatted = formatWithinDigitLimit(scaled, maxDecimals, maxDigits, roundMode, padDecimals)

  // 检查进位是否达到 10000（例如 9999.996 万进位为 1 亿）
  if (Number(formatted) >= 10000 && unitIndex < CHINESE_SECTION_UNITS.length - 1) {
    unitIndex++
    scale *= 10000
    scaled = absVal / scale
    formatted = formatWithinDigitLimit(scaled, maxDecimals, maxDigits, roundMode, padDecimals)
  }

  // 降精度后整数位数仍超出上限：继续进位到更大的万进制单位；已到最大单位时尽力而为。
  while (countNumericDigits(formatted) > maxDigits && unitIndex < CHINESE_SECTION_UNITS.length - 1) {
    unitIndex++
    scale *= 10000
    scaled = absVal / scale
    formatted = formatWithinDigitLimit(scaled, 0, maxDigits, roundMode, padDecimals)
  }

  const unitSymbol = CHINESE_SECTION_UNITS[unitIndex]
  return `${isNeg ? '-' : ''}${formatted}${unitSymbol}`
}
