// 파일 버전 이력 모달(#79) — 버전 목록·다운로드·롤백.
// - 버전 목록 표시 (현재 버전 표식)
// - 개별 버전 다운로드
// - 지난 버전으로 롤백 (현재 버전 제외) — 고른 버전을 복사해 새 버전을 하나 더 쌓는다(기존 버전은 남는다)

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';

import { driveApi } from '@/api/drive';
import { LoadErrorState } from '@/components/LoadErrorState';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { driveKeys } from '@/hooks/queries/driveKeys';
import { apiErrorStatus, handleApiError, handleApiErrorAsync } from '@/lib/api-error';
import { formatDateTimeLocale, formatFileSize } from '@/lib/formatters';
import { showsLoadError } from '@/lib/queryFailure';
import type { DriveFile, DriveFileVersion } from '@/types/drive';

interface Props {
  file: DriveFile;
  open: boolean;
  onClose: () => void;
  onChanged: () => void; // 롤백 후 목록 reload
  /** 읽기 전용 공간(보관·보기 전용, WP-582) — 롤백은 쓰기라 감추고 목록·다운로드만 둔다. */
  readOnly?: boolean;
}

/** 버전 행의 「이름 · 날짜 · 크기 · 메모」 글. */
function versionInfo(v: DriveFileVersion): string {
  return [v.uploadedByName, formatDateTimeLocale(v.createdAt), formatFileSize(v.sizeBytes), v.comment].filter(Boolean).join(' · ');
}

/**
 * 서버가 롤백을 했는지 알 수 없는 실패인가 — 응답이 없거나(연결 끊김) 중간 서버가 기다리다 끊은 경우(408·502·504).
 * 실패라 하고 다시 시도하라고 하면 이미 된 롤백을 한 번 더 하게 되므로 따로 알린다(WP-3418).
 */
function isOutcomeUnknown(error: unknown): boolean {
  const status = apiErrorStatus(error);
  return status == null || [408, 502, 504].includes(status);
}

/** 파일 버전 이력 모달(#79) — 버전 목록·다운로드·롤백. */
export function VersionHistoryModal({ file, open, onClose, onChanged, readOnly = false }: Props) {
  // 롤백 확인 대기 중인 버전 번호 — null 이면 확인 다이얼로그 닫힘 (#815)
  const [pendingRollback, setPendingRollback] = useState<number | null>(null);
  // 확인창에 보일 버전 번호 — 닫히는 애니메이션 동안 pendingRollback 이 null 이 돼도 「vnull」이 비치지 않게 마지막 값을 남긴다(WP-1109).
  const [shownRollback, setShownRollback] = useState<number | null>(null);

  const queryClient = useQueryClient();
  // 버전 목록 — 받는 중·실패·데이터를 나눠 보인다(WP-3418). gcTime 0 은 창을 다시 열 때 옛 목록을 보이지 않기 위해서다.
  // signal 도 넘긴다 — 재조회 중에 닫으면 요청을 끊어야 옛 목록이 캐시에 남지 않는다.
  // networkMode always — 기본값(online)이면 연결이 끊겼을 때 실패가 아니라 멈춤이 되어 「불러오는 중…」에 머문다.
  const query = useQuery({
    queryKey: driveKeys.versions(file.id),
    queryFn: async ({ signal }) => (await driveApi.listVersions(file.id, signal)).data,
    enabled: open,
    retry: false,
    gcTime: 0,
    networkMode: 'always',
  });
  const loadFailed = showsLoadError(query);

  // 이전 버전으로 롤백. 실패해도 목록을 다시 받는다 — 서버는 롤백했는데 응답만 끊겼을 수 있어, 옛 목록을 두면 한 번 더 롤백하게 된다.
  // 재조회 실패는 여기서 알리지 않는다(목록 위 안내가 맡는다). 재조회가 끝날 때까지 isPending 이라 단추가 잠긴다.
  const rollback = useMutation({
    mutationFn: (versionNo: number) => driveApi.rollbackVersion(file.id, versionNo),
    onError: (e) => {
      if (isOutcomeUnknown(e)) toast.error('롤백 결과를 확인하지 못했습니다. 네트워크 연결을 확인하고, 새로 받은 목록에서 현재 버전을 확인하세요');
      else handleApiError(e, '이 버전으로 롤백하지 못했습니다');
    },
    onSettled: () => {
      onChanged();
      return queryClient.invalidateQueries({ queryKey: driveKeys.versions(file.id) });
    },
  });

  // 버전 내려받기 — 오류 응답도 Blob 이라 비동기 처리기로 서버 사유를 읽는다.
  async function onDownload(version: DriveFileVersion) {
    try {
      await driveApi.downloadVersion(file.id, version, file.name);
    } catch (e) {
      await handleApiErrorAsync(e, '파일을 내려받지 못했습니다');
    }
  }

  // 확인 다이얼로그에서 "롤백" 클릭 시 실제 롤백 실행 (#815 — 즉시 실행 방지).
  function confirmRollback() {
    if (pendingRollback == null) return;
    const versionNo = pendingRollback;
    setPendingRollback(null);
    rollback.mutate(versionNo);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
        <DialogContent data-testid="version-history-modal">
          <DialogHeader>
            <DialogTitle>버전 이력 — {file.name}</DialogTitle>
          </DialogHeader>
          {/* 목록이 없으면 빈 창 대신 실패 안내만, 목록이 남아 있으면 지우지 않고 그 위에 안내를 얹는다(WP-3418). */}
          {loadFailed && (
            <LoadErrorState
              variant="inline"
              title={query.data ? '버전 이력을 새로 고치지 못했습니다' : '버전 이력을 불러오지 못했습니다'}
              queries={[query]}
              error={query.error}
              testId="version-history-error"
            />
          )}
          {!query.data && !loadFailed && <p className="py-4 text-center text-sm text-muted-foreground">불러오는 중…</p>}
          {query.data && (
            <ul className="divide-y">
              {query.data.map((v) => (
                // 좁은 폭에서는 단추 묶음이 다음 줄 오른쪽으로 내려간다 — 정보 글의 최소 폭(min-w-32)이 있어야 글이 눌리지 않고 줄이 바뀐다(WP-3312).
                <li
                  key={v.versionNo}
                  className="flex flex-wrap items-center gap-2 py-2 text-sm"
                  data-testid={`version-row-${v.versionNo}`}
                >
                  <span className="font-medium">v{v.versionNo}</span>
                  {v.current && (
                    <span className="rounded bg-primary/10 px-1 text-xs text-primary">현재</span>
                  )}
                  {/* 휴대폰에서는 마우스를 올릴 수 없어 잘라내지 않고 줄을 바꿔 다 보인다(WP-3312). */}
                  <span className="min-w-32 flex-1 break-words text-muted-foreground">{versionInfo(v)}</span>
                  <div className="ml-auto flex shrink-0 gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void onDownload(v)}
                      className="text-primary hover:text-primary"
                    >
                      다운로드
                    </Button>
                    {!v.current && !readOnly && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        // 목록을 새로 받지 못한 동안에는 옛 목록이라 막는다 — 이미 된 롤백을 한 번 더 할 수 있다.
                        disabled={rollback.isPending || query.isError}
                        onClick={() => {
                          setPendingRollback(v.versionNo);
                          setShownRollback(v.versionNo);
                        }}
                        className="text-primary hover:text-primary"
                        data-testid={`rollback-${v.versionNo}`}
                      >
                        이 버전으로 롤백
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {/* 코너 X 버튼(sr-only "닫기")과 라벨 중복을 피하기 위해 하단 버튼은 앱 전역 컨벤션(#829)에 맞춰 "취소" 사용 */}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              취소
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* 롤백 확인 다이얼로그(#815) — 라벨/역할/그룹 삭제 등과 동일한 AlertDialog 패턴 재사용 */}
      <AlertDialog
        open={pendingRollback != null}
        onOpenChange={(v) => !v && setPendingRollback(null)}
      >
        <AlertDialogContent data-testid="rollback-confirm-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>v{shownRollback} 내용으로 롤백</AlertDialogTitle>
            <AlertDialogDescription>
              {/* WP-1109: 롤백은 고른 버전을 복사해 새 버전을 하나 더 쌓는다(서버 rollback — 비파괴). 지금 버전이 「새 버전으로 보존」되는
                  것이 아니다. 「v4으로」 같은 조사 틀림을 피하려고 버전 번호 뒤에는 조사를 붙이지 않는다. 새 버전 번호는 그 사이 다른 사람이
                  올리면 달라져 미리 적지 않는다 — 롤백 뒤 다시 받은 목록이 보인다. */}
              v{shownRollback} 내용을 복사해 새 버전 하나를 만들고 현재 버전으로 둡니다. 지금 버전을 포함한 기존 버전은 이력에 그대로
              남습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction data-testid="rollback-confirm-action" onClick={confirmRollback}>
              롤백
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
