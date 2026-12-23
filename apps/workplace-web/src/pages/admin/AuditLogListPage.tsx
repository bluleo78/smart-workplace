import { useQueryClient } from '@tanstack/react-query';
import { Download, Loader2 } from 'lucide-react';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { exportAuditLogs } from '@/api/auditLogs';
import { type FacetDef, FacetFilter, type FilterValue } from '@/components/filter';
import { SettingsPage } from '@/components/layout/SettingsPage';
import { useSettingsScrollRoot } from '@/components/layout/settingsScrollRoot';
import { ResultStatus } from '@/components/ResultStatus';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { LoadMoreFooter } from '@/components/ui/load-more-footer';
import { SearchInput } from '@/components/ui/search-input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { useAuditLogs } from '@/hooks/queries/useAuditLogs';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { extractApiErrorAsync } from '@/lib/api-error';
import { AUDIT_ACTION_TYPES, AUDIT_RESOURCES, formatAuditAction, formatAuditResource, formatAuditResult, lastFacetValue } from '@/lib/auditLogLabels';
import { AUDIT_EXPORT_LIMIT, buildAuditLogParams } from '@/lib/auditLogQuery';
import { downloadBlob } from '@/lib/download';
import { formatDateTime, formatIpAddress, formatNumber } from '@/lib/formatters';
import { flattenUniquePages } from '@/lib/offsetPaging';
import { ROW_ENTRY_LINK_CLASS } from '@/lib/rowEntryLink';
import { isSupportedDateKey, SUPPORTED_DATE_MAX, SUPPORTED_DATE_MIN, SUPPORTED_DATE_RANGE_MESSAGE } from '@/lib/supportedDate';
import { cn } from '@/lib/utils';
import type { AuditLogResponse } from '@/types/auditLog';

import { AuditResultFilter } from './components/AuditResultFilter';
import { AuditUserFilter, type AuditUserSelection } from './components/AuditUserFilter';

/**
 * 감사 로그 상세 보기 다이얼로그
 * - 테이블 행 클릭 시 표시: description 전문, IP, actionTime 등 전체 필드를 보여준다.
 */
function AuditLogDetailDialog({
  log,
  open,
  onClose,
  onClosed,
}: {
  log: AuditLogResponse | null;
  open: boolean;
  onClose: () => void;
  /** 닫힘이 끝나 모달이 body 의 pointer-events 를 되돌린 뒤 불린다(WP-2888 — 표 감싸개 해제 시점). */
  onClosed?: () => void;
}) {
  if (!log) return null;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-2xl" onCloseAutoFocus={() => onClosed?.()}>
        <DialogHeader>
          <DialogTitle>감사 로그 상세</DialogTitle>
          <DialogDescription className="sr-only">감사 로그 상세</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {/* 기본 정보 행 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-muted-foreground mb-1 text-xs">시간</p>
              <p className="font-medium">{formatDateTime(log.actionTime)}</p>
            </div>
            <div>
              <p className="text-muted-foreground mb-1 text-xs">사용자</p>
              <p className="font-medium">{log.username}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-muted-foreground mb-1 text-xs">액션</p>
              <p>{formatAuditAction(log.actionType)}</p>
            </div>
            <div>
              <p className="text-muted-foreground mb-1 text-xs">리소스</p>
              <p>{formatAuditResource(log.resource)}{log.resourceId ? ` (${log.resourceId})` : ''}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-muted-foreground mb-1 text-xs">결과</p>
              <Badge variant={log.result === 'SUCCESS' ? 'default' : 'destructive'}>
                {formatAuditResult(log.result)}
              </Badge>
            </div>
            <div>
              <p className="text-muted-foreground mb-1 text-xs">IP 주소</p>
              <p title={log.ipAddress ?? undefined}>{formatIpAddress(log.ipAddress)}</p>
            </div>
          </div>

          {/* 설명 전문: truncate 없이 전체 표시 */}
          <div>
            <p className="text-muted-foreground mb-1 text-xs">설명</p>
            <p className="bg-muted rounded-md p-3 whitespace-pre-wrap break-words">
              {log.description ?? '-'}
            </p>
          </div>

          {/* 에러 메시지 (실패인 경우) */}
          {log.errorMessage && (
            <div>
              <p className="text-muted-foreground mb-1 text-xs">에러 메시지</p>
              <p className="bg-muted text-destructive rounded-md p-3 whitespace-pre-wrap break-words">
                {log.errorMessage}
              </p>
            </div>
          )}

          {/*
            User Agent 표시
            - 브라우저/OS 추적용 — 누가 어떤 디바이스에서 액션했는지 식별
            - 긴 문자열을 break-all 로 줄바꿈 처리, monospace 로 가독성 확보
            - userAgent 가 null/empty 인 경우 섹션 자체를 숨김 (시각 노이즈 방지)
          */}
          {log.userAgent && (
            <div>
              <p className="text-muted-foreground mb-1 text-xs">User Agent</p>
              <p className="bg-muted rounded-md p-3 font-mono text-xs break-all">
                {log.userAgent}
              </p>
            </div>
          )}

          {/*
            Metadata(JSON payload) 표시
            - 변경 전/후 값, 요청 파라미터 등 변경 감사의 핵심 데이터
            - JSON.stringify(..., null, 2) 로 들여쓰기, monospace + 스크롤
            - max-h-64 + overflow-auto 로 긴 payload 도 다이얼로그를 깨뜨리지 않게 함
            - metadata 가 null 이거나 빈 객체이면 섹션 자체를 숨김
          */}
          {log.metadata && Object.keys(log.metadata).length > 0 && (
            <div>
              <p className="text-muted-foreground mb-1 text-xs">Metadata</p>
              <pre className="bg-muted rounded-md p-3 font-mono text-xs max-h-64 overflow-auto whitespace-pre">
                {JSON.stringify(log.metadata, null, 2)}
              </pre>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 감사 로그 표의 한 행(WP-2888)
 * - memo 로 감싸 상세 다이얼로그를 열고 닫을 때(부모 state 변경) 적재된 행 전체가 다시 그려지지 않게 한다.
 *   log 는 쿼리 데이터 참조가 그대로이고 onOpen 은 안정된 콜백이라 props 가 같으면 건너뛴다.
 */
const AuditLogRow = memo(function AuditLogRow({
  log,
  onOpen,
}: {
  log: AuditLogResponse;
  onOpen: (log: AuditLogResponse) => void;
}) {
  return (
    // 행 클릭(마우스) 시 상세 보기 다이얼로그를 열어 truncate된 description 전문을 표시한다.
    // 키보드·낭독기 진입점은 행이 아니라 액션 칸의 버튼이다 — 행에 tabIndex·aria-label 을 두면
    // 표 구조(row/cell)가 가려진다(WP-2529).
    <TableRow
      className="row-hover cursor-pointer"
      onClick={() => onOpen(log)}
    >
      {/* 모바일은 날짜·시각을 두 줄로 접어 표 폭을 줄인다(첫 공백 → 줄바꿈).
          각 줄은 꺾지 않는다 — 칸이 좁으면 「2026- / 10-21」 로 꺾여 세 줄이 됐다(WP-639) */}
      <TableCell className="whitespace-pre text-sm md:whitespace-nowrap">
        {formatDateTime(log.actionTime).replace(' ', '\n')}
      </TableCell>
      <TableCell className="hidden font-medium md:table-cell">{log.username}</TableCell>
      <TableCell>
        {/* 상세 다이얼로그를 여는 버튼 — 키보드 Tab·Enter·Space 진입점(WP-2529).
            행 onClick 버블링에 기대지 않고 자기 onClick 으로 연다(이름 링크와 같은 방식) — 전파를 막아 행 onClick 과
            겹쳐 두 번 열리지 않게 한다. Enter·Space 도 클릭으로 바뀌어 이 핸들러가 받는다(WP-2529 리뷰 후속).
            다이얼로그를 닫으면 Radix 가 직전 포커스(이 버튼)로 복원한다.
            낭독기 이름은 보이는 액션 글자로 시작하고 누구의 기록인지·상세를 연다는 것을 덧붙인다 —
            글자만이면 여러 행이 「생성, 버튼」으로 똑같이 읽혀 구별되지 않는다(WCAG 2.5.3 이름 안 라벨 유지) */}
        <button
          type="button"
          aria-label={`${formatAuditAction(log.actionType)} — ${log.username} 상세 보기`}
          onClick={(e) => {
            e.stopPropagation()
            onOpen(log)
          }}
          className={`text-left ${ROW_ENTRY_LINK_CLASS}`}
        >
          {formatAuditAction(log.actionType)}
        </button>
        {/* 모바일 전용 — 숨긴 사용자 열의 값. 긴 아이디는 잘라 표가 넘치지 않게 하고 전체 값은 상세 다이얼로그에 */}
        <div className="max-w-[45vw] truncate text-xs text-muted-foreground md:hidden">{log.username}</div>
      </TableCell>
      <TableCell className="hidden md:table-cell">{formatAuditResource(log.resource)}</TableCell>
      <TableCell className="hidden max-w-xs truncate md:table-cell">{log.description ?? '-'}</TableCell>
      <TableCell>
        <Badge variant={log.result === 'SUCCESS' ? 'default' : 'destructive'}>
          {formatAuditResult(log.result)}
        </Badge>
      </TableCell>
      <TableCell
        className="hidden text-sm text-muted-foreground md:table-cell"
        title={log.ipAddress ?? undefined}
      >
        {formatIpAddress(log.ipAddress)}
      </TableCell>
    </TableRow>
  );
});

/** 감사 로그 목록 페이지 — 날짜 범위 필터 + 행 클릭 상세 보기 */
export default function AuditLogListPage() {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounceValue(search, 300);
  /** 사용자 필터 (#89): null 이면 전체, 선택 시 해당 user_id 정확 일치 */
  const [user, setUser] = useState<AuditUserSelection | null>(null);
  const [actionType, setActionType] = useState<string>('');
  const [resource, setResource] = useState<string>('');
  const [result, setResult] = useState<string>('');
  /** 날짜 범위 필터: YYYY-MM-DD 형식으로 저장 */
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // 칸이 받는 아주 큰 연도(275760-09-13 등)는 toISOString 이 RangeError 를 던져 화면 전체가 무너졌다(WP-899).
  // 받는 범위의 날짜만 조건으로 쓰고, 범위 밖이면 그 조건은 빼고 칸 아래에 안내한다.
  const startSupported = isSupportedDateKey(startDate);
  const endSupported = isSupportedDateKey(endDate);
  const dateOutOfRange = (startDate !== '' && !startSupported) || (endDate !== '' && !endSupported);
  // 시작이 종료보다 늦은 거꾸로 된 기간 — 결과가 늘 비어 「감사 로그가 없습니다」만 보였다(WP-910). 칸 아래에 바로잡으라고 알린다.
  // 둘 다 YYYY-MM-DD 라 문자열 비교로 순서를 본다.
  const dateReversed = startSupported && endSupported && startDate > endDate;
  const dateError = dateOutOfRange
    ? `${SUPPORTED_DATE_RANGE_MESSAGE} — 이 날짜는 조건에서 뺐습니다.`
    : dateReversed
      ? '시작 날짜가 종료 날짜보다 늦습니다 — 기간을 바로잡아 주세요.'
      : null;

  /** 상세 보기 다이얼로그 상태 */
  const [selectedLog, setSelectedLog] = useState<AuditLogResponse | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  /** 상세 다이얼로그가 떠 있는 동안(열림부터 닫힘 마무리까지) 표 감싸개가 pointer-events 를 스스로 정한다(WP-2888). */
  const [tableShielded, setTableShielded] = useState(false);

  // 무한 스크롤(WP-182): 필터가 바뀌면 쿼리 키가 바뀌어 첫 페이지부터 다시 받는다.
  // 목록과 CSV 내보내기가 같은 조건을 쓰도록 한 번만 만든다(WP-2656).
  const queryParams = buildAuditLogParams({
    search: debouncedSearch,
    userId: user?.userId,
    actionType,
    resource,
    result,
    startDate,
    endDate,
  });
  const logsQuery = useAuditLogs(queryParams);
  // 오류 행은 첫 페이지 실패만(isLoadingError) — LoadMoreFooter 참조
  const { data, isLoading, isLoadingError, isFetching } = logsQuery;
  // 참조를 안정화해 상세 다이얼로그 여닫기 같은 무관한 렌더에서 목록을 다시 만들지 않는다(WP-2888).
  const logs = useMemo(() => flattenUniquePages(data?.pages, (log) => log.id), [data?.pages]);
  const totalElements = data?.pages[0]?.totalElements;
  const scrollRoot = useSettingsScrollRoot();

  // 결과 공지(WP-2613, WP-1943 관례) — 검색·필터로 목록이 바뀌어도 스크린리더는 화면 변화를 알 수 없어 건수를 live region 으로 알린다.
  // 조건 키는 쿼리에 실제로 넘기는 값 전부(디바운스된 검색어 포함) — 키가 바뀐 뒤에만 읽히므로 첫 진입은 공지하지 않는다.
  // 조회 실패·로딩 중·총 건수 미확정이면 ready=false 라 비워 둔다. 다시 불러오는 중(isFetching)에도 기다린다 —
  // 캐시된 검색어로 돌아오면 옛 건수를 먼저 읽고 새 건수는 키마다 한 번만 채우는 규칙 때문에 읽지 못하므로(ContactsPage 와 같은 방식).
  const resultKey = JSON.stringify(queryParams);
  const resultReady = !isLoading && !isLoadingError && !isFetching && totalElements != null;
  // 결과 공지 문구(WP-3132) — 0건은 검색어가 있을 때만 「검색 결과」를 말한다(WP-2769 메일 목록과 같은 규칙),
  // 없으면 필터·기간만으로 빈 것이라 「조건에 맞는 감사 로그가 없습니다.」로 한다. queryParams.search 는 trim 까지 반영된 값.
  const resultText = totalElements == null ? '' : totalElements === 0 ? (queryParams.search ? '검색 결과가 없습니다.' : '조건에 맞는 감사 로그가 없습니다.') : `총 ${formatNumber(totalElements)}건`;

  /**
   * actionType·resource 공통 facet 정의 (#233-A)
   * - 기존 단일 Select 를 도메인 비결합 FacetFilter(＋필터→칩) 패턴으로 통일.
   * - 옵션/라벨은 AUDIT_ACTION_TYPES/AUDIT_RESOURCES(한글 라벨, @/lib/auditLogLabels) 그대로 사용.
   */
  const auditFacets: FacetDef[] = [
    {
      key: 'actionType',
      label: '액션 유형',
      options: AUDIT_ACTION_TYPES,
    },
    {
      key: 'resource',
      label: '리소스',
      options: AUDIT_RESOURCES,
    },
  ];

  /**
   * 단일 문자열 state → FacetFilter value(0~1개 배열).
   * - 백엔드(AuditLogController/Repository)가 actionType/resource 를 단일 .eq() 로만 받으므로
   *   각 facet 은 최대 1개 값만 가진다.
   */
  const auditFilterValue: FilterValue = {
    actionType: actionType ? [actionType] : [],
    resource: resource ? [resource] : [],
  };

  /**
   * FacetFilter onChange → 단일값 state 갱신.
   * - FacetFilter 의 toggle 은 멀티셀렉트(append)이지만 백엔드가 단일값만 지원하므로
   *   마지막에 추가된 값만 유지해 "교체" 의미를 만든다(이전 값 자동 해제).
   */
  const handleFacetChange = (next: FilterValue) => {
    setActionType(lastFacetValue(next.actionType));
    setResource(lastFacetValue(next.resource));
  };

  /** 날짜 input 이벤트 → 문자열 state */
  const handleDateChange = (setter: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setter(e.target.value);
  };

  // CSV 내보내기(WP-2656) — 지금 목록과 같은 조건(queryParams)으로 받는다.
  // 같은 틱에 두 번 눌러도 한 번만 보내도록 state(화면 비활성)와 별개로 ref 로 즉시 막는다.
  const queryClient = useQueryClient();
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false);
  // 빈 상태 「검색 초기화」 뒤 포커스를 이을 검색칸(WP-2786)
  const searchRef = useRef<HTMLInputElement>(null);
  const overLimit = totalElements != null && totalElements > AUDIT_EXPORT_LIMIT;
  // 첫 조회 전·0건·상한 초과·받는 중에는 누를 수 없다. 총 건수가 없으면(조회 실패) 보낼 근거가 없어 같이 막는다.
  const exportDisabled = exporting || totalElements == null || totalElements === 0 || overLimit;

  /** 조건 그대로 CSV 를 받아 내려받는다. 실패는 서버 메시지(상한 초과 등)를 풀어 토스트로 알린다. */
  const handleExport = async () => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const file = await exportAuditLogs(queryParams);
      downloadBlob(file.filename, file.blob);
      // 서버가 내보내기를 감사 기록에 남기므로 목록·총 건수가 바뀐다 — 첫 페이지만 다시 받는다(invalidate 는 스크롤로 받은 페이지를 전부 재요청).
      await queryClient.resetQueries({ queryKey: ['auditLogs'] });
    } catch (e) {
      // 응답이 blob 이라 오류 본문도 blob 으로 온다 — 풀어서 서버 문구를 그대로 보인다.
      toast.error(await extractApiErrorAsync(e, '감사 로그를 내보내지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  // 데스크톱은 actions, 모바일은 ⋯ 메뉴에 숨지 않도록 헤더 주 액션 자리로 — 같은 testid 가 두 번 그려지지 않게 mobileActions={null}.
  const exportButton = (
    <Button
      variant="outline"
      size="sm"
      onClick={handleExport}
      disabled={exportDisabled}
      data-testid="audit-log-export"
    >
      {exporting ? <Loader2 className="animate-spin" /> : <Download />}
      CSV 내보내기
    </Button>
  );

  /** 행 클릭 → 상세 보기 다이얼로그 열기. setState 만 써서 참조가 변하지 않게 useCallback — 행 memo 가 깨지지 않는다(WP-2888) */
  const handleRowClick = useCallback((log: AuditLogResponse) => {
    setSelectedLog(log);
    setDetailOpen(true);
    setTableShielded(true);
  }, []);

  return (
    <SettingsPage title="감사 로그" actions={exportButton} mobilePrimaryAction={exportButton} mobileActions={null}>
      <ResultStatus conditionKey={resultKey} ready={resultReady} text={resultText} testId="audit-log-result-status" />
      {/* 필터 줄 — 모바일(WP-183)은 검색·날짜를 한 줄씩 꽉 채우고, 나머지 컨트롤은 남는 폭을 나눠 쓴다 */}
      <div className="flex flex-wrap items-center gap-3 sm:gap-4">
        <SearchInput
          placeholder="설명으로 검색..."
          value={search}
          onChange={setSearch}
          inputRef={searchRef}
          className="basis-full sm:basis-0"
        />

        {/* 사용자 필터 (#89) — user_id 정확 일치. 인원 수와 무관하게 고를 수 있게 검색형(WP-183) */}
        <AuditUserFilter value={user} onChange={setUser} />

        {/*
          액션 유형·리소스 필터 (#233-A)
          - 기존 단일 Select 2개를 공통 FacetFilter(＋필터→칩) 로 통일.
          - 백엔드가 단일값만 지원하므로 handleFacetChange 가 facet 당 1개 값으로 제약한다.
        */}
        <FacetFilter
          facets={auditFacets}
          value={auditFilterValue}
          onChange={handleFacetChange}
        />

        <AuditResultFilter value={result} onChange={setResult} />

        {/* 날짜 범위 필터: 시작일 ~ 종료일 */}
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Input
            type="date"
            aria-label="시작 날짜"
            className="min-w-0 flex-1 sm:w-[150px] sm:flex-none"
            value={startDate}
            min={SUPPORTED_DATE_MIN}
            max={endDate || SUPPORTED_DATE_MAX}
            aria-invalid={(startDate !== '' && !startSupported) || dateReversed || undefined}
            aria-describedby={dateError ? 'audit-log-date-error' : undefined}
            onChange={handleDateChange(setStartDate)}
          />
          <span className="text-muted-foreground text-sm">~</span>
          <Input
            type="date"
            aria-label="종료 날짜"
            className="min-w-0 flex-1 sm:w-[150px] sm:flex-none"
            value={endDate}
            min={startDate || SUPPORTED_DATE_MIN}
            max={SUPPORTED_DATE_MAX}
            aria-invalid={(endDate !== '' && !endSupported) || dateReversed || undefined}
            aria-describedby={dateError ? 'audit-log-date-error' : undefined}
            onChange={handleDateChange(setEndDate)}
          />
        </div>

        {/* 전체 건수 — 무한 스크롤이라 페이지 표시 대신 총 건수만 보인다(WP-182) */}
        {totalElements != null && (
          <span className="ml-auto text-sm text-muted-foreground" data-testid="audit-log-total">
            총 {formatNumber(totalElements)}건
          </span>
        )}
        {overLimit && (
          <p className="w-full text-xs text-muted-foreground" data-testid="audit-log-export-limit">
            CSV 내보내기는 {formatNumber(AUDIT_EXPORT_LIMIT)}건까지 — 기간을 좁혀 주세요
          </p>
        )}
        {dateError && (
          <p id="audit-log-date-error" role="alert" className="w-full text-xs text-destructive" data-testid="audit-log-date-error">
            {dateError}
          </p>
        )}
      </div>

      {/* WP-2888: Radix 모달이 body 에 pointer-events:none 을 걸면 그 값을 상속하는 적재 행 전체의
          스타일이 다시 계산돼 열기·닫기가 행 수에 비례해 늦다. 상세 다이얼로그가 떠 있는 동안만 감싸개가
          auto 를 스스로 명시해 그 아래 상속 값이 바뀌지 않게 한다 — 그동안은 화면 전체 오버레이가 위를 덮어
          바깥 누름 차단은 그대로다. 닫힘이 끝난 뒤(onCloseAutoFocus — body 가 이미 되돌아간 뒤)에 풀어
          값이 같은 채로 넘어가게 하고, 오버레이 없는 모달 메뉴(머리 메뉴 등)가 열린 동안은 지금처럼 표 누름을 막는다(리뷰 지적). */}
      <div
        className={cn('rounded-md border', tableShielded && 'pointer-events-auto')}
        data-testid="audit-log-table-wrap"
      >
        <Table aria-label="감사 로그">
          <TableHeader>
            <TableRow>
              <TableHead>시간</TableHead>
              {/* 좁은 화면(WP-183)은 리소스·설명·IP 를 숨긴다 — 행을 누르면 상세 다이얼로그에서 전부 보인다.
                  사용자 열도 숨기고 액션 아래 줄로 옮긴다 — 네 열이면 「결과」가 화면 밖으로 밀렸다(WP-639) */}
              <TableHead className="hidden md:table-cell">사용자</TableHead>
              <TableHead>액션</TableHead>
              <TableHead className="hidden md:table-cell">리소스</TableHead>
              <TableHead className="hidden md:table-cell">설명</TableHead>
              <TableHead>결과</TableHead>
              <TableHead className="hidden md:table-cell">IP</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableSkeletonRows columns={7} rows={5} />
            ) : isLoadingError ? (
              <TableRow>
                <TableCell colSpan={7} className="text-center text-destructive">
                  데이터를 불러오는데 실패했습니다.
                </TableCell>
              </TableRow>
            ) : logs.length > 0 ? (
              logs.map((log) => <AuditLogRow key={log.id} log={log} onOpen={handleRowClick} />)
            ) : (
              <TableEmptyRow
                colSpan={7}
                message="감사 로그가 없습니다."
                searchKeyword={debouncedSearch || undefined}
                onResetSearch={
                  search || user || actionType || resource || result || startDate || endDate
                    ? () => {
                        setSearch('');
                        setUser(null);
                        setActionType('');
                        setResource('');
                        setResult('');
                        setStartDate('');
                        setEndDate('');
                        // 눌린 단추가 사라져 포커스가 body 로 떨어지므로 검색칸으로 잇는다(WP-2786)
                        searchRef.current?.focus();
                      }
                    : undefined
                }
              />
            )}
          </TableBody>
        </Table>
      </div>

      <LoadMoreFooter query={logsQuery} root={scrollRoot} data-testid="audit-log-load-more" />

      {/* 감사 로그 상세 보기 다이얼로그 */}
      <AuditLogDetailDialog
        log={selectedLog}
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        onClosed={() => setTableShielded(false)}
      />
    </SettingsPage>
  );
}
