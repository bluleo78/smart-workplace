// 이슈 첨부(업로드·드라이브 링크) 목록을 받지 못한 안내(WP-3565) — 목록은 빈 채로 조용해 첨부가 없는 것처럼 보인다.
// 두 조회가 함께 실패해도 안내는 하나이고, 다시 시도는 받지 못한 조회를 모두 다시 부른다.

import { type RefObject, useState } from 'react';

import { LoadErrorState } from '../../../components/LoadErrorState';
import { useIssueAttachments } from '../../../hooks/queries/useIssueAttachments';
import { useIssueDriveLinks } from '../../../hooks/queries/useIssueDriveLinks';
import { useListUnavailable } from '../../../hooks/useListUnavailable';

// 다시 시도 뒤 초점을 받을 첫 첨부 — 업로드 칩·드라이브 링크 행의 첫 미리보기 단추.
const UPLOAD_PREVIEW = '[data-testid^="attachment-row-"] button';
const DRIVE_PREVIEW = '[data-testid^="issue-drive-link-"] button[aria-label$=" 미리보기"]';

export function IssueAttachmentLoadError({
  projectKey,
  number,
  containerRef,
}: {
  projectKey: string;
  number: number;
  /** 첨부 칩·드라이브 링크 목록을 함께 담은 영역 — 다시 불러온 첨부를 여기서 찾는다. */
  containerRef: RefObject<HTMLElement | null>;
}) {
  // 목록·뷰어와 같은 쿼리 키라 요청은 한 번만 나간다.
  const q = useIssueAttachments(projectKey, number);
  const driveQ = useIssueDriveLinks(projectKey, number);
  const key = `${projectKey}-${number}`;
  const upload = useListUnavailable(q, key, '첨부를 불러오지 못했습니다');
  const drive = useListUnavailable(driveQ, key, '드라이브 링크를 불러오지 못했습니다');
  const unavailable = [upload.errorProps, drive.errorProps].filter((p) => p !== null);
  // 문구는 끊김이 먼저, 그다음 업로드 첨부 쪽.
  const shown = unavailable.find((p) => p.muted) ?? unavailable[0];
  // 안내가 떠 있는 동안 받지 못했던 쪽 — 한쪽이 먼저 성공해도 초점을 보낼 때까지 기억하고, 안내가 사라지면 지운다(렌더 중 보정).
  const [missed, setMissed] = useState({ upload: false, drive: false });
  const nextMissed = {
    upload: !!shown && (missed.upload || upload.errorProps !== null),
    drive: !!shown && (missed.drive || drive.errorProps !== null),
  };
  if (nextMissed.upload !== missed.upload || nextMissed.drive !== missed.drive) setMissed(nextMissed);
  if (!shown) return null;
  // 안내 앞의 빈 목록 안에 칩이 생기고 뒤에는 드롭존이 있어, 기본 순서로는 초점이 불러온 첨부를 지나친다.
  const focusLoaded = () => {
    const find = (selector: string) => containerRef.current?.querySelector<HTMLElement>(selector) ?? null;
    return (nextMissed.upload ? find(UPLOAD_PREVIEW) : null) ?? (nextMissed.drive ? find(DRIVE_PREVIEW) : null);
  };
  return (
    <LoadErrorState
      {...shown}
      queries={unavailable.flatMap((p) => p.queries)}
      // 하나라도 다시 부를 수 있으면 단추를 잠그지 않는다.
      paused={unavailable.every((p) => p.paused)}
      focusAfterRetry={focusLoaded}
      variant="inline"
      testId="issue-attachments-error"
      className="items-start px-0 py-1 text-left"
    />
  );
}
