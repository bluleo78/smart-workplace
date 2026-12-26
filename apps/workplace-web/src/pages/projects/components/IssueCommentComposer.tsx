// 이슈 신규 코멘트 작성창 — IssueCommentList 에서 분리(WP-196).
// 왜: 데스크톱은 활동 탭(코멘트 목록 아래)에, 모바일은 화면 하단 고정 줄에 같은 작성창을 둔다.
// #785: 이슈 채팅과 동일한 RichInput + 공용 멘션 파이프라인 — @ 자동완성 지원.
// WP-3472: 등록하지 않은 글은 localStorage 에 두었다가 화면을 떠났다 돌아오면 되살린다(배너·확인창 없음, 초점·스크롤은 건드리지 않음).

import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { RichInput, type RichInputHandle } from '@/components/mentions/RichInput';
import type { MentionCandidate } from '@/components/mentions/types';

import { uploadIssueImage } from '../../../api/issueImages';
import { useCreateComment } from '../../../hooks/queries/useIssueComments';
import { useProjectMembers } from '../../../hooks/queries/useProjectMembers';
import { useCommentDraftOwner } from '../../../hooks/useCommentDraftOwner';
import { useComposerDraft } from '../../../hooks/useComposerDraft';
import { useUnsavedChangesWarning } from '../../../hooks/useUnsavedChangesWarning';
import { handleApiError } from '../../../lib/api-error';
import { newCommentDraftKey } from '../../../lib/issueCommentDraft';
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

/** 키 하나에 묶인 작성칸 — 초안 되살리기·저장·전송 중 표시는 useComposerDraft 가 맡는다. */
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

  const inputRef = useRef<RichInputHandle>(null);
  const { seed, sending, locked, onBodyChange, send } = useComposerDraft(draftKey, inputRef);
  // 마지막 onChange 때 글이 있었는지. 입력칸을 다시 만들면(seed.n) 옛 값이라 버리고 새로 넣은 글로 판단한다.
  const [typed, setTyped] = useState<{ n: number; hasText: boolean } | null>(null);

  // 새로고침 시 작성 중이던 코멘트 유실 방지 (#620) — onChange 의 현재 본문이 비었는지로 판단한다.
  // 제출 성공 뒤 비워지면(clearOnSubmit) false, 전송 중 이어 쓴 글자가 남으면(WP-1923) true 로 맞는다.
  // 되살린 초기 글에는 onChange 가 오지 않으므로 초깃값으로 알려야 경고가 빠지지 않는다.
  const hasDraft = typed?.n === seed.n ? typed.hasText : seed.body.trim() !== '';
  useUnsavedChangesWarning(hasDraft);

  const handleDraftChange = ({ isEmpty }: { isEmpty: boolean }) => {
    setTyped({ n: seed.n, hasText: !isEmpty });
  };

  // 제출 → API 호출 → 성공 시 clearOnSubmit 이 입력창을 비움 + 토스트, 실패 시 입력 보존(reject) + 공통 에러 핸들러.
  const handleSubmit = async (body: string): Promise<void> => {
    try {
      const created = await send(body, () => create.mutateAsync({ body }));
      onPosted?.(created.id);
      onBodyPosted?.(body);
      toast.success('코멘트를 작성했습니다');
    } catch (e) {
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
        onBodyChange={onBodyChange}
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
