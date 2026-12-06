// @vitest-environment jsdom
// jsdom — blobToDataUri 가 FileReader 를 쓴다(node 에는 없다).
import { describe, expect, it } from 'vitest'

import { blobToDataUri, stripApiPrefix } from './blobContent'

// 1x1 투명 PNG — 0x89 같은 0x80 이상 바이트가 있어 텍스트로 한 번이라도 디코딩되면 깨진다.
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

describe('blobToDataUri', () => {
  // 메일 본문 cid: 인라인 이미지가 쓰는 변환 — 바이트가 그대로 base64 로 옮겨지는지 정확히 본다(까닭은 mailMessages.test.ts 머리 주석).
  it('octet-stream blob 을 주어진 타입으로 다시 감싸고 바이트를 그대로 base64 로 옮긴다', async () => {
    const png = Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0))
    const uri = await blobToDataUri(new Blob([png], { type: 'application/octet-stream' }), 'image/png')
    expect(uri).toBe(`data:image/png;base64,${PNG_BASE64}`)
  })

  it('타입을 주지 않으면 blob 의 타입을 쓴다', async () => {
    const uri = await blobToDataUri(new Blob([Uint8Array.from([0x89, 0x50])], { type: 'image/png' }))
    expect(uri).toBe('data:image/png;base64,iVA=')
  })
})

describe('stripApiPrefix', () => {
  it('앞의 /api/v1 접두어를 제거한다 (client baseURL 과 중복 방지)', () => {
    expect(stripApiPrefix('/api/v1/wiki/attachments/7/content')).toBe(
      '/wiki/attachments/7/content',
    )
  })

  it('접두어가 없으면 그대로 둔다', () => {
    expect(stripApiPrefix('/wiki/attachments/7/content')).toBe('/wiki/attachments/7/content')
  })

  it('경로 중간의 /api/v1 은 건드리지 않는다', () => {
    expect(stripApiPrefix('/files/api/v1/x')).toBe('/files/api/v1/x')
  })
})
