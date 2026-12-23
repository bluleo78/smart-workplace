// DriveRowList — 드라이브 폴더 목록의 ul(WP-3278). 행이 100개를 넘으면 화면 근처 행만 그리고 나머지는 같은 높이의 빈 li 로 대신한다.
// 페이지에서 떼어 둔 것은 스크롤 때 범위 상태가 바뀌어도 이 목록만 다시 그리기 위해서다. DriveDndProvider 안에서 그려야 한다.
import { type ReactNode, useMemo, useState } from 'react'

import { useDriveActiveDrag } from '@/components/drive/DriveDnd'
import type { DriveItemList } from '@/types/drive'

import { DriveFileListRow, DriveFolderListRow, type DriveRowEnv } from './DriveListRows'
import { useDriveRowWindow } from './useDriveRowWindow'

type RowData = {
  items: DriveItemList
  selectedFolders: ReadonlySet<number>
  selectedFiles: ReadonlySet<number>
  highlightedFileId: number | null
  env: DriveRowEnv
}

/** 행 키 — React key·창 렌더링 키·고정 키가 함께 쓴다. 형식이 어긋나면 고정이 오류 없이 풀린다. */
const rowKey = (kind: 'folder' | 'file', id: number) => `${kind}-${id}`

/** 평탄 인덱스(폴더 다음 파일)의 행. 창 렌더링이 켜지든 꺼지든 key 가 같아 다시 붙지 않는다. setSize 는 창 렌더링 때만 준다. */
function renderRow({ items, selectedFolders, selectedFiles, highlightedFileId, env }: RowData, index: number, setSize?: number) {
  const position = setSize == null ? undefined : index
  if (index < items.folders.length) {
    const f = items.folders[index]
    return (
      <DriveFolderListRow key={rowKey('folder', f.id)} folder={f} selected={selectedFolders.has(f.id)} env={env} position={position} setSize={setSize} />
    )
  }
  const f = items.files[index - items.folders.length]
  return (
    <DriveFileListRow
      key={rowKey('file', f.id)}
      file={f}
      selected={selectedFiles.has(f.id)}
      highlighted={highlightedFileId === f.id}
      env={env}
      position={position}
      setSize={setSize}
    />
  )
}

export function DriveRowList({
  items,
  selectedFolders,
  selectedFiles,
  highlightedFileId,
  env,
  scrollEl,
  location,
  refreshing,
  children,
}: RowData & {
  scrollEl: HTMLElement | null
  /** 지금 보는 위치와 그 행이 아직 안 그려졌는지 — 다른 폴더를 열면 맨 위로 가는 판정(useDriveRowWindow). */
  location: string
  refreshing: boolean
  /** 행 뒤에 오는 빈 목록 안내 li. */
  children?: ReactNode
}) {
  const [listEl, setListEl] = useState<HTMLUListElement | null>(null)
  const { lead, keyboard } = useDriveActiveDrag()
  const keys = useMemo(
    () => [...items.folders.map((f) => rowKey('folder', f.id)), ...items.files.map((f) => rowKey('file', f.id))],
    [items],
  )
  // 범위 밖이어도 그릴 행 — 도착 강조 행(스크롤하려면 DOM 에 있어야 한다), 끄는 행, 키보드로 끄는 동안의 모든 폴더(방향키가 DOM 의 폴더만 오간다).
  const pinnedKeys = useMemo(() => {
    const pinned: string[] = []
    if (highlightedFileId != null) pinned.push(rowKey('file', highlightedFileId))
    if (lead) pinned.push(rowKey(lead.kind, lead.id))
    if (keyboard) pinned.push(...items.folders.map((f) => rowKey('folder', f.id)))
    return pinned
  }, [highlightedFileId, lead, keyboard, items.folders])
  const { segments, offsets, onFocusCapture, onBlurCapture } = useDriveRowWindow({
    keys,
    scrollEl,
    listEl,
    isMobile: env.isMobile,
    pinnedKeys,
    location,
    refreshing,
  })

  // 창을 쓰지 않을 때는 행 요소 배열을 메모해 미리보기 여닫기(?preview)에 행을 다시 만들지 않는다(WP-2536).
  const windowed = segments !== null
  const allRows = useMemo(() => {
    if (windowed) return null
    const data = { items, selectedFolders, selectedFiles, highlightedFileId, env }
    return Array.from({ length: items.folders.length + items.files.length }, (_, i) => renderRow(data, i))
  }, [windowed, items, selectedFolders, selectedFiles, highlightedFileId, env])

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
              renderRow({ items, selectedFolders, selectedFiles, highlightedFileId, env }, seg.index, keys.length)
            ),
          )
        : allRows}
      {children}
    </ul>
  )
}
