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
