// 이슈 목록 내보내기 대화상자·툴바 단추(WP-2313) — 대상(지금 조건/고른 이슈)·열(보이는 열/모든 필드)·형식(엑셀/CSV)을 고르면
// 서버 GET /projects/{key}/issues/export 로 파일을 받아 내려받게 한다. 「드라이브에 저장」을 켜면 POST …/export/drive 로 내 드라이브에 저장한다(WP-2315).

import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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

import { extractApiErrorAsync } from '../../../lib/api-error';
import { formatNumber } from '../../../lib/formatters';
import {
  ISSUE_EXPORT_IDS_LIMIT,
  ISSUE_EXPORT_LIMIT,
  type IssueExportFields,
  type IssueExportFormat,
  type IssueExportTarget,
} from '../../../lib/issueExport';
import { type IssueExportSource, projectExportSource } from '../../../lib/issueExportSource';
import { withDefaultIssueScope, withListOrder } from '../../../lib/issueFilters';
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

type ExportCount = NonNullable<IssueExportSource['count']>;

/** 지금 조건의 이슈 건수 — source.count 가 있을 때만 마운트되는 자식이 조회한다(같은 queryKey 라 두 자식이 한 번만 요청한다). */
function useFilterCount(count: ExportCount) {
  return useQuery({ queryKey: count.queryKey, queryFn: count.fetch }).data;
}

/** 「지금 조건의 이슈 N건」 라디오 — 건수가 오기 전엔 … 로 보인다. */
function CountedFilterChoice({ count }: { count: ExportCount }) {
  const total = useFilterCount(count);
  return (
    <Choice
      id="issue-export-target-filter"
      value="filter"
      label={`지금 조건의 이슈 ${total === undefined ? '…' : formatNumber(total)}건`}
    />
  );
}

/** 건수가 상한(5,000건)을 넘으면 넘는 이슈가 담기지 않는다고 미리 알린다. */
function CountedLimitNotice({ count }: { count: ExportCount }) {
  const total = useFilterCount(count);
  if (total === undefined || total <= ISSUE_EXPORT_LIMIT) return null;
  return (
    <p data-testid="issue-export-limit-notice" className="text-xs text-muted-foreground">
      한 번에 최대 {formatNumber(ISSUE_EXPORT_LIMIT)}건까지 내보냅니다. 넘는 이슈는 담기지 않으니 조건을 좁혀 주세요.
    </p>
  );
}

/**
 * 대화상자 본문 — DialogContent 안에서만 마운트되므로 열 때마다 선택값이 기본값으로 새로 시작한다(고른 이슈가 있으면 대상은 「고른 이슈」).
 */
function ExportBody({
  source,
  busy,
  setBusy,
  onOpenChange,
}: {
  source: IssueExportSource;
  /** 요청 진행 중 여부 — 대화상자(닫기 차단)와 공유하려고 바깥이 들고 있다. */
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  // 고른 이슈가 있으면 그것부터(일괄 막대에서 연 경우), 없으면 지금 조건 — 고른 이슈가 없거나 상한(500건)을 넘으면 「고른 이슈」를 고를 수 없다.
  // 상한을 넘겨 보내면 서버가 400 으로 거절하므로, 미리 막고 안내한다(WP-2313 리뷰 후속).
  const selected = source.selected ?? [];
  const selectedOverLimit = selected.length > ISSUE_EXPORT_IDS_LIMIT;
  const canSelect = selected.length > 0 && !selectedOverLimit;
  const [target, setTarget] = useState<IssueExportTarget>(canSelect ? 'selected' : 'filter');
  const [fields, setFields] = useState<IssueExportFields>('visible');
  const [format, setFormat] = useState<IssueExportFormat>('xlsx');
  // 켜면 파일을 내려받지 않고 내 드라이브 「내보낸 파일」에 저장한다(WP-2315) — 기본은 꺼짐(지금처럼 내려받기).
  const [saveToDrive, setSaveToDrive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const params = source.params({ target, fields, format });
      // 상한에 걸려 잘렸는지 — 저장·내려받기 어느 쪽이든 끝난 뒤 한 번 알린다.
      let truncated: boolean;
      if (saveToDrive) {
        const saved = await source.save(params);
        // 저장한 파일로 바로 갈 수 있게 토스트에 「열기」를 둔다 — 서버가 준 웹 경로(path)로 이동.
        toast.success('내 드라이브 「내보낸 파일」에 저장했습니다', {
          description: saved.name,
          action: { label: '열기', onClick: () => navigate(saved.path) },
        });
        truncated = saved.truncated;
      } else {
        const res = await source.run(params);
        downloadBlob(res.filename, res.blob);
        truncated = res.truncated;
      }
      if (truncated) toast.info(`앞 ${formatNumber(ISSUE_EXPORT_LIMIT)}건만 ${saveToDrive ? '저장했습니다' : '내보냈습니다'}.`);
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
            {source.count ? (
              <CountedFilterChoice count={source.count} />
            ) : (
              <Choice id="issue-export-target-filter" value="filter" label="지금 조건의 이슈" />
            )}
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
          {target === 'filter' &&
            (source.count ? (
              <CountedLimitNotice count={source.count} />
            ) : (
              // 건수를 모르는 곳(내 작업, WP-2314)은 넘는지 미리 알 수 없으니 상한만 늘 알린다 — 받은 뒤 토스트로 처음 알게 되지 않게.
              <p data-testid="issue-export-limit-hint" className="text-xs text-muted-foreground">
                한 번에 최대 {formatNumber(ISSUE_EXPORT_LIMIT)}건까지 내보냅니다.
              </p>
            ))}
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
        <div className="flex items-start gap-2">
          <Checkbox
            id="issue-export-save-drive"
            data-testid="issue-export-save-drive"
            checked={saveToDrive}
            onCheckedChange={(v) => setSaveToDrive(v === true)}
            disabled={busy}
            className="mt-0.5"
          />
          <div className="grid gap-0.5">
            <Label htmlFor="issue-export-save-drive">드라이브에 저장</Label>
            <p className="text-xs text-muted-foreground">내 드라이브 「내보낸 파일」 폴더에 저장합니다</p>
          </div>
        </div>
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
        {/* 드라이브에 저장할 때는 내려받기가 없으니 단추 이름도 「저장」으로 바꿔 무엇이 일어날지 보이게 한다. */}
        <Button type="button" data-testid="issue-export-submit" disabled={busy} onClick={submit}>
          {saveToDrive ? '저장' : '내보내기'}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * 이슈 내보내기 대화상자 — 항상 렌더하고 open 으로 여닫는다(본문은 열린 동안만 마운트). source.selected 가 있으면 대상이 「고른 이슈」로 시작한다.
 * 프로젝트·보드·내 작업 모두 source 만 바꿔 쓴다(WP-2314).
 */
export function IssueExportDialog({
  open,
  onOpenChange,
  source,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  source: IssueExportSource;
}) {
  // 요청이 끝나기 전에 닫히면 받은 파일이 버려지니, 진행 중에는 닫기(ESC·바깥 클릭·X)를 막는다.
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent data-testid="issue-export-dialog">
        <ExportBody source={source} busy={busy} setBusy={setBusy} onOpenChange={onOpenChange} />
      </DialogContent>
    </Dialog>
  );
}

/** 필터 막대의 「내보내기」 단추 + 대화상자 — 어느 화면이든 source 만 넘긴다. 고른 이슈는 없어도 된다(일괄 막대가 맡는다). */
export function IssueExportButton({ source }: { source: IssueExportSource }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" size="sm" data-testid="issue-export-trigger" onClick={() => setOpen(true)}>
        <Download className="h-4 w-4" aria-hidden />
        내보내기
      </Button>
      <IssueExportDialog open={open} onOpenChange={setOpen} source={source} />
    </>
  );
}

/**
 * 프로젝트 목록·보드의 「내보내기」 단추 — 지금 URL 필터(목록과 같은 기본 범위·정렬)로 연다.
 * board 면 표의 열이 없으니 cols 를 싣지 않는다(저장해 둔 열 설정도 쓰지 않는다).
 */
export function ProjectIssueExportButton({
  projectKey,
  filters,
  groupBy,
  board = false,
}: {
  projectKey: string;
  /** URL 에서 읽은 필터(기본 범위 적용 전). */
  filters: IssueFilters;
  /** 적용 중인 묶음 — 묶음이 있으면 끝난 이슈 아래로 정렬을 보내지 않는 목록 규칙을 그대로 따른다. */
  groupBy: string | null;
  board?: boolean;
}) {
  const { columns } = useIssueListColumns(projectKey, filters.closedIn != null);
  const listFilters = withListOrder(withDefaultIssueScope(filters), groupBy);
  return <IssueExportButton source={projectExportSource(projectKey, listFilters, board ? null : columns)} />;
}
