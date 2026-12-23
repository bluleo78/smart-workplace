import { toast } from 'sonner'

/**
 * 올리는 중에 또 올리려 할 때의 안내 — 드라이브 공간과 SharePoint 라이브러리가 같은 큐를 써 문구도 하나다.
 * 끌고 있는 동안 여러 번 와도 토스트는 하나만 남게 id 를 고정한다.
 */
export function notifyUploadBusy(): void {
  toast.message('올리는 중인 파일이 끝난 뒤 다시 놓아 주세요.', { id: 'drive-upload-busy' })
}
