// 「에픽 추가」 창(WP-2511) — 이니셔티브 상세에서 같은·다른 프로젝트의 열린 에픽을 키·제목으로 찾아 담는다.
// 찾기는 관계 추가와 같은 /issues/lookup(type=EPIC·openOnly, 같은 프로젝트도 포함 — excludeFrom 없음). 이미 담긴 에픽은 목록에서 뺀다.
// 고르면 그 에픽의 상위를 이 이니셔티브로 지정(useSetEpicInitiative) — 성공하면 창을 닫고, 실패하면 토스트만 띄우고 창은 둔다.

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useDebounceValue } from '@/hooks/useDebounceValue';

import type { IssueLookupFilter } from '../../../api/issueRelations';
import { IssueTypeBadge } from '../../../components/issueTypes/IssueTypeBadge';
import { useSetEpicInitiative } from '../../../hooks/queries/useInitiative';
import { LOOKUP_DEBOUNCE_MS, useIssueLookup } from '../../../hooks/queries/useIssueRelations';
import { formatIssueKey } from '../../../lib/issueKey';
import type { InitiativeEpicRow } from '../../../types/issue';

/** 담을 후보 거름 — 열린 에픽(모듈 상수라 쿼리 키가 렌더마다 같다). */
const OPEN_EPICS: IssueLookupFilter = { type: 'EPIC', openOnly: true };

export function AddInitiativeEpicDialog({
  projectKey,
  issueNumber,
  containedEpics,
  open,
  onOpenChange,
}: {
  projectKey: string;
  issueNumber: number;
  /** 이미 담긴 에픽 — 영역이 받아 둔 요약의 목록(후보에서 뺀다). */
  containedEpics: InitiativeEpicRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="initiative-add-epic-dialog">
        <DialogHeader>
          <DialogTitle>에픽 추가</DialogTitle>
          <DialogDescription className="sr-only">이 이니셔티브에 담을 에픽을 키나 제목으로 찾아 고릅니다.</DialogDescription>
        </DialogHeader>
        {/* 본문은 창이 열릴 때마다 새로 마운트돼 입력이 비워진다. */}
        <Body projectKey={projectKey} issueNumber={issueNumber} containedEpics={containedEpics} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function Body({
  projectKey,
  issueNumber,
  containedEpics,
  onDone,
}: {
  projectKey: string;
  issueNumber: number;
  containedEpics: InitiativeEpicRow[];
  onDone: () => void;
}) {
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  const debounced = useDebounceValue(trimmed, LOOKUP_DEBOUNCE_MS);
  const lookup = useIssueLookup(debounced, projectKey, true, OPEN_EPICS);
  const set = useSetEpicInitiative(projectKey, issueNumber);

  // 이미 담긴 에픽은 뺀다(볼 수 없는 에픽은 키를 몰라 서버가 거절하면 토스트).
  // 키 문자열로 비교한다 — 프로젝트 키는 대소문자 무시.
  const contained = new Set(containedEpics.map((e) => e.key.toUpperCase()));
  const items = (lookup.data ?? []).filter((e) => !contained.has(formatIssueKey(e.projectKey, e.number).toUpperCase()));
  const searching = trimmed !== '' && (debounced !== trimmed || lookup.isFetching);

  function pick(epic: { projectKey: string; number: number }) {
    set.mutate({ epic: { projectKey: epic.projectKey, number: epic.number }, attach: true }, { onSuccess: onDone });
  }

  return (
    <div className="space-y-2">
      <Input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="에픽 키 또는 제목 (예: CLA-12)"
        aria-label="에픽 찾기"
        autoFocus
        data-testid="initiative-add-epic-input"
      />
      <ul className="max-h-56 space-y-0.5 overflow-y-auto" data-testid="initiative-add-epic-results">
        {items.map((epic) => {
          const key = formatIssueKey(epic.projectKey, epic.number);
          return (
            <li key={key}>
              <Button
                type="button"
                variant="ghost"
                className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left font-normal"
                disabled={set.isPending}
                onClick={() => pick(epic)}
                data-testid={`initiative-add-epic-option-${key}`}
              >
                {epic.type && <IssueTypeBadge type={epic.type} size="sm" iconOnly />}
                <span className="shrink-0 tabular-nums text-muted-foreground">{key}</span>
                <span className="truncate">{epic.title}</span>
              </Button>
            </li>
          );
        })}
      </ul>
      {trimmed !== '' && items.length === 0 && (
        <p className="px-1 text-sm text-muted-foreground">{searching ? '에픽을 찾는 중…' : '담을 수 있는 에픽이 없어요'}</p>
      )}
    </div>
  );
}
