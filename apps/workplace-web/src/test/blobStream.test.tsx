// @vitest-environment jsdom
// 화면 테스트 공통 셋업(setup.ts)이 jsdom 에 채운 Blob.stream 의 회귀 테스트 — 빠지면 Node 24.13 에서 파일 올리기 응답이 오지 않는다(WP-3305).
import { describe, expect, it } from 'vitest'

/** 스트림을 끝까지 읽어 글자로 돌려준다. */
const readText = (blob: Blob) => new Response(blob.stream()).text()

describe('jsdom 의 파일 읽기 보강 (WP-3305)', () => {
  it('올린 파일의 내용을 stream() 으로 읽는다', async () => {
    expect(await readText(new File(['견적서 abc'], 'a.txt'))).toBe('견적서 abc')
  })

  // MSW 가 요청을 복제해 같은 파일을 두 번 읽는다.
  it('같은 파일을 두 번 읽어도 전체가 나온다', async () => {
    const file = new File(['abc'], 'a.txt')
    expect(await readText(file)).toBe('abc')
    expect(await readText(file)).toBe('abc')
  })

  // 빈 조각을 먼저 내보내도 이은 글자는 같으므로, 첫 읽기에서 바로 끝나는지 본다.
  it('빈 파일은 빈 조각 없이 바로 끝난다', async () => {
    const { done } = await new File([], 'empty.txt').stream().getReader().read()
    expect(done).toBe(true)
  })

  it('자른 조각은 그 부분만 읽는다', async () => {
    expect(await readText(new Blob(['abcdef']).slice(1, 3))).toBe('bc')
  })
})
