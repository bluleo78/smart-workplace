// 새 프로젝트 창의 「설정 가져오기」 칸(WP-2976) — 원본 프로젝트를 고르면 그 프로젝트의 설정 항목을 체크 목록으로 보여 준다.
// 창 파일(ProjectCreateDialog)이 길어지지 않게 분리했다. 폼 상태는 창이 들고 있고, 이 컴포넌트는 값·변경 콜백만 주고받는다.
import type { Ref } from 'react';

import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/overlay/select';
import { Checkbox } from '@/components/ui/checkbox';
import { FormError } from '@/components/ui/form-field';
import { Label } from '@/components/ui/label';

import { PROJECT_COPY_ITEMS } from '../../../lib/validations/project';
import type { ProjectCopyItem, ProjectResponse } from '../../../types/project';

// Radix Select 는 빈 문자열을 값으로 못 쓴다 — 「가져오지 않음」 항목은 이 sentinel 로 두고, 바깥에는 빈 문자열로 알린다.
const NONE = '__none__';

/** 설정을 가져오지 않는 항목 — 원본 프로젝트의 이슈·진행 기록은 복사 대상이 아니라는 안내. */
const EXCLUDED_NOTICE = '이슈·사이클·마일스톤·버전·저장소 연결·노트 제외';

/**
 * 「설정 가져오기」 — 원본 Select + 가져올 항목 체크 목록 + 제외 안내.
 * 원본을 고르면(sourceKey 가 비어 있지 않으면) 체크 목록과 안내가 나온다. 오류는 FormField 와 같은 모양(role=alert 문구,
 * 트리거 aria-invalid·aria-describedby)으로 칸 아래에 보인다.
 */
export function ProjectCreateCopySettings({
  sources, sourceKey, onSourceChange, copyItems, onCopyItemsChange, sourceError, itemsError, triggerRef,
}: {
  /** 고를 수 있는 원본 프로젝트(개인 제외, 멤버인 것 — ADMIN 은 팀·공개 전체) — 호출부가 `copySourceProjects` 로 거른다. */
  sources: readonly ProjectResponse[];
  /** 고른 원본 키 — 안 골랐으면 ''. */
  sourceKey: string;
  onSourceChange: (key: string) => void;
  copyItems: ProjectCopyItem[];
  onCopyItemsChange: (items: ProjectCopyItem[]) => void;
  sourceError?: string;
  itemsError?: string;
  /** 서버가 원본을 거절했을 때 포커스를 옮길 트리거 ref. */
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  const hasSource = sourceKey !== '';
  // 고른 원본이 지금 목록에 없다(목록이 새로 와 지워진 원본이 빠짐) — 선택 칸이 빈칸이 되지 않게 그 키를 항목으로 남겨 보인다. 생성하면 서버가 404 로 막고 이 칸 아래에 오류를 보인다.
  const missingSource = hasSource && !sources.some((p) => p.key === sourceKey);

  // 체크 한 칸을 켜거나 끈다 — 목록 순서(PROJECT_COPY_ITEMS)를 유지해 서버로 늘 같은 순서로 보낸다.
  const toggle = (item: ProjectCopyItem, checked: boolean) => {
    const next = PROJECT_COPY_ITEMS.map((i) => i.value).filter((v) => (v === item ? checked : copyItems.includes(v)));
    onCopyItemsChange(next);
  };

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="project-copy-source">설정 가져오기</Label>
        <Select value={hasSource ? sourceKey : NONE} onValueChange={(v) => onSourceChange(v === NONE ? '' : v)}>
          <SelectTrigger
            id="project-copy-source"
            ref={triggerRef}
            className="w-full"
            aria-invalid={sourceError ? true : undefined}
            aria-describedby={sourceError ? 'project-copy-source-error' : undefined}
            data-testid="project-copy-source"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>가져오지 않음</SelectItem>
            {missingSource && <SelectItem value={sourceKey}>{sourceKey}</SelectItem>}
            {sources.map((p) => (
              <SelectItem key={p.key} value={p.key}>{p.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FormError id="project-copy-source-error">{sourceError}</FormError>
      </div>
      {hasSource && (
        <div className="space-y-2">
          {/* 체크 목록의 제목 — 보이는 글자로 두고 묶음(group)의 이름으로 잇는다. */}
          <span id="project-copy-items-title" className="text-sm font-medium">가져올 설정</span>
          <div
            role="group"
            aria-labelledby="project-copy-items-title"
            className="grid grid-cols-2 gap-x-4 gap-y-2"
            data-testid="project-copy-items"
          >
            {PROJECT_COPY_ITEMS.map(({ value, label }) => (
              <div key={value} className="flex items-center gap-2">
                <Checkbox
                  id={`project-copy-item-${value}`}
                  checked={copyItems.includes(value)}
                  onCheckedChange={(c) => toggle(value, c === true)}
                  aria-invalid={itemsError ? true : undefined}
                  aria-describedby={itemsError ? 'project-copy-items-error' : undefined}
                  data-testid={`project-copy-item-${value}`}
                />
                <Label htmlFor={`project-copy-item-${value}`} className="font-normal">{label}</Label>
              </div>
            ))}
          </div>
          <FormError id="project-copy-items-error">{itemsError}</FormError>
          <p className="text-xs text-muted-foreground" data-testid="project-copy-excluded">{EXCLUDED_NOTICE}</p>
        </div>
      )}
    </div>
  );
}
