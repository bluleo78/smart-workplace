// 결재 문서의 첨부(WP-3193) — 문서 화면의 목록(뷰어로 연다)과 기안 화면의 첨부 칸(파일 고르기·끌어 놓기·드라이브).
import { HardDrive, Upload } from 'lucide-react'
import { useRef, useState } from 'react'

import { AttachmentList, DraftAttachmentList } from '@/components/attachments/AttachmentList'
import { ComposerDropOverlay } from '@/components/chat/ComposerDropOverlay'
import { FolderPickerModal } from '@/components/drive/FolderPickerModal'
import { Button } from '@/components/ui/button'
import type { useAttachmentDraft } from '@/hooks/useAttachmentDraft'
import { useComposerFileDrop } from '@/hooks/useComposerFileDrop'
import { toAttachmentFile } from '@/lib/attachmentDraft'
import { ATTACHMENT_LIMIT_TEXT } from '@/lib/attachmentLimits'
import type { ApprovalAttachment } from '@/types/approval'

/** 문서 화면의 첨부 — 볼 수 있는 사람만 받는 내용 경로로 뷰어를 연다. */
export function ApprovalAttachments({ documentId, files }: { documentId: number; files: ApprovalAttachment[] }) {
  return <AttachmentList files={files} contentPath={(fileId) => `/approval/documents/${documentId}/attachments/${fileId}/content`} />
}

interface ComposeProps {
  draft: ReturnType<typeof useAttachmentDraft>
  /** 드라이브에서 고른 파일 — 사본을 만들어 초안에 넣는 일은 부르는 쪽이 한다. */
  onPickDrive: (driveFileId: number, name: string) => void
}

/** 기안 화면의 첨부 — 머리(파일당 한도), 올려 둔 줄과 점선 상자(파일 고르기·드라이브 고르기·끌어 놓기). */
export function ComposeAttachments({ draft, onPickDrive }: ComposeProps) {
  const drop = useComposerFileDrop((files) => void draft.onFiles(files))
  const fileInput = useRef<HTMLInputElement>(null)
  const [picking, setPicking] = useState(false)
  const files = draft.pending.map(toAttachmentFile)

  return (
    <section aria-label="첨부" className="relative min-w-0 space-y-2" {...drop.dropProps}>
      {drop.isDragging && <ComposerDropOverlay />}
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-sm font-semibold">첨부</h2>
        <span className="text-xs text-muted-foreground">파일당 {ATTACHMENT_LIMIT_TEXT}</span>
      </div>
      <DraftAttachmentList files={files} onRemove={draft.removeFile} />
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed px-3 py-3">
        <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
          <Upload aria-hidden="true" />
          파일 고르기
        </Button>
        {/* 개인 스페이스를 알기 전에는 고르기 창을 열 곳이 없다. */}
        <Button type="button" variant="outline" size="sm" disabled={draft.personalSpaceId == null} onClick={() => setPicking(true)}>
          <HardDrive aria-hidden="true" />
          드라이브에서 고르기
        </Button>
        <span className="text-sm text-muted-foreground">여기로 끌어 놓아도 됩니다</span>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          data-testid="approval-attachment-input"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? [])
            // 같은 파일을 다시 골라도 change 가 오게 비운다.
            e.target.value = ''
            void draft.onFiles(picked)
          }}
        />
      </div>
      {draft.uploading && (
        <p role="status" className="text-sm text-muted-foreground">
          파일을 올리는 중입니다
        </p>
      )}
      {picking && draft.personalSpaceId != null && (
        <FolderPickerModal
          mode="file"
          spaceId={draft.personalSpaceId}
          rootLabel="내 드라이브"
          title="드라이브에서 고르기"
          onPickFile={(driveFileId, name) => {
            setPicking(false)
            onPickDrive(driveFileId, name)
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </section>
  )
}
