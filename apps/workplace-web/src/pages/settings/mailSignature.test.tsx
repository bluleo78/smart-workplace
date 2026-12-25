// 설정 › 메일 계정 「서명」 카드(WP-1517) 화면 테스트 — 불러오기·로딩·실패, 스위치 기본값, 저장 payload·응답 반영,
// 비우기, 가져오지 못한 이미지 알림, 저장 실패 문구, 서명 이미지의 인증 요청 그리기를 본다.
// 붙여넣은 서명 「원본 그대로」 모드(WP-1726) — 모드 전환·미리 보기·payload pasted·클래스 서식 인라인·편집기로 바꾸기·다시 붙여넣기.
// 실제 브라우저 붙여넣기와 화면 배선은 e2e/pages/mail/mail-signature.spec.ts(@input·@wiring)가 본다.
import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { AxiosError } from 'axios'
import { delay, http, HttpResponse } from 'msw'
import { useState } from 'react'
import { toast } from 'sonner'
import { describe, expect, test, vi } from 'vitest'

import { client } from '@/api/client'
import { signaturePutTimeoutMs } from '@/api/mailSignature'
import { SIGNATURE_REFRESH_WAIT_MS } from '@/hooks/queries/useMailSignature'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { expectBusyButton, expectReadyButton } from '@/test/dialogSubmit'
import { record } from '@/test/kits/mail/testkit-b4'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { controlOnline } from '@/test/offline'
import { renderScreen } from '@/test/renderScreen'
import type { MailSignature, UpdateMailSignatureRequest } from '@/types/mailSignature'

import { createMailSignature } from '../../../e2e/factories/mailSignature.factory'
import { MailSignatureCard } from './MailSignatureCard'

const API = '/api/v1'
const GUIDE =
  'Outlook 서명을 쓰려면 Outlook 의 설정 › 계정 › 서명에서 서명을 모두 선택해 복사(Ctrl+C)한 뒤 아래에 붙여 넣으세요. 글꼴·색·로고 이미지·링크가 그대로 들어옵니다.'

type Opts = {
  saved?: MailSignature
  /** PUT 응답 — 기본은 받은 값을 그대로 저장한 것처럼 돌려준다. */
  reply?: (body: UpdateMailSignatureRequest) => Response | Promise<Response>
}

/** 카드를 띄운다 — PUT 요청은 puts 에 쌓인다. */
function openCard({ saved = createMailSignature(), reply }: Opts = {}) {
  const put = record<UpdateMailSignatureRequest>('put', `${API}/mail/signature`, ({ body }) =>
    reply ? reply(body) : HttpResponse.json(createMailSignature({ ...body, updatedAt: '2026-11-12T00:00:00Z' })),
  )
  const view = renderScreen(<MailSignatureCard />, {
    path: '/settings/mail',
    handlers: [http.get(`${API}/mail/signature`, () => HttpResponse.json(saved)), put.handler],
  })
  return { ...view, puts: put.calls }
}

const editor = () => screen.getByTestId('mail-signature-editor')
const saveButton = () => screen.getByRole('button', { name: '저장' })
const clearButton = () => screen.getByRole('button', { name: '비우기' })

describe('서명 카드', () => {
  test('안내문과 스위치 기본값이 보인다', async () => {
    openCard()
    expect(await screen.findByRole('heading', { name: '서명' })).toBeInTheDocument()
    await screen.findByTestId('mail-signature-editor')
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === GUIDE)).toBeInTheDocument()
    // 굵게는 「설정 › 계정 › 서명」 한 군데.
    expect(screen.getByText('설정 › 계정 › 서명').tagName).toBe('STRONG')
    expect(screen.getByText('서명을 자동으로 넣을 메일')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '새 메일' })).toBeChecked()
    expect(screen.getByRole('switch', { name: '답장·전달' })).not.toBeChecked()
    // 빈 서명이면 비울 것도, 저장할 것도 없다.
    expect(clearButton()).toHaveAttribute('aria-disabled', 'true')
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  })

  test('불러오는 동안은 스켈레톤, 실패하면 다시 시도로 불러온다', async () => {
    let fail = true
    const view = renderScreen(<MailSignatureCard />, {
      handlers: [
        http.get(`${API}/mail/signature`, async () => {
          await delay(50)
          return fail
            ? HttpResponse.json({ message: 'server error' }, { status: 500 })
            : HttpResponse.json(createMailSignature({ html: '<p>홍길동</p>' }))
        }),
      ],
    })
    expect(screen.getByTestId('mail-signature-loading')).toBeInTheDocument()
    expect(await screen.findByText('서명을 불러오지 못했습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('mail-signature-editor')).not.toBeInTheDocument()
    fail = false
    await view.user.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText('홍길동')).toBeInTheDocument()
  })

  test('서명을 고치는 중 재조회가 실패해도 편집기와 내용이 남는다', async () => {
    let gets = 0
    const view = renderScreen(<MailSignatureCard />, {
      handlers: [
        http.get(`${API}/mail/signature`, () =>
          ++gets === 1
            ? HttpResponse.json(createMailSignature({ html: '<p>홍길동</p>' }))
            : HttpResponse.json({ message: 'server error' }, { status: 500 }),
        ),
      ],
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    await view.user.click(clearButton())
    await waitFor(() => expect(within(editor()).queryByText('홍길동')).not.toBeInTheDocument())
    const edited = editor()

    await act(() => view.queryClient.refetchQueries({ queryKey: ['mail', 'signature'] }))
    expect(gets).toBe(2)
    await waitFor(() => expect(view.queryClient.getQueryState(['mail', 'signature'])?.status).toBe('error'))
    // 조회 상태가 화면에 반영될 틈 — 다시 그려진 뒤에도 같은 편집기다(새로 마운트되면 고친 것이 사라진다).
    await act(() => delay(20))
    expect(screen.queryByText('서명을 불러오지 못했습니다')).not.toBeInTheDocument()
    expect(editor()).toBe(edited)
    expect(within(edited).queryByText('홍길동')).not.toBeInTheDocument()
    expect(saveButton()).not.toHaveAttribute('aria-disabled')
  })

  test('다시 부르는 동안에도 「다시 시도」가 남는다', async () => {
    let gets = 0
    const held = gate()
    const view = renderScreen(<MailSignatureCard />, {
      handlers: [
        http.get(`${API}/mail/signature`, async () => {
          if (++gets === 1) return HttpResponse.json({ message: 'server error' }, { status: 500 })
          await held.promise
          return HttpResponse.json(createMailSignature({ html: '<p>홍길동</p>' }))
        }),
      ],
    })
    await clickRetryAndExpectErrorKept(view.user, 'mail-signature-error', () => gets)
    expect(screen.queryByTestId('mail-signature-loading')).not.toBeInTheDocument()
    held.release()
    expect(await screen.findByText('홍길동')).toBeInTheDocument()
  })

  test('오프라인에서 「다시 시도」를 누르면 끊김을 알리고 다시 연결되면 이어 받는다', async () => {
    let fail = true
    const view = renderScreen(<MailSignatureCard />, {
      handlers: [
        http.get(`${API}/mail/signature`, () =>
          fail ? HttpResponse.json({ message: 'server error' }, { status: 500 }) : HttpResponse.json(createMailSignature({ html: '<p>홍길동</p>' })),
        ),
      ],
    })
    const retry = await screen.findByRole('button', { name: '다시 시도' })
    fail = false
    act(() => onlineManager.setOnline(false))
    try {
      await view.user.click(retry)
      expect(await screen.findByText(LIST_PAUSED_LABEL)).toBeInTheDocument()
      expect(retry).toHaveAttribute('aria-disabled', 'true')
    } finally {
      act(() => onlineManager.setOnline(true))
    }
    expect(await screen.findByText('홍길동')).toBeInTheDocument()
  })

  test('저장된 서명이 편집기에 보이고 저장은 꺼져 있다', async () => {
    openCard({ saved: createMailSignature({ html: '<p>홍길동</p>', autoNew: false, autoReply: true }) })
    expect(await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '새 메일' })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: '답장·전달' })).toBeChecked()
    expect(clearButton()).not.toHaveAttribute('aria-disabled')
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  })

  test('스위치를 바꾸고 저장하면 payload 에 실리고, 저장 뒤 다시 꺼진다', async () => {
    const { user, puts } = openCard({ saved: createMailSignature({ html: '<p>홍길동</p>' }) })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    await user.click(screen.getByRole('switch', { name: '답장·전달' }))
    expect(saveButton()).not.toHaveAttribute('aria-disabled')
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual({ html: '<p>홍길동</p>', autoNew: true, autoReply: true, pasted: false })
    expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-disabled', 'true'))
    expect(screen.getByRole('switch', { name: '답장·전달' })).toBeChecked()
  })

  test('스위치를 되돌리면 바뀐 것이 없어 저장이 다시 꺼진다', async () => {
    const { user } = openCard({ saved: createMailSignature({ html: '<p>홍길동</p>' }) })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    await user.click(screen.getByRole('switch', { name: '새 메일' }))
    expect(saveButton()).not.toHaveAttribute('aria-disabled')
    await user.click(screen.getByRole('switch', { name: '새 메일' }))
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  })

  test('저장 응답의 정리된 서명으로 편집기를 갈아 끼운다', async () => {
    const { user } = openCard({
      saved: createMailSignature({ html: '<p>홍길동</p>' }),
      reply: (body) => HttpResponse.json(createMailSignature({ ...body, html: '<p>홍길동 (정리됨)</p>' })),
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    await user.click(screen.getByRole('switch', { name: '새 메일' }))
    await user.click(saveButton())
    expect(await within(editor()).findByText('홍길동 (정리됨)')).toBeInTheDocument()
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-disabled', 'true'))
  })

  test('저장하는 동안 고친 내용은 응답으로 덮지 않고 바뀜으로 남긴다', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { user, puts } = openCard({
      saved: createMailSignature({ html: '<p>홍길동</p>' }),
      reply: async (body) => {
        await gate
        return HttpResponse.json(createMailSignature({ ...body, html: '<p>홍길동 (정리됨)</p>' }))
      },
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    await user.click(screen.getByRole('switch', { name: '새 메일' }))
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    // 응답이 오기 전에 편집기를 비우고 「답장·전달」도 켠다.
    await user.click(screen.getByRole('button', { name: '비우기' }))
    await waitFor(() => expect(within(editor()).queryByText('홍길동')).not.toBeInTheDocument())
    await user.click(screen.getByRole('switch', { name: '답장·전달' }))
    release()
    expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
    // 정리된 서버 값으로 갈아 끼우지 않는다 — 비운 편집기와 켠 스위치가 그대로이고, 저장할 것이 남아 있다.
    expect(within(editor()).queryByText('홍길동 (정리됨)')).not.toBeInTheDocument()
    expect(within(editor()).queryByText('홍길동')).not.toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '답장·전달' })).toBeChecked()
    expect(screen.getByRole('switch', { name: '새 메일' })).not.toBeChecked()
    await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled'))
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(puts[1].body).toEqual({ html: '', autoNew: false, autoReply: true, pasted: false })
  })

  test('비우기는 편집기만 비우고, 저장해야 빈 서명으로 반영된다', async () => {
    const { user, puts } = openCard({ saved: createMailSignature({ html: '<p>홍길동</p>' }) })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    await user.click(screen.getByRole('button', { name: '비우기' }))
    await waitFor(() => expect(within(editor()).queryByText('홍길동')).not.toBeInTheDocument())
    expect(puts).toHaveLength(0)
    expect(clearButton()).toHaveAttribute('aria-disabled', 'true')
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    // 편집기의 빈 문서(<p></p>)는 서버의 「서명 없음」과 같은 '' 로 보낸다.
    expect(puts[0].body).toEqual({ html: '', autoNew: true, autoReply: false, pasted: false })
  })

  test('가져오지 못한 이미지는 개수를 알린다', async () => {
    const { user } = openCard({
      saved: createMailSignature({ html: '<p>홍길동</p>' }),
      reply: (body) => HttpResponse.json(createMailSignature({ ...body, droppedImageCount: 2 })),
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    await user.click(screen.getByRole('switch', { name: '새 메일' }))
    await user.click(saveButton())
    expect(await screen.findByText('이미지 2개를 가져오지 못해 뺐습니다')).toBeInTheDocument()
    expect(screen.getByText('서명은 저장했습니다. 이미지를 복사해 서명 칸에 직접 붙여 넣으세요')).toBeInTheDocument()
    expect(screen.queryByText('서명을 저장했습니다')).not.toBeInTheDocument()
  })

  test('저장 실패는 서버 문구로 알리고 다시 저장할 수 있다', async () => {
    const { user } = openCard({
      saved: createMailSignature({ html: '<p>홍길동</p>' }),
      reply: () => HttpResponse.json({ status: 400, message: '서명이 너무 깁니다' }, { status: 400 }),
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    await user.click(screen.getByRole('switch', { name: '새 메일' }))
    await user.click(saveButton())
    expect(await screen.findByText('서명이 너무 깁니다')).toBeInTheDocument()
    expect(saveButton()).not.toHaveAttribute('aria-disabled')
  })

  test('서명 이미지 경로는 인증 요청으로 받아 그린다', async () => {
    const image = record('get', `${API}/mail/signature/images/:id`, () =>
      HttpResponse.arrayBuffer(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer, { headers: { 'Content-Type': 'image/png' } }),
    )
    renderScreen(<MailSignatureCard />, {
      handlers: [
        http.get(`${API}/mail/signature`, () =>
          HttpResponse.json(createMailSignature({ html: '<p>홍길동<img src="/api/v1/mail/signature/images/7" width="120"></p>' })),
        ),
        image.handler,
      ],
    })
    const node = await within(await screen.findByTestId('mail-signature-editor')).findByTestId('signature-image')
    await waitFor(() => expect(image.calls.map((c) => c.url.pathname)).toEqual(['/api/v1/mail/signature/images/7']))
    // 인증 경로를 그대로 <img src> 로 쓰지 않는다 — 받은 바이트의 objectURL 로 그린다.
    // alt 가 비어 있어 img 역할이 아니다(장식) — 요소로 찾는다.
    await waitFor(() => expect(node.querySelector('img')).not.toBeNull())
    const img = node.querySelector('img') as HTMLImageElement
    expect(img.getAttribute('src')).toMatch(/^blob:/)
    expect(img).toHaveAttribute('width', '120')
  })

  test('열 수 없는 이미지 주소는 「불러올 수 없음」으로 보이고 저장에는 그대로 실린다', async () => {
    const { user, puts } = openCard({
      saved: createMailSignature({ html: '<p>홍길동<img src="file:///C:/sig/image001.png"></p>' }),
    })
    const node = await within(await screen.findByTestId('mail-signature-editor')).findByTestId('signature-image')
    expect(within(node).getByText('불러올 수 없음')).toBeInTheDocument()
    await user.click(screen.getByRole('switch', { name: '새 메일' }))
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    // 서버가 빼고 droppedImageCount 로 알려 주도록 편집기는 버리지 않는다.
    expect(puts[0].body.html).toContain('src="file:///C:/sig/image001.png"')
  })
})

/** 붙여넣기 이벤트를 보낸다 — jsdom 에는 DataTransfer 가 없어 getData 만 흉내 낸다. */
function paste(el: HTMLElement, data: { html?: string; text?: string }) {
  const types = [data.html != null ? 'text/html' : null, data.text != null ? 'text/plain' : null].filter(Boolean) as string[]
  const clipboardData = {
    getData: (type: string) => (type === 'text/html' ? (data.html ?? '') : type === 'text/plain' ? (data.text ?? '') : ''),
    types,
    files: [] as unknown as FileList,
    items: [] as unknown as DataTransferItemList,
  }
  act(() => {
    fireEvent.paste(el, { clipboardData })
  })
}

/** Outlook 데스크톱 서명 복사본 모양 — 껍데기·클래스 규칙(MsoNormal)·표·링크. */
const OUTLOOK_PASTE =
  '<html><head><style><!--p.MsoNormal{font-family:"Malgun Gothic";font-size:10pt;color:#222}--></style></head><body>' +
  '<!--StartFragment--><table><tbody><tr><td><p class="MsoNormal">홍길동</p>' +
  '<p class="MsoNormal"><a href="https://example.com" style="color:black;text-decoration:none">example</a></p>' +
  '</td></tr></tbody></table><!--EndFragment--></body></html>'

const PREVIEW_LABEL = '붙여넣은 서명 · 원본 그대로'
const previewFrame = () => within(screen.getByTestId('mail-signature-pasted')).getByTitle('서명') as HTMLIFrameElement

describe('붙여넣은 서명 「원본 그대로」', () => {
  test('표·클래스 서식이 든 서명을 붙여 넣으면 미리 보기로 바뀌고 pasted:true 와 인라인 서식으로 저장한다', async () => {
    const { user, puts } = openCard()
    paste(await screen.findByTestId('mail-signature-editor'), { html: OUTLOOK_PASTE, text: '홍길동\nexample' })

    expect(await screen.findByText(PREVIEW_LABEL)).toBeInTheDocument()
    expect(screen.queryByTestId('mail-signature-editor')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '다시 붙여넣기' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '편집기로 바꾸기' })).toBeInTheDocument()
    // 미리 보기는 격리 iframe — 서명 HTML 이 문서에 그대로 실린다.
    expect(previewFrame().getAttribute('srcdoc')).toContain('홍길동')
    expect(previewFrame()).toHaveClass('bg-white')

    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    const body = puts[0].body
    expect(body.pasted).toBe(true)
    expect(body.html).toContain('<table>')
    // 클래스 규칙이 인라인으로 옮겨지고, <style>·껍데기·주석은 남지 않는다.
    expect(body.html).toMatch(/<p class="MsoNormal" style="font-family:&quot;Malgun Gothic&quot;;font-size:10pt;color:#222">홍길동<\/p>/)
    expect(body.html).not.toMatch(/<style|<html|<!--/)
    // 링크의 원본 인라인 색이 클래스 규칙보다 앞서 남는다.
    expect(body.html).toContain('color:black;text-decoration:none')
    expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
    // 저장 응답의 서명으로 미리 보기를 다시 그리고, 저장은 다시 꺼진다.
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-disabled', 'true'))
    expect(screen.getByText(PREVIEW_LABEL)).toBeInTheDocument()
  })

  test('불러온 pasted 서명은 편집기 대신 미리 보기로 열린다', async () => {
    openCard({ saved: createMailSignature({ html: '<table><tbody><tr><td>홍길동</td></tr></tbody></table>', pasted: true }) })
    expect(await screen.findByText(PREVIEW_LABEL)).toBeInTheDocument()
    expect(screen.queryByTestId('mail-signature-editor')).not.toBeInTheDocument()
    expect(previewFrame().getAttribute('srcdoc')).toContain('<td>홍길동</td>')
    // 카드보다 넓은 표 서명은 잘리지 않고 가로로 스크롤된다(세로는 내용에 맞춘다). 스크롤은 body(창)가 아니라 내용을 감싼 칸이 맡는다 —
    // body 가 스크롤하면 가로 스크롤 막대가 창 안쪽을 차지해 높이 보고에 들지 않고 표 마지막 줄이 막대에 가린다.
    const frameDoc = new DOMParser().parseFromString(previewFrame().getAttribute('srcdoc') ?? '', 'text/html')
    const scroller = frameDoc.querySelector('[data-mail-signature-scroll]') as HTMLElement
    expect(scroller.style.overflowX).toBe('auto')
    expect(scroller.querySelector('td')?.textContent).toBe('홍길동')
    expect(previewFrame().getAttribute('srcdoc')).not.toContain('body{overflow-x:auto')
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  })

  test('편집기로 바꾸기는 확인을 받고, 그 HTML 로 편집기를 열어 pasted:false 로 저장한다', async () => {
    const { user, puts } = openCard({ saved: createMailSignature({ html: '<p style="color:#1F4E79">홍길동</p>', pasted: true }) })
    await screen.findByText(PREVIEW_LABEL)
    await user.click(screen.getByRole('button', { name: '편집기로 바꾸기' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('편집기로 바꾸면 일부 서식이 빠질 수 있습니다')).toBeInTheDocument()
    // 취소하면 그대로다.
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    expect(screen.getByText(PREVIEW_LABEL)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '편집기로 바꾸기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '바꾸기' }))
    expect(await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')).toBeInTheDocument()
    expect(screen.queryByText(PREVIEW_LABEL)).not.toBeInTheDocument()
    // 모드가 바뀐 것만으로도 저장할 것이 있다.
    expect(saveButton()).not.toHaveAttribute('aria-disabled')
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body.pasted).toBe(false)
    expect(puts[0].body.html).toContain('홍길동')
  })

  test('비우기는 빈 편집기로 돌아가고 pasted:false 로 저장한다', async () => {
    const { user, puts } = openCard({ saved: createMailSignature({ html: '<table><tbody><tr><td>홍길동</td></tr></tbody></table>', pasted: true }) })
    await screen.findByText(PREVIEW_LABEL)
    await user.click(screen.getByRole('button', { name: '비우기' }))
    await screen.findByTestId('mail-signature-editor')
    expect(screen.queryByText(PREVIEW_LABEL)).not.toBeInTheDocument()
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual({ html: '', autoNew: true, autoReply: false, pasted: false })
  })

  test('다시 붙여넣기는 붙여 넣을 칸을 열고, 붙인 서명으로 미리 보기를 바꾼다', async () => {
    const { user, puts } = openCard({ saved: createMailSignature({ html: '<table><tbody><tr><td>옛 서명</td></tr></tbody></table>', pasted: true }) })
    await screen.findByText(PREVIEW_LABEL)
    await user.click(screen.getByRole('button', { name: '다시 붙여넣기' }))
    const zone = screen.getByRole('textbox', { name: '여기에 서명을 붙여 넣으세요' })
    paste(zone, { html: '<table><tbody><tr><td style="color:#1F4E79">새 서명</td></tr></tbody></table>' })
    await waitFor(() => expect(previewFrame().getAttribute('srcdoc')).toContain('새 서명'))
    expect(screen.queryByRole('textbox', { name: '여기에 서명을 붙여 넣으세요' })).not.toBeInTheDocument()
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toMatchObject({ pasted: true })
    expect(puts[0].body.html).toContain('새 서명')
  })

  test('다시 붙여넣기에 서식 없는 글을 붙이면 편집기로 넘어가 그 글을 넣는다', async () => {
    const { user } = openCard({ saved: createMailSignature({ html: '<table><tbody><tr><td>옛 서명</td></tr></tbody></table>', pasted: true }) })
    await screen.findByText(PREVIEW_LABEL)
    await user.click(screen.getByRole('button', { name: '다시 붙여넣기' }))
    paste(screen.getByRole('textbox', { name: '여기에 서명을 붙여 넣으세요' }), { text: '홍길동\n개발팀' })
    const ed = await screen.findByTestId('mail-signature-editor')
    expect(await within(ed).findByText('홍길동')).toBeInTheDocument()
    expect(within(ed).getByText('개발팀')).toBeInTheDocument()
    expect(screen.queryByText(PREVIEW_LABEL)).not.toBeInTheDocument()
  })

  test('굵게·링크만 든 서명을 붙여 넣으면 편집기 그대로다', async () => {
    const { user, puts } = openCard()
    const ed = await screen.findByTestId('mail-signature-editor')
    paste(ed, { html: '<p><strong>홍길동</strong> <a href="https://example.com">example</a></p>', text: '홍길동 example' })
    expect(await within(editor()).findByText('홍길동')).toBeInTheDocument()
    expect(screen.queryByText(PREVIEW_LABEL)).not.toBeInTheDocument()
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body.pasted).toBe(false)
    expect(puts[0].body.html).toContain('<strong>홍길동</strong>')
  })
})

describe('붙여넣은 서명 — 코드 리뷰 반영', () => {
  test('글이 있는 편집기 중간에 서식 있는 조각을 붙이면 미리 보기로 바꾸지 않고 편집기에 넣는다', async () => {
    const { user, puts } = openCard({ saved: createMailSignature({ html: '<p>홍길동</p>' }) })
    const ed = await screen.findByTestId('mail-signature-editor')
    await within(ed).findByText('홍길동')
    // 웹 페이지에서 전화번호를 복사하면 크롬이 <span style> 을 붙인다 — 이미 쓴 서명을 지우면 안 된다.
    paste(ed, { html: '<span style="color:#333">010-1234-5678</span>', text: '010-1234-5678' })
    expect(await within(editor()).findByText(/010-1234-5678/)).toBeInTheDocument()
    expect(within(editor()).getByText(/홍길동/)).toBeInTheDocument()
    expect(screen.queryByText(PREVIEW_LABEL)).not.toBeInTheDocument()
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body.pasted).toBe(false)
  })

  test('글이 있어도 전체를 고른 뒤 서식 있는 서명을 붙이면 통째로 바꾸는 것이라 미리 보기로 바뀐다', async () => {
    const { user } = openCard({ saved: createMailSignature({ html: '<p>홍길동</p>' }) })
    const ed = await screen.findByTestId('mail-signature-editor')
    await within(ed).findByText('홍길동')
    await user.click(ed)
    await user.keyboard('{Control>}a{/Control}')
    paste(ed, { html: '<table><tbody><tr><td>새 서명</td></tr></tbody></table>', text: '새 서명' })
    expect(await screen.findByText(PREVIEW_LABEL)).toBeInTheDocument()
    expect(previewFrame().getAttribute('srcdoc')).toContain('새 서명')
  })

  test('빈 서명에 서식 있는 서명을 붙였다가 비우면 서버 값과 같아 저장이 꺼진다', async () => {
    const { user } = openCard()
    paste(await screen.findByTestId('mail-signature-editor'), { html: '<table><tbody><tr><td>홍길동</td></tr></tbody></table>' })
    await screen.findByText(PREVIEW_LABEL)
    expect(saveButton()).not.toHaveAttribute('aria-disabled')
    await user.click(screen.getByRole('button', { name: '비우기' }))
    await screen.findByTestId('mail-signature-editor')
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-disabled', 'true'))
  })

  test('편집기 서명을 그대로 붙여넣은 서명으로 갔다가 같은 내용으로 편집기로 돌아오면 저장이 꺼진다', async () => {
    const { user } = openCard({ saved: createMailSignature({ html: '<p>홍길동</p>' }) })
    const ed = await screen.findByTestId('mail-signature-editor')
    await within(ed).findByText('홍길동')
    await user.click(ed)
    await user.keyboard('{Control>}a{/Control}')
    paste(ed, { html: '<p style="padding:4px">홍길동</p>' })
    await screen.findByText(PREVIEW_LABEL)
    // 다시 붙여넣기 칸에 서명과 같은 글을 붙이면 편집기로 돌아온다 — 서버 값과 같으므로 바뀐 것이 없다.
    await user.click(screen.getByRole('button', { name: '다시 붙여넣기' }))
    paste(screen.getByRole('textbox', { name: '여기에 서명을 붙여 넣으세요' }), { html: '<p>홍길동</p>', text: '홍길동' })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-disabled', 'true'))
  })

  test('서명 편집기에서 복사한 서명(복사 표지)을 전체 골라 되붙이면 색 글자·표가 있어도 편집기에 남는다', async () => {
    const { user } = openCard({ saved: createMailSignature({ html: '<p>홍길동</p>' }) })
    const ed = await screen.findByTestId('mail-signature-editor')
    await within(ed).findByText('홍길동')
    await user.click(ed)
    await user.keyboard('{Control>}a{/Control}')
    paste(ed, {
      html: '<p data-wp-signature-copy="" data-pm-slice="1 1 []"><span style="color:#1F4E79">새 서명</span></p><table><tbody><tr><td>개발팀</td></tr></tbody></table>',
      text: '새 서명',
    })
    expect(await within(editor()).findByText('새 서명')).toBeInTheDocument()
    expect(screen.queryByText(PREVIEW_LABEL)).not.toBeInTheDocument()
  })

  test('빈 서명에 글자 서식 style 만 든 웹 글을 붙이면 편집기에 남는다', async () => {
    openCard()
    const ed = await screen.findByTestId('mail-signature-editor')
    paste(ed, { html: '<span style="color: rgb(34, 34, 34); font-family: Arial;">010-1234-5678</span>', text: '010-1234-5678' })
    expect(await within(editor()).findByText(/010-1234-5678/)).toBeInTheDocument()
    expect(screen.queryByText(PREVIEW_LABEL)).not.toBeInTheDocument()
  })

  test('붙여넣기 칸은 글자 입력은 막고 Shift+Insert·Ctrl+V·Tab 은 통과시킨다', async () => {
    const { user } = openCard({ saved: createMailSignature({ html: '<table><tbody><tr><td>옛 서명</td></tr></tbody></table>', pasted: true }) })
    await screen.findByText(PREVIEW_LABEL)
    await user.click(screen.getByRole('button', { name: '다시 붙여넣기' }))
    const zone = screen.getByRole('textbox', { name: '여기에 서명을 붙여 넣으세요' })
    // fireEvent 는 preventDefault 되면 false 를 돌려준다.
    expect(fireEvent.keyDown(zone, { key: 'a' })).toBe(false)
    expect(fireEvent.keyDown(zone, { key: 'Insert', shiftKey: true })).toBe(true)
    expect(fireEvent.keyDown(zone, { key: 'v', ctrlKey: true })).toBe(true)
    expect(fireEvent.keyDown(zone, { key: 'Tab' })).toBe(true)
  })
})

describe('저장과 초점(WP-3562)', () => {
  const SAVED = createMailSignature({ html: '<p>홍길동</p>' })
  const ok = (body: UpdateMailSignatureRequest) => HttpResponse.json(createMailSignature({ ...body }))

  /** 카드를 띄우고 서명이 보일 때까지 기다린다. */
  async function openSaved(opts: Opts = {}) {
    const view = openCard({ saved: SAVED, ...opts })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('홍길동')
    return view
  }

  const toggle = () => screen.getByRole('switch', { name: '답장·전달' })

  test('키보드로 저장해도 초점이 저장 단추에 남는다', async () => {
    const held = gate()
    const { user, puts } = await openSaved({ reply: async (body) => { await held.promise; return ok(body) } })
    await user.click(toggle())
    // 저장 중에는 이름이 「저장 중…」으로 바뀌므로 요소를 잡아 둔다.
    const button = saveButton()
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(puts).toHaveLength(1))
    await waitFor(() => expect(button).toHaveTextContent('저장 중…'))
    expect(button).toHaveFocus()
    // jsdom 은 disabled 가 되어도 초점을 옮기지 않아 toHaveFocus 만으로는 결함을 못 잡는다 — 끄지 않았는지를 함께 본다.
    expectBusyButton(button)

    held.release()
    await waitFor(() => expect(button).toHaveAccessibleName('저장'))
    expect(button).toHaveFocus()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toHaveAttribute('disabled')
    expect(button).not.toHaveAttribute('aria-busy')
  })

  test('저장 중에 다시 눌러도 한 번만 저장한다', async () => {
    const held = gate()
    const { user, puts } = await openSaved({ reply: async (body) => { await held.promise; return ok(body) } })
    await user.click(toggle())
    const button = saveButton()
    // 같은 틱의 두 번 누름 — 다시 그리기 전이라 화면 상태로는 막지 못한다.
    act(() => {
      button.click()
      button.click()
    })
    await waitFor(() => expect(button).toHaveTextContent('저장 중…'))
    button.focus()
    await user.keyboard('{Enter}')
    held.release()
    await waitFor(() => expect(button).toHaveAccessibleName('저장'))
    expect(puts).toHaveLength(1)
  })

  test('고친 것이 없으면 눌러도 저장하지 않는다', async () => {
    const { user, puts } = await openSaved()
    saveButton().focus()
    await user.keyboard('{Enter}')
    await user.click(saveButton())
    await user.click(toggle())
    await user.click(saveButton())
    expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
    expect(puts).toHaveLength(1)
  })

  test('저장이 실패하면 초점이 남고 다시 저장할 수 있다', async () => {
    let fail = true
    const held = gate()
    const { user, puts } = await openSaved({
      // 첫 저장은 붙잡았다가 500 으로 실패시킨다.
      reply: async (body) => {
        if (!fail) return ok(body)
        await held.promise
        return HttpResponse.json({ message: 'server error' }, { status: 500 })
      },
    })
    await user.click(toggle())
    const button = saveButton()
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveTextContent('저장 중…'))
    expect(button).not.toHaveAttribute('disabled')
    held.release()
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    expect(button).toHaveFocus()
    // 막기가 풀린 뒤에도 누르고 있던 Enter 의 반복은 클릭이 되지 않는다.
    expectReadyButton(button)

    fail = false
    await user.keyboard('{Enter}')
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
  })

  test('붙여넣은 서명을 저장해도 초점이 남는다', async () => {
    const { user, puts } = openCard({
      saved: createMailSignature({ html: '<table><tbody><tr><td>홍길동</td></tr></tbody></table>', pasted: true }),
    })
    await screen.findByText(PREVIEW_LABEL)
    await user.click(toggle())
    const button = saveButton()
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(button).not.toHaveAttribute('disabled')
    expect(button).toHaveFocus()
  })

  test('저장이 끝난 직후 다시 그리기 전에 눌러도 한 번만 저장한다', async () => {
    const held = gate()
    const { user, puts } = openCard({
      saved: createMailSignature({ html: '<table><tbody><tr><td>홍길동</td></tr></tbody></table>', pasted: true }),
      reply: async (body) => { await held.promise; return ok(body) },
    })
    await screen.findByText(PREVIEW_LABEL)
    await user.click(toggle())
    const button = saveButton()
    // 저장 알림은 저장이 끝난 바로 그때 뜬다 — 그 틱이 끝나자마자(화면은 아직 저장 중) 한 번 더 누른다.
    const pressed = vi.fn()
    const success = vi.spyOn(toast, 'success').mockImplementationOnce(() => {
      queueMicrotask(() => {
        pressed(button.textContent)
        button.click()
      })
      return 0
    })
    try {
      await user.click(button)
      await waitFor(() => expect(button).toHaveTextContent('저장 중…'))
      held.release()
      await waitFor(() => expect(pressed).toHaveBeenCalledWith('저장 중…'))
      await waitFor(() => expect(button).toHaveAccessibleName('저장'))
      expect(puts).toHaveLength(1)
    } finally {
      success.mockRestore()
    }
  })

  test('키보드로 비워도 비우기에 초점이 남고, 비울 것이 없으면 눌러도 그대로다', async () => {
    const { user } = await openSaved()
    const button = clearButton()
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    // jsdom 은 disabled 가 되어도 초점을 옮기지 않는다 — 끄지 않았는지를 함께 본다.
    expect(button).not.toHaveAttribute('disabled')
    expect(button).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(editor()).toHaveTextContent('')
    expect(button).toHaveFocus()
  })
})

describe('붙여넣기 뒤의 초점(WP-3562)', () => {
  const PASTED = createMailSignature({ html: '<table><tbody><tr><td>옛 서명</td></tr></tbody></table>', pasted: true })
  const repasteButton = () => screen.getByRole('button', { name: '다시 붙여넣기' })
  const pasteZone = () => screen.getByRole('textbox', { name: '여기에 서명을 붙여 넣으세요' })

  /** 저장된 붙여넣은 서명을 열고 키보드로 「다시 붙여넣기」 칸을 연다. */
  async function openPasteZone() {
    const view = openCard({ saved: PASTED })
    await screen.findByText(PREVIEW_LABEL)
    // 처음 열 때는 초점을 가져오지 않는다.
    expect(document.body).toHaveFocus()
    repasteButton().focus()
    await view.user.keyboard('{Enter}')
    expect(pasteZone()).toHaveFocus()
    return view
  }

  test('편집기에 서식 있는 서명을 붙여 넣으면 「다시 붙여넣기」로 간다', async () => {
    const { user } = openCard()
    await user.click(await screen.findByTestId('mail-signature-editor'))
    paste(editor(), { html: OUTLOOK_PASTE, text: '홍길동' })
    await screen.findByText(PREVIEW_LABEL)
    expect(repasteButton()).toHaveFocus()
  })

  test('다시 붙여넣기 칸에 붙이거나 Esc 로 닫으면 「다시 붙여넣기」로 돌아온다', async () => {
    const { user } = await openPasteZone()
    paste(pasteZone(), { html: OUTLOOK_PASTE })
    await waitFor(() => expect(previewFrame().getAttribute('srcdoc')).toContain('홍길동'))
    expect(repasteButton()).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(pasteZone()).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: '여기에 서명을 붙여 넣으세요' })).not.toBeInTheDocument()
    expect(repasteButton()).toHaveFocus()
  })

  test('다시 붙여넣기에 서식 없는 글을 붙이면 열린 편집기가 초점을 받는다', async () => {
    await openPasteZone()
    paste(pasteZone(), { text: '홍길동' })
    await screen.findByTestId('mail-signature-editor')
    await waitFor(() => expect(editor()).toHaveFocus())
  })

  test('붙여넣은 서명을 비우면 초점이 비우기에 남는다', async () => {
    const { user } = openCard()
    paste(await screen.findByTestId('mail-signature-editor'), { html: OUTLOOK_PASTE })
    await screen.findByText(PREVIEW_LABEL)
    const button = clearButton()
    button.focus()
    await user.keyboard('{Enter}')
    await screen.findByTestId('mail-signature-editor')
    // 편집기의 초점 잡기는 다음 프레임에 일어난다 — 가져가지 않는지 지난 뒤에 본다.
    await act(() => delay(50))
    expect(button).toHaveFocus()
  })
})

describe('연 뒤 새로 받은 서명(WP-3612 리뷰 후속)', () => {
  type Fields = Partial<MailSignature>
  const A: Fields = { html: '<p>옛 서명</p>', autoNew: true, autoReply: false }
  const B: Fields = { html: '<p>새 서명</p>', autoNew: true, autoReply: false }
  const table = (text: string) => `<table><tbody><tr><td>${text}</td></tr></tbody></table>`

  /** 처음에는 first 를 주고, refetch() 부터는 다른 기기에서 바꾼 것처럼 next 를 준다. */
  async function openThenChange(first: Fields, next: Fields) {
    let current = createMailSignature(first)
    const put = record<UpdateMailSignatureRequest>('put', `${API}/mail/signature`, ({ body }) =>
      HttpResponse.json(createMailSignature({ ...body })),
    )
    const view = renderScreen(<MailSignatureCard />, {
      handlers: [http.get(`${API}/mail/signature`, () => HttpResponse.json(current)), put.handler],
    })
    await screen.findByRole('switch', { name: '새 메일' })
    const refetch = async () => {
      current = createMailSignature(next)
      await act(() => view.queryClient.refetchQueries({ queryKey: ['mail', 'signature'] }))
      await act(() => delay(20))
    }
    return { ...view, puts: put.calls, refetch }
  }

  const shows = async (text: string) => expect(await within(editor()).findByText(text)).toBeInTheDocument()

  test('고친 것이 없으면 새 서명으로 다시 채우고, 스위치만 바꿔 저장해도 새 서명이 간다', async () => {
    const { user, puts, refetch } = await openThenChange(A, B)
    await shows('옛 서명')
    await refetch()
    await shows('새 서명')
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
    await user.click(screen.getByRole('switch', { name: '답장·전달' }))
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual({ html: '<p>새 서명</p>', autoNew: true, autoReply: true, pasted: false })
  })

  test('스위치를 먼저 바꿨어도 손대지 않은 서명은 새 값으로 채우고 바꾼 스위치는 남긴다', async () => {
    const { user, puts, refetch } = await openThenChange(A, { ...B, autoNew: false })
    await shows('옛 서명')
    await user.click(screen.getByRole('switch', { name: '답장·전달' }))
    await refetch()
    await shows('새 서명')
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual({ html: '<p>새 서명</p>', autoNew: false, autoReply: true, pasted: false })
  })

  test('고친 서명은 덮지 않고, 옛 내용으로 되돌려도 새 값을 끼워 넣지 않고 저장할 것으로 남긴다', async () => {
    const { user, refetch } = await openThenChange(A, { ...B, autoReply: true })
    await shows('옛 서명')
    await user.click(clearButton())
    await waitFor(() => expect(within(editor()).queryByText('옛 서명')).not.toBeInTheDocument())
    await refetch()
    expect(within(editor()).queryByText('새 서명')).not.toBeInTheDocument()
    // 고치지 않은 스위치는 서버를 따른다.
    expect(screen.getByRole('switch', { name: '답장·전달' })).toBeChecked()
    expect(saveButton()).not.toHaveAttribute('aria-disabled')
    // 되돌리기(Ctrl+Z)로 옛 내용이 돼도 새 서명이 끼어들지 않는다.
    await user.click(editor())
    await user.keyboard('{Control>}z{/Control}')
    await shows('옛 서명')
    await act(() => delay(20))
    expect(within(editor()).queryByText('새 서명')).not.toBeInTheDocument()
    expect(saveButton()).not.toHaveAttribute('aria-disabled')
  })

  test('저장 중에 시작된 재조회가 늦게 와도 저장한 서명이 남는다', async () => {
    const getHeld = gate()
    const putHeld = gate()
    let gets = 0
    const view = renderScreen(<MailSignatureCard />, {
      handlers: [
        http.get(`${API}/mail/signature`, async () => {
          if (++gets > 1) await getHeld.promise
          return HttpResponse.json(createMailSignature(A))
        }),
        http.put(`${API}/mail/signature`, async () => {
          await putHeld.promise
          return HttpResponse.json(createMailSignature(B))
        }),
      ],
    })
    await screen.findByTestId('mail-signature-editor')
    await shows('옛 서명')
    await view.user.click(screen.getByRole('switch', { name: '새 메일' }))
    await view.user.click(saveButton())
    act(() => void view.queryClient.refetchQueries({ queryKey: ['mail', 'signature'] }))
    await waitFor(() => expect(gets).toBe(2))
    putHeld.release()
    expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
    getHeld.release()
    await act(() => delay(50))
    await shows('새 서명')
  })

  test('붙여넣은 서명이 바뀌면 미리 보기를 새로 그리고 초점을 가져가지 않는다', async () => {
    const { refetch } = await openThenChange({ html: table('옛 서명'), pasted: true }, { html: table('새 서명'), pasted: true })
    await screen.findByText(PREVIEW_LABEL)
    await refetch()
    await waitFor(() => expect(previewFrame().getAttribute('srcdoc')).toContain('새 서명'))
    expect(document.body).toHaveFocus()
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  })

  test('다른 기기에서 붙여넣은 서명으로 바꿨으면 미리 보기로 바뀐다', async () => {
    const { refetch } = await openThenChange(A, { html: table('새 서명'), pasted: true })
    await shows('옛 서명')
    await refetch()
    expect(await screen.findByText(PREVIEW_LABEL)).toBeInTheDocument()
    expect(document.body).toHaveFocus()
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  })

  test('다른 기기에서 편집기 서명으로 바꿨으면 편집기로 열고, 미리 보기에 있던 초점을 잇는다', async () => {
    const { refetch } = await openThenChange({ html: table('옛 서명'), pasted: true }, B)
    await screen.findByText(PREVIEW_LABEL)
    screen.getByRole('button', { name: '다시 붙여넣기' }).focus()
    await refetch()
    await screen.findByTestId('mail-signature-editor')
    await shows('새 서명')
    await waitFor(() => expect(editor()).toHaveFocus())
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  })
})

describe('최신 서명을 받기 전의 저장(WP-3619)', () => {
  const { goOffline } = controlOnline()

  /**
   * 낡은 서명으로 연 카드 — 첫 GET 은 옛 서명, 그 뒤 GET 은 다른 기기에서 바꾼 새 서명(「새 메일」 끔)이다.
   * 첫 PUT 은 500, 그 뒤는 받은 값을 저장한다. hold 를 주면 두 번째부터의 GET 은 그것이 풀린 뒤에 답한다.
   */
  async function openStale({ hold }: { hold?: Promise<void> } = {}) {
    let gets = 0
    const put = record<UpdateMailSignatureRequest>('put', `${API}/mail/signature`, ({ body }): Response =>
      put.calls.length === 1
        ? HttpResponse.json({ message: 'server error' }, { status: 500 })
        : HttpResponse.json(createMailSignature({ ...body })),
    )
    const view = renderScreen(<MailSignatureCard />, {
      handlers: [
        http.get(`${API}/mail/signature`, async () => {
          if (++gets === 1) return HttpResponse.json(createMailSignature({ html: '<p>옛 서명</p>', autoNew: true, autoReply: false }))
          await hold
          return HttpResponse.json(createMailSignature({ html: '<p>새 서명</p>', autoNew: false, autoReply: false }))
        }),
        put.handler,
      ],
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('옛 서명')
    return { ...view, puts: put.calls, gets: () => gets }
  }

  test('저장이 실패하면 최신 서명을 다시 받아 손대지 않은 칸에 채운다', async () => {
    const { user, puts, gets } = await openStale()
    await user.click(screen.getByRole('switch', { name: '답장·전달' }))
    await user.click(saveButton())
    await waitFor(() => expect(gets()).toBe(2))
    expect(await within(editor()).findByText('새 서명')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '새 메일' })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: '답장·전달' })).toBeChecked()
    await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled'))

    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(puts[1].body).toEqual({ html: '<p>새 서명</p>', autoNew: false, autoReply: true, pasted: false })
  })

  test('직접 고친 서명은 저장이 실패해도 덮이지 않는다', async () => {
    const { user, gets } = await openStale()
    await user.click(clearButton())
    await waitFor(() => expect(within(editor()).queryByText('옛 서명')).not.toBeInTheDocument())
    await user.click(saveButton())
    await waitFor(() => expect(gets()).toBe(2))
    // 손대지 않은 「새 메일」이 꺼지면 다시 받은 값이 화면에 반영된 것이다.
    await waitFor(() => expect(screen.getByRole('switch', { name: '새 메일' })).not.toBeChecked())
    expect(within(editor()).queryByText('새 서명')).not.toBeInTheDocument()
    expect(saveButton()).not.toHaveAttribute('aria-disabled')
  })

  const NEW: Partial<MailSignature> = { html: '<p>새 서명</p>', autoNew: false, autoReply: false }
  const FAILED = '최신 서명을 확인하지 못해 저장하지 않았습니다'
  const RETRY_LATER = '잠시 뒤 다시 저장하세요'
  const sent = { html: '<p>새 서명</p>', autoNew: false, autoReply: true, pasted: false }
  const key = ['mail', 'signature']

  /**
   * 옛 서명으로 연 카드에서 재조회를 시작해 붙잡아 둔다 — held.release() 하면 next 로 답한다(status 가 있으면 그 오류).
   * 세 번째부터의 GET 은 바로 새 서명이다. PUT 은 받은 값을 저장한다.
   */
  async function openRefetching({ next = NEW, status, start = true }: { next?: Partial<MailSignature>; status?: number; start?: boolean } = {}) {
    let gets = 0
    const held = gate()
    const put = record<UpdateMailSignatureRequest>('put', `${API}/mail/signature`, ({ body }) =>
      HttpResponse.json(createMailSignature({ ...body })),
    )
    const view = renderScreen(<MailSignatureCard />, {
      handlers: [
        http.get(`${API}/mail/signature`, async () => {
          const nth = ++gets
          if (nth === 1) return HttpResponse.json(createMailSignature({ html: '<p>옛 서명</p>', autoNew: true, autoReply: false }))
          if (nth === 2) {
            await held.promise
            if (status) return HttpResponse.json({ message: 'server error' }, { status })
            return HttpResponse.json(createMailSignature(next))
          }
          return HttpResponse.json(createMailSignature(NEW))
        }),
        put.handler,
      ],
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('옛 서명')
    const refetch = async () => {
      act(() => void view.queryClient.refetchQueries({ queryKey: key }))
      await waitFor(() => expect(gets).toBe(2))
    }
    if (start) await refetch()
    return { ...view, held, puts: put.calls, gets: () => gets }
  }

  /** 설정 화면을 떠났다 돌아올 수 있는 카드. */
  function Leavable() {
    const [open, setOpen] = useState(true)
    return (
      <>
        <button onClick={() => setOpen((v) => !v)}>화면 바꾸기</button>
        {open && <MailSignatureCard />}
      </>
    )
  }

  /** 떠났다가 돌아온다 — 새로 마운트된 편집기에 text 가 보일 때까지 기다린다. */
  async function leaveAndReturn(user: Awaited<ReturnType<typeof openRefetching>>['user'], text: string) {
    const leave = screen.getByRole('button', { name: '화면 바꾸기' })
    await user.click(leave)
    await user.click(leave)
    await within(await screen.findByTestId('mail-signature-editor')).findByText(text)
  }

  /** 「답장·전달」을 켜고 저장을 누른다 — 누른 단추를 돌려준다(저장 중에는 이름이 바뀐다). */
  async function toggleAndSave(user: Awaited<ReturnType<typeof openRefetching>>['user']) {
    await user.click(screen.getByRole('switch', { name: '답장·전달' }))
    const button = saveButton()
    await user.click(button)
    return button
  }

  test('재조회가 끝나기 전에 스위치만 바꿔 저장해도 새 서명이 간다', async () => {
    const { user, held, puts, gets } = await openRefetching()
    const button = await toggleAndSave(user)
    expect(button).toHaveTextContent('저장 중…')
    await act(() => delay(20))
    expect(puts).toHaveLength(0)
    held.release()
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual(sent)
    expect(await within(editor()).findByText('새 서명')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '새 메일' })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: '답장·전달' })).toBeChecked()
    expect(gets()).toBe(2)
  })

  test('붙여넣은 서명으로 바뀌었으면 그대로 저장하고 미리 보기로 바뀐다', async () => {
    const html = '<table><tbody><tr><td>새 서명</td></tr></tbody></table>'
    const { user, held, puts } = await openRefetching({ next: { ...NEW, html, pasted: true } })
    await toggleAndSave(user)
    held.release()
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual({ ...sent, html, pasted: true })
    expect(await screen.findByText(PREVIEW_LABEL)).toBeInTheDocument()
  })

  test('재조회가 실패하면 저장하지 않고 알리고 다시 누를 수 있다', async () => {
    const { user, held, puts } = await openRefetching({ status: 500 })
    const button = await toggleAndSave(user)
    held.release()
    expect(await screen.findByText(FAILED)).toBeInTheDocument()
    expect(screen.getByText(RETRY_LATER)).toBeInTheDocument()
    expect(puts).toHaveLength(0)
    await waitFor(() => expectReadyButton(button))
  })

  test('재조회가 실패한 뒤 저장하면 다시 받아 저장한다', async () => {
    const { user, held, puts, queryClient } = await openRefetching({ status: 500 })
    held.release()
    await waitFor(() => expect(queryClient.getQueryState(key)?.status).toBe('error'))
    await toggleAndSave(user)
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual(sent)
  })

  test('기다리는 동안 고친 서명은 덮지 않는다', async () => {
    const { user, held, puts } = await openRefetching()
    await toggleAndSave(user)
    await user.click(clearButton())
    await waitFor(() => expect(within(editor()).queryByText('옛 서명')).not.toBeInTheDocument())
    held.release()
    expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
    expect(puts.map((c) => c.body)).toEqual([sent])
    expect(within(editor()).queryByText('새 서명')).not.toBeInTheDocument()
    await waitFor(() => expectReadyButton(saveButton()))
  })

  test('기다리는 동안 화면을 떠나도 저장한다', async () => {
    const { user, held, puts, unmount } = await openRefetching()
    await toggleAndSave(user)
    unmount()
    held.release()
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual(sent)
  })

  test('기다리는 저장을 두고 돌아와 고친 서명을 저장하면 앞 저장이 그것을 덮지 않는다', async () => {
    let current = createMailSignature({ html: '<p>옛 서명</p>', autoNew: true, autoReply: false })
    let gets = 0
    const held = gate()
    const put = record<UpdateMailSignatureRequest>('put', `${API}/mail/signature`, ({ body }): Response => {
      current = createMailSignature({ ...body })
      return HttpResponse.json(current)
    })
    const { user, queryClient } = renderScreen(<Leavable />, {
      handlers: [
        http.get(`${API}/mail/signature`, async () => {
          const nth = ++gets
          // 두 번째(재조회)는 실패시켜, 저장이 조회를 스스로 시작하게 한다. 세 번째가 그 조회다.
          if (nth === 2) return HttpResponse.json({ message: 'server error' }, { status: 500 })
          if (nth === 3) await held.promise
          return HttpResponse.json(current)
        }),
        put.handler,
      ],
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('옛 서명')
    await act(() => queryClient.refetchQueries({ queryKey: key }))
    await toggleAndSave(user)
    await waitFor(() => expect(gets).toBe(3))
    await leaveAndReturn(user, '옛 서명')
    await user.click(clearButton())
    await waitFor(() => expect(within(editor()).queryByText('옛 서명')).not.toBeInTheDocument())
    await user.click(saveButton())
    await act(() => delay(20))
    held.release()
    await waitFor(() => expect(put.calls).toHaveLength(2))
    // 마지막으로 저장된 것은 방금 고친(비운) 서명이다.
    expect(put.calls.map((c) => c.body.html)).toEqual(['<p>옛 서명</p>', ''])
    // 앞 저장이 켠 「답장·전달」은 돌아온 폼이 모르지만, 손대지 않았으므로 켜진 채 간다.
    expect(put.calls[1].body.autoReply).toBe(true)
  })

  test('앞 저장을 기다린 저장은 앞에서 저장한 서명을 덮지 않는다', async () => {
    const held = gate()
    const put = record<UpdateMailSignatureRequest>('put', `${API}/mail/signature`, async ({ body }): Promise<Response> => {
      if (put.calls.length === 1) await held.promise
      return HttpResponse.json(createMailSignature({ ...body }))
    })
    const { user } = renderScreen(<Leavable />, {
      handlers: [http.get(`${API}/mail/signature`, () => HttpResponse.json(createMailSignature({ html: '<p>옛 서명</p>' }))), put.handler],
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('옛 서명')
    await user.click(clearButton())
    await user.click(saveButton())
    await waitFor(() => expect(put.calls).toHaveLength(1))
    // 돌아온 폼은 앞 저장을 몰라 옛 서명을 보인다 — 스위치만 바꿔 저장한다.
    await leaveAndReturn(user, '옛 서명')
    await toggleAndSave(user)
    held.release()
    await waitFor(() => expect(put.calls).toHaveLength(2))
    expect(put.calls[1].body).toMatchObject({ html: '', autoReply: true })
  })

  test('평범한 저장 중에 고쳤다가 되돌리면 저장할 것이 없다', async () => {
    const held = gate()
    const { user, puts } = openCard({
      saved: createMailSignature({ html: '<p>옛 서명</p>' }),
      reply: async (body) => { await held.promise; return HttpResponse.json(createMailSignature({ ...body })) },
    })
    await within(await screen.findByTestId('mail-signature-editor')).findByText('옛 서명')
    await toggleAndSave(user)
    await waitFor(() => expect(puts).toHaveLength(1))
    await user.click(clearButton())
    held.release()
    expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
    await waitFor(() => expectReadyButton(saveButton()))
    await user.click(editor())
    await user.keyboard('{Control>}z{/Control}')
    await within(editor()).findByText('옛 서명')
    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-disabled', 'true'))
  })

  test('연결이 끊겨 있으면 기다리지 않고 알린다', async () => {
    const { user, held, puts, queryClient } = await openRefetching({ start: false })
    goOffline()
    act(() => void queryClient.refetchQueries({ queryKey: key }))
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe('paused')
    await toggleAndSave(user)
    expect(await screen.findByText(FAILED)).toBeInTheDocument()
    expect(puts).toHaveLength(0)
    held.release()
  })

  test('재조회가 10초를 넘기면 멈추지 않고 알리고, 늦게 온 값은 채운다', async () => {
    const { held, puts } = await openRefetching()
    fireEvent.click(screen.getByRole('switch', { name: '답장·전달' }))
    const button = saveButton()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      fireEvent.click(button)
      await act(() => vi.advanceTimersByTimeAsync(SIGNATURE_REFRESH_WAIT_MS))
      expect(await screen.findByText(FAILED)).toBeInTheDocument()
      expect(puts).toHaveLength(0)
      await waitFor(() => expectReadyButton(button))
      held.release()
      expect(await within(editor()).findByText('새 서명')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  test('직접 고친 서명은 재조회를 기다리지 않고 저장한다', async () => {
    const { user, held, puts } = await openRefetching()
    await user.click(clearButton())
    await waitFor(() => expect(within(editor()).queryByText('옛 서명')).not.toBeInTheDocument())
    await user.click(saveButton())
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body.html).toBe('')
    held.release()
  })

  test.each([
    ['5분이 지났으면', () => vi.setSystemTime(Date.now() + 5 * 60_000)],
    ['무효화됐으면', (qc: QueryClient) => qc.invalidateQueries({ queryKey: key, refetchType: 'none' })],
  ])('받아 둔 서명이 %s 다시 받아 저장한다', async (_, expire) => {
    const { user, held, puts, gets, queryClient } = await openRefetching({ start: false })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await act(async () => void (await expire(queryClient)))
      await toggleAndSave(user)
      await waitFor(() => expect(gets()).toBe(2))
      expect(puts).toHaveLength(0)
      held.release()
      await waitFor(() => expect(puts).toHaveLength(1))
      expect(puts[0].body).toEqual(sent)
    } finally {
      vi.useRealTimers()
    }
  })

  test('방금 받은 서명이면 다시 받지 않고 저장한다', async () => {
    const { user, puts, gets } = await openRefetching({ start: false })
    await toggleAndSave(user)
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(gets()).toBe(1)
  })

  test('저장 제한 시간은 서명 크기만큼 늘고, 넘기면 실패로 단정하지 않는다', async () => {
    // 1.6MB(이미지를 넣은 서명)는 128kbps 에서 올리는 데 100초쯤 걸린다.
    expect(signaturePutTimeoutMs('')).toBe(120_000)
    expect(signaturePutTimeoutMs('a'.repeat(1_600_000))).toBe(220_000)

    const { user, gets, held } = await openRefetching({ start: false })
    held.release()
    const put = vi.spyOn(client, 'put').mockRejectedValueOnce(new AxiosError('timeout exceeded', AxiosError.ECONNABORTED))
    try {
      const button = await toggleAndSave(user)
      expect(await screen.findByText('서명이 저장됐는지 확인하지 못했습니다')).toBeInTheDocument()
      expect(screen.queryByText(/저장하지 못했습니다/)).not.toBeInTheDocument()
      expect(put.mock.calls[0][2]).toEqual({ timeout: signaturePutTimeoutMs('<p>옛 서명</p>') })
      // 서버에 무엇이 남았는지 다시 받아 폼에 채운다.
      await waitFor(() => expect(gets()).toBe(2))
      expect(await within(editor()).findByText('새 서명')).toBeInTheDocument()
      await waitFor(() => expectReadyButton(button))
      // 그 값도 저장 전 값일 수 있어(서버가 아직 처리 중), 다음 저장은 한 번 더 받는다.
      await user.click(button)
      expect(await screen.findByText('서명을 저장했습니다')).toBeInTheDocument()
      expect(gets()).toBe(3)
    } finally {
      put.mockRestore()
    }
  })

  const PASTED = '<table><tbody><tr><td>새 서명</td></tr></tbody></table>'
  type FocusCase = { name: string; first: Partial<MailSignature>; next: Partial<MailSignature>; inside: boolean }
  const EDITOR_TO_PREVIEW = { first: { html: '<p>옛 서명</p>' }, next: { html: PASTED, pasted: true } }
  const PREVIEW_TO_EDITOR = { first: { html: PASTED, pasted: true }, next: { html: '<p>새 서명</p>' } }
  test.each<FocusCase>([
    { name: '편집기 → 미리 보기, 초점이 편집기 안', ...EDITOR_TO_PREVIEW, inside: true },
    { name: '편집기 → 미리 보기, 초점이 저장 단추', ...EDITOR_TO_PREVIEW, inside: false },
    { name: '미리 보기 → 편집기, 초점이 미리 보기 안', ...PREVIEW_TO_EDITOR, inside: true },
    { name: '미리 보기 → 편집기, 초점이 저장 단추', ...PREVIEW_TO_EDITOR, inside: false },
  ])('저장 응답이 모드를 바꾸면 안에 있던 초점만 잇는다 — $name', async ({ first, next, inside }) => {
    const held = gate()
    const { user } = openCard({
      saved: createMailSignature(first),
      reply: async () => { await held.promise; return HttpResponse.json(createMailSignature(next)) },
    })
    // 초점을 받는 자리 — 미리 보기는 「다시 붙여넣기」, 편집기는 편집기 자신.
    const target = ({ pasted }: Partial<MailSignature>) =>
      pasted ? screen.findByRole('button', { name: '다시 붙여넣기' }) : screen.findByTestId('mail-signature-editor')
    const before = await target(first)
    const button = await toggleAndSave(user)
    if (inside) act(() => before.focus())
    expect(inside ? before : button).toHaveFocus()
    held.release()
    const after = await target(next)
    await waitFor(() => expect(button).toHaveAccessibleName('저장'))
    await waitFor(() => expect(inside ? after : button).toHaveFocus())
  })

  test('저장이 실패한 직후 다시 눌러도 새 서명이 간다', async () => {
    const held = gate()
    const { user, puts, gets } = await openStale({ hold: held.promise })
    const button = await toggleAndSave(user)
    await waitFor(() => expect(gets()).toBe(2))
    await waitFor(() => expectReadyButton(button))
    await user.click(button)
    expect(button).toHaveTextContent('저장 중…')
    await act(() => delay(20))
    expect(puts).toHaveLength(1)
    held.release()
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(puts[1].body.html).toBe('<p>새 서명</p>')
  })
})
