// @vitest-environment jsdom
import { cleanup, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, test } from 'vitest'

import { htmlScriptsCheckHandlers } from '@/test/kits/wiki/htmlScriptsCheck'
import { renderScreen } from '@/test/renderScreen'
import type { WikiPublicShare } from '@/types/wiki'

import { WikiPublicSharePage } from './WikiPublicSharePage'

// 공개 공유 화면(WikiPublicSharePage)에서 본문 맨 주소가 클릭 가능한 링크로 그려지는지 검증한다(WP-3121).

const TOKEN = 'wsh_plainLink1'
const API = `/api/v1/public/wiki/shares/${TOKEN}`

afterEach(() => {
  cleanup()
})

describe('WikiPublicSharePage — 맨 주소 링크 데코레이션', () => {
  test('본문 마크다운의 맨 주소를 <a href target="_blank" rel="noopener noreferrer"> 로 렌더링한다', async () => {
    const body: WikiPublicShare = {
      workspaceName: '아이에이클라우드',
      rootPageId: 1,
      pages: [{ id: 1, parentId: null, title: '공개 문서', position: 0 }],
      page: {
        id: 1,
        title: '공개 문서',
        markdown: '참고 주소 https://example.com/plain 입니다.',
        updatedAt: '2026-12-21T00:00:00Z',
      },
    }

    renderScreen(
      <Routes>
        <Route path="/wiki/share/:token/*" element={<WikiPublicSharePage />} />
        <Route path="*" element={null} />
      </Routes>,
      {
        path: `/wiki/share/${TOKEN}`,
        handlers: [
          ...htmlScriptsCheckHandlers().handlers,
          http.get(API, () => HttpResponse.json(body)),
        ],
      },
    )

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '공개 문서' })).toBeTruthy()
    })

    await waitFor(() => {
      const link = document.querySelector<HTMLAnchorElement>('a[href="https://example.com/plain"]')
      expect(link).not.toBeNull()
      expect(link?.getAttribute('target')).toBe('_blank')
      expect(link?.getAttribute('rel')).toBe('noopener noreferrer')
    })
  })
})
