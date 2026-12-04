// 옮김 검사 — 문서를 다른 파일들로 옮길 때 문장이 그대로인지(줄 다중집합이 같은지) 확인한다.
// 왜: 옮기기만 하고 고치지 않았음을 눈이 아니라 기계로 보증하기 위해.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const TABLE_OPEN = '<!-- 읽는 때 표 -->'
const TABLE_CLOSE = '<!-- /읽는 때 표 -->'

// 한 파일 텍스트를 비교 대상 줄 목록으로 만든다.
// 줄 끝 공백(CRLF 포함)을 지우고, 빈 줄과 예외 줄(제목 '#', '→ 읽기:', 표 구역, 새 쪽의 옮긴 자리 안내 줄(정확한 모양))을 뺀다.
// 표 구역 마커는 파일 안에서 열림·닫힘이 짝이 아니면 Error.
// 옮긴 자리 안내 줄의 정확한 모양 — 새 쪽에서만 면제한다(옛 쪽에 있으면 본문 줄이다).
const NOTICE = /^이 절은 \S+\.md 「.+」 로 옮겼다 — 그 파일을 읽는다$/

function normalize(text, isNew = false) {
  const lines = []
  let inTable = false
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (line === TABLE_OPEN) {
      if (inTable) throw new Error('표 구역이 중첩되었다')
      inTable = true
      continue
    }
    if (line === TABLE_CLOSE) {
      if (!inTable) throw new Error('표 구역 닫힘 마커에 짝이 없다')
      inTable = false
      continue
    }
    if (inTable || line === '') continue
    if (line.startsWith('#') || line.startsWith('→ 읽기:')) continue
    if (isNew && NOTICE.test(line)) continue
    lines.push(line)
  }
  if (inTable) throw new Error('표 구역이 닫히지 않았다')
  return lines
}

// 여러 파일의 줄을 하나의 맵(줄 → 횟수)으로 센다. 파일 경계는 상관없다(옮김이므로).
function count(texts, isNew = false) {
  const map = new Map()
  for (const t of texts) for (const l of normalize(t, isNew)) map.set(l, (map.get(l) ?? 0) + 1)
  return map
}

// 옛 파일들과 새 파일들의 줄 다중집합을 비교한다.
// missing: 옛에만 있거나 옛이 더 많은 줄 / extra: 새에만 있거나 새가 더 많은 줄.
export function checkMove(oldTexts, newTexts) {
  const o = count(oldTexts)
  const n = count(newTexts, true)
  // a 에 b 보다 더 많이 있는 줄(초과분)만 모은다.
  const surplus = (a, b) => {
    const out = []
    for (const [l, c] of a) for (let i = b.get(l) ?? 0; i < c; i++) out.push(l)
    return out
  }
  return { missing: surplus(o, n), extra: surplus(n, o) }
}

// CLI: --old 파일... --new 파일... 차이 없으면 ok(0), 있으면 차이를 출력하고 1.
function main(argv) {
  const olds = []
  const news = []
  let cur = null
  for (const a of argv) {
    if (a === '--old') cur = olds
    else if (a === '--new') cur = news
    else if (cur) cur.push(a)
  }
  const { missing, extra } = checkMove(olds.map((f) => readFileSync(f, 'utf8')), news.map((f) => readFileSync(f, 'utf8')))
  if (!missing.length && !extra.length) {
    console.log('ok')
    return 0
  }
  for (const l of missing) console.log('missing: ' + l)
  for (const l of extra) console.log('extra: ' + l)
  return 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
