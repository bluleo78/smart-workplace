// 내가 멤버인 프로젝트 목록 — 모니터링 리스트(배지·진행률·멤버·즐겨찾기).
import { ArrowUpDown, FolderOpen, Plus } from 'lucide-react'
import type { ReactNode } from 'react'
import { createContext, useCallback, useContext, useDeferredValue, useMemo, useState } from 'react'

import { emptyStateDescriptionClass, emptyStateIconClass, emptyStateTitleClass } from '@/components/layout/empty-state'
import { Page, pageGutterClass } from '@/components/layout/Page'
import { HeaderIconAction } from '@/components/mobile/HeaderIconAction'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useProjectFavorites } from '@/hooks/useProjectFavorites'
import { cn } from '@/lib/utils'

import { useAllProjects } from '../../hooks/queries/useProjects'
import { ProjectCreateDialog } from './components/ProjectCreateDialog'
import { ProjectListRow } from './components/ProjectListRow'

type SortKey = 'recent' | 'name'

/**
 * 이름순 비교기 — 한 번만 만들어 재사용한다(WP-2761). `a.localeCompare(b, 'ko')` 는 비교마다 로케일 비교기를 다시 거치는데,
 * 200건 정렬은 비교만 약 1,500번이라 저사양 CPU 에서 정렬 한 번의 비용에 보태진다. 결과 순서는 `localeCompare(…, 'ko')` 와 같다.
 */
const nameCollator = new Intl.Collator('ko')

/** 생성 다이얼로그를 여는 함수 — 머리글·빈 상태 단추가 받아 쓴다(값이 바뀌지 않아 받는 쪽이 다시 그려지지 않는다). */
const OpenProjectCreateContext = createContext<() => void>(() => {})

/**
 * 생성 다이얼로그와 그 `open` 상태를 혼자 갖는 범위(WP-2533). 페이지 본문은 children 으로 받아, 열고 닫아 이 컴포넌트가 다시 그려져도
 * 목록 행은 다시 그려지지 않는다. 다이얼로그는 목록·빈 상태·오류 화면이 바뀌어도 사라지지 않는 이곳 한 군데에만 둔다 — 빈 상태에서 열고
 * 입력하는 중에 목록이 다시 받아져 프로젝트가 생겨도 입력이 남는다(WP-2533 리뷰).
 */
function ProjectCreateScope({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const openDialog = useCallback(() => setOpen(true), [])
  return (
    <OpenProjectCreateContext.Provider value={openDialog}>
      {children}
      <ProjectCreateDialog open={open} onOpenChange={setOpen} />
    </OpenProjectCreateContext.Provider>
  )
}

/** 「+ 새 프로젝트」 머리글 — 데스크톱 단추와 모바일 ＋ 아이콘. */
function ProjectListHeader() {
  const openDialog = useContext(OpenProjectCreateContext)
  return (
    <Page.Header
      title="프로젝트"
      actions={<Button onClick={openDialog}>+ 새 프로젝트</Button>}
      // 모바일: 단일 주 액션은 ＋ 아이콘으로 인라인(⋯ 없음).
      mobilePrimaryAction={<HeaderIconAction label="새 프로젝트" onClick={openDialog}><Plus /></HeaderIconAction>}
      mobileActions={null}
    />
  )
}

/** 빈 상태의 「새 프로젝트 만들기」 — 머리글과 같은 다이얼로그를 연다. */
function EmptyStateCreateButton() {
  const openDialog = useContext(OpenProjectCreateContext)
  return <Button onClick={openDialog}>새 프로젝트 만들기</Button>
}

// 내가 멤버인 프로젝트 목록 (ADMIN 은 전체). 우상단 "+ 새 프로젝트" 로 생성 모달.
export default function ProjectListPage() {
  // 모바일 정렬 토글 터치 영역 44px 확보(-my-3 로 레이아웃 높이 유지) — 데스크톱 클래스 불변(WP-197 디자인 리뷰 R7).
  const isMobile = useIsMobile()
  const [sort, setSort] = useState<SortKey>('recent')
  // isError/refetch 구조분해 — API 실패 시 오류 상태와 재시도 버튼 표시
  const { data, isLoading, isError, refetch } = useAllProjects()
  const { favs, isFav, toggle } = useProjectFavorites()

  // 목록 순서는 눌린 정렬을 한 박자 늦게 따라간다(WP-2761) — 토글 글자(「정렬: 이름순」)가 먼저 그려지고, 200행을 다시 늘어놓는
  // 비용(스타일·레이아웃·페인트)은 그 뒤 끊어 가며 한다. 같은 값에서 멈춰 있을 때는 곧바로 같은 값이 되어 화면이 달라지지 않는다.
  const listSort = useDeferredValue(sort)

  // 정렬: 즐겨찾기 핀 우선 → 선택 정렬(최근 활동순/이름순). 전부 받은 목록 기준(WP-863).
  const sorted = useMemo(() => {
    const received = data?.content ?? []
    // 이름순은 한 번 만든 비교기로, 최근순은 시각을 한 번씩만 읽어 붙여 정렬한 뒤 벗긴다(비교마다 Date 를 만들지 않는다).
    // 두 경우 모두 같은 값이면 받은 순서를 유지한다(안정 정렬).
    const items =
      listSort === 'name'
        ? [...received].sort((a, b) => nameCollator.compare(a.name, b.name))
        : received
            .map((p) => [new Date(p.updatedAt).getTime(), p] as const)
            .sort((a, b) => b[0] - a[0])
            .map(([, p]) => p)
    // 즐겨찾기 핀은 팀 프로젝트만(개인은 즐겨찾기 불가 — 스테일 항목 방지).
    const isPinned = (p: typeof items[number]) => p.type !== 'PERSONAL' && isFav(p.key)
    const pinned = items.filter(isPinned)
    const rest = items.filter((p) => !isPinned(p))
    return { pinned, rest }
  }, [data, listSort, favs])

  return (
    <ProjectCreateScope>
    <Page>
      <ProjectListHeader />
      <Page.Body className="space-y-4">
        {isLoading ? (
          // 로딩 중 — 스켈레톤 카드 3개로 레이아웃 시프트 최소화
          <div className="space-y-2" data-testid="projects-loading">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-14 w-full rounded-lg" />
            ))}
          </div>
        ) : isError ? (
          <div className="p-6 text-center">
            <p className="mb-2 text-sm text-destructive">프로젝트 목록을 불러오지 못했습니다.</p>
            <Button variant="outline" size="sm" onClick={() => refetch()}>다시 시도</Button>
          </div>
        ) : data && data.content.length === 0 ? (
          // 빈 상태 — 디자인 시스템 §2.5: 아이콘 + 제목 + 설명 + CTA 4요소
          <div className="flex flex-col items-center gap-3 py-16 text-center" data-testid="projects-empty">
            <FolderOpen className={emptyStateIconClass} aria-hidden="true" />
            <p className={emptyStateTitleClass}>아직 프로젝트가 없어요</p>
            <p className={emptyStateDescriptionClass}>팀원과 함께 작업할 프로젝트를 만들어 보세요.</p>
            <EmptyStateCreateButton />
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card" role="list" aria-label="프로젝트 목록">
            {/* 헤더 — 정렬 토글만(페이지 타이틀이 이미 "프로젝트"라 라벨 중복 제거) */}
            <div className={cn('flex items-center justify-end border-b bg-muted/40 py-2 text-xs text-muted-foreground', pageGutterClass)}>
              {/* 히트 영역 24px 이상(WCAG 2.5.8) — 버튼 높이 모바일 44px·데스크톱 32px. 데스크톱은 머리 py-2 를 음수 마진으로 상쇄해 줄 높이가 그대로다 */}
              <button
                type="button"
                data-testid="project-sort-toggle"
                className={cn('flex items-center gap-1 hover:text-foreground', isMobile ? '-my-3 min-h-11' : '-my-2 min-h-8')}
                onClick={() => setSort((s) => (s === 'recent' ? 'name' : 'recent'))}
              >
                정렬: {sort === 'recent' ? '최근 활동순' : '이름순'}
                <ArrowUpDown className="h-3 w-3" />
              </button>
            </div>

            {/* 즐겨찾기 핀 그룹 */}
            {sorted.pinned.length > 0 && (
              <>
                <div data-testid="fav-group" className={cn('pt-2 text-xs font-bold text-muted-foreground', pageGutterClass)}>★ 즐겨찾기</div>
                {sorted.pinned.map((p) => (
                  <ProjectListRow key={p.id} project={p} fav onToggleFav={toggle} />
                ))}
                <div className={cn('pt-2 text-xs font-bold text-muted-foreground', pageGutterClass)}>전체</div>
              </>
            )}
            {sorted.rest.map((p) => (
              <ProjectListRow key={p.id} project={p} fav={isFav(p.key)} onToggleFav={toggle} />
            ))}
          </div>
        )}
      </Page.Body>
    </Page>
    </ProjectCreateScope>
  )
}
