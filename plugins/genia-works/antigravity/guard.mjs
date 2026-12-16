#!/usr/bin/env node
// Antigravity(agy) PreToolUse hook(WP-2913) — hooks.json 이 부른다. 키 저장소·헤더 스크립트·agy 설정·구독 토큰에 닿는 도구 호출이면
// stdout 에 {"decision":"deny","reason":...} 한 줄을 쓰고, 아니면 아무것도 쓰지 않는다. 어떤 경우에도 종료 0 —
// 입력을 읽지 못하거나 판정(모듈 불러오기 포함)이 예외를 내도 막지 않는다(hook 오류로 모든 도구가 멈추지 않게).
// 막는 판정은 lib.mjs 의 guardDecision 한곳이다. lib.mjs 를 정적 import 하면 불러오기 실패가 종료 0 을 깨므로 try 안에서 동적으로 부른다.
// stdin 이 닫히기(EOF)를 기다리지 않는다(WP-2913 리뷰) — agy 가 파이프를 열어 두면 hook 이 시간 초과(10초)로 끝나고 오류는 통과로 처리된다.
// 그래서 조각이 올 때마다 지금까지 받은 것이 온전한 JSON 이면 바로 판정하고, 3초 안에 온전한 입력이 오지 않으면 막지 않고 끝낸다.
let raw = ''
let decided = false
// 3초 안에 온전한 입력이 오지 않으면 막지 않고 끝낸다 — 판정에 들어가면 decide 가 푼다.
const watchdog = setTimeout(() => process.exit(0), 3000)
watchdog.unref?.()
// 판정 모듈은 stdin 을 읽는 동안 미리 불러 둔다(도구 호출마다 뜨는 프로세스라 불러오기를 읽기와 겹친다). 실패는 decide 의 try 가 받는다.
const lib = import('./lib.mjs')
lib.catch(() => {})

async function decide(input) {
  if (decided) return
  decided = true
  // 판정에 들어가면 3초 감시를 푼다(WP-2913 리뷰) — 부하로 판정이 늦어도 막을 호출을 통과시키지 않게. 바깥 한도는 agy 의 hook 시간 초과(10초).
  clearTimeout(watchdog)
  try {
    const { guardDecision } = await lib
    const reason = guardDecision(input)
    if (reason) process.stdout.write(JSON.stringify({ decision: 'deny', reason }) + '\n')
  } catch {
    // 불러오기 오류·판정 예외는 막지 않는다.
  }
  process.exit(0)
}

// 받은 것이 온전한 JSON 객체면 그 값, 아직 덜 왔거나 깨졌으면 undefined. 끝이 `}` 가 아니면 해석하지 않는다 —
// 큰 입력이 여러 조각으로 올 때 조각마다 전체를 다시 해석하지 않게.
function tryParse(text) {
  if (!text.trimEnd().endsWith('}')) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  raw += d
  const input = tryParse(raw)
  if (input !== undefined) decide(input)
})
// 마지막 조각까지 data 에서 해석해 보았으므로, 끝났는데 판정이 시작되지 않았으면 온전한 입력이 없던 것이다 — 막지 않고 끝낸다.
// (판정 중이면 끝내지 않는다 — 막는 답을 쓰기 전에 끊지 않게.)
process.stdin.on('end', () => {
  if (!decided) process.exit(0)
})
process.stdin.on('error', () => process.exit(0))
