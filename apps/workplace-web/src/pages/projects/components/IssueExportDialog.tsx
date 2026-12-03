// 이슈 목록 내보내기 대화상자·툴바 단추(WP-2313) — 대상(지금 조건/고른 이슈)·열(보이는 열/모든 필드)·형식(엑셀/CSV)을 고르면
// 서버 GET /projects/{key}/issues/export 로 파일을 받아 내려받게 한다.

import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { downloadBlob } from '@/lib/download';

import { exportIssues, getIssueGroupCounts } from '../../../api/issues';
import { extractApiErrorAsync } from '../../../lib/api-error';
import { formatNumber } from '../../../lib/formatters';
import {
  ISSUE_EXPORT_IDS_LIMIT,
  ISSUE_EXPORT_LIMIT,
  type IssueExportFields,
  type IssueExportFormat,
  issueExportParams,
  type IssueExportTarget,
} from '../../../lib/issueExport';
import { withDefaultIssueScope, withListOrder } from '../../../lib/issueFilters';
import type { IssueListColumnKey } from '../../../lib/issueListColumns';
import type { IssueFilters } from '../../../types/issue';
import { useIssueListColumns } from '../hooks/useIssueListColumns';

/** 라디오 한 줄 — 라벨을 누르면 선택되도록 id 로 묶는다. */
function Choice({ id, value, label, disabled }: { id: string; value: string; label: string; disabled?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <RadioGroupItem id={id} value={value} disabled={disabled} data-testid={id} />
      <Label htmlFor={id} className={disabled ? 'text-muted-foreground' : undefined}>
        {label}
      </Label>
    </div>
  );
}

/**
 * 대화상자 본문 — DialogContent 안에서만 마운트되므로 열 때마다 선택값이 기본값으로 새로 시작한다(고른 이슈가 있으면 대상은 「고른 이슈」).
 */
function ExportBody({
  projectKey,
  filters,
  columns,
  selected,
  busy,
  setBusy,
  onOpenChange,
}: {
  projectKey: string;
  filters: IssueFilters;
  columns: IssueListColumnKey[];
  selected: number[];
  /** 요청 진행 중 여부 — 대화상자(닫기 차단)와 공유하려고 바깥이 들고 있다. */
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  // 고른 이슈가 있으면 그것부터(일괄 막대에서 연 경우), 없으면 지금 조건 — 고른 이슈가 없거나 상한(500건)을 넘으면 「고른 이슈」를 고를 수 없다.
  // 상한을 넘겨 보내면 서버가 400 으로 거절하므로, 미리 막고 안내한다(WP-2313 리뷰 후속).
  const selectedOverLimit = selected.length > ISSUE_EXPORT_IDS_LIMIT;
  const canSelect = selected.length > 0 && !selectedOverLimit;
  const [target, setTarget] = useState<IssueExportTarget>(canSelect ? 'selected' : 'filter');
  const [fields, setFields] = useState<IssueExportFields>('visible');
  const [format, setFormat] = useState<IssueExportFormat>('xlsx');
  const [error, setError] = useState<string | null>(null);

  // 지금 조건의 건수 — 그룹 총계(상태별)의 합. 목록은 30건씩 불러와 화면의 행 수로는 전체를 알 수 없다.
  const count = useQuery({
    queryKey: ['issue-export-count', projectKey, filters],
    queryFn: () => getIssueGroupCounts(projectKey, filters, 'status'),
    select: (r) => r.groups.reduce((sum, g) => sum + g.count, 0),
  });
  const total = count.data;
  const filterLabel = `지금 조건의 이슈 ${total === undefined ? '…' : formatNumber(total)}건`;
  const overLimit = target === 'filter' && total !== undefined && total > ISSUE_EXPORT_LIMIT;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const params = issueExportParams(filters, { target, fields, format, columns, selected });
      const res = await exportIssues(projectKey, params);
      downloadBlob(res.filename, res.blob);
      if (res.truncated) toast.info(`앞 ${formatNumber(ISSUE_EXPORT_LIMIT)}건만 내보냈습니다.`);
      onOpenChange(false);
    } catch (e) {
      setError(await extractApiErrorAsync(e, '이슈를 내보내지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>이슈 내보내기</DialogTitle>
        <DialogDescription>내보낼 범위와 파일 형식을 고르세요.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4">
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">대상</legend>
          <RadioGroup value={target} onValueChange={(v) => setTarget(v as IssueExportTarget)} aria-label="내보낼 대상">
            <Choice id="issue-export-target-filter" value="filter" label={filterLabel} />
            <Choice
              id="issue-export-target-selected"
              value="selected"
              label={`고른 이슈 ${formatNumber(selected.length)}건`}
              disabled={!canSelect}
            />
          </RadioGroup>
          {selectedOverLimit && (
            <p data-testid="issue-export-selected-limit-notice" className="text-xs text-muted-foreground">
              고른 이슈는 한 번에 {formatNumber(ISSUE_EXPORT_IDS_LIMIT)}건까지 내보낼 수 있습니다. 고른 수를 줄이거나 지금 조건으로 내보내 주세요.
            </p>
          )}
          {overLimit && (
            <p data-testid="issue-export-limit-notice" className="text-xs text-muted-foreground">
              한 번에 최대 {formatNumber(ISSUE_EXPORT_LIMIT)}건까지 내보냅니다. 넘는 이슈는 담기지 않으니 조건을 좁혀 주세요.
            </p>
          )}
        </fieldset>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">열</legend>
          <RadioGroup value={fields} onValueChange={(v) => setFields(v as IssueExportFields)} aria-label="내보낼 열">
            <Choice id="issue-export-fields-visible" value="visible" label="보이는 열만" />
            <Choice id="issue-export-fields-all" value="all" label="모든 필드" />
          </RadioGroup>
        </fieldset>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">형식</legend>
          <RadioGroup value={format} onValueChange={(v) => setFormat(v as IssueExportFormat)} aria-label="파일 형식">
            <Choice id="issue-export-format-xlsx" value="xlsx" label="엑셀(.xlsx)" />
            <Choice id="issue-export-format-csv" value="csv" label="CSV" />
          </RadioGroup>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
          취소
        </Button>
        <Button type="button" data-testid="issue-export-submit" disabled={busy} onClick={submit}>
          내보내기
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * 이슈 내보내기 대화상자 — 항상 렌더하고 open 으로 여닫는다(본문은 열린 동안만 마운트). 고른 이슈(selected)가 있으면 대상이 「고른 이슈」로 시작한다. filters 는 목록이 실제로 서버에 보내는 필터(기본 범위·정렬 반영 — 호출처가 withListOrder 까지 적용해 넘긴다).
 */
export function IssueExportDialog({
  open,
  onOpenChange,
  projectKey,
  filters,
  columns,
  selected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectKey: string;
  filters: IssueFilters;
  columns: IssueListColumnKey[];
  selected: number[];
}) {
  // 요청이 끝나기 전에 닫히면 받은 파일이 버려지니, 진행 중에는 닫기(ESC·바깥 클릭·X)를 막는다.
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent data-testid="issue-export-dialog">
        <ExportBody
          projectKey={projectKey}
          filters={filters}
          columns={columns}
          selected={selected}
          busy={busy}
          setBusy={setBusy}
          onOpenChange={onOpenChange}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * 필터 막대의 「내보내기」 단추 + 대화상자 — 지금 URL 필터(목록과 같은 기본 범위·정렬)와 현재 열로 연다. 고른 이슈는 없다(일괄 막대가 맡는다).
 */
export function IssueExportButton({
  projectKey,
  filters,
  groupBy,
}: {
  projectKey: string;
  /** URL 에서 읽은 필터(기본 범위 적용 전). */
  filters: IssueFilters;
  /** 적용 중인 묶음 — 묶음이 있으면 끝난 이슈 아래로 정렬을 보내지 않는 목록 규칙을 그대로 따른다. */
  groupBy: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { columns } = useIssueListColumns(projectKey, filters.closedIn != null);
  const listFilters = withListOrder(withDefaultIssueScope(filters), groupBy);
  return (
    <>
      <Button type="button" variant="outline" size="sm" data-testid="issue-export-trigger" onClick={() => setOpen(true)}>
        <Download className="h-4 w-4" aria-hidden />
        내보내기
      </Button>
      <IssueExportDialog
        open={open}
        onOpenChange={setOpen}
        projectKey={projectKey}
        filters={listFilters}
        columns={columns}
        selected={[]}
      />
    </>
  );
}
