// 작성칸의 로컬 초안 규칙(WP-3472) — 되살리기·저장·전송 중 표시를 코멘트 작성칸과 채팅 작성칸이 같이 쓴다(WP-3687).

import { type RefObject, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { RichInputHandle } from '@/components/mentions/RichInput';
import type { MentionUser } from '@/components/mentions/types';

import {
  beginCommentSend,
  draftEntryOf,
  getCommentDraftGeneration,
  isCommentSending,
  readCommentDrafts,
  remainderAfterSent,
  subscribeCommentSend,
  writeCommentDrafts,
} from '../lib/issueCommentDraft';

export interface ComposerDraft {
  /** RichInput 에 처음 넣을 글. key={seed.n}, initialBody={seed.body}, initialMentions={seed.mentions} 로 넘긴다. */
  seed: { n: number; body: string; mentions: MentionUser[] };
  /** 이 키의 전송이 아직 안 끝났다(다른 칸의 전송 포함). */
  sending: boolean;
  /** 앞 칸의 전송이 끝날 때까지 이 칸을 통째로 잠근다. */
  locked: boolean;
  /** RichInput 의 onBodyChange 로 넘긴다. */
  onBodyChange: (body: string) => void;
  /** 전송을 감싼다 — 성공하면 저장된 초안에서 보낸 글(body)을 덜어 내고, 실패하면 남기고 그대로 다시 던진다. */
  send: <T>(body: string, run: () => Promise<T>) => Promise<T>;
}

/**
 * 초안 키 하나에 묶인 작성칸의 상태. 초안은 마운트 때 한 번만 읽으므로, 키가 바뀌면 부르는 컴포넌트를 key 로 다시 만든다.
 * draftKey 가 null 이면 저장도 전송 표시도 하지 않는다. 입력칸을 다른 글로 다시 만들면 seed.n 이 바뀐다.
 */
export function useComposerDraft(
  draftKey: string | null,
  inputRef: RefObject<RichInputHandle | null>,
): ComposerDraft {
  // 마운트 때의 삭제 횟수 — 로그아웃 정리 뒤에도 떠 있는 칸이 초안을 되살리지 않게 쓰기 전마다 견준다.
  const [generation] = useState(getCommentDraftGeneration);
  // 이 칸의 전송을 다른 칸의 전송과 가르는 표식.
  const [sender] = useState(() => Symbol('composer'));
  // RichInput 에 처음 넣을 글. n 을 올리면 RichInput 을 이 글로 다시 만든다.
  const [seed, setSeed] = useState(() => {
    const draft = draftKey ? readCommentDrafts(draftKey)[0] : undefined;
    return { n: 0, body: draft?.text ?? '', mentions: draft?.mentions ?? [] };
  });
  // 마지막으로 입력칸에 넣으라고 한 멘션 — 입력칸이 아직 안 떴을 때 대신 쓴다.
  const seedMentionsRef = useRef(seed.mentions);
  // 입력칸에 넣은 멘션들 — 초안에 함께 담을 때만 읽는다. 입력칸이 늦게 뜨는 사이에 다시 만들어도 멘션 이름을 잃지 않는다.
  const editorMentions = useCallback(() => inputRef.current?.mentionUsers() ?? seedMentionsRef.current, [inputRef]);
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

  // 떠났다 돌아온 사이에도 앞 전송이 안 끝났는지(중복 전송 방지).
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

  // 입력칸을 다른 글로 다시 만든다 — 앞 전송이 끝나 「이미 보낸 글」을 걷어 낼 때. 초점은 당기지 않는다.
  const reseed = useCallback((body: string, mentions: MentionUser[]) => {
    liveBodyRef.current = body;
    seedMentionsRef.current = mentions;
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

  const onBodyChange = (body: string) => {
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

  const send = async <T>(body: string, run: () => Promise<T>): Promise<T> => {
    if (!draftKey) return run();
    // 되살린 글은 편집기를 거치며 다른 표기로 보내질 수 있다(`* a` → `- a`). 보낸 글을 덜어 낼 수 있게 초안을 보내는 표기로 맞춘다.
    if (remainderAfterSent(liveBodyRef.current, body) === null) onBodyChange(body);
    const endSend = beginCommentSend(draftKey, body, sender);
    try {
      const result = await run();
      // 초안부터 고치고 끝났다고 알린다 — 알림을 받고 다시 만든 칸에서 떠나도 저장된 글이 맞게 남는다.
      settleDraft(body);
      sentBodyRef.current = body;
      endSend(true);
      return result;
    } catch (e) {
      // 이미 성공으로 끝냈으면 두 번째 호출은 무시된다.
      endSend(false);
      throw e;
    }
  };

  return { seed, sending, locked, onBodyChange, send };
}
