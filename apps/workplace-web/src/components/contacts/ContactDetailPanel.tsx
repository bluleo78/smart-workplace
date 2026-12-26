import { Star, Users,UserX } from 'lucide-react'
import { type Ref, useState } from 'react'

import { EmptyState } from '@/components/layout/EmptyState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import { isNotFoundError } from '@/lib/api-error'
import { formatContactNotes } from '@/lib/contactNotes'
import { failedWithoutData } from '@/lib/queryFailure'
import { cn, usernameHandle } from '@/lib/utils'

import type { ContactSelection } from '../../hooks/queries/useContactDetail'
import { useContactDetail } from '../../hooks/queries/useContactDetail'
import { useDeleteExternalContact } from '../../hooks/queries/useExternalContactMutations'
import { useFavoritePending, useToggleFavorite } from '../../hooks/queries/useFavoriteMutations'
import type { ExternalContactDetail, MemberDetail } from '../../types/contact'
import { PersonActionButtons } from '../users/personCard/PersonActionButtons'
import { ExternalContactFormDialog } from './ExternalContactFormDialog'
import { FAVORITE_TOGGLE_CLASS } from './favoriteToggle'

// 라벨-값 한 줄. 값이 없으면 '-'. multiline 이면 값의 줄바꿈을 보존한다(WP-2223: 여러 줄 메모가 한 줄로 뭉침).
function Row({ label, value, multiline }: { label: string; value: string | null | undefined; multiline?: boolean }) {
  return (
    <div className="flex gap-3 py-1.5 text-sm">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <span className={cn('min-w-0 break-words', multiline && 'whitespace-pre-wrap')}>{value || '-'}</span>
    </div>
  )
}

/**
 * 상세 칸의 숨은 구역 헤딩(WP-1889) — 스크린리더가 헤딩 탐색으로 상세 칸에 닿게 한다.
 * 내용이 열리면 본문 제목 h2 가 대신하므로 칸 바깥 한 곳이 아니라 빈·로딩·오류 분기마다 둔다.
 */
function ContactDetailSrHeading() {
  return <h2 className="sr-only">연락처 상세</h2>
}

/**
 * 선택된 연락처 상세 패널. 멤버=프로필+그룹(읽기전용), 외부=연락 필드 + editable 시 수정/삭제.
 * onClose 는 선택을 닫는다(목록으로) — 없거나 볼 수 없는 연락처(404)에서 「다시 시도」 대신 쓴다(WP-555).
 * titleRef 는 본문 이름 제목(h2) — 상단 바 제목과 같은 이름이 두 번 보이지 않게 스크롤에 맞춰 가리는 판정에 쓴다(WP-3070).
 * 이름 제목이 그려지지 않는 분기(빈·불러오는 중·오류·없음)에서는 ref 가 null 로 돌아가 상단 바 제목이 정보를 맡는다.
 */
export function ContactDetailPanel({
  selected,
  onDeleted,
  onClose,
  titleRef,
}: {
  selected: ContactSelection | null
  onDeleted?: () => void
  onClose?: () => void
  /** 본문 이름 제목(h2) 참조 — 부모(연락처 화면)가 상단 바 제목 표시를 정하는 데 쓴다(WP-3070). */
  titleRef?: Ref<HTMLHeadingElement>
}) {
  const query = useContactDetail(selected)
  const { data, isLoading, isError, error } = query
  const [editOpen, setEditOpen] = useState(false)
  const del = useDeleteExternalContact()
  // 즐겨찾기 토글 — 멤버/외부 공통으로 사용
  const toggle = useToggleFavorite()
  const favoritePending = useFavoritePending(selected?.type ?? 'MEMBER', selected?.id ?? -1)

  if (!selected) {
    /** 빈 상태 — DS §2.5: 아이콘 + 제목 + 설명 (CTA는 단순 안내이므로 생략) */
    return (
      // WP-1947: 공용 EmptyState — sr-only 헤딩은 leading 으로 아이콘 앞에 둔다. 글 묶음의 mt-1 은 grouped 의 space-y-1 이 낸다.
      <EmptyState
        testId="contact-detail-empty"
        className="h-full justify-center gap-3"
        leading={<ContactDetailSrHeading />}
        icon={Users}
        grouped
        title="연락처를 선택하세요"
        description="왼쪽 목록에서 연락처를 클릭하면 상세 정보가 표시됩니다"
      />
    )
  }
  // 404 = 없거나(삭제) 볼 수 없는(남의 개인) 연락처 — 다시 시도해도 같으므로 안내와 목록으로 돌아가기만 둔다(WP-555).
  if (isError && isNotFoundError(error)) {
    return (
      <EmptyState
        testId="contact-detail-not-found"
        className="h-full justify-center gap-3 p-4"
        leading={<ContactDetailSrHeading />}
        icon={UserX}
        grouped
        title="연락처를 찾을 수 없거나 볼 수 없습니다"
        description="삭제되었거나 볼 수 있는 권한이 없는 연락처입니다"
        action={
          onClose && (
            <Button variant="outline" size="sm" data-testid="contact-detail-back-to-list" onClick={onClose}>
              목록으로
            </Button>
          )
        }
      />
    )
  }
  // 보일 데이터가 없으면 로딩 또는 불러오기 실패 안내 — 한 곳에서 가른다(WP-1903).
  // 실패 뒤 다시 시도 중(pending)에도 isLoading 이 참이지만 안내를 유지해 초점·잠금을 지킨다(WP-881).
  // 이미 불러온 연락처는 백그라운드 재조회가 실패해도 내용을 덮지 않는다.
  if (!data) {
    if (isLoading && !failedWithoutData(query)) {
      return (
        <div className="p-4 text-sm text-muted-foreground">
          <ContactDetailSrHeading />
          불러오는 중…
        </div>
      )
    }
    // 바깥 div 는 아래 상세 분기와 같은 요소라 성공 뒤에도 LoadErrorState 의 초점 옮기기 자리가 남는다.
    return (
      <div className="flex h-full flex-col items-center justify-center p-4">
        <ContactDetailSrHeading />
        <LoadErrorState title="연락처를 불러오지 못했습니다" queries={[query]} testId="contact-detail-load-error" />
      </div>
    )
  }

  // 상세 여백 p-4 — 페이지 여백(16px)과 같게 해 상세 오른쪽 끝이 헤더 액션 오른쪽 끝과 한 축에 선다.
  if (selected.type === 'MEMBER') {
    const m = data as MemberDetail
    return (
      <div data-testid="contact-detail-member" className="p-4">
        <div className="mb-1 flex items-center gap-2">
          {/* WP-2584: 공백 없는 긴 이름은 flex 항목의 기본 min-width(auto) 때문에 줄어들지 못하고 패널 밖으로 넘쳤다 — min-w-0 + break-words 로 줄바꿈하고 별 단추는 shrink-0 으로 밀려나지 않게 한다. */}
          <h2 ref={titleRef} className="min-w-0 break-words text-lg font-semibold">{m.name}</h2>
          {/* 멤버 즐겨찾기 토글 버튼 */}
          <button
            type="button"
            data-testid="contact-detail-fav"
            aria-label={m.isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
            aria-pressed={m.isFavorite}
            aria-disabled={favoritePending}
            onClick={() => {
              if (!favoritePending) toggle.mutate({ targetType: selected.type, targetId: selected.id, isFavorite: m.isFavorite })
            }}
            className={cn(FAVORITE_TOGGLE_CLASS, 'hover:bg-accent')}
          >
            <Star className={cn('h-5 w-5', m.isFavorite && 'fill-yellow-400 text-yellow-400')} />
          </button>
        </div>
        {/* WP-2643: 공백 없는 긴 아이디(AI 이름은 50자까지)도 패널 안에서 줄바꿈되게 break-words — 제목(WP-2584)·값 줄과 같은 처리. */}
        <p className="mb-4 min-w-0 break-words text-sm text-muted-foreground">멤버 · {usernameHandle(m.username)}</p>
        {/* 사람 카드와 같은 단추 줄(WP-1769) — 연락처 API 는 활성 사람(HUMAN) 멤버만 주므로 kind 는 API 값을 좁혀 넘기고(그 밖의 값이면 단추 없음),
            active 는 API 에 필드가 없어 true 로 둔다 — 연락처 API 는 활성 멤버만 준다. */}
        <div data-testid="contact-detail-actions" className="mb-4 sm:max-w-sm">
          <PersonActionButtons personId={m.id} kind={m.kind === 'HUMAN' || m.kind === 'AGENT' ? m.kind : undefined} username={m.username} email={m.email} active />
        </div>
        <Row label="이메일" value={m.email} />
        <Row label="직책" value={m.title} />
        <Row label="소속 그룹" value={m.groups.length ? m.groups.join(', ') : null} />
      </div>
    )
  }

  const e = data as ExternalContactDetail
  return (
    <div data-testid="contact-detail-external" className="p-4">
      {/* WP-3646: 상세가 좁으면 이름만 0까지 줄어들어 세로로 쌓였다 — 이름에 160px(basis-40)를 먼저 주고, 모자라면 수정·삭제가 아랫줄로 간다. */}
      <div className="mb-4 flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 grow basis-40">
          <div className="flex items-center gap-2">
            {/* WP-2584: 위 멤버 제목과 같은 까닭 — 긴 무공백 이름을 줄바꿈하고 별 단추는 줄어들지 않게 한다. */}
            <h2 ref={titleRef} className="min-w-0 break-words text-lg font-semibold">{e.name}</h2>
            {/* 외부 연락처 즐겨찾기 토글 버튼 */}
            <button
              type="button"
              data-testid="contact-detail-fav"
              aria-label={e.isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
              aria-pressed={e.isFavorite}
              aria-disabled={favoritePending}
              onClick={() => {
                if (!favoritePending) toggle.mutate({ targetType: selected.type, targetId: selected.id, isFavorite: e.isFavorite })
              }}
              className={cn(FAVORITE_TOGGLE_CLASS, 'hover:bg-accent')}
            >
              <Star className={cn('h-5 w-5', e.isFavorite && 'fill-yellow-400 text-yellow-400')} />
            </button>
          </div>
          <p className="text-sm text-muted-foreground">
            외부 연락처 · {e.visibility === 'SHARED' ? '공유' : '개인'}
          </p>
        </div>
        {e.editable && (
          <div className="flex shrink-0 gap-2">
            <Button
              variant="outline"
              size="sm"
              data-testid="contact-edit"
              onClick={() => setEditOpen(true)}
            >
              수정
            </Button>
            <DeleteConfirmDialog
              entityName="연락처"
              itemName={e.name}
              onConfirm={() => del.mutate(e.id, { onSuccess: () => onDeleted?.() })}
              trigger={
                <Button variant="destructive" size="sm" data-testid="contact-delete">
                  삭제
                </Button>
              }
            />
          </div>
        )}
      </div>
      <Row label="이메일" value={e.email} />
      <Row label="전화" value={e.phone} />
      <Row label="소속" value={e.organization} />
      <Row label="직책" value={e.title} />
      {/* 상한 전에 저장된 아주 긴 메모는 앞부분만 — 전문을 그리면 탭이 멈췄다(WP-546). */}
      <Row label="메모" value={formatContactNotes(e.notes)} multiline />

      <ExternalContactFormDialog open={editOpen} onOpenChange={setEditOpen} contact={e} />
    </div>
  )
}
