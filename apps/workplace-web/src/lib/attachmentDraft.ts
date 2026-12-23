// 첨부 줄(AttachmentFile) ↔ 첨부 초안 칩(PendingFile) 변환과 여러 파일 올리기 — 게시판·결재 편집 화면이 같이 쓴다.
import { toast } from 'sonner'

import type { AttachmentFile } from '@/components/attachments/AttachmentList'
import type { PendingFile } from '@/hooks/useAttachmentDraft'

import { extractApiError } from './api-error'

export const toPending = (a: AttachmentFile): PendingFile => ({
  fileId: a.fileId,
  originalName: a.name,
  mimeType: a.mimeType,
  sizeBytes: a.sizeBytes,
})

export const toAttachmentFile = (p: PendingFile): AttachmentFile => ({
  fileId: p.fileId,
  name: p.originalName,
  mimeType: p.mimeType,
  sizeBytes: p.sizeBytes,
})

/** 첨부를 한 개씩 올린다 — 실패한 파일만 알리고 올라간 것은 남긴다. */
export async function uploadEach(files: File[], upload: (file: File) => Promise<{ data: AttachmentFile }>) {
  const data: PendingFile[] = []
  for (const file of files) {
    try {
      data.push(toPending((await upload(file)).data))
    } catch (error) {
      // 여러 개를 함께 올리므로 서버 문구에도 파일 이름을 붙인다.
      toast.error(`「${file.name}」 ${extractApiError(error, '업로드에 실패했습니다')}`)
    }
  }
  return { data }
}
