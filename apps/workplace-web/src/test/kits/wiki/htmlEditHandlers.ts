// 「HTML 문서」 노트를 열어 편집까지 하는 화면 테스트용 핸들러 — 편집 잠금 얻기·신호·풀기와 점검 조회를 성공으로 깐다.
import { screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse, type RequestHandler } from 'msw'

import { htmlScriptsCheckHandlers } from '@/test/kits/wiki/htmlScriptsCheck'
import { wikiOpenHandlers } from '@/test/msw/baseHandlers'

import { wikiHtmlLock, wikiHtmlPageDetail } from '../../../../e2e/factories/wiki.factory'

/** 테스트 사용자(id 1)가 쥔 편집 잠금. */
export const myHtmlLock = wikiHtmlLock({ locked: true, mine: true, holderId: 1, holderName: '나' })

/** pageId 를 HTML 문서로 돌려주고, 「편집」이 내 잠금(테스트 사용자 id 1)을 얻게 한다. */
export function htmlEditHandlers(pageId: number, spaceId: number, title: string): RequestHandler[] {
  const lockUrl = `/api/v1/wiki/pages/${pageId}/html-lock`
  return [
    ...htmlScriptsCheckHandlers().handlers,
    ...wikiOpenHandlers,
    http.get(`/api/v1/wiki/pages/${pageId}`, () => HttpResponse.json(wikiHtmlPageDetail({ id: pageId, spaceId, title }))),
    http.get(lockUrl, () => HttpResponse.json(wikiHtmlLock())),
    http.post(lockUrl, () => HttpResponse.json({ token: 'tok-1', lock: myHtmlLock, draft: null })),
    http.put(lockUrl, () => HttpResponse.json(myHtmlLock)),
    http.delete(lockUrl, () => new HttpResponse(null, { status: 204 })),
  ]
}

/** 「편집」 → 「소스」에서 글을 덧붙이고 소스 칸을 돌려준다. 화면이 뜬 뒤에 부른다. */
export async function editHtmlSource(user: UserEvent): Promise<HTMLTextAreaElement> {
  await user.click(screen.getByTestId('wiki-html-mode-edit'))
  await user.click(await screen.findByTestId('wiki-html-mode-source'))
  const source = await screen.findByTestId<HTMLTextAreaElement>('wiki-html-source')
  await user.click(source)
  await user.paste('<p>고친 글</p>')
  return source
}
