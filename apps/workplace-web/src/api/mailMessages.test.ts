// @vitest-environment jsdom
// jsdom — blobToDataUri 가 FileReader 를 쓴다(node 에는 없다).
// 메일 본문 cid: 인라인 이미지 조회(fetchMailAttachmentDataUri, WP-65) — 받은 blob 을 첨부 메타 타입으로 감싼 data URI 로 바꾸는 배선.
// 옛 E2E 의 naturalWidth 디코드 확인을 대신한다(WP-2433 리뷰 후속): 화면 테스트(mailInbox.test.tsx)는 jsdom XHR 이 응답의 0x80 이상 바이트를
// 텍스트로 디코딩해 깨뜨려 data URI 접두만 볼 수 있으므로, 콘텐츠 경로·메타 타입 배선은 여기서, 바이트 변환은 blobContent.test.ts 에서 정확히 본다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { client } from './client'
import { fetchMailAttachmentDataUri, getMailConversation, listMessages } from './mailMessages'

const { fetchBlobByPath } = vi.hoisted(() => ({ fetchBlobByPath: vi.fn() }))
vi.mock('./blobContent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./blobContent')>()),
  fetchBlobByPath,
}))

describe('fetchMailAttachmentDataUri', () => {
  beforeEach(() => fetchBlobByPath.mockReset())

  it('첨부 콘텐츠 경로로 받은 바이트를 메타 타입(image/png)의 data URI 로 옮긴다 — 응답이 octet-stream 이어도', async () => {
    // PNG 머리 두 바이트(0x89 'P') — 0x80 이상 바이트가 그대로 옮겨지는지도 함께 본다.
    fetchBlobByPath.mockResolvedValue(new Blob([Uint8Array.from([0x89, 0x50])], { type: 'application/octet-stream' }))

    await expect(fetchMailAttachmentDataUri(5, 'image/png')).resolves.toBe('data:image/png;base64,iVA=')
    expect(fetchBlobByPath).toHaveBeenCalledWith('/mail/attachments/5/content')
  })
})

// WP-2982 대화 묶음 — 목록의 view=conversation 쿼리와 펼침 조회 경로.
describe('listMessages — view(WP-2982)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('listMessages 에 view 를 주면 view=conversation 쿼리가 붙고, 안 주면 view 가 없다', async () => {
    const spy = vi.spyOn(client, 'get').mockResolvedValue({ data: [] })
    await listMessages(1, 'INBOX')
    expect((spy.mock.calls[0][1] as { params: Record<string, unknown> }).params).not.toHaveProperty('view')
    await listMessages(1, 'INBOX', undefined, false, undefined, false, 50, null, null, undefined, false, 'conversation')
    expect((spy.mock.calls[1][1] as { params: Record<string, unknown> }).params).toMatchObject({ view: 'conversation' })
  })
})

describe('getMailConversation(WP-2982)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('getMailConversation 은 /mail/messages/{id}/conversation 을 부른다', async () => {
    const spy = vi.spyOn(client, 'get').mockResolvedValue({ data: [{ id: 7 }] })
    const ctl = new AbortController()
    await expect(getMailConversation(7, ctl.signal)).resolves.toEqual([{ id: 7 }])
    expect(spy.mock.calls[0][0]).toBe('/mail/messages/7/conversation')
    expect((spy.mock.calls[0][1] as { signal?: AbortSignal }).signal).toBe(ctl.signal)
  })
})
