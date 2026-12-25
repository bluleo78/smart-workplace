// 이슈 신규 코멘트 작성창 — IssueCommentList 에서 분리(WP-196).
// 왜: 데스크톱은 활동 탭(코멘트 목록 아래)에, 모바일은 화면 하단 고정 줄에 같은 작성창을 둔다.
// #785: 이슈 채팅과 동일한 RichInput + 공용 멘션 파이프라인 — @ 자동완성 지원.
// WP-3472: 등록하지 않은 글은 localStorage 에 두었다가 화면을 떠났다 돌아오면 되살린다(배너·확인창 없음, 초점·스크롤은 건드리지 않음).

import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';

import { RichInput, type RichInputHandle } from '@/components/mentions/RichInput';
import type { MentionCandidate, MentionUser } from '@/components/mentions/types';

import { uploadIssueImage } from '../../../api/issueImages';
import { useCreateComment } from '../../../hooks/queries/useIssueComments';
import { useProjectMembers } from '../../../hooks/queries/useProjectMembers';
import { useCommentDraftOwner } from '../../../hooks/useCommentDraftOwner';
import { useUnsavedChangesWarning } from '../../../hooks/useUnsavedChangesWarning';
import { handleApiError } from '../../../lib/api-error';
import {
  beginCommentSend,
  draftEntryOf,
  getCommentDraftGeneration,
  isCommentSending,
  newCommentDraftKey,
  readCommentDrafts,
  remainderAfterSent,
  subscribeCommentSend,
  writeCommentDrafts,
} from '../../../lib/issueCommentDraft';
import { commentOverLimitMessage, ISSUE_BODY_MAX_LENGTH } from '../../../lib/validations/issue';

type IssueCommentComposerProps = {
  projectKey: string;
  issueNumber: number;
  issueId: number;
  /** RichInput 에디터 최대 높이 — 모바일 하단은 정확히 4줄. 미지정 시 RichInput 기본. */
  editorMaxHeightClass?: string;
  /** 에디터 옆 아이콘 전송 버튼 한 줄 레이아웃(모바일 하단, 전송 탭이 키보드를 내리지 않음). RichInput 으로 그대로 전달. */
  inlineSubmit?: boolean;
  /** 작성에 성공한 코멘트 id — 모바일 하단 작성창은 이것으로 목록의 새 코멘트까지 스크롤한다(WP-1016). */
  onPosted?: (commentId: number) => void;
  /** 작성에 성공한 코멘트 본문 — 이슈 상세의 워크플로우 배너가 「방금 쓴 글을 답으로 보내기」에 쓴다(WP-1989). */
  onBodyPosted?: (body: string) => void;
};

/** 초안 키(사용자·워크스페이스·이슈)가 바뀌면 입력칸을 새로 만든다 — 쓰던 글이 다른 이슈·사람의 칸에 넘어가지 않게(WP-3472). */
export function IssueCommentComposer(props: IssueCommentComposerProps) {
  const owner = useCommentDraftOwner();
  const draftKey = owner ? newCommentDraftKey(owner, props.projectKey, props.issueNumber) : null;
  return <DraftCommentComposer key={draftKey ?? `${props.projectKey}:${props.issueNumber}`} draftKey={draftKey} {...props} />;
}

/** 키 하나에 묶인 작성칸 — 초안 되살리기·저장·전송 중 표시를 맡는다. */
function DraftCommentComposer({
  draftKey,
  projectKey,
  issueNumber,
  issueId,
  editorMaxHeightClass,
  inlineSubmit,
  onPosted,
  onBodyPosted,
}: IssueCommentComposerProps & { draftKey: string | null }) {
  const create = useCreateComment(projectKey, issueNumber, issueId);

  // 프로젝트 멤버 = RichInput @ 자동완성 후보(목록 쪽 역매핑과 같은 쿼리 캐시 공유).
  const membersQuery = useProjectMembers(projectKey);
  const mentionCandidates: MentionCandidate[] = membersQuery.data ?? [];

  // 마운트 때의 삭제 횟수 — 로그아웃 정리 뒤에도 떠 있는 칸이 초안을 되살리지 않게 쓰기 전마다 견준다.
  const [generation] = useState(getCommentDraftGeneration);
  // 이 칸의 전송을 다른 칸의 전송과 가르는 표식.
  const [sender] = useState(() => Symbol('comment-composer'));
  // RichInput 에 처음 넣을 글. n 을 올리면 RichInput 을 이 글로 다시 만든다.
  const [seed, setSeed] = useState(() => {
    const draft = draftKey ? readCommentDrafts(draftKey)[0] : undefined;
    return { n: 0, body: draft?.text ?? '', mentions: draft?.mentions ?? [] };
  });
  const inputRef = useRef<RichInputHandle>(null);
  // 입력칸에 넣은 멘션들 — 초안에 함께 담을 때만 읽는다.
  const editorMentions = useCallback(() => inputRef.current?.mentionUsers() ?? [], []);
  // 지금 입력칸의 원문 — 저장에 실패해도 「보낸 뒤 남길 글」을 가릴 수 있게 따로 들고 있다.
  const liveBodyRef = useRef(seed.body);
  // 이 칸에서 보내 성공했지만 입력칸이 아직 지우지 않은 글 — 한글 조합 중이면 RichInput 이 조합 끝까지 지우기를 미룬다.
  const sentBodyRef = useRef<string | null>(null);

  // 화면에서 내려간 뒤에는 초안을 쓰지 않는다 — 편집기는 조금 늦게 파괴돼, 그 사이 성공한 전송이 입력칸을 비우면
  // 새로 뜬 칸의 초안까지 지운다. 내려간 칸의 정리는 settleDraft 가 맡는다.
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 떠났다 돌아온 사이에도 앞 전송이 안 끝났으면 「작성」을 막는다(중복 등록 방지).
  const subscribeSending = useCallback(
    (onChange: () => void) => (draftKey ? subscribeCommentSend(draftKey, onChange) : () => {}),
    [draftKey],
  );
  const sending = useSyncExternalStore(subscribeSending, () => draftKey != null && isCommentSending(draftKey));
  // 앞 전송이 안 끝난 사이에 돌아온 칸은 결과가 올 때까지 통째로 잠근다 — 그 사이 입력·이미지 업로드를 받으면, 성공 때 칸을
  // 다시 만들며 조합 중인 글자·올리던 이미지를 잃거나 새로 쓴 글의 앞부분을 보낸 글로 알고 깎는다.
  // 자기가 보내는 중에는 잠그지 않는다(이어 쓸 수 있어야 한다, WP-1923) — 그래서 마운트 때 이미 전송 중이었는지로 가르고,
  // 앞 전송이 끝나면 그 표시를 내린다. 남겨 두면 이 칸의 다음 전송 때도 잠긴다.
  const [locked, setLocked] = useState(() => draftKey != null && isCommentSending(draftKey));
  if (locked && !sending) setLocked(false);

  // 새로고침 시 작성 중이던 코멘트 유실 방지 (#620) — onChange 의 현재 본문이 비었는지로 판단한다.
  // 제출 성공 뒤 비워지면(clearOnSubmit) false, 전송 중 이어 쓴 글자가 남으면(WP-1923) true 로 맞는다.
  // 되살린 초기 글에는 onChange 가 오지 않으므로 초깃값으로 알려야 경고가 빠지지 않는다.
  const [hasDraft, setHasDraft] = useState(() => seed.body.trim() !== '');
  useUnsavedChangesWarning(hasDraft);

  const handleDraftChange = ({ isEmpty }: { isEmpty: boolean }) => {
    setHasDraft(!isEmpty);
  };

  // 입력칸을 다른 글로 다시 만든다 — 앞 전송이 끝나 「이미 보낸 글」을 걷어 낼 때. 초점은 당기지 않는다.
  const reseed = useCallback((body: string, mentions: MentionUser[]) => {
    liveBodyRef.current = body;
    setHasDraft(body.trim() !== '');
    setSeed((prev) => ({ n: prev.n + 1, body, mentions }));
  }, []);

  // 앞서 떠난 칸의 전송이 성공하면, 여기 되살린 「이미 보낸 글」을 덜어 내고 입력칸을 다시 만든다.
  // 보낸 부분을 고쳤으면(null) 다른 글이므로 그대로 둔다.
  useLayoutEffect(() => {
    if (!draftKey) return;
    const unsubscribe = subscribeCommentSend(draftKey, (result) => {
      if (!result.ok || result.sender === sender) return;
      const rest = remainderAfterSent(liveBodyRef.current, result.sent);
      if (rest === null) return;
      reseed(rest, draftEntryOf(rest, editorMentions).mentions);
    });
    // 그리고 나서 구독하기 전에 전송이 끝났으면 알림을 놓친다(React 가 화면 반영을 미루면 벌어진다).
    // 성공한 쪽은 알리기 전에 저장소를 고치므로, 저장소와 다르면 저장된 글을 따른다.
    const stored = readCommentDrafts(draftKey)[0];
    if ((stored?.text ?? '') !== liveBodyRef.current) reseed(stored?.text ?? '', stored?.mentions ?? []);
    return unsubscribe;
  }, [draftKey, sender, reseed, editorMentions]);

  /** 지금 이 키에 초안을 써도 되는지 — 키가 없거나, 마운트 뒤 로그아웃 정리가 있었으면 쓰지 않는다. */
  const canStore = (key: string | null): key is string => key != null && getCommentDraftGeneration() === generation;

  /**
   * 입력칸 원문에서 저장할 글 — 보낸 글을 아직 지우지 않은 동안에는 걷어 내고 저장해, 이미 등록한 글이 되살아나지 않게 한다.
   * 입력칸이 지웠거나(직전 원문에서 보낸 글을 뺀 것과 같다) 보낸 부분을 고쳤으면 그때부터는 원문 그대로다.
   */
  const textToStore = (previous: string, body: string): string => {
    const sent = sentBodyRef.current;
    if (sent === null) return body;
    const rest = remainderAfterSent(body, sent);
    if (rest !== null && remainderAfterSent(previous, sent) !== body.trim()) return rest;
    sentBodyRef.current = null;
    return body;
  };

  const handleBodyChange = (body: string) => {
    const text = textToStore(liveBodyRef.current, body);
    liveBodyRef.current = body;
    if (!mountedRef.current || !canStore(draftKey)) return;
    writeCommentDrafts(draftKey, text.trim() ? [draftEntryOf(text, editorMentions)] : []);
  };

  /** 전송에 성공한 글을 저장된 초안에서 덜어 낸다 — 입력칸이 이미 내려갔으면 빈 원문 알림이 오지 않아 직접 고친다. */
  const settleDraft = (sent: string) => {
    if (!canStore(draftKey)) return;
    const stored = readCommentDrafts(draftKey)[0];
    if (!stored) return;
    const rest = remainderAfterSent(stored.text, sent);
    if (rest !== null) writeCommentDrafts(draftKey, rest ? [draftEntryOf(rest, () => stored.mentions)] : []);
  };

  // 제출 → API 호출 → 성공 시 clearOnSubmit 이 입력창을 비움 + 토스트, 실패 시 입력 보존(reject) + 공통 에러 핸들러.
  const handleSubmit = async (body: string): Promise<void> => {
    const endSend = draftKey ? beginCommentSend(draftKey, body, sender) : undefined;
    try {
      const created = await create.mutateAsync({ body });
      // 초안부터 고치고 끝났다고 알린다 — 알림을 받고 다시 만든 칸에서 떠나도 저장된 글이 맞게 남는다.
      settleDraft(body);
      sentBodyRef.current = body;
      endSend?.(true);
      onPosted?.(created.id);
      onBodyPosted?.(body);
      toast.success('코멘트를 작성했습니다');
    } catch (e) {
      // 이미 성공으로 끝냈으면 두 번째 호출은 무시된다.
      endSend?.(false);
      handleApiError(e, '코멘트 작성에 실패했습니다');
      throw e;
    }
  };

  return (
    <div inert={locked} className={locked ? 'cursor-wait opacity-60' : undefined}>
      {/* RichInput — 이슈 채팅(ChatComposer)과 동일한 컴포넌트로 시각 일관성(#310) + 멘션 자동완성(#785) 확보 */}
      <RichInput
        key={seed.n}
        ref={inputRef}
        initialBody={seed.body}
        initialMentions={seed.mentions}
        onBodyChange={handleBodyChange}
        ariaLabel="코멘트 작성"
        // 코멘트 작성칸은 본문 글자 크기를 따른다(WP-2269) — 채팅 입력창은 그대로.
        bodyText
        members={mentionCandidates}
        onSubmit={handleSubmit}
        onChange={handleDraftChange}
        clearOnSubmit
        disableWhenEmpty
        maxLength={ISSUE_BODY_MAX_LENGTH}
        // RichInput 은 입력을 자르지 않고(붙여넣기 유실 방지) 이 안내와 함께 전송만 막는다 — 본문 편집기와 같은 문구.
        overLimitMessage={commentOverLimitMessage}
        placeholder="코멘트를 작성하세요"
        // 전송 중에도 라벨을 바꾸지 않는다 — 보내기 버튼이 스피너로 표시하고, 글자가 바뀌면 버튼 폭이 흔들린다(WP-1860).
        submitLabel="작성"
        submitDisabled={create.isPending || sending}
        inputTestId="issue-comment-input"
        submitTestId="issue-comment-submit"
        editorMaxHeightClass={editorMaxHeightClass}
        inlineSubmit={inlineSubmit}
        // WP-362: 붙여넣기·드롭·버튼 이미지를 입력창 안 커서 자리에 — 본문 이미지와 같은 업로드 API·저장 형식.
        imageUpload={(file) => uploadIssueImage(projectKey, file)}
      />
    </div>
  );
}
