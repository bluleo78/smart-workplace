// 첨부 줄 목록의 AI 화면 맥락(WP-3450) — aiRefs 를 주지 않는 화면(결재 문서)은 미리 보기를 열어도 읽기 식별자를 싣지 않는다.
// 게시글 쪽(aiRefs 를 주는 화면)은 components/ai/screen-context/aiScreenContext.test.tsx 가 전송 본문까지 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { ApprovalAttachments } from '@/components/approval-app/ApprovalAttachments'
import { currentScreenContext, ScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { withAppProviders } from '@/test/kits/appProviders'
import { renderScreen } from '@/test/renderScreen'

describe('첨부 미리 보기의 AI 화면 맥락', () => {
  test('aiRefs 를 주지 않은 첨부(결재)는 식별자를 싣지 않는다', async () => {
    const { user } = renderScreen(
      withAppProviders(
        <>
          <ApprovalAttachments documentId={3} files={[{ fileId: 55, name: '견적서.txt', mimeType: 'text/plain', sizeBytes: 1024 }]} />
          <ScreenContextProbe />
        </>,
      ),
      {
        handlers: [
          http.get('/api/v1/approval/documents/3/attachments/55/content', () => new HttpResponse('견적', { headers: { 'content-type': 'text/plain' } })),
        ],
      },
    )
    await user.click(screen.getByRole('button', { name: /견적서\.txt/ }))
    await waitFor(() => expect(currentScreenContext()?.focus?.label).toBe('견적서.txt'))
    expect(currentScreenContext()?.focus?.refs ?? {}).toEqual({})
  })
})
