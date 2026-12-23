// 이슈 드라이브 링크 1행 — 클라우드 배지 + 드라이브 위치 서브텍스트 (선택 C).
// 무엇을: 업로드 첨부와 한 목록에 렌더하되 드라이브 링크임을 info 배지로 구분.
// 왜: #80 이슈↔드라이브 파일 연결 시각화.
// WP-277: 이름 클릭은 통합 뷰어(onPreview)를 열고, 다운로드는 별도 아이콘 버튼으로 둔다.

import { Cloud, Download, Lock, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'

import { Button } from '@/components/ui/button'

import { downloadIssueDriveLink } from '../../../api/driveLinks'
import { FileTypeIcon } from '../../../components/drive/FileTypeIcon'
import { LOCKED_DRIVE_LINK_LABEL } from '../../../lib/driveLink'
import { formatFileSize } from '../../../lib/formatters'
import type { DriveLink } from '../../../types/drive'

export function IssueDriveLinkItem({
  projectKey,
  number,
  link,
  canManage,
  onRemove,
  onPreview,
}: {
  projectKey: string
  number: number
  link: DriveLink
  canManage: boolean
  /** 제거 × — 대상 링크는 부모가 이미 들고 있어 인자를 넘기지 않는다(WP-1919). */
  onRemove: () => void
  /** 이름 클릭 — 통합 뷰어 열기. 휴지통이어도 열 수 있다(뷰어가 '사용할 수 없음' 안내). */
  onPreview: () => void
}) {
  const navigate = useNavigate()

  // 잠긴 링크(WP-3317) — 이름·크기·위치·열기·내려받기 없이 알리기만 한다. 제거 규칙은 다른 링크와 같다.
  if (link.locked) {
    return (
      <li
        className="group flex items-center gap-2 rounded px-1 py-1 text-sm text-muted-foreground hover:bg-accent/50"
        data-testid={`issue-drive-link-locked-${link.linkId}`}
      >
        <Lock className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{LOCKED_DRIVE_LINK_LABEL}</span>
        {canManage && (
          <RemoveButton label={LOCKED_DRIVE_LINK_LABEL} testId={`issue-drive-link-remove-locked-${link.linkId}`} onClick={onRemove} />
        )}
      </li>
    )
  }
  const trashed = link.availability === 'TRASHED'

  return (
    <li
      className={`group flex flex-col gap-0.5 rounded px-1 py-1 text-sm hover:bg-accent/50${trashed ? ' opacity-50' : ''}`}
      data-testid={`issue-drive-link-${link.driveFileId}`}
    >
      <div className="flex items-center gap-2">
        <FileTypeIcon mimeType={link.mimeType} />
        {/* 파일명 클릭 → 통합 뷰어(휴지통이면 뷰어가 안내만 보여 준다). */}
        <button
          type="button"
          onClick={onPreview}
          className="flex-1 truncate text-left font-medium hover:underline"
          aria-label={`${link.name} 미리보기`}
        >
          {link.name}
        </button>
        {/* 드라이브 링크 구분 배지 */}
        <span
          className="inline-flex items-center gap-1 rounded-full bg-info-subtle px-2 py-0.5 text-[10px] font-semibold text-info-text"
          data-testid={`issue-drive-link-badge-${link.driveFileId}`}
        >
          <Cloud className="h-3 w-3" /> 링크
        </span>
        <span className="text-xs text-muted-foreground">{formatFileSize(link.sizeBytes)}</span>
        {/* 다운로드 아이콘 — 원본이 활성이 아니면(휴지통·삭제) 받을 수 없으므로 숨긴다 — 뷰어의 '사용할 수 없음' 기준과 같다. */}
        {link.availability === 'ACTIVE' && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="shrink-0 text-muted-foreground pointer-coarse:size-8"
            onClick={() => downloadIssueDriveLink(projectKey, number, link.driveFileId, link.name)}
            aria-label={`${link.name} 다운로드`}
            title="다운로드"
          >
            <Download className="size-3.5" aria-hidden />
          </Button>
        )}
        {canManage && (
          <RemoveButton label={link.name} testId={`issue-drive-link-remove-${link.driveFileId}`} onClick={onRemove} />
        )}
      </div>
      {/* 드라이브 위치 — 휴지통이면 텍스트만, 아니면 공간 딥링크 버튼 */}
      {trashed ? (
        <span
          className="ml-6 truncate text-xs text-muted-foreground"
          data-testid={`issue-drive-link-location-${link.driveFileId}`}
        >
          휴지통에 있음
        </span>
      ) : (
        <button
          type="button"
          onClick={() => navigate(`/drive/spaces/${link.spaceId}`)}
          className="ml-6 truncate text-left text-xs text-muted-foreground hover:underline"
          data-testid={`issue-drive-link-location-${link.driveFileId}`}
        >
          📁 {link.spaceName}
        </button>
      )}
    </li>
  )
}

/**
 * 링크 제거 × — 마우스는 hover·키보드 포커스 때 노출(WP-498 — display:none 이면 Tab 순서에서 빠져 키보드로 닿지 않았다).
 * WP-237: 터치 기기(pointer: coarse)는 hover 가 없어 상시 노출 + 44px 터치 영역(음수 세로 마진으로 행 높이는 유지).
 * ⋯ 로 감추지 않는 이유: 해제는 확인창을 거치므로 상시 노출해도 오조작이 바로 실행되지 않는다(즉시 실행인 IssueLinkRow 와의 의도적 차이).
 */
function RemoveButton({ label, testId, onClick }: { label: string; testId: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      // 링크 이름을 넣어 여러 링크 중 대상을 구분한다 — 「드라이브」는 확인창 제목과 맞춘다(WP-1871).
      aria-label={`${label} 드라이브 링크 제거`}
      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:-my-2.5 pointer-coarse:size-11 pointer-coarse:opacity-100"
      data-testid={testId}
      onClick={onClick}
    >
      <X className="h-4 w-4" />
    </Button>
  )
}
