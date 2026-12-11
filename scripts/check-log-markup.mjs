#!/usr/bin/env node
// 日志富文本标记转义门禁。
//
// 服务端日志/传音模板用双花括号引用标记 {{kind:id|label}}（见 SimulationLogMapper 与
// frontend/src/logging/gameLogService.ts）。在 C# 插值字符串里 {{ / }} 是转义语法，
// 一旦直接写 {{mechanic:dodge|闪避}}，编译后只剩单花括号，前端正则不匹配，
// 玩家会在战斗日志里看到原文 `{mechanic:dodge|闪避}`。这类错误编译器不报、测试难覆盖，
// 故在此做源码级扫描：插值字符串内出现单层标记一律判定为缺陷。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path, { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const THIS_FILE = fileURLToPath(import.meta.url)
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
const PRIVATE_SERVER_DIR = path.resolve(ROOT, '..', 'DaoHua-Private', 'server')
export const KINDS = 'item|character|mechanic|action|location|ability|encounter|enemy|dungeon|trait|building|buff'
/** 只匹配「恰好两个左花括号」：{{kind:（排除已正确转义的 {{{{kind:） */
const BAD_MARKER = new RegExp(`(?<!\\{)\\{\\{(?!\\{)(${KINDS}):`, 'g')
const SCAN_DIRS = ['src', 'tests', 'tools']

function checkLiteralSegment(segment, baseLine, relPath, failures) {
  if (!segment.includes('{{')) return
  const lines = segment.split('\n')
  for (let offset = 0; offset < lines.length; offset += 1) {
    const lineText = lines[offset]
    BAD_MARKER.lastIndex = 0
    let match
    while ((match = BAD_MARKER.exec(lineText)) !== null) {
      failures.push(
        `${relPath}:${baseLine + offset} 插值字符串内的 ${match[0]} 会退化为单花括号，前端无法解析`,
      )
    }
  }
}

/**
 * 词法扫描单个 C# 源码文本，仅在插值字符串（$"..."、$@"..."、@$"..."、$"""..."""、$$"""..."""）的字面量段内
 * 检测未转义为四花括号的单层 {{kind: 标记；跳过注释、普通字符串及插值洞内的非插值普通字符串。
 */
export function scanCSharpInterpolatedLogMarkup(source, relPath = '<memory>') {
  const failures = []
  const len = source.length
  let pos = 0
  let line = 1

  function advance(count = 1) {
    for (let k = 0; k < count && pos < len; k += 1) {
      if (source[pos] === '\n') line += 1
      pos += 1
    }
  }

  function scanRegularString(interpolated) {
    let chunk = ''
    let chunkLine = line
    while (pos < len) {
      const ch = source[pos]
      if (ch === '\\') {
        chunk += source.slice(pos, Math.min(len, pos + 2))
        advance(2)
        continue
      }
      if (ch === '"' || ch === '\n') {
        if (interpolated && chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
        if (ch === '"') advance(1)
        return
      }
      if (interpolated && ch === '{') {
        if (source[pos + 1] === '{') {
          chunk += '{{'
          advance(2)
          continue
        }
        if (chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
        advance(1)
        scanCode(true)
        chunk = ''
        chunkLine = line
        continue
      }
      if (interpolated && ch === '}' && source[pos + 1] === '}') {
        chunk += '}}'
        advance(2)
        continue
      }
      chunk += ch
      advance(1)
    }
    if (interpolated && chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
  }

  function scanVerbatimString(interpolated) {
    let chunk = ''
    let chunkLine = line
    while (pos < len) {
      const ch = source[pos]
      if (ch === '"') {
        if (source[pos + 1] === '"') {
          chunk += '""'
          advance(2)
          continue
        }
        if (interpolated && chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
        advance(1)
        return
      }
      if (interpolated && ch === '{') {
        if (source[pos + 1] === '{') {
          chunk += '{{'
          advance(2)
          continue
        }
        if (chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
        advance(1)
        scanCode(true)
        chunk = ''
        chunkLine = line
        continue
      }
      if (interpolated && ch === '}' && source[pos + 1] === '}') {
        chunk += '}}'
        advance(2)
        continue
      }
      chunk += ch
      advance(1)
    }
    if (interpolated && chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
  }

  function scanRawString(dollars, quoteCount) {
    let chunk = ''
    let chunkLine = line
    while (pos < len) {
      if (source[pos] === '"') {
        let run = 0
        while (pos + run < len && source[pos + run] === '"') run += 1
        if (run >= quoteCount) {
          if (dollars > 0 && dollars < 3 && chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
          advance(run)
          return
        }
        chunk += source.slice(pos, pos + run)
        advance(run)
        continue
      }
      if (dollars > 0 && source[pos] === '{') {
        let braces = 0
        while (pos + braces < len && source[pos + braces] === '{') braces += 1
        // C# 11 原始插值串：连续 { 数 < dollars 时原样作为字面量（如 $$$""" 内 {{kind: 为合法字面量）；
        // dollars === 1（$"""）时 {{ 退化为单 {，{{{{ 才输出 {{；dollars === 2（$$"""）时 {{ 打开插值洞。
        if (dollars === 1) {
          if (braces >= 2) {
            const literalPairs = Math.floor(braces / 2)
            chunk += '{'.repeat(literalPairs * 2)
            advance(literalPairs * 2)
            continue
          }
          if (chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
          advance(1)
          scanCode(true)
          chunk = ''
          chunkLine = line
          continue
        }
        if (braces < dollars) {
          chunk += '{'.repeat(braces)
          advance(braces)
          continue
        }
        const literalLead = braces - dollars
        if (literalLead > 0) {
          chunk += '{'.repeat(literalLead)
          advance(literalLead)
        }
        if (dollars < 3 && chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
        advance(dollars)
        for (let d = 0; d < dollars; d += 1) {
          if (d === 0) scanCode(true)
          else if (source[pos] === '}') advance(1)
        }
        chunk = ''
        chunkLine = line
        continue
      }
      chunk += source[pos]
      advance(1)
    }
    if (dollars > 0 && dollars < 3 && chunk) checkLiteralSegment(chunk, chunkLine, relPath, failures)
  }

  function scanCode(stopAtClosingBrace) {
    let braceDepth = 0
    while (pos < len) {
      const ch = source[pos]
      if (ch === '/' && source[pos + 1] === '/') {
        while (pos < len && source[pos] !== '\n') advance(1)
        continue
      }
      if (ch === '/' && source[pos + 1] === '*') {
        advance(2)
        while (pos < len && !(source[pos] === '*' && source[pos + 1] === '/')) advance(1)
        advance(2)
        continue
      }
      if (ch === '\'') {
        advance(1)
        while (pos < len && source[pos] !== '\'' && source[pos] !== '\n') {
          if (source[pos] === '\\') advance(2)
          else advance(1)
        }
        if (source[pos] === '\'') advance(1)
        continue
      }
      if (ch === '$' || ch === '@' || ch === '"') {
        let p = pos
        let dollars = 0
        let ats = 0
        while (p < len && (source[p] === '$' || source[p] === '@')) {
          if (source[p] === '$') dollars += 1
          else ats += 1
          p += 1
        }
        if (p < len && source[p] === '"' && ats <= 1 && (ats === 0 || dollars <= 1)) {
          let quotes = 0
          while (p + quotes < len && source[p + quotes] === '"') quotes += 1
          if (ats === 0 && quotes >= 3) {
            advance((p - pos) + quotes)
            scanRawString(dollars, quotes)
            continue
          }
          advance((p - pos) + 1)
          if (ats === 1) scanVerbatimString(dollars === 1)
          else scanRegularString(dollars === 1)
          continue
        }
      }
      if (stopAtClosingBrace) {
        if (ch === '{') {
          braceDepth += 1
          advance(1)
          continue
        }
        if (ch === '}') {
          if (braceDepth === 0) {
            advance(1)
            return
          }
          braceDepth -= 1
          advance(1)
          continue
        }
      }
      advance(1)
    }
  }

  scanCode(false)
  return failures
}

function walk(dir, out = []) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    if (name === 'bin' || name === 'obj' || name === 'node_modules' || name === '.git') continue
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) walk(path, out)
    else if (path.endsWith('.cs')) out.push(path)
  }
  return out
}

function main() {
  const failures = []
  const scanRoots = SCAN_DIRS.map((dir) => join(ROOT, dir))
  if (existsSync(PRIVATE_SERVER_DIR)) {
    try {
      if (statSync(PRIVATE_SERVER_DIR).isDirectory()) scanRoots.push(PRIVATE_SERVER_DIR)
    } catch {
      // 无权限或挂载失效时跳过兄弟私有仓目录
    }
  }
  for (const dir of scanRoots) {
    for (const file of walk(dir)) {
      const relPath = path.relative(ROOT, file).replace(/\\/g, '/')
      failures.push(...scanCSharpInterpolatedLogMarkup(readFileSync(file, 'utf8'), relPath))
    }
  }

  if (failures.length === 0) {
    console.log('日志富文本标记转义校验通过：未发现插值字符串里的单层引用标记。')
    process.exit(0)
  }
  console.error(`日志富文本标记转义校验失败：共 ${failures.length} 处。正确写法是在插值字符串中使用 {{{{kind:id|label}}}}。`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
  main()
}
