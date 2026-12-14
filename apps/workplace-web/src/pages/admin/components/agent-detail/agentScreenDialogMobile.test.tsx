// 작업 화면 창 — 모바일 폭(WP-2827): 제목은 이름만, 창은 화면 전체를 쓴다. 한 파일은 뷰포트 하나만 쓰므로 데스크톱 판정(agentScreenDialog.test.tsx)과 나눈다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { AgentScreenDialog } from './AgentScreenDialog'

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 100
    rows = 30
    open() {}
    write() {}
    focus() {}
    dispose() {}
    loadAddon() {}
    onData() {
      return { dispose() {} }
    }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} dispose() {} } }))

mockViewport()

describe('AgentScreenDialog (모바일)', () => {
  test('제목은 이름만, 창은 전체 화면', async () => {
    renderScreen(<AgentScreenDialog agentUserId={100} agentName="Kodi" open onOpenChange={() => {}} openSocket={() => ({ close() {} }) as unknown as WebSocket} />, {
      handlers: [http.post('/api/v1/admin/agents/100/screen-sessions', () => HttpResponse.json({ sessionId: 's', ticket: 't', expiresAt: 'x' }, { status: 201 }))],
    })
    const dialog = await screen.findByTestId('agent-screen-dialog')
    expect(dialog).toHaveAccessibleName('Kodi')
    expect(dialog).toHaveClass('h-dvh', 'max-h-dvh', 'w-full', 'max-w-full', 'rounded-none', 'border-0')
    expect(screen.queryByTestId('agent-screen-input-on')).not.toBeInTheDocument()
  })
})
