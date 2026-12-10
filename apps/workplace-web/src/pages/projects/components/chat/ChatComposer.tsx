// chat 메시지 작성 폼 — RichInput 래퍼 + 파일/드라이브 첨부. (#358)
// 한 줄 레이아웃 [＋] [입력] [보내기] + 이미지 붙여넣기·파일 드롭(WP-235) — 메시징 MessageComposer 와 같은 구성.
// Enter=전송(모바일 터치 셸은 줄바꿈 — lib/submitEnter), Shift+Enter=줄바꿈, @=멘션. 전송 후 비우고 포커스 유지.
// WP-2597: 전송 성공/실패를 sr-only 라이브 영역(SendResultLiveRegion)으로 화면 낭독기에 알린다.

import { useState } from 'react';

import { chatApi } from '@/api/chat';
import { ComposerAttachmentChips } from '@/components/chat/ComposerAttachmentChips';
import { ComposerAttachMenu } from '@/components/chat/ComposerAttachMenu';
import { ComposerDropOverlay } from '@/components/chat/ComposerDropOverlay';
import { type SendResult,SendResultLiveRegion } from '@/components/chat/SendResultLiveRegion';
import { chatOverLimitMessage } from '@/components/mentions/chatFormatting';
import { convertPlaintextMentions } from '@/components/mentions/mentionSerialize';
import { RichInput } from '@/components/mentions/RichInput';
import type { MentionCandidate } from '@/components/mentions/types';
import { useAttachmentDraft } from '@/hooks/useAttachmentDraft';
import { useComposerFileDrop } from '@/hooks/useComposerFileDrop';
import { useIsTouchShell } from '@/hooks/useIsTouchShell';
import { MAX_ATTACHMENTS_PER_MESSAGE } from '@/lib/attachmentLimits';
import { MESSAGE_PLACEHOLDER } from '@/lib/submitEnter';

interface ChatComposerProps {
  threadId: number;
  // @ 후보·평문 @이름 변환 대상 — 이슈챗은 참여자 + 프로젝트 AI(WP-1492).
  members: MentionCandidate[];
  // Promise 를 반환하면 RichInput 이 성공(resolve) 시에만 입력창을 비운다 — 전송 실패 시 입력 보존(#123).
  onSubmit: (
    body: string,
    fileIds: number[],
    driveFileIds: number[],
  ) => void | Promise<unknown>;
  // 입력 중일 때마다 호출 (타이핑 송신). 호출처에서 throttle.
  onTyping?: () => void;
  // 마운트 시 입력창에 포커스(드로워로 채팅을 연 직후 바로 입력하도록).
  autoFocus?: boolean;
  // 포커스 요청 번호 — 0 보다 크면(마운트 포함) 입력창에 포커스하고 onFocusRequestDone 을 부른다(개인 작업 「채팅으로 이동」, WP-1372). RichInput 으로 그대로 넘긴다.
  focusRequest?: number;
  onFocusRequestDone?: () => void;
  // 지정되면 기본 안내 대신 이 문구를 placeholder 로 쓴다 — 멘션 없이도 답하는 담당 AI 안내(짧은 한 줄, WP-1377·WP-1499).
  // 짧은 한 줄이라 기본 placeholder 처럼 높이를 차지하지 않는다(두 줄 높이 확보용 CSS 는 WP-1499 에서 없앴다).
  placeholder?: string;
}

export function ChatComposer({ threadId, members, onSubmit, onTyping, autoFocus, focusRequest, onFocusRequestDone, placeholder }: ChatComposerProps) {
  const {
    pending,
    pendingDrive,
    uploading,
    personalSpaceId,
    spacesResolved,
    onFiles,
    removeFile,
    removeDrive,
    addDrive,
    commitSent,
    hasAny,
    fileIds,
    driveFileIds,
  } = useAttachmentDraft((files) => chatApi.uploadAttachments(threadId, files), { rejectOversize: true, maxFiles: MAX_ATTACHMENTS_PER_MESSAGE });
  // 입력창 영역 파일 드롭 → 사전 업로드(WP-235).
  const { isDragging, dropProps } = useComposerFileDrop(onFiles);
  // 터치 셸은 Enter 가 줄바꿈이라(가상 키보드, M4) Shift+Enter 안내가 맞지 않는다 — 팀 채팅과 같은 문구.
  // 판정은 isSubmitEnter 와 같은 터치 셸 기준(안내 문구와 실제 키 동작이 어긋나지 않게). 그 밖은 RichInput 기본 문구.
  // TipTap 은 에디터 생성 시점의 placeholder 를 쓰므로 마운트 시 값이 적용된다.
  const touchShell = useIsTouchShell();
  // 전송 결과 공지 상태 — seq 는 같은 결과가 연속돼도 재공지되도록 매 전송마다 1 씩 올린다.
  const [sendResult, setSendResult] = useState<SendResult>(null);
  const announce = (kind: 'sent' | 'failed') => setSendResult((prev) => ({ kind, seq: (prev?.seq ?? 0) + 1 }));

  // #366: 자동완성 없이 평문으로 @에이전트 를 타이핑한 경우에도 <@id> 로 변환해 AI 트리거가 누락되지 않게 한다.
  const handleSubmit = async (body: string): Promise<void> => {
    const converted = convertPlaintextMentions(body, members);
    if (!converted.trim() && !hasAny) return;
    try {
      await onSubmit(converted, fileIds, driveFileIds);
    } catch (error) {
      // 실패는 전송 훅(onError)의 오류 토스트도 함께 뜬다 — 토스트는 서버 사유를 polite 로, 이 alert 는 실패 사실을 즉시 알린다(이슈 기대가 role=alert).
      announce('failed');
      // 반드시 다시 던진다 — RichInput 이 실패를 보고 입력을 보존한다(#123).
      throw error;
    }
    announce('sent');
    // 성공 경로에서만 도달(실패면 throw 로 초안 유지). 이 render 의 id 가 곧 보낸 목록이라 전송 중 붙인 첨부는 남는다(WP-1868).
    commitSent(fileIds, driveFileIds);
  };

  return (
    <div className="relative border-t p-3" data-testid="chat-composer" {...dropProps}>
      {isDragging && <ComposerDropOverlay />}
      <SendResultLiveRegion result={sendResult} testIdPrefix="chat-composer" />
      <ComposerAttachmentChips
        testIdPrefix="chat-composer"
        pending={pending}
        pendingDrive={pendingDrive}
        onRemoveFile={removeFile}
        onRemoveDrive={removeDrive}
      />
      <RichInput
        ariaLabel="채팅 메시지 작성"
        members={members}
        onSubmit={handleSubmit}
        onChange={onTyping}
        clearOnSubmit
        placeholder={placeholder ?? (touchShell ? MESSAGE_PLACEHOLDER : undefined)}
        autoFocus={autoFocus}
        focusRequest={focusRequest}
        onFocusRequestDone={onFocusRequestDone}
        allowEmptySubmit={hasAny}
        disableWhenEmpty
        submitLabel={uploading ? '업로드 중…' : '보내기'}
        submitDisabled={uploading}
        // 서식 기호까지 센 저장 본문(마크다운) 기준 — 서버 상한과 같은 기준이다(WP-101).
        maxLength={4000}
        overLimitMessage={chatOverLimitMessage}
        inlineSubmit
        // 서식 입력(WP-101) — 「Aa」 로 여닫는 서식 도구 줄 + 단축키·마크다운 입력 규칙.
        formatting
        onFiles={onFiles}
        leftActions={
          <ComposerAttachMenu
            testIdPrefix="chat-composer"
            onFiles={onFiles}
            personalSpaceId={personalSpaceId}
            spacesResolved={spacesResolved}
            onAddDrive={addDrive}
          />
        }
        inputTestId="chat-composer-input"
        submitTestId="chat-composer-submit"
      />
    </div>
  );
}
