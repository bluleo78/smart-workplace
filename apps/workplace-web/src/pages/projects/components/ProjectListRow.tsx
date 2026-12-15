// 프로젝트 목록의 단일 행 — 컬러 배지·유형 칩·진행률 바·멤버 아바타 스택·즐겨찾기 토글.
import { Star } from 'lucide-react'
import { memo } from 'react'
import { Link } from 'react-router-dom'

import { useIsMobile } from '@/hooks/useIsMobile'
import { formatRelativeTime } from '@/lib/formatters'
import { completionPct } from '@/lib/progress'
import { nameColor, nameInitial, projectColor, projectInitial } from '@/lib/project-color'
import { PROJECT_TYPE_LABEL } from '@/lib/projectType'
import { cn } from '@/lib/utils'
import type { ProjectResponse } from '@/types/project'

import { progressLabel } from './projectProgress'

type RowProps = {
  project: ProjectResponse
  fav: boolean
  onToggleFav: (key: string) => void
  // 창 렌더링 목록(WP-2881)에서 DOM 에 일부 행만 있어도 스크린리더가 전체 개수·위치를 알도록 행 루트에 붙인다.
  // 둘 다 안 주면(창 렌더링 안 하는 일반 목록) undefined 라 React 가 속성을 붙이지 않는다.
  setSize?: number
  posInSet?: number
  /** 창 렌더링 목록의 행인지(WP-2881) — 그렇다면 화면 밖 렌더 건너뛰기(content-visibility)를 끈다. 창 렌더링이 이미 화면 근처 행만 그리고,
   *  건너뛴 덧그림 행은 실제 높이 대신 자리 높이를 내 창 렌더링의 높이 재기를 흐린다. */
  windowed?: boolean
}

// 데스크톱·모바일 행이 공유하는 파생값 — 배지 색·완료율(바 너비와 라벨이 같은 값)·개인 여부.
// 유형 칩 색 — 개인 success, 팀 info, 공개 접수함 warning 시맨틱 토큰(팀과 구분되게, WP-1157).
const TYPE_CHIP_CLASS: Record<ProjectResponse['type'], string> = {
  PERSONAL: 'bg-success-subtle text-success-text',
  TEAM: 'bg-info-subtle text-info-text',
  OPEN: 'bg-warning-subtle text-warning-text',
}

function rowBasics(p: ProjectResponse) {
  return {
    c: projectColor(p.key),
    pct: completionPct(p.issueDone, p.issueTotal),
    isPersonal: p.type === 'PERSONAL',
  }
}

/**
 * 프로젝트 목록 한 줄 — `memo` 로 감싸 props(project·fav·onToggleFav)가 그대로면 다시 그리지 않는다(WP-2761).
 * 정렬 토글은 페이지를 다시 그리며 같은 프로젝트 객체를 새 순서로 넘기므로, 감싸지 않으면 200행이 전부 다시 계산된다
 * (CPU 4배·200건에서 정렬 토글 184~248ms). `fav` 는 불리언이고 `onToggleFav` 는 훅이 안정된 참조로 주어 비교가 값 그대로다.
 * 화면 폭이 바뀔 때는 행 안의 `useIsMobile` 구독이 직접 다시 그리므로 memo 가 막지 않는다.
 */
export const ProjectListRow = memo(function ProjectListRow(props: RowProps) {
  const isMobile = useIsMobile()
  if (isMobile) return <ProjectListRowMobile {...props} />

  const { project: p, fav, onToggleFav, setSize, posInSet, windowed } = props
  const { c, pct, isPersonal } = rowBasics(p)
  // 표시한 아바타 수를 넘는 잔여 멤버 수 — 음수 방지(방어적).
  const extra = Math.max(0, p.memberCount - p.memberNames.length)

  // 넷째 칸 140px = 아바타 최대 72px(3개 + 「+N」) + gap 8px + 시각 56px(w-14) + 여유 4px(WP-2458).
  // 아바타 수·크기나 시각 폭을 늘리면 이 칸도 함께 늘린다 — 넘치면 justify-end 라 아바타가 왼쪽 진행률 칸으로 밀린다.
  // 화면 밖 행은 스타일·레이아웃 계산을 건너뛴다(WP-2533) — 모달을 열 때 문서 전체를 다시 계산하는 비용을 줄인다.
  // 건너뛴 행의 자리 높이는 61px(1024~1440px 실측)이어야 한다. contain-intrinsic-size 는 내용 상자 크기라 py-3(24px)·border-b(1px)가 더해지므로
  // 36px 로 준다 — 61px 로 주면 건너뛴 행이 86px 로 놓여, 창 렌더링(WP-2881)이 새로 그린 행이 화면에 들어오며 61px 로 줄 때 보던 행이 밀렸다.
  // 이 행은 lg(64rem) 이상에서만 그려진다 — useIsMobile 이 같은 `(width < 64rem)` 에서 모바일 행으로 바꾸므로 아래 max-lg: 두 줄 배치는 실제로 나오지 않아 높이를 따로 두지 않는다(WP-2533 리뷰).
  return (
    <div
      role="listitem"
      aria-setsize={setSize}
      aria-posinset={posInSet}
      data-testid={`project-row-${p.key}`}
      className={cn(
        'grid grid-cols-[1.6fr_88px_150px_140px_40px] items-center gap-3 border-b px-4 py-3 hover:bg-accent/40 max-lg:grid-cols-[1fr_auto]',
        !windowed && '[contain-intrinsic-size:auto_36px] [content-visibility:auto]',
      )}
    >
      {/* 프로젝트명 영역 — Link 로 감싸 행 클릭 시 상세 이동 */}
      <Link to={`/projects/${p.key}`} className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden="true"
          data-testid={`project-badge-${p.key}`}
          className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg text-xs font-bold"
          style={{ backgroundColor: c.bg, color: c.fg }}
        >
          {projectInitial(p.key)}
        </span>
        <span className="min-w-0">
          {/* 긴 이름은 truncate 로 잘리므로 전체 이름을 title 툴팁으로 보인다(WP-2731) */}
          <span className="block truncate text-sm font-semibold" title={p.name}>
            {p.name}
          </span>
          <span className="block text-xs text-muted-foreground">{p.key}</span>
        </span>
      </Link>

      {/* 유형 칩 — 이름은 설정·모바일과 같은 PROJECT_TYPE_LABEL(WP-1157), 색은 유형마다 따로. */}
      <span className="max-lg:hidden">
        <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', TYPE_CHIP_CLASS[p.type])} data-testid="project-type-chip">
          {PROJECT_TYPE_LABEL[p.type]}
        </span>
      </span>

      {/* 진행률 바 + 라벨 */}
      <div>
        <div className="mb-1 h-1.5 overflow-hidden rounded-full bg-muted">
          <span
            className="block h-full rounded-full"
            style={{ width: `${pct}%`, backgroundColor: p.issueTotal === 0 ? 'transparent' : c.bg }}
          />
        </div>
        {/* 「이슈 없음」도 같은 보조 글자색 — 더 흐리게 하면 대비가 4.5:1 밑으로 떨어진다(WP-736). */}
        <span className="text-xs text-muted-foreground">
          {progressLabel(p, pct)}
        </span>
      </div>

      {/* 멤버 아바타 스택 + 최근 활동 시각 */}
      <div className="flex items-center justify-end gap-2 max-lg:hidden">
        <span className="flex">
          {p.memberNames.slice(0, 3).map((n, i) => {
            const ac = nameColor(n)
            return (
              <span
                key={i}
                title={n}
                className={cn(
                  'flex h-6 w-6 items-center justify-center rounded-full border-2 border-background text-[9.5px] font-bold',
                  i > 0 && '-ml-2',
                )}
                style={{ backgroundColor: ac.bg, color: ac.fg }}
              >
                {nameInitial(n)}
              </span>
            )
          })}
          {extra > 0 && (
            <span className="-ml-2 flex h-6 w-6 items-center justify-center rounded-full border-2 border-background bg-muted text-[9.5px] font-bold text-muted-foreground">
              +{extra}
            </span>
          )}
        </span>
        {/* 「12~23시간 전」이 w-12(48px) 에서 두 줄로 접히던 문제(WP-2458) — 폭을 w-14 로 늘리고 줄바꿈을 막는다. */}
        <span data-testid={`project-updated-${p.key}`} className="w-14 shrink-0 whitespace-nowrap text-right text-xs text-muted-foreground">
          {formatRelativeTime(p.updatedAt)}
        </span>
      </div>

      {/* 즐겨찾기 토글 — 팀 프로젝트만. 개인 프로젝트는 즐겨찾기 불가(항상 기본 노출)라 빈 칸. */}
      {isPersonal ? (
        <span />
      ) : (
        <button
          type="button"
          data-testid={`fav-toggle-${p.key}`}
          aria-label={fav ? '즐겨찾기 해제' : '즐겨찾기'}
          aria-pressed={fav}
          onClick={() => onToggleFav(p.key)}
          className="justify-self-end p-1"
        >
          <Star className={cn('h-4 w-4', fav ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground/40')} />
        </button>
      )}
    </div>
  )
})

// 모바일(WP-197) — 64px 한 줄 행. 데스크톱 5열 그리드는 좁은 폭에서 진행 라벨·아바타가 잘려 정보가 사라졌다.
// 별 버튼은 <a> 안에 둘 수 없어 Link 의 형제로 두고, Link 가 나머지 폭 전체를 덮어 행 어디를 눌러도 상세로 간다.
function ProjectListRowMobile({ project: p, fav, onToggleFav, setSize, posInSet }: RowProps) {
  const { c, pct, isPersonal } = rowBasics(p)
  // 보조줄 진행 정보 — OPEN 은 유형이 우선(이슈 0건이어도 「접수함」), 그 외 0건은 「이슈 없음」.
  const meta =
    p.type === 'OPEN' ? (
      <span>{PROJECT_TYPE_LABEL.OPEN}</span>
    ) : p.issueTotal === 0 ? (
      <span>이슈 없음</span>
    ) : (
      <>
        <span aria-hidden="true" className="h-1.5 w-[60px] shrink-0 overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: c.bg }} />
        </span>
        <span className="shrink-0">{pct}%</span>
        <span aria-hidden="true">·</span>
        <span className="shrink-0">{p.issueTotal}개</span>
      </>
    )
  // 화면 밖 렌더 건너뛰기 — 데스크톱 행과 같다(WP-2533). 64px 은 h-16.
  return (
    <div
      role="listitem"
      aria-setsize={setSize}
      aria-posinset={posInSet}
      data-testid={`project-row-${p.key}`}
      className="flex h-16 items-center border-b pl-4 pr-1 [contain-intrinsic-size:auto_64px] [content-visibility:auto]"
    >
      {/* 탭 하이라이트는 링크에만 — 행 루트에 두면 별 탭에도 행 전체가 칠해진다.
          포커스 윤곽은 안쪽으로 — content-visibility 가 행 밖 그림을 잘라서(iOS 는 overflow-clip-margin 을 무시, WP-2533). */}
      <Link
        to={`/projects/${p.key}`}
        className="flex h-full min-w-0 flex-1 items-center gap-3 focus-visible:outline-offset-[-2px] active:bg-accent/40"
      >
        <span
          aria-hidden="true"
          data-testid={`project-badge-${p.key}`}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold"
          style={{ backgroundColor: c.bg, color: c.fg }}
        >
          {projectInitial(p.key)}
        </span>
        <span className="min-w-0 flex-1">
          {/* 긴 이름은 truncate 로 잘리므로 전체 이름을 title 툴팁으로 보인다(WP-2731) */}
          <span className="block truncate text-[15px] font-semibold" title={p.name}>
            {p.name}
          </span>
          <span
            data-testid={`project-row-meta-${p.key}`}
            className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground"
          >
            <span className="shrink-0">{p.key}</span>
            <span aria-hidden="true">·</span>
            {meta}
          </span>
        </span>
      </Link>
      {/* 즐겨찾기 — 팀·OPEN 만(기존 규칙). 개인은 같은 폭의 빈 자리로 이름 끝 정렬을 맞춘다. 44px 터치. */}
      {isPersonal ? (
        <span aria-hidden="true" className="size-11 shrink-0" />
      ) : (
        <button
          type="button"
          data-testid={`fav-toggle-${p.key}`}
          aria-label={fav ? '즐겨찾기 해제' : '즐겨찾기'}
          aria-pressed={fav}
          onClick={() => onToggleFav(p.key)}
          className="flex size-11 shrink-0 items-center justify-center rounded-md focus-visible:outline-offset-[-2px] active:bg-accent"
        >
          <Star className={cn('size-5', fav ? 'fill-warning text-warning' : 'text-muted-foreground/60')} />
        </button>
      )}
    </div>
  )
}
