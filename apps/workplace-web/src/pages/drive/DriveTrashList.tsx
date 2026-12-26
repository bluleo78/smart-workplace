// DriveTrashList — 드라이브 휴지통 목록의 ul(WP-3676). 휴지통이 1,000건이면 모든 행을 그린 채라, 페이지가 확인 창 하나를 띄울 때도
// 행을 전부 다시 그려 창이 늦게 떴다. 컴포넌트를 memo 로 떼어 페이지의 다른 상태 변화에는 다시 그리지 않고, 행이 100개를 넘으면
// 화면 근처 행만 그리고 나머지는 같은 높이의 빈 li 로 대신한다(useDriveRowWindow).
// memo 가 들으려면 부모가 items·onRestore·onPurge 의 참조를 렌더마다 새로 만들지 않아야 한다.
// 창이 켜진 동안 화면 밖 행은 DOM 에 없어 브라우저 찾기(Ctrl+F)에 걸리지 않는다 — 이름으로 찾는 일은 페이지의 「휴지통 거르기」가 맡고,
// 여기에는 거른 목록이 items 로 온다.
import { FileText, Folder } from 'lucide-react'
import { memo, useMemo, useState } from 'react'

import { formatDateShort } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { DriveTrashItem } from '@/types/drive'

import { useDriveRowWindow } from './useDriveRowWindow'

/** 범위 밖이어도 늘 그릴 행 — 휴지통에는 초점 행(훅이 더한다) 말고는 없다. 렌더마다 같은 참조여야 조각 계산이 다시 돌지 않는다. */
const NO_PINNED: readonly string[] = []

/** 재기 전에 쓸 휴지통 행 높이(px) — 글자 줄 20 + py-2 16 + divide-y 1. */
const TRASH_ROW_H = 37
/** 두 줄 행(stacked)은 이름 아래에 경로·날짜 줄(16)이 하나 더 있다. */
const TRASH_ROW_H_STACKED = TRASH_ROW_H + 16

/** 행 키 — React key 와 창 렌더링 키가 함께 쓴다. 폴더와 파일은 번호가 겹칠 수 있어 종류를 넣는다. */
const rowKey = (it: DriveTrashItem) => `trash-${it.type}-${it.id}`

export const DriveTrashList = memo(function DriveTrashList({
  items,
  canEdit,
  readOnly,
  stacked,
  scrollEl,
  location,
  onRestore,
  onPurge,
}: {
  items: DriveTrashItem[]
  /** 복원·영구삭제 단추를 보이는가(EDITOR 이상). */
  canEdit: boolean
  /** 보관 공간 — 단추를 보이되 막는다. */
  readOnly: boolean
  /** 좁은 자리(휴대폰·채널 서랍) — 원래 경로와 날짜를 이름 아래 줄에 둔다. 폭이 아니라 이 값으로 정해야 재기 전 행 높이와 어긋나지 않는다. */
  stacked: boolean
  /** 목록이 놓인 스크롤 요소. */
  scrollEl: HTMLElement | null
  /** 지금 보는 휴지통의 위치(공간·거르기 글자) — 바뀌면 맨 위로 간다. */
  location: string
  onRestore: (it: DriveTrashItem) => void
  onPurge: (it: DriveTrashItem) => void
}) {
  const [listEl, setListEl] = useState<HTMLUListElement | null>(null)
  const keys = useMemo(() => items.map(rowKey), [items])
  const { segments, offsets, onFocusCapture, onBlurCapture } = useDriveRowWindow({
    keys,
    scrollEl,
    listEl,
    // 훅은 이 값이 바뀌면 잰 행 높이를 버린다 — 휴지통 행 높이를 가르는 것은 화면 종류가 아니라 stacked 다.
    isMobile: stacked,
    pinnedKeys: NO_PINNED,
    location,
    refreshing: false,
    estimatedRowH: stacked ? TRASH_ROW_H_STACKED : TRASH_ROW_H,
  })
  const windowed = segments !== null

  /** 평탄 인덱스의 행. setSize 는 창 렌더링 때만 준다 — 일부만 그려도 화면 낭독기가 전체 개수와 위치를 읽게 한다. */
  const renderRow = (index: number, setSize?: number) => {
    const it = items[index]
    const position = setSize == null ? {} : { 'data-index': index, 'aria-posinset': index + 1, 'aria-setsize': setSize }
    return (
      <li key={rowKey(it)} {...position} className="flex items-center gap-2 py-2">
        {it.type === 'FOLDER' ? (
          <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
        ) : (
          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
        )}
        {/* 이름이 길면 말줄임하고 잘린 글자는 title 로 읽는다(폴더 목록과 같다). 경로·날짜는 이름에 밀려 가려지지 않게 제 폭을 지키되,
            경로가 길어도 이름 자리가 남게 줄의 3/5 까지만 쓴다. 좁은 자리(stacked)는 한 줄에 다 들어가지 않아 이름 아래 줄로 내린다. */}
        <span className={cn('flex min-w-0 flex-1 text-sm', stacked ? 'flex-col' : 'items-center gap-3.5')}>
          <span className="min-w-0 truncate" title={it.name}>{it.name}</span>
          {/* 창 렌더링은 모든 행의 높이가 같다고 본다 — 경로도 날짜도 없는 행도 둘째 줄 높이를 지킨다(min-h-4). */}
          <span className={cn('flex shrink-0 gap-3.5 text-xs text-muted-foreground', stacked ? 'min-h-4' : 'max-w-3/5')}>
            {it.originalPath && (
              <span className="min-w-0 truncate" title={it.originalPath}>{it.originalPath}</span>
            )}
            {/* autoPurgeAt이 null이면 날짜 표시 생략(서버가 미설정한 경우) */}
            {it.autoPurgeAt && (
              <span className="shrink-0 whitespace-nowrap">{formatDateShort(it.autoPurgeAt)} 삭제 예정</span>
            )}
          </span>
        </span>
        {/* 복원·영구삭제는 EDITOR 이상(WP-602) — VIEWER 는 목록만 본다. */}
        {canEdit && (
          <>
            {/* 보관 공간(편집자)은 보이되 막는다(WP-582) — 서버도 거부한다.
                행마다 같은 단추라 화면 낭독기가 어느 항목인지 읽도록 이름을 앞에 붙인다(폴더 목록의 행 단추와 같다). */}
            <button
              type="button"
              onClick={() => onRestore(it)}
              disabled={readOnly}
              aria-label={`${it.name} 복원`}
              className="text-xs text-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              복원
            </button>
            <button
              type="button"
              onClick={() => onPurge(it)}
              disabled={readOnly}
              aria-label={`${it.name} 영구삭제`}
              className="text-xs text-destructive disabled:cursor-not-allowed disabled:opacity-50"
            >
              영구삭제
            </button>
          </>
        )}
      </li>
    )
  }

  return (
    <ul
      ref={setListEl}
      className="divide-y divide-border"
      onFocusCapture={windowed ? onFocusCapture : undefined}
      onBlurCapture={windowed ? onBlurCapture : undefined}
    >
      {segments
        ? segments.map((seg) =>
            seg.kind === 'spacer' ? (
              <li key={`spacer-${seg.from}`} aria-hidden="true" style={{ height: offsets[seg.to] - offsets[seg.from] }} />
            ) : (
              renderRow(seg.index, items.length)
            ),
          )
        : items.map((_, i) => renderRow(i))}
      {items.length === 0 && (
        <li className="py-8 text-center text-sm text-muted-foreground">휴지통이 비어 있습니다</li>
      )}
    </ul>
  )
})
