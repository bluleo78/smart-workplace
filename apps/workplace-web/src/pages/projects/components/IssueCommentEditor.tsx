// 이슈 코멘트 수정칸 — 고치던 글을 localStorage 에 두었다가, 다시 「수정」을 열면 안내 줄로 권한다(WP-3472, 본문 편집 WP-3480 과 같은 규칙).
// 저장소 = [답하지 않은 초안들…, 지금 편집 글]. 등록된 글 그대로인 편집 글은 저장소에 두지 않는다.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { DraftRestoreBanner } from '@/components/issue/DraftRestoreBanner';
import { bodyToDoc, serializeToBody } from '@/components/mentions/mentionSerialize';
import { RichInput, type RichInputHandle } from '@/components/mentions/RichInput';
import type { MentionCandidate, MentionUser } from '@/components/mentions/types';

import { uploadIssueImage } from '../../../api/issueImages';
import { useCommentDraftOwner } from '../../../hooks/useCommentDraftOwner';
import {
  type CommentDraftEntry,
  draftEntryOf,
  editCommentDraftKey,
  getCommentDraftGeneration,
  readCommentDrafts,
  remainderAfterSent,
  writeCommentDrafts,
} from '../../../lib/issueCommentDraft';
import { isSameBody } from '../../../lib/issueDraft';
import { commentOverLimitMessage, ISSUE_BODY_MAX_LENGTH } from '../../../lib/validations/issue';
import type { IssueCommentResponse } from '../../../types/issue';

type IssueCommentEditorProps = {
  comment: IssueCommentResponse;
  projectKey: string;
  issueNumber: number;
  /** 본문 <@id> → 이름 역매핑(처음 편집칸의 멘션 칩). */
  mentionUsers: MentionUser[];
  /** @ 자동완성 후보. */
  mentionCandidates: MentionCandidate[];
  /** 저장 — 실패는 reject(편집칸과 초안을 그대로 둔다). */
  onSave: (body: string) => Promise<void>;
  onCancel: () => void;
};

/** 앞뒤 공백을 뺀 글이 같은가 — 원본(b)의 \r\n 은 \n 과 같게 본다(본문 편집과 같은 규칙). */
const isSame = (a: string, b: string) => isSameBody(a.trim(), b.trim());

/** 편집칸이 원문을 읽었다가 손대지 않고 다시 쓴 모양 — 빈 줄·이미지 등으로 원문과 글자가 달라져도 「안 고친 글」로 본다. */
const normalized = (body: string, mentions: MentionUser[]) => serializeToBody(bodyToDoc(body, mentions, { images: true }));

/** 초안 키(사용자·워크스페이스·코멘트)가 바뀌면 편집칸을 새로 만든다 — 쓰던 글이 다른 사람·코멘트에 넘어가지 않게. */
export function IssueCommentEditor(props: IssueCommentEditorProps) {
  const owner = useCommentDraftOwner();
  const draftKey = owner ? editCommentDraftKey(owner, props.projectKey, props.issueNumber, props.comment.id) : null;
  return <DraftCommentEditor key={draftKey ?? props.comment.id} draftKey={draftKey} {...props} />;
}

/** 키 하나에 묶인 수정칸. */
function DraftCommentEditor({
  draftKey,
  comment,
  projectKey,
  mentionUsers,
  mentionCandidates,
  onSave,
  onCancel,
}: IssueCommentEditorProps & { draftKey: string | null }) {
  // 이 편집을 시작한 글 — 편집 중 comment.body 가 바뀌어도(다시 조회) 손대지 않은 글은 내 글로 치지 않는다.
  const currentText = useMemo(() => normalized(comment.body, mentionUsers), [comment.body, mentionUsers]);
  const [startText] = useState(currentText);
  // 사용자가 쓴, 남겨야 하는 글인가.
  const isMine = useCallback(
    (text: string) =>
      text.trim() !== '' && !isSame(text, comment.body) && !isSame(text, currentText) && !isSame(text, startText),
    [comment.body, currentText, startText],
  );

  // 마운트 때의 삭제 횟수 — 로그아웃 정리 뒤에도 떠 있는 칸이 초안을 되살리지 않게 쓰기 전마다 견준다.
  const [generation] = useState(getCommentDraftGeneration);
  // 권할 초안 — 빈 글·등록된 글과 같은 것·중복은 걸러 낸다.
  const [initialWaiting] = useState(() =>
    (draftKey ? readCommentDrafts(draftKey) : []).filter(
      (entry, i, all) => isMine(entry.text) && all.findIndex((other) => isSame(other.text, entry.text)) === i,
    ),
  );
  const [waiting, setWaiting] = useState<CommentDraftEntry[]>(initialWaiting);
  // 저장 응답 전에 떠났다 돌아온 사이 그 글이 등록되면, 다시 조회된 comment.body 와 같아져 더는 권하지 않는다.
  const pending = useMemo(() => waiting.filter((entry) => isMine(entry.text)), [waiting, isMine]);
  // 편집칸에 처음 넣을 글. n 을 올리면 RichInput 을 이 글로 다시 만든다. restored: 초안을 불러온 것인가.
  const [seed, setSeed] = useState(() => ({ n: 0, body: comment.body, mentions: mentionUsers, restored: false }));
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<RichInputHandle>(null);
  // 지금 편집칸의 원문.
  const liveBodyRef = useRef(startText);
  // 취소하거나 저장에 성공한 뒤에는 이 칸이 초안을 더 쓰지 않는다(조합 끝에 늦게 오는 알림 포함).
  const closedRef = useRef(false);

  /** 초안 쓰기 — 키가 없거나, 마운트 뒤 로그아웃 정리가 있었으면 쓰지 않는다. */
  const store = useCallback(
    (entries: CommentDraftEntry[]) => {
      if (draftKey && getCommentDraftGeneration() === generation) writeCommentDrafts(draftKey, entries);
    },
    [draftKey, generation],
  );
  // 걸러낸 목록으로 저장소도 맞춘다 — 이때부터 저장소와 안내 줄이 같은 글을 가리킨다.
  useEffect(() => store(initialWaiting), [store, initialWaiting]);

  /** 편집칸의 글을 초안 한 건으로 — 남길 것이 없으면 null. */
  const mineEntry = () =>
    isMine(liveBodyRef.current) ? draftEntryOf(liveBodyRef.current, () => inputRef.current?.mentionUsers() ?? []) : null;
  /** 기다리는 초안들 뒤에 편집 글을 둔다. */
  const persist = (list: CommentDraftEntry[], mine: CommentDraftEntry | null) => store(mine ? [...list, mine] : list);

  const handleBodyChange = (body: string) => {
    liveBodyRef.current = body;
    if (!closedRef.current) persist(pending, mineEntry());
  };

  // 불러오기 — 맨 앞 초안으로 편집칸을 다시 만든다. 편집칸에 쓴 글이 있으면 기다리는 초안의 맨 뒤로 보낸다.
  // 업로드·저장 중에는 막는다 — 다시 만들면 올리던 이미지가 사라지고, 저장이 겹칠 수 있다.
  const restore = () => {
    const [entry, ...rest] = pending;
    if (uploading || saving || !entry) return;
    const mine = pending.some((p) => isSame(p.text, liveBodyRef.current)) ? null : mineEntry();
    const next = mine ? [...rest, mine] : rest;
    setWaiting(next);
    // 새 편집칸은 처음 글에 onBodyChange 를 부르지 않으므로 여기서 바로 쓴다.
    persist(next, entry);
    liveBodyRef.current = entry.text;
    setUploading(false);
    setSeed((prev) => ({
      n: prev.n + 1,
      body: entry.text,
      mentions: [...mentionUsers, ...entry.mentions],
      restored: true,
    }));
  };

  // 버리기 — 맨 앞 초안만. 편집 글은 그대로 둔다.
  const discard = () => {
    const rest = pending.slice(1);
    setWaiting(rest);
    persist(rest, mineEntry());
  };

  // 취소·Esc — 편집 글은 버리고 답하지 않은 초안은 남긴다.
  const cancel = () => {
    closedRef.current = true;
    store(pending);
    onCancel();
  };

  const handleSubmit = async (body: string): Promise<void> => {
    // 불러온 글을 등록된 글로 되돌렸으면 바뀐 것이 없다.
    if (seed.restored && isSame(body, comment.body)) {
      cancel();
      return;
    }
    setSaving(true);
    try {
      await onSave(body);
      closedRef.current = true;
    } finally {
      setSaving(false);
    }
    // 화면에서 내려갔어도 저장된 글은 초안에서 지운다. 들고 있는 목록이 아니라 지금 저장소를 고친다.
    // 보낸 뒤 이어 쓴 글은 코멘트 전체를 담은 글이라 나머지만 남기지 않고 그대로 둔다.
    if (draftKey) store(readCommentDrafts(draftKey).filter((entry) => remainderAfterSent(entry.text, body) !== ''));
  };

  return (
    <div className="space-y-2">
      {pending.length > 0 && (
        <DraftRestoreBanner
          // 둘 이상이면 개수를 알린다 — 하나를 버려도 같은 줄이 남아 눌리지 않은 것처럼 보이지 않게(본문 편집과 같다).
          message={pending.length > 1 ? `작성 중이던 내용이 ${pending.length}개 있습니다` : '작성 중이던 내용이 있습니다'}
          onRestore={restore}
          onDiscard={discard}
          restoreDisabled={uploading || saving}
          testIdPrefix="issue-comment-draft"
        />
      )}
      <RichInput
        key={seed.n}
        ref={inputRef}
        ariaLabel="코멘트 수정"
        // 코멘트 수정칸도 본문 글자 크기(WP-2269).
        bodyText
        members={mentionCandidates}
        initialBody={seed.body}
        initialMentions={seed.mentions}
        // 불러온 글은 편집칸에겐 처음 글이라, 알리지 않으면 「변경 없음」으로 닫혀 글이 버려진다.
        changedOutsideBody={seed.restored && !isSame(seed.body, comment.body)}
        onBodyChange={handleBodyChange}
        onUploadingChange={setUploading}
        onSubmit={handleSubmit}
        onCancel={cancel}
        submitLabel="저장"
        // 내용을 비우면 「저장」을 막는다 — 활성인데 눌러도 아무 반응이 없었다(WP-1552). 새 코멘트 입력과 같은 규칙.
        disableWhenEmpty
        maxLength={ISSUE_BODY_MAX_LENGTH}
        overLimitMessage={commentOverLimitMessage}
        autoFocus
        inputTestId="issue-comment-edit-input"
        submitTestId="issue-comment-edit-save"
        cancelTestId="issue-comment-edit-cancel"
        // WP-362: 기존 이미지는 원래 자리에 썸네일로 복원되고, 새로 붙여넣을 수도 있다.
        imageUpload={(file) => uploadIssueImage(projectKey, file)}
      />
    </div>
  );
}
