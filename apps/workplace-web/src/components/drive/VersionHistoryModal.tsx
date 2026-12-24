// 파일 버전 이력 모달(#79) — 버전 목록·다운로드·롤백.
// - 버전 목록 표시 (현재 버전 표식)
// - 개별 버전 다운로드
// - 지난 버전으로 롤백 (현재 버전 제외) — 고른 버전을 복사해 새 버전을 하나 더 쌓는다(기존 버전은 남는다)

import { useEffect, useState } from 'react';

import { driveApi } from '@/api/drive';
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
import { formatDateTimeLocale, formatFileSize } from '@/lib/formatters';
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

/** 파일 버전 이력 모달(#79) — 버전 목록·다운로드·롤백. */
export function VersionHistoryModal({ file, open, onClose, onChanged, readOnly = false }: Props) {
  const [versions, setVersions] = useState<DriveFileVersion[]>([]);
  const [busy, setBusy] = useState(false);
  // 롤백 확인 대기 중인 버전 번호 — null 이면 확인 다이얼로그 닫힘 (#815)
  const [pendingRollback, setPendingRollback] = useState<number | null>(null);
  // 확인창에 보일 버전 번호 — 닫히는 애니메이션 동안 pendingRollback 이 null 이 돼도 「vnull」이 비치지 않게 마지막 값을 남긴다(WP-1109).
  const [shownRollback, setShownRollback] = useState<number | null>(null);

  // 모달 열릴 때(또는 파일 변경 시) 버전 목록 로드.
  async function load() {
    const { data } = await driveApi.listVersions(file.id);
    setVersions(data);
  }

  useEffect(() => {
    if (open) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, file.id]);

  // 이전 버전으로 롤백 — 성공 시 목록 갱신 + 파일 목록 reload.
  async function onRollback(versionNo: number) {
    setBusy(true);
    try {
      await driveApi.rollbackVersion(file.id, versionNo);
      await load();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  // 확인 다이얼로그에서 "롤백" 클릭 시 실제 롤백 실행 (#815 — 즉시 실행 방지).
  async function confirmRollback() {
    if (pendingRollback == null) return;
    const versionNo = pendingRollback;
    setPendingRollback(null);
    await onRollback(versionNo);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
        <DialogContent data-testid="version-history-modal">
          <DialogHeader>
            <DialogTitle>버전 이력 — {file.name}</DialogTitle>
          </DialogHeader>
          <ul className="divide-y">
            {versions.map((v) => (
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
                    onClick={() => driveApi.downloadVersion(file.id, v.versionNo, file.name)}
                    className="text-primary hover:text-primary"
                  >
                    다운로드
                  </Button>
                  {!v.current && !readOnly && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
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
