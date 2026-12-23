// 붙여넣기·드롭 이벤트에서 "첨부로 올릴 파일"을 꺼내는 순수 판정 (WP-235).
// 채팅 입력창(RichInput)의 paste 처리·useComposerFileDrop 과 단위 테스트가 공유한다.
import { clipboardHasText } from '@/lib/imageUpload';

/**
 * 붙여넣기 데이터에서 첨부할 파일 목록. 기본 붙여넣기가 넣을 텍스트가 있으면 빈 배열 — 텍스트 붙여넣기로 둔다.
 * 워드·엑셀·키노트 등은 복사한 텍스트의 렌더링 이미지(PNG)를 files 에 함께 실어, 파일을 우선하면
 * 글을 붙여넣으려다 의도치 않은 이미지가 첨부된다. 텍스트 판정은 위키·이슈 이미지 붙여넣기와 같은 clipboardHasText.
 */
export function filesFromPaste(data: DataTransfer | null | undefined): File[] {
  if (!data || data.files.length === 0) return [];
  if (clipboardHasText(data)) return [];
  return Array.from(data.files);
}

/** 드래그 중인 데이터에 파일이 있는지 — dragenter/over 시점엔 files 가 비어 있어 types 의 'Files' 로 판정한다. */
export function isFileDrag(data: Pick<DataTransfer, 'types'> | null | undefined): boolean {
  return !!data && data.types.includes('Files');
}

/**
 * 드롭된 항목에서 폴더를 뺀 파일들(노트 첨부·SharePoint 라이브러리) — 폴더를 dataTransfer.files 그대로 올리면 0바이트 이름만 있는 항목이 올라간다.
 * items 의 webkitGetAsEntry() 로 폴더를 알아보고(files 와 같은 순서), 그 API 가 없으면 크기 0·형식 없음을 폴더로 본다.
 */
export function droppedFilesWithoutFolders(dt: Pick<DataTransfer, 'files' | 'items'>): { files: File[]; skippedFolder: boolean } {
  const files = Array.from(dt.files ?? []);
  const fileItems = Array.from(dt.items ?? []).filter((it) => it.kind === 'file');
  const canInspect = fileItems.length === files.length && fileItems.some((it) => typeof it.webkitGetAsEntry === 'function');
  let skippedFolder = false;
  const kept = files.filter((f, i) => {
    const folder = canInspect
      ? (fileItems[i].webkitGetAsEntry?.()?.isDirectory ?? false)
      : f.size === 0 && f.type === '';
    if (folder) skippedFolder = true;
    return !folder;
  });
  return { files: kept, skippedFolder };
}
