// 이슈를 템플릿으로 저장하는 창(WP-2356) — 이슈 상세 ⋯ 메뉴의 「템플릿으로 저장」.
// 이름(이슈 제목)·유형(읽기 전용)·본문(이슈 본문)을 채워 열고, 「라벨·우선순위 함께 저장」 선택에 따라 기존 템플릿 추가 API 로 보낸다.
// 서버가 거절하면(같은 유형 안 이름 중복 409 등) 그 문구를 창 안에 보이고 닫지 않는다(IssueTemplateEditDialog 와 같은 방식).
// 편집 창(IssueTemplateEditDialog)과 폼이 달라(유형 고정·체크박스) 재사용하지 않고 별도 컴포넌트로 둔다.

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useSaveSession } from '@/hooks/useSaveSession';
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter';
import { extractApiError } from '@/lib/api-error';
import { busyPrimaryProps, LOCKED_LABEL_CLASS, lockedFieldProps } from '@/lib/busyControl';
import { cn } from '@/lib/utils';

import { useCreateIssueTemplate } from '../../../hooks/queries/useIssueTemplates';
import { getIssueTypeLabel } from '../../../lib/issueTypeLabels';
import type { IssuePriority } from '../../../types/issue';
import { TEMPLATE_BODY_MAX, TEMPLATE_NAME_MAX } from '../../../types/issueTemplate';

/** 템플릿으로 남길 이슈의 값 — 이슈 상세 응답에서 뽑아 넘긴다. */
export interface SaveAsTemplateIssue {
  title: string;
  body: string | null;
  typeId: number;
  typeName: string;
  priority: IssuePriority;
  labelIds: number[];
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectKey: string;
  issue: SaveAsTemplateIssue;
}

/** 열릴 때마다 새 폼 상태로 시작하도록 내용은 열렸을 때만 마운트한다. */
export function SaveAsTemplateDialog({ open, onOpenChange, projectKey, issue }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <SaveForm onClose={() => onOpenChange(false)} projectKey={projectKey} issue={issue} />}
    </Dialog>
  );
}

function SaveForm({ onClose, projectKey, issue }: { onClose: () => void; projectKey: string; issue: SaveAsTemplateIssue }) {
  const create = useCreateIssueTemplate(projectKey);
  // 서버 @Size(max=60) 은 UTF-16 길이 기준이라 slice 로 자르면 같은 기준이다.
  const [name, setName] = useState(issue.title.slice(0, TEMPLATE_NAME_MAX));
  const [body, setBody] = useState(issue.body ?? '');
  const [withMeta, setWithMeta] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 저장 회차(WP-3427) — 저장을 한 번만 시작하고, 저장 중 취소하고 다시 연 창을 앞 저장이 닫지 않게 한다.
  const { saving, begin } = useSaveSession();
  // 이름 칸 Enter 제출 — 한글 조합·자동 반복 Enter 를 거른다(WP-3427).
  const enterKey = useSingleLineEnter();
  // 이슈 본문이 템플릿 상한보다 길면 자르지 않고 저장을 막아 사용자가 줄이게 한다.
  const bodyTooLong = body.length > TEMPLATE_BODY_MAX;

  async function save() {
    const trimmed = name.trim();
    if (!trimmed || bodyTooLong) return;
    const attempt = begin();
    if (!attempt) return;
    setError(null);
    try {
      await create.mutateAsync({
        typeId: issue.typeId,
        name: trimmed,
        body,
        defaultPriority: withMeta ? issue.priority : null,
        // 구성원은 기본 지정을 못 한다(403) — 항상 false. 유형의 첫 템플릿은 서버가 자동으로 기본으로 만든다.
        isDefault: false,
        labelIds: withMeta ? issue.labelIds : [],
      });
      if (attempt.isCurrent()) onClose();
    } catch (e) {
      attempt.release();
      setError(extractApiError(e, '저장하지 못했습니다'));
    }
  }

  return (
    <DialogContent className="sm:max-w-xl grid-rows-[auto_minmax(0,1fr)_auto]" data-testid="save-as-template-dialog" data-help="work.issue-save-as-template">
      <DialogHeader>
        <DialogTitle>템플릿으로 저장</DialogTitle>
        <DialogDescription>프로젝트 구성원 모두 쓸 수 있습니다. 이 이슈의 제목·본문으로 새 템플릿을 만듭니다.</DialogDescription>
      </DialogHeader>
      {/* 본문만 스크롤한다 — 낮은 화면에서는 남는 행 높이만큼 줄어 창 바깥 스크롤이 겹치지 않는다(WP-3334). */}
      <div className="min-h-0 space-y-3 max-h-[70vh] overflow-y-auto pr-1">
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium" htmlFor="save-template-name">이름</label>
            <Input
              id="save-template-name"
              value={name}
              {...lockedFieldProps(saving)}
              maxLength={TEMPLATE_NAME_MAX}
              onChange={(e) => { setName(e.target.value); setError(null); }}
              onCompositionEnd={enterKey.onCompositionEnd}
              onKeyDown={(e) => enterKey.handleEnter(e, () => void save())}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium" htmlFor="save-template-type">유형</label>
            <Input id="save-template-type" value={getIssueTypeLabel(issue.typeName)} readOnly />
          </div>
        </div>
        <label className={cn('flex items-center gap-2 text-sm', saving && LOCKED_LABEL_CLASS)}>
          <input
            type="checkbox"
            checked={withMeta}
            aria-disabled={saving || undefined}
            onChange={(e) => { if (!saving) setWithMeta(e.target.checked); }}
          />
          라벨·우선순위 함께 저장
        </label>
        <div className="flex flex-col gap-1">
          <label className="text-sm font-medium" htmlFor="save-template-body">본문 (마크다운)</label>
          <Textarea
            id="save-template-body"
            value={body}
            rows={10}
            {...lockedFieldProps(saving, 'font-mono')}
            onChange={(e) => setBody(e.target.value)}
          />
          {bodyTooLong && (
            <p className="text-sm text-destructive">
              본문이 템플릿 한도({TEMPLATE_BODY_MAX}자)를 넘어요. 줄인 뒤 저장해 주세요.
            </p>
          )}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>취소</Button>
        <Button onClick={() => void save()} disabled={!name.trim() || bodyTooLong} {...busyPrimaryProps(saving)}>저장</Button>
      </DialogFooter>
    </DialogContent>
  );
}
