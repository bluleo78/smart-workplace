// 이슈 템플릿 추가·고치기 창(WP-2310) — 이름·유형·「이 유형의 기본」·기본 라벨·기본 우선순위·본문(마크다운 미리보기).
// 서버가 거절하면(이름 중복 409 등) 그 문구를 창 안에 보이고 닫지 않는다(유형·라벨 편집 창과 같은 방식, WP-660).

import { useState } from 'react';
import ReactMarkdown from 'react-markdown';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select';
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
import { BODY_TEXT_CLASS } from '@/lib/bodyFontSize';
import { busyPrimaryProps, LOCKED_LABEL_CLASS, lockedFieldProps } from '@/lib/busyControl';
import { markdownBasePlugins } from '@/lib/markdownBasePlugins';
import { markdownListClass } from '@/lib/markdownListClass';
import { cn } from '@/lib/utils';

import { LabelChip } from '../../../components/labels/LabelChip';
import { ISSUE_PRIORITY_OPTIONS } from '../../../lib/issueGrouping';
import { getIssueTypeLabel } from '../../../lib/issueTypeLabels';
import type { IssuePriority } from '../../../types/issue';
import {
  type IssueTemplateMutationBody,
  type IssueTemplateResponse,
  TEMPLATE_BODY_MAX,
  TEMPLATE_NAME_MAX,
} from '../../../types/issueTemplate';
import type { IssueTypeResponse } from '../../../types/issueType';
import type { LabelResponse } from '../../../types/label';

/** 창이 여는 대상 — 고치기면 template, 추가면 typeId(처음 고를 유형)만. */
export type IssueTemplateDialogTarget =
  | { mode: 'create'; typeId: number }
  | { mode: 'edit'; template: IssueTemplateResponse };

// 우선순위 「채우지 않음」은 Select 가 빈 문자열 값을 못 가지므로 이 값으로 표현한다.
const NO_PRIORITY = 'NONE';

export function IssueTemplateEditDialog({
  target,
  types,
  labels,
  canSetDefault,
  onSave,
  onClose,
}: {
  target: IssueTemplateDialogTarget | null;
  types: IssueTypeResponse[];
  labels: LabelResponse[];
  /** 「이 유형의 기본 템플릿」 지정 가능 여부 — OWNER 만(구성원은 서버가 403). */
  canSetDefault: boolean;
  onSave: (body: IssueTemplateMutationBody) => Promise<unknown>;
  onClose: () => void;
}) {
  return (
    <Dialog open={target != null} onOpenChange={(open) => { if (!open) onClose(); }}>
      {/* 대상이 바뀔 때마다 입력을 새로 채우려고 key 로 다시 그린다. */}
      {target && (
        <EditForm
          key={target.mode === 'edit' ? `edit-${target.template.id}` : `create-${target.typeId}`}
          target={target}
          types={types}
          labels={labels}
          canSetDefault={canSetDefault}
          onSave={onSave}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

function EditForm({
  target,
  types,
  labels,
  canSetDefault,
  onSave,
  onClose,
}: {
  target: IssueTemplateDialogTarget;
  types: IssueTypeResponse[];
  labels: LabelResponse[];
  canSetDefault: boolean;
  onSave: (body: IssueTemplateMutationBody) => Promise<unknown>;
  onClose: () => void;
}) {
  const editing = target.mode === 'edit' ? target.template : null;
  const [name, setName] = useState(editing?.name ?? '');
  const [typeId, setTypeId] = useState(editing?.typeId ?? (target.mode === 'create' ? target.typeId : 0));
  const [isDefault, setIsDefault] = useState(editing?.isDefault ?? false);
  const [priority, setPriority] = useState<IssuePriority | ''>(editing?.defaultPriority ?? '');
  const [labelIds, setLabelIds] = useState<number[]>(editing?.labels.map((l) => l.id) ?? []);
  const [body, setBody] = useState(editing?.body ?? '');
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 저장 회차(WP-3427) — 저장을 한 번만 시작하고, 저장 중 취소하고 다시 연 창을 앞 저장이 닫지 않게 한다.
  const { saving, begin } = useSaveSession();
  // 이름 칸 Enter 제출 — 한글 조합·자동 반복 Enter 를 거른다(WP-3427).
  const enterKey = useSingleLineEnter();
  // 이미 기본인 템플릿은 여기서 끌 수 없다 — 다른 템플릿을 기본으로 정하면 그때 내려간다(서버 규칙).
  const lockedDefault = editing?.isDefault === true;
  // 구성원은 기본 지정을 못 한다(WP-2355) — 컨트롤을 끄고, 이미 기본인 것을 고칠 땐 같은 값(true)을 그대로 보낸다.
  const defaultDisabled = lockedDefault || !canSetDefault;

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) return;
    const attempt = begin();
    if (!attempt) return;
    setError(null);
    try {
      await onSave({
        ...(editing ? {} : { typeId }),
        name: trimmed,
        body,
        defaultPriority: priority === '' ? null : priority,
        isDefault: lockedDefault || (canSetDefault && isDefault),
        labelIds,
      });
      if (attempt.isCurrent()) onClose();
    } catch (e) {
      attempt.release();
      setError(extractApiError(e, '저장하지 못했습니다'));
    }
  }

  function toggleLabel(id: number) {
    if (saving) return;
    setLabelIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  return (
    <DialogContent className="sm:max-w-2xl grid-rows-[auto_minmax(0,1fr)_auto]" data-testid="issue-template-dialog" data-help="project-settings.issue-types">
      <DialogHeader>
        <DialogTitle>{editing ? '이슈 템플릿 고치기' : '이슈 템플릿 추가'}</DialogTitle>
        <DialogDescription>새 이슈를 만들 때 본문·라벨·우선순위를 미리 채워 줍니다.</DialogDescription>
      </DialogHeader>
      {/* 본문만 스크롤한다 — 낮은 화면에서는 남는 행 높이만큼 줄어 창 바깥 스크롤이 겹치지 않는다(WP-3334). */}
      <div className="min-h-0 space-y-3 max-h-[70vh] overflow-y-auto pr-1">
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium" htmlFor="issue-template-name">이름</label>
            <Input
              id="issue-template-name"
              value={name}
              {...lockedFieldProps(saving)}
              maxLength={TEMPLATE_NAME_MAX}
              onChange={(e) => { setName(e.target.value); setError(null); }}
              onCompositionEnd={enterKey.onCompositionEnd}
              onKeyDown={(e) => enterKey.handleEnter(e, () => void save())}
              placeholder="예: 기능 결함"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium" htmlFor="issue-template-type">유형</label>
            <Select locked={saving} value={String(typeId)} disabled={editing != null} onValueChange={(v) => setTypeId(Number(v))}>
              <SelectTrigger id="issue-template-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {types.map((t) => (
                  <SelectItem key={t.id} value={String(t.id)}>{getIssueTypeLabel(t.name)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium" htmlFor="issue-template-priority">기본 우선순위</label>
            <Select locked={saving} value={priority === '' ? NO_PRIORITY : priority} onValueChange={(v) => setPriority(v === NO_PRIORITY ? '' : (v as IssuePriority))}>
              <SelectTrigger id="issue-template-priority" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PRIORITY}>채우지 않음</SelectItem>
                {ISSUE_PRIORITY_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label className={cn('flex items-center gap-2 text-sm self-end h-9', saving && LOCKED_LABEL_CLASS)}>
            <input
              type="checkbox"
              checked={lockedDefault || (canSetDefault && isDefault)}
              disabled={defaultDisabled}
              aria-disabled={saving || undefined}
              onChange={(e) => { if (!saving) setIsDefault(e.target.checked); }}
            />
            이 유형의 기본 템플릿
          </label>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">기본 라벨</span>
          {labels.length === 0 ? (
            <p className="text-sm text-muted-foreground">이 프로젝트에 라벨이 없습니다.</p>
          ) : (
            <div role="group" aria-label="기본 라벨" className="flex flex-wrap gap-1.5">
              {labels.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  aria-pressed={labelIds.includes(l.id)}
                  aria-disabled={saving || undefined}
                  onClick={() => toggleLabel(l.id)}
                  className={cn('rounded', labelIds.includes(l.id) ? 'ring-2 ring-foreground' : 'opacity-60', saving && 'cursor-progress *:opacity-50')}
                >
                  <LabelChip label={l} />
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium" htmlFor="issue-template-body">본문 (마크다운)</label>
            <div role="group" aria-label="본문 보기" className="flex gap-1">
              <Button type="button" size="sm" variant={preview ? 'ghost' : 'secondary'} aria-pressed={!preview} onClick={() => setPreview(false)}>
                작성
              </Button>
              <Button type="button" size="sm" variant={preview ? 'secondary' : 'ghost'} aria-pressed={preview} onClick={() => setPreview(true)}>
                미리보기
              </Button>
            </div>
          </div>
          {preview ? (
            <div
              data-testid="issue-template-preview"
              className={cn('min-h-48 rounded-md border p-3 space-y-2 whitespace-normal break-words', BODY_TEXT_CLASS)}
            >
              {body.trim() ? (
                <ReactMarkdown
                  remarkPlugins={markdownBasePlugins}
                  components={{
                    h1: ({ children }) => <h1 className="text-lg font-semibold">{children}</h1>,
                    h2: ({ children }) => <h2 className="text-base font-semibold">{children}</h2>,
                    h3: ({ children }) => <h3 className="font-semibold">{children}</h3>,
                    ul: ({ className, children }) => <ul className={markdownListClass(className, 'list-disc')}>{children}</ul>,
                    ol: ({ className, children, start }) => <ol start={start} className={markdownListClass(className, 'list-decimal')}>{children}</ol>,
                  }}
                >
                  {body}
                </ReactMarkdown>
              ) : (
                <p className="text-muted-foreground">본문이 비어 있습니다.</p>
              )}
            </div>
          ) : (
            <Textarea
              id="issue-template-body"
              value={body}
              maxLength={TEMPLATE_BODY_MAX}
              rows={10}
              {...lockedFieldProps(saving, 'font-mono')}
              onChange={(e) => setBody(e.target.value)}
              placeholder={'## 재현 절차\n1. \n\n## 기대 결과\n\n## 실제 결과'}
            />
          )}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>취소</Button>
        <Button onClick={() => void save()} disabled={!name.trim()} {...busyPrimaryProps(saving)}>저장</Button>
      </DialogFooter>
    </DialogContent>
  );
}
