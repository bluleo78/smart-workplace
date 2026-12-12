// 메일 목록 행 말줄임 칸의 호버 title(WP-2742) — 화면 테스트.
// 받은편지함 보낸사람·제목 칸과 임시보관함·예약됨이 함께 쓰는 행 셸의 제목 칸은 truncate 로 뒷부분이 잘리므로,
// 마우스를 올리면 전체 글을 읽게 칸 글과 같은 title 을 붙인다.
// title 속성 유무는 DOM 만으로 판정되어 브라우저가 필요 없다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { mailSubjectText } from '@/lib/mailSubject'
import { renderMail } from '@/test/kits/mail/testkit-b4'
import type { MailDraftSummary, MailScheduledSummary } from '@/types/mailDraft'

import { summary } from '../../../e2e/factories/mail.factory'

// 한 줄에 다 안 들어가 말줄임이 걸릴 만큼 긴 글(보낸사람 88자·제목 77자)
const longFrom = '보낸사람'.repeat(22)
const longSubject = '긴제목입니다'.repeat(12) + '끝맺음끝맺'

test('받은편지함 행의 긴 보낸사람 이름·제목에 전체 글 title 이 붙는다', async () => {
  expect(longFrom).toHaveLength(88)
  expect(longSubject).toHaveLength(77)
  renderMail('/mail/1', {
    messages: [summary({ id: 10, fromName: longFrom, fromAddress: 'long@corp.test', subject: longSubject })],
  })
  expect(await screen.findByText(longFrom)).toHaveAttribute('title', longFrom)
  expect(screen.getByText(longSubject)).toHaveAttribute('title', longSubject)
})

test('보낸사람이 없으면 「(보낸사람 없음)」 칸에 같은 title 이 붙는다', async () => {
  renderMail('/mail/1', {
    messages: [summary({ id: 11, fromName: null, fromAddress: null, subject: '보낸 사람 없음' })],
  })
  expect(await screen.findByText('(보낸사람 없음)')).toHaveAttribute('title', '(보낸사람 없음)')
})

test('기밀 메일 제목 칸의 title 은 「[기밀]」 머리말을 뺀 글이다', async () => {
  renderMail('/mail/1', {
    messages: [summary({ id: 12, fromName: '김동료', subject: '[기밀] 비밀 보고', confidential: true })],
  })
  // 칸 글과 title 이 같다 — 머리말은 배지로 따로 보이므로 둘 다 뺀 글
  expect(await screen.findByText('비밀 보고')).toHaveAttribute('title', '비밀 보고')
})

/** 임시보관함 목록 한 건(행 셸을 쓴다) — 제목만 바꿔 띄운다. */
function draftRow(id: number, subject: string): MailDraftSummary {
  return { id, accountId: 1, mode: 'new', to: ['rcpt@test.local'], subject, preview: '쓰다 만 본문', attachmentCount: 0, updatedAt: '2026-10-21T01:00:00Z' }
}

/** 임시보관함(/mail/1?folder=drafts)을 임시저장 목록 하나로 띄운다. */
function renderDraftsWith(rows: MailDraftSummary[]) {
  return renderMail('/mail/1?folder=drafts', {
    handlers: [
      http.get('/api/v1/mail/drafts/count', () => HttpResponse.json({ count: rows.length })),
      http.get('/api/v1/mail/drafts', () => HttpResponse.json(rows)),
    ],
  })
}

test('임시보관함 행의 긴 제목에 전체 글 title 이 붙는다', async () => {
  renderDraftsWith([draftRow(21, longSubject)])
  expect(await screen.findByText(longSubject)).toHaveAttribute('title', longSubject)
})

test('제목 없는 임시 메일은 「(제목 없음)」 대체 글과 같은 title 이 붙는다', async () => {
  renderDraftsWith([draftRow(22, '')])
  const fallback = mailSubjectText('')
  expect(await screen.findByText(fallback)).toHaveAttribute('title', fallback)
})

// 받는 사람 칸(임시보관함·예약됨 행의 앞부분)도 truncate 라 같은 방식으로 title 을 붙인다.
test('임시보관함 행의 긴 받는 사람 칸과 받는 사람 없는 칸에 같은 글 title 이 붙는다', async () => {
  const longName = '받는이름'.repeat(15)
  renderDraftsWith([
    { ...draftRow(31, '제목 하나'), to: [`${longName} <long@test.local>`, '두번째 <second@test.local>'] },
    { ...draftRow(32, '제목 둘'), to: [] },
  ])
  const expectedLong = `${longName}, 두번째`
  expect(await screen.findByText(expectedLong)).toHaveAttribute('title', expectedLong)
  expect(screen.getByText('받는사람 없음')).toHaveAttribute('title', '받는사람 없음')
})

test('예약됨 행의 긴 받는 사람 이름에 같은 글 title 이 붙는다', async () => {
  const longName = '예약받는이'.repeat(14)
  const row: MailScheduledSummary = {
    id: 41,
    accountId: 1,
    mode: 'new',
    to: [`${longName} <long@test.local>`],
    subject: '예약 제목',
    preview: '',
    attachmentCount: 0,
    updatedAt: '2030-01-01T00:00:00Z',
    sendAt: '2031-03-02T00:00:00Z',
  }
  renderMail('/mail/1?folder=scheduled', {
    handlers: [
      http.get('/api/v1/mail/drafts/count', () => HttpResponse.json({ count: 0, queued: 0, scheduled: 1 })),
      http.get('/api/v1/mail/drafts/scheduled', () => HttpResponse.json([row])),
    ],
  })
  expect(await screen.findByText(longName)).toHaveAttribute('title', longName)
})
