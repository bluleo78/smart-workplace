// 첨부 줄 목록(WP-3158·WP-3193) — 게시판과 결재가 같은 줄 모양·뷰어를 쓴다. 내용 경로만 앱마다 다르다.
// 읽는 화면(AttachmentList)은 눌러서 첨부 뷰어로 보고, 쓰는 화면(DraftAttachmentList)은 뺄 수 있다
// — 새로 올린 파일은 저장 전까지 내용을 받을 주소가 없어 열지 않는다.
import { Paperclip, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { AttachmentViewer } from '@/components/viewer/AttachmentViewer'
import type { ViewerItem } from '@/components/viewer/types'
import { fileViewerKey } from '@/components/viewer/viewerItems'
import { useHistoryParam } from '@/hooks/useHistoryParam'
import { formatFileSize } from '@/lib/formatters'
import { attachmentMime } from '@/lib/mimeFromFilename'

/** 첨부 한 줄에 필요한 값 — 게시판·결재 DTO 가 같은 모양이다. */
export interface AttachmentFile {
  fileId: number
  name: string
  mimeType: string
  sizeBytes: number
}

const ROW_CLASS = 'flex w-full min-w-0 items-center gap-2 rounded-md border px-3 py-2 text-sm'

/** 줄 안의 글 — 클립·이름(길면 줄임)·크기. */
function RowText({ file }: { file: AttachmentFile }) {
  return (
    <>
      <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="truncate" title={file.name}>
        {file.name}
      </span>
      <span className="shrink-0 text-muted-foreground">· {formatFileSize(file.sizeBytes)}</span>
    </>
  )
}

/** 첨부 → 뷰어 항목. 내용 경로만 있다(변환·점검·드라이브 가져오기 없음). */
function viewerItem(file: AttachmentFile, path: string, aiRefs?: ViewerItem['aiRefs']): ViewerItem {
  return {
    key: fileViewerKey(file.fileId),
    name: file.name,
    mimeType: attachmentMime(file.mimeType, file.name),
    sizeBytes: file.sizeBytes,
    contentPath: path,
    downloadPath: path,
    aiRefs,
  }
}

/** 읽는 화면의 첨부 — 열림은 주소(?preview)에 둬 뒤로 가기가 뷰어를 닫는다. */
export function AttachmentList({
  files,
  contentPath,
  aiRefs,
}: {
  files: AttachmentFile[]
  contentPath: (fileId: number) => string
  /** 미리 보는 동안 AI 화면 맥락에 실을 읽기 식별자(WP-3450) — AI 가 읽을 길이 없는 화면(결재)은 주지 않는다. */
  aiRefs?: (fileId: number) => ViewerItem['aiRefs']
}) {
  const preview = useHistoryParam('preview')
  const items = files.map((file) => viewerItem(file, contentPath(file.fileId), aiRefs?.(file.fileId)))
  const index = items.findIndex((item) => item.key === preview.value)
  if (files.length === 0) return null
  return (
    <>
      <ul aria-label="첨부 파일" className="space-y-2">
        {files.map((file) => (
          <li key={file.fileId}>
            <button
              type="button"
              className={`${ROW_CLASS} text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
              onClick={() => preview.open(fileViewerKey(file.fileId))}
            >
              <RowText file={file} />
            </button>
          </li>
        ))}
      </ul>
      {index >= 0 && (
        <AttachmentViewer
          items={items}
          index={index}
          onIndexChange={(next) => preview.open(items[next].key)}
          onClose={preview.close}
        />
      )}
    </>
  )
}

/** 쓰는 화면의 첨부 — 저장할 순서 그대로, 하나씩 뺄 수 있다. */
export function DraftAttachmentList({ files, onRemove }: { files: AttachmentFile[]; onRemove: (fileId: number) => void }) {
  if (files.length === 0) return null
  return (
    <ul aria-label="첨부 파일" className="space-y-2">
      {files.map((file) => (
        <li key={file.fileId} className="flex min-w-0 items-center gap-1">
          <span className={ROW_CLASS}>
            <RowText file={file} />
          </span>
          <Button type="button" variant="ghost" size="icon" aria-label={`${file.name} 첨부 빼기`} onClick={() => onRemove(file.fileId)}>
            <X aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ul>
  )
}
