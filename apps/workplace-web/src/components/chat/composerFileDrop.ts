import type { DragEvent } from 'react'

import { isFileDrag } from '@/lib/clipboardFiles'

/** 편집기 활성화 전에는 파일 드롭을 삼켜 브라우저가 파일을 직접 열지 않게 한다. */
export function rejectComposerFileDrop(event: DragEvent<HTMLDivElement>) {
  if (!isFileDrag(event.dataTransfer)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'none'
}
