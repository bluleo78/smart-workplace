// 노트 접속자 테스트 공용 도구 — 데스크톱(personCard)·모바일 파일이 뷰포트 때문에 나뉘어도 같은 접속자·목 응답·하네스를 쓰게 한다.
/* eslint-disable react-refresh/only-export-components -- 테스트에서만 쓰는 도구 파일이라 빠른 새로고침(HMR) 대상이 아니다 */
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { vi } from 'vitest'

import type { PresencePerson } from '@/lib/collab/presence'

import { WikiPresence } from './WikiPresence'

export const KIM: PresencePerson = { userId: 2, name: '김철수', aiWriting: false, editing: true, clientIds: [1] }
export const PARK: PresencePerson = { userId: 3, name: '박민수', aiWriting: false, editing: false, clientIds: [2] }
export const CHOI: PresencePerson = { userId: 4, name: '최수진', aiWriting: false, editing: false, clientIds: [4] }

/** 사람 카드가 여는 구성원·연락처 조회와 앱이 함께 부르는 메일 계정 조회의 목 응답. */
export const presenceHandlers = [
  http.get('/api/v1/members/:id', ({ params }) =>
    HttpResponse.json({ userId: Number(params.id), username: 'u', name: '김철수', email: 'a@b.c', title: null, kind: 'HUMAN', active: true, membershipRole: null, membershipStatus: null, department: null }),
  ),
  http.get('/api/v1/contacts/members/:id', () => HttpResponse.json({ id: 2, username: 'u', name: '김철수', email: 'a@b.c', title: null, kind: 'HUMAN', groups: [], isFavorite: false })),
  http.get('/api/v1/mail/accounts', () => HttpResponse.json([])),
]

/**
 * people 를 state 로 들고 있는 하네스 — renderScreen 의 rerender 는 루트를 통째로 바꿔 안쪽 state 까지 다시 만들므로,
 * 공급자 트리를 그대로 둔 채 people 만 바꾸려면 하네스가 setter 를 밖으로 내줘야 한다(열림 상태의 수명을 제대로 시험하려는 것).
 * 바깥 버튼을 누르면 팝오버가 바깥 클릭으로 닫혀 버리므로, 버튼 대신 act 안에서 setter 를 직접 부른다.
 */
export function PeopleHarness({ initial, compact, expose }: { initial: PresencePerson[]; compact: boolean; expose: (set: (p: PresencePerson[]) => void) => void }) {
  const [people, setPeople] = useState(initial)
  expose(setPeople)
  return <WikiPresence people={people} compact={compact} stale={false} onJump={vi.fn()} />
}
