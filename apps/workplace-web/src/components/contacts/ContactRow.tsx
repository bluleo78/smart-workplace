// 연락처 목록의 한 행(WP-3320 에서 ContactsPage 에서 옮김).
import { Star } from 'lucide-react'
import { memo } from 'react'

import { contactMeta } from '@/lib/contactRows'
import { SELECTED_SURFACE_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import type { ContactSelection } from '../../hooks/queries/useContactDetail'
import { useFavoritePending, useToggleFavorite } from '../../hooks/queries/useFavoriteMutations'
import type { ContactSummary } from '../../types/contact'
import { FAVORITE_TOGGLE_CLASS } from './favoriteToggle'

// 멤버/외부 배지 + 이름·소속·직책(1줄)·이메일(2줄) + 호버 시 즐겨찾기 별 버튼.
// 중첩 button 방지를 위해 행 컨테이너는 div, 선택 클릭은 inner button, 별은 형제 button.
// WP-1948: memo + 안정된 onSelect(행이 자기 type·id 로 호출)라 props(c·active·grouped)가 안 바뀐 행은 다시 그리지 않는다.
// 행 컨테이너의 content-visibility:auto 는 화면 밖 행의 스타일·레이아웃·페인트를 브라우저가 건너뛰게 한다(DOM 은 그대로).
export const ContactRow = memo(function ContactRow({
  c,
  active,
  grouped,
  onSelect,
}: {
  c: ContactSummary
  active: boolean
  /** 소속별 보기 — 소속이 제목 줄에 있어 행에는 직책만 둔다. */
  grouped: boolean
  onSelect: (sel: ContactSelection) => void
}) {
  const toggle = useToggleFavorite()
  const favoritePending = useFavoritePending(c.type, c.id)
  // 줄 글과 호버 title 이 같은 값을 쓰게 한 번만 계산한다(WP-2746).
  const meta = contactMeta(c, grouped)
  return (
    // WP-3179: 연락처 목록 list 의 항목 — 화면 읽기가 행 경계·순서·전체 개수를 알린다.
    <div
      role="listitem"
      // 초점이 있던 행이 빠지면 이웃 행으로 잇는 데 쓰는 표식(useListFocusRescue, WP-3567).
      data-contact-row
      data-testid={`contact-row-${c.type}-${c.id}`}
      className={cn(
        'group flex w-full items-center gap-3 border-b px-4 py-3 text-left transition-colors',
        // 화면 밖 행의 스타일·레이아웃·페인트 생략(React 렌더·DOM 은 그대로) + 건너뛴 행의 추정 높이(두 줄 행 61px — py-3 + 두 줄 글자). auto 라 한 번 그린 행은 실제 높이를 기억해 스크롤바 튐을 줄인다.
        '[content-visibility:auto] [contain-intrinsic-size:auto_61px]',
        // 목록 안 보조 줄(이메일 등)까지 굵어지지 않게 막대+배경만 쓴다(이름은 이미 font-medium).
        active ? SELECTED_SURFACE_CLASS : 'hover:bg-accent/50',
      )}
    >
      <button
        type="button"
        onClick={() => onSelect({ type: c.type, id: c.id })}
        aria-current={active ? 'true' : undefined}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <span
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 text-xs font-medium',
            c.type === 'MEMBER' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
          )}
        >
          {c.type === 'MEMBER' ? '멤버' : '외부'}
        </span>
        <span className="min-w-0 flex-1">
          {/* WP-2746: 말줄임(truncate)으로 잘린 긴 글은 호버 title 로 전체를 읽는다. 빈 값은 요소를 두지 않는다. */}
          <span className="flex min-w-0 items-baseline gap-2">
            {/* 이름이 먼저 — 옆 글이 있으면 이름은 줄지 않고 상한 폭에서만 말줄임, 남는 폭을 옆 글이 쓴다(WP-3320). */}
            <span className={cn('truncate text-sm font-medium', meta ? 'max-w-[70%] shrink-0' : 'min-w-0')} title={c.name}>
              {c.name}
            </span>
            {meta && (
              <span className="min-w-0 truncate text-xs text-muted-foreground" title={meta}>
                {meta}
              </span>
            )}
          </span>
          {c.email && (
            <span className="block truncate text-xs text-muted-foreground" title={c.email}>
              {c.email}
            </span>
          )}
        </span>
      </button>
      {/* 즐겨찾기 토글 — hover·키보드 초점 시 표시, 이미 즐겨찾기면 항상 표시.
          WP-237: 터치 기기(coarse)에선 hover 가 없어 안 보이는 ★ 가 오터치로 즐겨찾기될 수 있어 탭을 막는다(추가는 상세 패널 ★ 로). */}
      <button
        type="button"
        data-testid={`contact-fav-${c.type}-${c.id}`}
        // 행마다 반복되는 버튼이라 연락처 이름을 넣는다(WP-923). 상태는 aria-pressed 와 문구가 함께 전한다.
        aria-label={`${c.name} ${c.isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}`}
        aria-pressed={c.isFavorite}
        aria-disabled={favoritePending}
        onClick={() => {
          if (!favoritePending) toggle.mutate({ targetType: c.type, targetId: c.id, isFavorite: c.isFavorite })
        }}
        className={cn(
          FAVORITE_TOGGLE_CLASS,
          'transition-opacity',
          // 행 안 키보드 초점(group-kbd)에서도 보인다 — 투명한 채 초점만 가 있으면 어디 있는지 알 수 없다(WP-844). 그룹 트리와 같은 규칙.
          c.isFavorite ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-kbd:opacity-100 pointer-coarse:pointer-events-none',
        )}
      >
        <Star className={cn('h-4 w-4', c.isFavorite && 'fill-yellow-400 text-yellow-400')} />
      </button>
    </div>
  )
})
