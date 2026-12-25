// WP-2880: 드라이브 목록 행(폴더·파일) — DrivePage 안의 인라인 행 JSX 를 `React.memo` 컴포넌트로 떼어 낸 것.
// 행 = 껍데기(DrivePressRow·체크박스·선택 클래스·도착 강조; 선택·강조 props 를 받는다) + 메모된 본문(아이콘/썸네일·이름 단추·메타·별·배지·크기·수정일·작업 묶음).
// 선택·전체 선택·해제 때는 껍데기만 다시 그리고, 무거운 본문(썸네일·hover 묶음의 Radix 메뉴 루트)은 다시 그리지 않는다 — 파일 600건에서 체크 한 번이 1.5초 가까이 막히던 것을 푼다.
import { Folder, MoreVertical, Star } from 'lucide-react'
import { memo, type ReactNode, useRef, useState } from 'react'

import type { MobileSheetAction } from '@/components/mobile/MobileActionSheet'
import { TOUCH_ROW_TRIGGER, TouchRowActionsMenu } from '@/components/mobile/TouchRowActionsMenu'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status-badge'
import { driveDragItem } from '@/lib/driveDnd'
import { isDriveOriginalMissing } from '@/lib/driveRowActions'
import { formatDateOnly, formatFileSize } from '@/lib/formatters'
import { MULTI_SELECTED_ROW_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import { DrivePressRow } from '../../components/drive/DrivePressRow'
import { DriveThumbnail } from '../../components/drive/DriveThumbnail'
import { RowOverflowMenu } from '../../components/drive/RowOverflowMenu'
import type { DriveFile, DriveFolder } from '../../types/drive'
import { DRIVE_ROW_HIGHLIGHT_CLASS } from './useDriveRowHighlight'

// 데스크톱 행 hover 액션 묶음(폴더·파일 공용) — 평소엔 숨기고 hover·키보드 포커스(group-kbd)일 때만 보인다.
// ⋯ 메뉴가 열린 동안에도 보인다(has-data-[state=open]) — 메뉴가 열리면 바깥 포인터가 막혀 hover 가 풀리는데,
// 그때 트리거가 숨으면 메뉴가 기준점을 잃고 화면 왼쪽 위로 튄다(WP-335).
// display:none 이면 Tab 순간 blur 로 group-kbd 가 풀려 묶음이 사라지고 초점이 건너뛰어진다(body 로 떨어짐).
// 그래서 숨김은 폭 0·투명·포인터 차단으로만 한다(WP-1782, GroupTree WP-844 와 같은 규칙) — 버튼이 Tab 순서에 남는다.
// -ml-2 는 행의 gap-2 를 거둬, 숨은 동안에도 이름 폭이 달라지지 않게 한다.
const ROW_HOVER_ACTIONS =
  'flex w-0 -ml-2 overflow-hidden opacity-0 pointer-events-none items-center gap-0.5 ' +
  'group-hover:w-auto group-hover:ml-0 group-hover:overflow-visible group-hover:opacity-100 group-hover:pointer-events-auto ' +
  'group-kbd:w-auto group-kbd:ml-0 group-kbd:overflow-visible group-kbd:opacity-100 group-kbd:pointer-events-auto ' +
  'has-data-[state=open]:w-auto has-data-[state=open]:ml-0 has-data-[state=open]:overflow-visible has-data-[state=open]:opacity-100 has-data-[state=open]:pointer-events-auto'

/** 행 작업 대상 — 파일 또는 폴더 행. */
export type RowTarget = { kind: 'file'; item: DriveFile } | { kind: 'folder'; item: DriveFolder }

// WP-363: 데스크톱 hover 묶음에 버튼으로 꺼내 둘 작업(rowActionsFor 의 key) — 나머지는 ⋯ 메뉴로 간다. label 은 인라인용 짧은 이름.
const ROW_INLINE_ACTIONS: Record<RowTarget['kind'], { key: string; label: string; testId?: string }[]> = {
  folder: [{ key: 'move', label: '이동' }],
  file: [
    { key: 'download', label: '다운로드' },
    { key: 'share', label: '공유', testId: 'share-link-btn' },
  ],
}

// 목록 행(폴더·파일 공통)의 화면 밖 건너뛰기 — 화면 밖 행의 스타일·레이아웃·페인트 생략(모달이 열릴 때 문서 전체 계산에서 제외, WP-2533 선례).
// 추정 높이는 padding·border 를 뺀 내용 높이다(py-2 16px 은 따로 더해짐 — 데스크톱 아이콘 32px, 모바일 min-h-14 56px 에서 40px) — 크게 잡으면 그린 행이 줄어 「드라이브에서 열기」 스크롤 목표가 어긋난다(WP-1732). 포커스 윤곽이 잘리지 않게 clip 여유 4px.
const DRIVE_ROW_VISIBILITY_CLASS =
  '[content-visibility:auto] [contain-intrinsic-size:auto_32px] max-lg:[contain-intrinsic-size:auto_40px] [overflow-clip-margin:4px]'

/** 행이 쓰는 화면 상태·동작 — DrivePage 가 useMemo 로 만든다. 값이 바뀔 때만 새 객체여야 행 본문 메모가 산다. */
export interface DriveRowEnv {
  isMobile: boolean
  mobileSelecting: boolean
  tabletRowMenu: boolean
  /** 행 선택 토글(setSelFiles/setSelFolders). */
  toggleSel: (kind: 'file' | 'folder', id: number) => void
  /** 폴더 열기 — 누를 때의 최신 함수(rowLive). */
  openFolder: (id: number) => void
  /** 파일 열기 — 누를 때의 최신 함수(rowLive). */
  openFile: (f: DriveFile) => void
  /** 행 작업 목록 — onSelect 가 누를 때의 최신 작업을 부른다(liveRowActions). */
  rowActions: (target: RowTarget) => MobileSheetAction[]
  /** 모바일 ⋮ 시트 열기. */
  openSheet: (target: RowTarget) => void
}

// WP-216: 모바일 행 둘째 줄 — 경로(또는 '폴더')·크기·수정일 중 있는 것만 ' · ' 로 잇는다(폴더는 크기 없음).
function metaLine(folderPath: string | null | undefined, sizeBytes: number | null, updatedAt: string): string {
  return [folderPath, sizeBytes == null ? null : formatFileSize(sizeBytes), formatDateOnly(updatedAt)]
    .filter(Boolean)
    .join(' · ')
}

/** 별표한 행 이름 옆 작은 별(WP-1698) — 장식이지만 화면낭독기에도 「별표함」으로 읽힌다. */
function StarredMark({ testId }: { testId: string }) {
  return (
    <Star role="img" aria-label="별표함" data-testid={testId} className="h-3.5 w-3.5 shrink-0 fill-current text-primary" />
  )
}

// WP-216: 모바일 행의 길게 누르기·탭 핸들러. 길게 누르면 그 항목을 선택(선택 모드 진입), 선택 모드 중엔 탭도 선택 토글.
// 데스크톱은 빈 객체 — DrivePressRow 가 핸들러 없는 평범한 <li> 가 된다.
function rowPress(env: DriveRowEnv, kind: 'file' | 'folder', id: number) {
  if (!env.isMobile) return {}
  const toggle = () => env.toggleSel(kind, id)
  return { onLongPress: toggle, onTap: env.mobileSelecting ? toggle : undefined }
}

// 행 체크박스 — 데스크톱은 항상, 모바일은 선택 모드에서만. 모바일은 탭을 받지 않고(pointer-events-none) 행 탭(rowPress)으로
// 일원화한다: 체크박스 클릭을 행이 캡처에서 취소하면 브라우저가 checked 를 되돌려 표시와 상태가 어긋난다.
function RowCheck({ env, kind, id, name, selected }: { env: DriveRowEnv; kind: 'file' | 'folder'; id: number; name: string; selected: boolean }) {
  if (env.isMobile && !env.mobileSelecting) return null
  return (
    <input
      type="checkbox"
      checked={selected}
      onChange={() => env.toggleSel(kind, id)}
      // 체크박스에서 시작한 포인터가 행 끌어 옮기기(WP-364)로 이어지지 않게 한다(IssueListRow 와 동일).
      onPointerDown={(e) => e.stopPropagation()}
      data-testid={`select-${kind}-${id}`}
      aria-label={`${name} 선택`}
      className={cn('h-4 w-4 shrink-0', env.isMobile && 'pointer-events-none h-5 w-5')}
    />
  )
}

// 모바일 행 공통 클래스 — 길게 누를 때 iOS 텍스트 선택·콜아웃 억제, 선택 모드에서 선택된 행 강조(이슈 목록 선택 모드와 같은 MULTI_SELECTED_ROW_CLASS).
function rowSelectedClass(env: DriveRowEnv, selected: boolean) {
  if (!env.isMobile) return undefined
  return cn('select-none [-webkit-touch-callout:none]', env.mobileSelecting && selected && MULTI_SELECTED_ROW_CLASS)
}

// 모바일 행 둘째 줄 — 고정폭 크기·수정일 열 대신 이름 아래에 둔다. 보조 정보라 버튼의 접근 이름(=항목 이름)에서 뺀다.
function MetaLine({
  isMobile,
  folderPath,
  sizeBytes,
  updatedAt,
}: { isMobile: boolean; folderPath: string | null; sizeBytes: number | null; updatedAt: string }) {
  // 데스크톱은 크기·수정일 열이 따로 있어 그리지 않는다 — 글자 만들기(크기·날짜 포맷)도 모바일에서만 한다(WP-2880).
  if (!isMobile) return null
  return (
    <span aria-hidden className="block truncate text-xs text-muted-foreground">
      {metaLine(folderPath, sizeBytes, updatedAt)}
    </span>
  )
}

// WP-216: 모바일 행 ⋮ 버튼 — 44px 터치 영역. 선택 모드에선 체크박스가 대신하므로 호출처가 숨긴다.
function RowMore({ name, testKey, onOpen }: { name: string; testKey: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${name} 더보기`}
      data-testid={`drive-row-more-${testKey}`}
      className={cn('-my-1', TOUCH_ROW_TRIGGER)}
    >
      <MoreVertical className="size-5" aria-hidden />
    </button>
  )
}

// 데스크톱 행 hover 묶음 — rowActions 목록을 인라인 버튼(ROW_INLINE_ACTIONS)과 ⋯ 메뉴로 나눠 그린다.
// 같은 목록에서 나누므로 비활성 조건이 한곳에만 있고, 삭제는 ⋯ 맨 아래 구분선 밑에 놓인다(WP-363).
// 호버 또는 키보드 포커스(focus-visible)일 때만 노출 — focus-within 이면 터치 탭으로도 열려 좁은 폭에서 이름 버튼이 접힌다(WP-207/208).
// WP-3508: 목록이 좁으면(@max-xl, 36rem) 인라인 단추를 숨긴다 — 펼쳐진 단추가 이름 칸을 눌러, 이름 가운데를 겨눈
// 마우스가 옆 칸에 놓이고 더 좁으면 이름이 0px 이 된다. 숨은 동안에는 그 작업을 ⋯ 메뉴가 대신 담는다.
// 크기·수정일 칸(ColumnValue)은 더 좁을 때(@max-md) 숨긴다 — 채널 파일 서랍(약 480px)은 칸을 그대로 보인다.
function HoverActions({ target, actions }: { target: RowTarget; actions: MobileSheetAction[] }) {
  const name = target.item.name
  const inlineRef = useRef<HTMLSpanElement>(null)
  // ⋯ 메뉴를 여는 순간 인라인 묶음이 숨어 있었는가(WP-3508) — 폭 판정은 CSS 한곳(@max-xl)에 두고 결과만 읽는다.
  // 닫을 때는 되돌리지 않는다(닫힘 애니메이션 중 항목이 바뀌지 않게).
  const [folded, setFolded] = useState(false)
  const onMenuOpenChange = (open: boolean) => {
    if (open) setFolded(inlineRef.current != null && getComputedStyle(inlineRef.current).display === 'none')
  }
  // 할 수 있는 작업이 하나도 없으면 묶음 자체를 그리지 않는다(WP-602).
  // VIEWER 의 폴더는 여기 해당하지 않는다 — 별표·링크 복사·보내기가 남아 ⋯ 메뉴를 그린다(WP-1236·WP-1698).
  if (actions.length === 0) return null
  const inline = ROW_INLINE_ACTIONS[target.kind]
  const overflow = actions.filter((a) => !inline.some((i) => i.key === a.key))
  // 숨었으면 원래 순서의 전체 작업, 아니면 인라인으로 꺼내지 않은 것만(WP-3508).
  const menuItems = folded ? actions : overflow
  // VIEWER 폴더처럼 인라인 작업이 하나도 없으면 빈 묶음을 두지 않는다(빈 span 도 gap 을 차지한다).
  const hasInline = overflow.length < actions.length
  return (
    <div
      className={ROW_HOVER_ACTIONS}
      {...(target.kind === 'file' ? { 'data-file-actions': '' } : { 'data-folder-actions': '' })}
    >
      {hasInline && (
        <span ref={inlineRef} data-inline-actions className="flex items-center gap-0.5 @max-xl:hidden">
          {inline.map(({ key, label, testId }) => {
            const a = actions.find((x) => x.key === key)
            return a && (
              <Button
                key={key}
                variant="ghost"
                size="xs"
                onClick={a.onSelect}
                disabled={a.disabled}
                aria-label={`${name} ${a.label}`}
                data-testid={testId}
              >
                {label}
              </Button>
            )
          })}
        </span>
      )}
      {overflow.length > 0 && (
        <RowOverflowMenu triggerAriaLabel={`${name} 더보기`} items={menuItems} onOpenChange={onMenuOpenChange} />
      )}
    </div>
  )
}

// 행 액션 — 휴대폰은 ⋮ 시트(WP-216), 터치 태블릿은 ⋯ 드롭다운(WP-237), 데스크톱은 hover 묶음(WP-363).
// VIEWER 도 폴더 링크 작업(링크 복사·채팅·이슈로 보내기, WP-1236)이 있어 ⋮/⋯ 를 그린다(쓰기 작업은 rowActionsFor 가 뺀다).
function RowActions({ env, target }: { env: DriveRowEnv; target: RowTarget }) {
  const name = target.item.name
  const testKey = `${target.kind}-${target.item.id}`
  if (env.isMobile) {
    return env.mobileSelecting ? null : <RowMore name={name} testKey={testKey} onOpen={() => env.openSheet(target)} />
  }
  const actions = env.rowActions(target)
  if (env.tabletRowMenu) {
    // WP-237: 터치 태블릿 행 ⋯ — 휴대폰 ⋮ 와 같은 testid·같은 작업 목록을 드롭다운으로 연다.
    return (
      <TouchRowActionsMenu
        title={name}
        testId={`drive-row-more-${testKey}`}
        itemTestId={(key) => `drive-row-action-${key}`}
        triggerClassName="-my-1"
        actions={actions}
      />
    )
  }
  return <HoverActions target={target} actions={actions} />
}

// WP-3160: 크기·수정일 칸 — 보이는 값 앞에 열 이름을 sr-only 로 붙여 화면낭독기가 「크기 82 B」로 읽게 한다(SC 1.3.1).
// label 은 DrivePage 의 열 머리글과 같은 문구. relative 는 sr-only(absolute)를 칸 안에 가둔다.
// WP-3508: 뷰포트가 넓어도 옆 패널이 열려 목록이 좁으면(@max-md, 28rem) 칸을 숨겨 이름 자리를 남긴다.
function ColumnValue({ label, className, children }: { label: string; className: string; children: ReactNode }) {
  return (
    <span className={cn('relative shrink-0 text-right text-xs text-muted-foreground max-lg:hidden @max-md:hidden', className)}>
      <span className="sr-only">{label} </span>
      {children}
    </span>
  )
}

/** 폴더 행 본문 — 선택·강조와 무관한 props(folder·env)만 받아, 선택이 바뀌어도 다시 그리지 않는다(WP-2880). */
const FolderRowBody = memo(function FolderRowBody({ folder: f, env }: { folder: DriveFolder; env: DriveRowEnv }) {
  return (
    <>
      {/* 폴더 아이콘 — lucide Folder SVG로 파일 아이콘(DriveThumbnail)과 일관성 유지 */}
      <Folder className="h-8 w-8 shrink-0 p-1 text-muted-foreground" aria-hidden />
      <button
        type="button"
        onClick={() => env.openFolder(f.id)}
        className="min-w-0 flex-1 text-left text-sm hover:underline"
      >
        {/* WP-2736: 말줄임으로 잘린 이름을 호버 title 로 전체 읽게 한다(홈·이슈·프로젝트 목록 WP-2727·2728·2731 과 같은 방식). */}
        <span className="block truncate" title={f.name}>{f.name}</span>
        <MetaLine isMobile={env.isMobile} folderPath="폴더" sizeBytes={null} updatedAt={f.updatedAt} />
      </button>
      {f.starred && <StarredMark testId={`drive-row-starred-folder-${f.id}`} />}
      {/* #799: 폴더 행 — 크기 없음, 수정일만 표시. 「—」는 보이기만 하고 낭독은 「크기 없음」(WP-3160). */}
      <ColumnValue label="크기" className="w-20">
        <span className="sr-only">없음</span>
        <span aria-hidden="true">—</span>
      </ColumnValue>
      <ColumnValue label="수정일" className="w-24">{formatDateOnly(f.updatedAt)}</ColumnValue>
      <RowActions env={env} target={{ kind: 'folder', item: f }} />
    </>
  )
})

/** 파일 행 본문 — 선택·강조와 무관한 props(file·env)만 받는다(WP-2880). */
const FileRowBody = memo(function FileRowBody({ file: f, env }: { file: DriveFile; env: DriveRowEnv }) {
  // 원본 유실(WP-739) — 썸네일·이름 단추·배지가 함께 쓴다.
  const missing = isDriveOriginalMissing(f)
  return (
    <>
      <DriveThumbnail fileId={f.id} category={f.category} mimeType={f.mimeType} name={f.name} available={!missing} />
      <button
        type="button"
        onClick={() => env.openFile(f)}
        className={cn(
          'min-w-0 flex-1 text-left text-sm',
          missing ? 'text-muted-foreground' : 'hover:underline',
        )}
      >
        {/* WP-2736: 파일 행도 같은 이유로 이름에 title 을 단다(원본 유실 행 포함). */}
        <span className="block truncate" title={f.name}>{f.name}</span>
        <MetaLine isMobile={env.isMobile} folderPath={null} sizeBytes={f.sizeBytes} updatedAt={f.updatedAt} />
      </button>
      {f.starred && <StarredMark testId={`drive-row-starred-file-${f.id}`} />}
      {/* #739: 원본 유실 배지 — 중립 경고 스타일(StatusBadge warning), AI 마커 계열(AiSignalBadge) 아님. */}
      {missing && (
        <StatusBadge type="warning" data-testid="missing-blob-badge" className="shrink-0">
          원본 유실
        </StatusBadge>
      )}
      {/* 버전 뱃지 — 버전이 2개 이상일 때만 표시(#79) */}
      {f.versionCount > 1 && (
        <span
          className="rounded bg-muted px-1 text-xs text-muted-foreground"
          data-testid="version-badge"
        >
          v{f.versionCount}
        </span>
      )}
      {/* #799: 3열 — 크기/수정일. 모바일은 이름 아래 둘째 줄로 대신한다. */}
      <ColumnValue label="크기" className="w-20">{formatFileSize(f.sizeBytes)}</ColumnValue>
      <ColumnValue label="수정일" className="w-24">{formatDateOnly(f.updatedAt)}</ColumnValue>
      <RowActions env={env} target={{ kind: 'file', item: f }} />
    </>
  )
})

/** 창 렌더링(WP-3278) 때만 주는 행 위치 — 원시값이라 행 메모가 산다. */
type RowPositionProps = {
  /** 0부터의 평탄 인덱스(폴더 다음 파일). */
  position?: number
  /** 전체 행 수. 있으면 창 렌더링 중이다. */
  setSize?: number
}

// 창 렌더링 행의 위치 속성과 화면 밖 건너뛰기 — 창 안의 행만 그리므로 건너뛰기는 끄고 실제 높이를 잰다.
// 알려진 한계(WP-3278 스펙): 그리지 않은 행은 브라우저 찾기(Ctrl+F)로 찾지 못한다 — 「이 폴더 거르기」로 찾는다.
function rowPosition({ position, setSize }: RowPositionProps) {
  if (position == null || setSize == null) return { attrs: {}, visibilityClass: DRIVE_ROW_VISIBILITY_CLASS }
  return {
    attrs: { 'data-index': position, 'aria-posinset': position + 1, 'aria-setsize': setSize },
    visibilityClass: undefined,
  }
}

/** 폴더 행 — 껍데기(선택 체크·선택 클래스)만 selected 에 따라 다시 그리고 본문은 메모로 건너뛴다(WP-2880). */
export const DriveFolderListRow = memo(function DriveFolderListRow({
  folder: f,
  selected,
  env,
  position,
  setSize,
}: {
  folder: DriveFolder
  selected: boolean
  env: DriveRowEnv
} & RowPositionProps) {
  const { attrs, visibilityClass } = rowPosition({ position, setSize })
  return (
    <DrivePressRow
      {...rowPress(env, 'folder', f.id)}
      dragItem={driveDragItem('folder', f)}
      data-testid={`drive-row-folder-${f.id}`}
      {...attrs}
      className={cn(
        // 파일 행·열 헤더(px-1)와 같은 안쪽 여백 — 이름 칸이 같은 x 에서 시작하고 모바일 아이콘·⋮ 세로줄도 맞는다.
        'group flex items-center gap-2 px-1 py-2 max-lg:min-h-14',
        visibilityClass,
        rowSelectedClass(env, selected),
      )}
    >
      {/* #82: 폴더 행 체크박스 — 멀티셀렉트용. 모바일은 선택 모드에서만 보인다(WP-216). */}
      <RowCheck env={env} kind="folder" id={f.id} name={f.name} selected={selected} />
      <FolderRowBody folder={f} env={env} />
    </DrivePressRow>
  )
})

/** 파일 행 — 껍데기(선택 체크·선택 클래스·도착 강조)만 selected·highlighted 에 따라 다시 그린다(WP-2880). */
export const DriveFileListRow = memo(function DriveFileListRow({
  file: f,
  selected,
  highlighted,
  env,
  position,
  setSize,
}: {
  file: DriveFile
  selected: boolean
  highlighted: boolean
  env: DriveRowEnv
} & RowPositionProps) {
  const { attrs, visibilityClass } = rowPosition({ position, setSize })
  return (
    <DrivePressRow
      {...rowPress(env, 'file', f.id)}
      dragItem={driveDragItem('file', f)}
      data-testid={`drive-row-file-${f.id}`}
      data-highlighted={highlighted ? 'true' : undefined}
      {...attrs}
      className={cn(
        'group flex items-center gap-2 rounded px-1 py-2 hover:bg-accent/40 max-lg:min-h-14',
        visibilityClass,
        // 도착 강조(WP-1732) — data-highlighted="true" 동안만 켜지는 키프레임(움직임 줄이기면 고정 배경).
        DRIVE_ROW_HIGHLIGHT_CLASS,
        rowSelectedClass(env, selected),
      )}
    >
      {/* #82: 파일 행 체크박스 — 멀티셀렉트용. 모바일은 선택 모드에서만 보인다(WP-216). */}
      <RowCheck env={env} kind="file" id={f.id} name={f.name} selected={selected} />
      <FileRowBody file={f} env={env} />
    </DrivePressRow>
  )
})
