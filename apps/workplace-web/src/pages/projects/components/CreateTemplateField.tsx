// 이슈 만들기 창의 「템플릿」 고르기(WP-2311) — 본문 칸 바로 위. 데스크톱·모바일 공용 표시부.
// 템플릿이 없는 유형이면 그리지 않는다. 본문을 이미 써서 템플릿을 못 넣었으면 안내 + 「바꾸기」(확인 뒤 템플릿으로 덮는다).

import { useState } from 'react';

import { MobilePickerSheet } from '@/components/mobile/MobilePickerSheet';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/overlay/select';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

import type { IssueTemplateResponse } from '../../../types/issueTemplate';

// 「템플릿 없음」 항목의 Select 값 — 템플릿 id 는 숫자 문자열이라 겹치지 않는다.
const NONE = 'none';

export function CreateTemplateField({
  templates, selectedId, onSelect, blocked, onReplace, mobile = false, replaceDisabled = false,
}: {
  /** 지금 유형의 템플릿(순서대로). */
  templates: IssueTemplateResponse[];
  /** 고른 템플릿 id — null 이면 「템플릿 없음」. */
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  /** 본문을 못 덮어 「바꾸기」 안내를 보일 때. */
  blocked: boolean;
  /** 「바꾸기」 확인 뒤. */
  onReplace: () => void;
  /** 모바일 시트 — Select 대신 바텀시트(MobilePickerSheet)로 고른다. */
  mobile?: boolean;
  /** 「바꾸기」를 잠글 때 — 이미지 업로드 중엔 본문을 다시 쓰면 올리던 그림이 어긋난다. */
  replaceDisabled?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  if (templates.length === 0) return null;
  // 우선순위가 없는 템플릿은 「바꾸기」가 우선순위를 건드리지 않으므로 문구에서 뺀다.
  const replaceNote = templates.find((t) => t.id === selectedId)?.defaultPriority != null ? '라벨·우선순위도' : '라벨도';
  return (
    <div className="space-y-1" data-testid="create-template-field">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium" id="create-template-label">템플릿</span>
        {mobile ? (
          <>
            <Button
              type="button" variant="outline" className="h-11 min-w-40 justify-start" aria-labelledby="create-template-label"
              data-testid="create-template-select" onClick={() => setSheetOpen(true)}
            >
              {templates.find((t) => t.id === selectedId)?.name ?? '템플릿 없음'}
            </Button>
            <MobilePickerSheet
              testId="create-template-sheet"
              open={sheetOpen}
              onClose={() => setSheetOpen(false)}
              title="템플릿"
              value={selectedId === null ? NONE : String(selectedId)}
              options={[{ value: NONE, label: '템플릿 없음' }, ...templates.map((t) => ({ value: String(t.id), label: t.name }))]}
              onSelect={(v) => onSelect(v === NONE ? null : Number(v))}
            />
          </>
        ) : (
        <Select
          value={selectedId === null ? NONE : String(selectedId)}
          // 빈 값은 무시 — Radix 가 아직 항목을 모를 때 숨은 select 로 빈 값 변경을 알려 오는 경우가 있어, 그대로 받으면 「템플릿 없음」으로 오인한다.
          onValueChange={(v) => { if (v !== '') onSelect(v === NONE ? null : Number(v)); }}
        >
          <SelectTrigger size="sm" aria-labelledby="create-template-label" data-testid="create-template-select" className="w-auto min-w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>템플릿 없음</SelectItem>
            {templates.map((t) => (
              <SelectItem key={t.id} value={String(t.id)}>{t.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        )}
      </div>
      {blocked && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="create-template-blocked">
          <span>{replaceDisabled ? '이미지를 올리는 중이라 템플릿을 넣지 않았어요 · 업로드가 끝나면 바꿀 수 있어요' : '본문을 이미 써서 템플릿을 넣지 않았어요'}</span>
          <Button type="button" variant="outline" size="sm" data-testid="create-template-replace" disabled={replaceDisabled} onClick={() => setConfirming(true)}>
            바꾸기
          </Button>
        </div>
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-testid="create-template-replace-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>본문을 템플릿으로 바꿀까요?</AlertDialogTitle>
            <AlertDialogDescription>쓴 본문이 템플릿으로 바뀝니다. {replaceNote} 템플릿 값으로 바뀝니다</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction data-testid="create-template-replace-confirm" onClick={onReplace}>바꾸기</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
