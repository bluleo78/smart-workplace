import { X } from 'lucide-react'
import { Fragment, type ReactNode, useId, useMemo, useRef } from 'react'

import { AiLabel } from '@/components/ai/AiLabel'
import { subPaneHeaderClass } from '@/components/layout/Page'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { PersonCardTrigger } from '@/components/users/personCard/PersonCardTrigger'
import { SELECTED_ROW_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import type { WikiRevisionItem, WikiRevisionList as WikiRevisionListData, WikiRevisionPerson } from '../../types/wiki'
import { useRevisionPreviewFocus } from './useRevisionPreviewFocus'
import type { WikiRevisionHistory } from './useWikiRevisionHistory'
import {
  editLockRevisionTail,
  groupRevisionsByDay,
  isRestorableRevision,
  revisionEditorsShown,
  revisionRowKey,
  revisionTime,
} from './wikiRevisionFormat'

/** 목록 한 줄 — 현재 버전 또는 저장된 판. */
type Entry = { kind: 'current'; editedAt: string } | { kind: 'revision'; item: WikiRevisionItem }

/** 목록 응답 → 날짜 묶음("현재 버전" + 저장된 판 최신순). 아직 없으면 빈 목록. */
function groupEntries(data: WikiRevisionListData | undefined) {
  if (!data) return []
  const entries: Entry[] = [
    { kind: 'current', editedAt: data.current.editedAt },
    ...data.items.map((item): Entry => ({ kind: 'revision', item })),
  ]
  return groupRevisionsByDay(entries, (e) => (e.kind === 'current' ? e.editedAt : e.item.editedAt))
}

/**
 * 버전 기록 목록 본문(WP-282) — 데스크톱 패널과 모바일 전체화면(Task 7)이 함께 쓴다.
 * 날짜("오늘"·"어제"·"M월 D일")로 묶고, 맨 위는 "현재 버전"(지금 편집 중인 판), 이어서 저장된 판을 최신순으로 보인다.
 * AI 적용 직전 판은 ✦ "{이름} (AI 수정)" — 그 판을 변경 표시로 보면 AI 가 바꾼 내용이 보인다(R3).
 */
export function WikiRevisionList({ revisions, className }: { revisions: WikiRevisionHistory; className?: string }) {
  const { list, selectedVersion, blockedReason } = revisions
  const { data, isLoading, isError } = list
  // 줄·날짜 묶음은 목록이 새로 올 때만 다시 만든다(판 고르기·변경 표시 토글 렌더마다 묶지 않게).
  const groups = useMemo(() => groupEntries(data), [data])

  if (isError) {
    return <p className={cn('px-4 py-3 text-sm text-muted-foreground', className)}>버전 기록을 불러오지 못했습니다</p>
  }
  if (isLoading || !data) {
    return (
      <div className={cn('flex flex-col gap-3 px-4 py-3', className)} data-testid="wiki-revision-list-loading">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex flex-col gap-1.5">
            <Skeleton className="h-4 w-12" />
            <Skeleton className="h-3 w-28" />
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className={cn('flex flex-col pb-2', className)} data-testid="wiki-revision-list">
      {/* 막힌 사유는 툴팁 대신 글자로 — 비활성 버튼엔 hover 가 오지 않고 터치엔 툴팁이 없다. */}
      {blockedReason && (
        <p data-testid="wiki-revision-blocked" className="mx-4 mt-3 rounded-md bg-muted px-3 py-2 text-xs leading-4 text-foreground">
          {blockedReason}
        </p>
      )}
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label}>
          <h3 className="px-4 pb-1 pt-3 text-xs font-semibold text-muted-foreground">{g.label}</h3>
          <ul className="flex flex-col">
            {g.entries.map((e) => {
              if (e.kind === 'current') {
                return (
                  <li key="current" className="relative">
                    <RevisionRow
                      testId="wiki-revision-item-current"
                      selected={selectedVersion == null}
                      onClick={revisions.clearSelection}
                      primary="현재 버전"
                      secondary={<WhoLine editors={data.current.editors} suffix="편집 중" />}
                    />
                  </li>
                )
              }
              // 행 key — React key 와 잠금 줄 testid 가 함께 쓴다(같은 판에서 여러 번 켜고 꺼도 겹치지 않게, WP-3210).
              const rowKey = revisionRowKey(e.item)
              // 수정 잠금 켬/끔 기록(WP-3210) — 본문 판이 아니라 고르기·미리보기·복원 대상이 아니다. 단추 없이 글자만 둔다.
              return !isRestorableRevision(e.item) ? (
                <li key={rowKey} data-testid={`wiki-revision-lock-${rowKey}`} className="relative">
                  <LockLogRow item={e.item} />
                </li>
              ) : (
                <li key={rowKey} className="relative">
                  <RevisionRow
                    testId={`wiki-revision-item-${e.item.version}`}
                    version={e.item.version}
                    selected={selectedVersion === e.item.version}
                    onClick={() => revisions.select(e.item.version)}
                    blockedReason={blockedReason}
                    primary={revisionTime(e.item.editedAt)}
                    secondary={<RevisionWho item={e.item} />}
                  />
                </li>
              )
            })}
          </ul>
        </section>
      ))}
      {data.items.length === 0 && (
        <p className="px-4 py-3 text-xs text-muted-foreground">아직 저장된 이전 버전이 없습니다</p>
      )}
    </div>
  )
}

/**
 * 이름 하나 — 누르면 사람 카드(WP-1768). 고르기 단추 위(z-10)에 떠 있고 pointer-events 를 되살린다(행 내용 칸은 클릭을 단추로 통과시킨다).
 * person 은 { id, name } 만 준다 — 판 기록은 kind 를 모르므로 카드가 프로필로 정한다(PersonRef.kind 선택).
 * 막힌(blockedReason) 행에서도 열린다 — 막는 것은 「판 고르기」이지 사람 정보 보기가 아니다.
 * 줄(flex)의 줄어드는 칸이다 — 트리거는 button 이라 바깥 span 의 truncate 가 안까지 닿지 않으므로(말줄임 없이 잘린다) 트리거 자신이
 * min-w-0·shrink·truncate 로 줄면서 말줄임한다. 뒤의 쉼표·「외 n명」·「(AI 수정)」·꼬리말은 shrink-0 칸이라 긴 이름에 밀려 사라지지 않는다.
 */
function EditorName({ person }: { person: WikiRevisionPerson }) {
  return (
    <PersonCardTrigger
      person={{ id: person.id, name: person.name }}
      className="pointer-events-auto relative z-10 block min-w-0 shrink truncate hover:underline"
    >
      {person.name}
    </PersonCardTrigger>
  )
}

/** 이름 뒤 글자(쉼표·「외 n명」·「(AI 수정)」·꼬리말) — 줄지 않고 앞뒤 공백을 그대로 둔다(flex 칸 사이 간격도 이 공백이 맡는다). */
function Tail({ children }: { children: ReactNode }) {
  return <span className="shrink-0 whitespace-pre">{children}</span>
}

/**
 * 사람 + 꼬리말 한 줄 — 이름 칸만 줄어 말줄임하고 쉼표·「외 n명」·꼬리말("편집 중"·"복원 전")은 늘 보인다(잘리면 그 판이 무엇인지 모른다).
 * 이름은 각각 사람 카드 트리거이고 쉼표·「외 n명」은 글자다(3명 이상은 첫 사람만 트리거 — 글자 표시 규칙과 같다).
 * 바깥 줄(RevisionRow 의 secondary)이 flex 라 여기서는 칸을 나란히 내놓는다(Fragment). 이름이 둘이면 둘이 나눠 줄어든다.
 */
function WhoLine({ editors, suffix }: { editors: WikiRevisionPerson[]; suffix?: string | null }) {
  const { shown, more } = revisionEditorsShown(editors)
  if (shown.length === 0) return <span className="truncate">{suffix}</span>
  return (
    <>
      {shown.map((p, i) => (
        <Fragment key={p.id}>
          {i > 0 && <Tail>{', '}</Tail>}
          <EditorName person={p} />
        </Fragment>
      ))}
      {more > 0 && <Tail>{` 외 ${more}명`}</Tail>}
      {suffix && <Tail>{` · ${suffix}`}</Tail>}
    </>
  )
}

/**
 * 판의 편집자 줄 — AI 적용 직전 판은 ✦ "{이름} (AI 수정)", 복원 직전 판은 "복원 전" 을 덧붙인다.
 * AI 판은 요청자(aiActor) 이름이 사람 카드 트리거이고 「 (AI 수정)」 은 글자로 남는다.
 * AiLabel 은 inline-flex 라 이름 트리거를 그 바로 아래 칸으로 두어 이름만 줄어든다 — ✦ 아이콘과 「(AI 수정)」은 줄지 않는다.
 */
function RevisionWho({ item }: { item: WikiRevisionItem }) {
  if (item.aiActor) {
    return (
      <AiLabel className="min-w-0 max-w-full [&>svg]:shrink-0">
        <EditorName person={item.aiActor} />
        <Tail>{' (AI 수정)'}</Tail>
      </AiLabel>
    )
  }
  return <WhoLine editors={item.editors} suffix={item.reason === 'RESTORE' ? '복원 전' : null} />
}

/**
 * 수정 잠금 켬/끔 기록 한 줄(WP-3210) — 「{이름} 님이 수정 잠금을 켬/끔」. 고르는 단추가 없는 읽기 전용 줄이라 흐리게 두지 않는다.
 * 이름은 다른 줄처럼 사람 카드 트리거다.
 */
function LockLogRow({ item }: { item: WikiRevisionItem }) {
  const who = item.editors[0]
  return (
    <div className="flex min-w-0 flex-col items-start gap-0.5 px-4 py-2 text-left">
      <span className="text-sm font-medium leading-5">{revisionTime(item.editedAt)}</span>
      <span className="flex w-full min-w-0 text-xs leading-4 text-muted-foreground">
        {who ? <EditorName person={who} /> : <span className="shrink-0">구성원</span>}
        <Tail>{editLockRevisionTail(item)}</Tail>
      </span>
    </div>
  )
}

/**
 * 목록 한 줄 — 호출하는 li(relative) 안에서 「행 전체를 덮는 고르기 버튼」과 「그 위의 내용 칸」으로 나뉜다(WP-1768).
 * 이름이 사람 카드 트리거(버튼)라 고르기 버튼 안에 둘 수 없다(버튼 안 버튼 금지) — 그래서 버튼은 absolute inset-0 로 뒤에서 행을 덮고,
 * 내용 칸은 pointer-events-none 으로 이름 밖 클릭을 버튼에 통과시키며 이름(트리거)만 되살린다.
 * 선택은 공용 선택 스타일(SELECTED_ROW_CLASS: 왼쪽 primary 막대 + bg-selected, WP-368) + aria-current — 버튼이 그대로 가진다.
 * 버튼은 DOM 순서상 이름보다 앞이라 탭 순서는 「고르기 → 이름들」. 접근 이름용 시각(primary)은 sr-only 로 버튼 안에 둔다.
 * 막대는 버튼 안쪽 왼쪽 가장자리에 그려지는 가상 요소라 레이아웃을 밀지 않는다.
 */
function RevisionRow({
  testId,
  version,
  selected,
  onClick,
  primary,
  secondary,
  blockedReason,
}: {
  testId: string
  /** 저장된 판 번호 — 미리보기를 닫은 뒤 초점을 돌릴 줄을 찾는 표식(useRevisionPreviewFocus). 현재 버전 줄은 없다. */
  version?: number
  selected: boolean
  onClick: () => void
  /** 있으면 비활성(사유는 aria-description 으로 읽힌다). */
  blockedReason?: string | null
  primary: string
  secondary: ReactNode
}) {
  const blocked = blockedReason != null
  // 내용 칸(편집자·「외 n명」·「(AI 수정)」·「복원 전」·「편집 중」)을 버튼의 접근 설명으로 잇는다 — 버튼 이름은 sr-only 시각뿐이라
  // 이 글자들이 컨트롤과 끊기지 않게 한다. 막힌 사유(aria-description)는 따로 그대로 읽힌다.
  const secondaryId = useId()
  return (
    <>
      <button
        type="button"
        data-testid={testId}
        data-revision-version={version}
        aria-current={selected ? 'true' : undefined}
        disabled={blocked}
        aria-describedby={secondaryId}
        aria-description={blockedReason ?? undefined}
        onClick={(e) => {
          // Safari 는 마우스로 누른 단추에 초점을 주지 않는다 — 직접 줘야 「현재 버전」을 눌러 닫을 때 보던 판의 줄로 초점·스크롤이 튀지 않는다(WP-3555).
          e.currentTarget.focus({ preventScroll: true })
          onClick()
        }}
        className={cn(
          'absolute inset-0 block w-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
          'disabled:cursor-not-allowed disabled:opacity-50',
          selected ? SELECTED_ROW_CLASS : 'enabled:hover:bg-accent/50',
        )}
      >
        <span className="sr-only">{primary}</span>
      </button>
      {/* 내용 칸 — 버튼 위에 얹혀 높이를 정한다. 막힌 행은 버튼의 흐림과 맞춰 같이 흐리게 한다. */}
      <div
        className={cn(
          'pointer-events-none relative flex min-w-0 flex-col items-start gap-0.5 px-4 py-2 text-left pointer-coarse:min-h-11',
          selected && 'font-semibold text-foreground',
          blocked && 'opacity-50',
        )}
      >
        <span aria-hidden="true" className="text-sm font-medium leading-5">
          {primary}
        </span>
        <span id={secondaryId} className="flex w-full min-w-0 text-xs leading-4 text-muted-foreground">
          {secondary}
        </span>
      </div>
    </>
  )
}

/**
 * 데스크톱 버전 기록 패널 — 노트 본문 오른쪽의 인플로우 보조 칸(PersonalTaskPanel 리스트 모드와 같은 방식).
 * 본문을 덮지 않고 옆으로 밀어 공존한다 — 노트는 reading 폭(768px, 왼쪽 정렬)이라 넓은 화면에서도 패널과 겹치지 않는다.
 */
export function WikiRevisionPanel({ revisions }: { revisions: WikiRevisionHistory }) {
  // 미리보기 바의 단추로 미리보기만 닫으면 보던 판의 줄(없으면 ✕)로 초점을 돌린다(WP-3555).
  const panelRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  useRevisionPreviewFocus(revisions.selectedVersion, panelRef, closeRef)
  return (
    <aside
      ref={panelRef}
      aria-label="버전 기록"
      data-testid="wiki-revision-panel"
      className="flex min-h-0 w-64 shrink-0 flex-col border-l bg-card"
    >
      <div className={subPaneHeaderClass}>
        <span>버전 기록</span>
        <Button
          ref={closeRef}
          variant="ghost"
          size="icon"
          aria-label="버전 기록 닫기"
          data-testid="wiki-revision-panel-close"
          className="size-7"
          onClick={revisions.close}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <WikiRevisionList revisions={revisions} className="min-h-0 flex-1 overflow-y-auto" />
    </aside>
  )
}
