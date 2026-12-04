// 옮김 검사(checkMove) 테스트 — 줄을 그대로 옮겼는지 다중집합 비교가 맞게 동작하는지 확인한다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkMove } from './move-check.mjs'

test('같은 줄이 다른 파일로 옮겨지면 통과한다', () => {
  assert.deepEqual(checkMove(['a\nb\n'], ['a\n', 'b\n']), { missing: [], extra: [] })
})

test('줄이 빠지면 missing 에 나온다', () => {
  assert.deepEqual(checkMove(['a\nb'], ['a']), { missing: ['b'], extra: [] })
})

test('고쳐 쓴 줄은 missing·extra 에 모두 나온다', () => {
  assert.deepEqual(checkMove(['a'], ['a2']), { missing: ['a'], extra: ['a2'] })
})

test('같은 줄이 두 번이면 두 번 있어야 한다', () => {
  assert.deepEqual(checkMove(['x\nx'], ['x']), { missing: ['x'], extra: [] })
  assert.deepEqual(checkMove(['x'], ['x\nx']), { missing: [], extra: ['x'] })
})

test('제목 줄·읽기 줄·표 구역은 새로 더해도 된다', () => {
  const next = ['# 제목\na\n→ 읽기: ref.md\n<!-- 읽는 때 표 -->\n| a | b |\n<!-- /읽는 때 표 -->\n']
  assert.deepEqual(checkMove(['a'], next), { missing: [], extra: [] })
})

test('줄 끝 공백·빈 줄 차이는 무시한다', () => {
  assert.deepEqual(checkMove(['a  \n\n\nb\r\n'], ['a\nb\n\n']), { missing: [], extra: [] })
})

test('표 마커 짝이 안 맞으면 throw', () => {
  assert.throws(() => checkMove(['a'], ['<!-- 읽는 때 표 -->\na']), /표/)
  assert.throws(() => checkMove(['<!-- /읽는 때 표 -->\na'], ['a']), /표/)
  assert.throws(() => checkMove(['a'], ['<!-- 읽는 때 표 -->\n<!-- 읽는 때 표 -->\n<!-- /읽는 때 표 -->']), /표/)
})

test('정확한 모양의 안내 줄은 새 쪽에만 있어도 extra 가 아니다', () => {
  assert.deepEqual(checkMove(['a'], ['a\n이 절은 ref.md 「절」 로 옮겼다 — 그 파일을 읽는다']), { missing: [], extra: [] })
})

test('안내 줄이 아닌 줄이 새에 없으면 missing 이다', () => {
  assert.deepEqual(checkMove(['a\nb'], ['a\n이 절은 ref.md 「절」 로 옮겼다 — 그 파일을 읽는다']), { missing: ['b'], extra: [] })
})

test('정확한 모양이 아닌 비슷한 줄은 면제되지 않는다', () => {
  assert.deepEqual(checkMove(['a'], ['a\n본 절은 ref.md 「절」 로 옮겼다 — 그 파일을 읽는다']), { missing: [], extra: ['본 절은 ref.md 「절」 로 옮겼다 — 그 파일을 읽는다'] })
  assert.deepEqual(checkMove(['a'], ['a\n- 이 절은 ref.md 「절」 로 옮겼다 — 그 파일을 읽는다']), { missing: [], extra: ['- 이 절은 ref.md 「절」 로 옮겼다 — 그 파일을 읽는다'] })
  assert.deepEqual(checkMove(['a'], ['a\n이 절은 ref.md 로 옮겼다 — 이 줄은 본문이다']), { missing: [], extra: ['이 절은 ref.md 로 옮겼다 — 이 줄은 본문이다'] })
})

test('옛 쪽의 「이 절은 …」 줄은 본문이라 새 쪽에 없으면 missing 이다', () => {
  assert.deepEqual(checkMove(['a\n이 절은 ref.md 「절」 로 옮겼다 — 그 파일을 읽는다'], ['a']), { missing: ['이 절은 ref.md 「절」 로 옮겼다 — 그 파일을 읽는다'], extra: [] })
})
