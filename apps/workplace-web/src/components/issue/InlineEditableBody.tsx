// 이슈 본문 인라인 편집 — 팀 이슈 상세 본문과 개인 작업 상세 메모가 함께 쓴다(WP-1374 에서 IssueDetailPage 에서 꺼냄).
// 왜 공용인가: 개인 작업 메모도 팀 이슈 본문과 같은 렌더(마크다운·멘션 칩·본문 이미지)와 같은 편집(원문 편집칸·저장/취소·초안 자동 저장)을
// 써야 두 화면이 어긋나지 않는다. 동작은 옮기기 전과 같다.
// WP-1656: 편집칸은 Textarea 대신 본문 모드 RichInput — 원문(마크다운)을 한 바이트도 바꾸지 않으면서 붙여넣은 이미지를 칸 안에 그림으로 보인다.
import { type KeyboardEvent, type MouseEvent, type Ref, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { uploadIssueImage } from '@/api/issueImages';
import { MarkdownMessage } from '@/components/ai/MarkdownMessage';
import { bodySaveBlock } from '@/components/issue/bodySaveBlock';
import { IssueBodyImage } from '@/components/issue/IssueBodyImage';
import { IssueBodyImageButton } from '@/components/issue/IssueBodyImageButton';
import { IssueEditNotice } from '@/components/issue/IssueEditConflictBanner';
import { issueEditConflictBlockedMessage } from '@/components/issue/issueEditField';
import { issueImageSource } from '@/components/mentions/bodyImageSource';
import { IssueMentionChip } from '@/components/mentions/IssueMentionChip';
import type { RenderMention } from '@/components/mentions/parseMessageSegments';
import { RichInput, type RichInputHandle } from '@/components/mentions/RichInput';
import { type MentionUser, toMentionUser } from '@/components/mentions/types';
import type { EditBarControls } from '@/components/mobile/MobileEditBar';
import { useEditBarControls } from '@/components/mobile/useEditBarControls';
import { Button } from '@/components/ui/button';
import { useProjectMembers } from '@/hooks/queries/useProjectMembers';
import { useAuth } from '@/hooks/useAuth';
import { useLatest } from '@/hooks/useLatest';
import { useRestoreFocusOnExit } from '@/hooks/useRestoreFocusOnExit';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import {
  clearIssueBodyDraft,
  getIssueBodyDraftGeneration,
  type IssueBodyDraftEntry,
  issueBodyDraftKey,
  readIssueBodyDraftEntries,
  writeIssueBodyDraftEntries,
} from '@/lib/issueBodyDraft';
import { isBodyDraftDirty, isSameBody } from '@/lib/issueDraft';
import { cn } from '@/lib/utils';
import { ISSUE_BODY_MAX_LENGTH, issueTextOverLimitMessage } from '@/lib/validations/issue';
import type { FieldConflict } from '@/pages/projects/hooks/useVersionedPatch';

/**
 * 보기 모드 본문("클릭=편집 진입" 래퍼)에서 받은 이벤트가 본문 안 상호작용 요소에서 온 것인지(WP-199).
 * 링크·버튼·이미지(클릭 시 미리보기)는 각자 동작해야 하므로 편집 진입을 하지 않는다.
 * 미리보기 모달은 포털이라 DOM 상 래퍼 밖이지만 React 합성 이벤트는 래퍼까지 전파된다 —
 * 대상이 래퍼 DOM 밖(포털: 모달 본문·오버레이·닫기 버튼)이면 역시 무시한다. 자식마다 전파를 끊는 대신 경계를 한 곳에서 판정한다.
 */
function isFromInteractiveDescendant(e: React.SyntheticEvent<HTMLElement>): boolean {
  const target = e.target as Element;
  if (!e.currentTarget.contains(target)) return true;
  // 래퍼 바깥 조상(페이지 레이아웃의 링크 등)이 걸리지 않게 래퍼 안에서 찾은 요소만 본다.
  const hit = target.closest('a,button,img,[role="dialog"]');
  return hit !== null && e.currentTarget.contains(hit);
}

/**
 * 보기 모드 본문 래퍼와 겹치는 글자 선택(공백만이 아닌)이 있는가(WP-1412).
 * 왜: 본문 글자를 드래그해 고르면 끝(mouseup)에 브라우저가 click 을 내는데, 이를 편집 진입으로 처리하면 선택이 사라지고
 * 편집창으로 바뀌어 복사할 수 없었다. 페이지 다른 곳의 선택은 본문 클릭을 막지 않는다. 공백만 고른 선택은 고른 글자가 없어
 * 선택으로 치지 않는다(줄 링크 메뉴 rowLinkMenuAnchor 와 같은 규칙).
 * 주의: 이미 고른 글자 위를 한 번 누르면 Chrome 은 click 이 끝난 뒤에야 선택을 접는다 — click 시점엔 선택이 남아 있으므로
 * 호출부는 누른 뒤 선택이 바뀌었을 때(드래그로 고름·Shift+클릭으로 넓힘)만 이 판정을 쓴다(selectionChangedSince).
 */
function hasTextSelectionWithin(el: Element): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  if (!selection.getRangeAt(0).intersectsNode(el)) return false;
  return selection.toString().trim() !== '';
}

/** 누른 순간의 선택 양 끝 — Selection 은 살아 있는 객체라 값을 떠 둔다. 선택이 없거나 접혔으면 null(WP-1412). */
type SelectionSnapshot = { anchorNode: Node | null; anchorOffset: number; focusNode: Node | null; focusOffset: number } | null;

/** 지금 선택의 양 끝을 떠 둔다(WP-1412). */
function snapshotSelection(): SelectionSnapshot {
  const s = window.getSelection();
  if (!s || s.isCollapsed || s.rangeCount === 0) return null;
  return { anchorNode: s.anchorNode, anchorOffset: s.anchorOffset, focusNode: s.focusNode, focusOffset: s.focusOffset };
}

/** 누른 뒤 선택이 바뀌었는가(WP-1412) — 드래그로 새로 고르거나 Shift+클릭으로 넓히면 바뀐다. 고른 글자 위를 그냥 누르면 그대로다. */
function selectionChangedSince(before: SelectionSnapshot): boolean {
  const now = snapshotSelection();
  if (before === null || now === null) return before !== now;
  return (
    before.anchorNode !== now.anchorNode ||
    before.anchorOffset !== now.anchorOffset ||
    before.focusNode !== now.focusNode ||
    before.focusOffset !== now.focusOffset
  );
}

/**
 * 더블클릭의 둘째 클릭인가 — 배너 단추는 누를 때마다 다음 초안을 가리켜, 둘째 클릭이 보지 못한 초안까지 처리하므로 무시한다(WP-3480).
 * 키보드로 누르면 detail 이 0 이라 걸리지 않는다.
 */
const isRepeatClick = (e: MouseEvent) => e.detail > 1;
/** 같은 까닭으로 Enter 를 누르고 있을 때의 되풀이 누름도 막는다. */
const ignoreKeyRepeat = (e: KeyboardEvent) => {
  if (e.repeat) e.preventDefault();
};

/** 초안 기준 version 을 지금 편집 기준(draftBaseVersion)으로 따른다는 표시 — baseRef 참고. */
const LIVE = 'live' as const;

/**
 * 되살리려는 초안을 쓴 뒤 본문이 바뀌었는가 — 기준 본문이 있으면 지금 본문과 비교한다(상태·제목 등 다른 필드만 바뀌어 version 이 오른 것은 헛충돌이다).
 * 기준 본문 없이 version 만 있는 초안은 version 비교, 둘 다 없는 옛 평문은 판정하지 않는다.
 */
const entryChanged = (entry: { baseVersion?: number; baseBody?: string }, body: string | null, currentVersion: number | undefined) =>
  entry.baseBody !== undefined
    ? !isSameBody(body ?? '', entry.baseBody)
    : entry.baseVersion !== undefined && currentVersion !== undefined && currentVersion > entry.baseVersion;

/** 감싼 화면이 부르는 동작 — 초안 저장 키(사용자·워크스페이스·이슈) 규칙을 바깥이 몰라도 되게 이 컴포넌트가 맡는다. */
export interface InlineEditableBodyHandle {
  /**
   * 로컬 초안(localStorage, #824)을 지운다 — 「버리고 닫기」 뒤 버린 글이 「작성 중이던 내용」으로 되살아나지 않게(WP-1374).
   * 기본은 지금 편집칸의 글만 버리고 답하지 않은 옛 초안은 남긴다(편집 중이 아니면 할 일이 없다). all 이면 옛 초안까지 모두(작업 삭제, WP-3480).
   */
  discardDraft: (options?: { all?: boolean }) => void;
}

// 본문 인라인 편집 — 표시(prose)와 편집(원문 편집칸 — 본문 모드 RichInput, WP-1656) 토글.
// 무엇을: 본문 영역을 클릭해 편집칸으로 전환, 저장 버튼·Cmd/Ctrl+Enter 저장(blur 저장 없음), Escape 취소. Enter 는 줄바꿈.
// 모바일은 저장/취소 버튼 대신 하단 편집 바(onEditingChange)가 저장 경로(WP-196).
// 빈 본문은 허용(스키마는 max 길이만 제약). 변화 없으면 PATCH 생략.
export function InlineEditableBody({
  body,
  onSave,
  disabled,
  projectKey,
  issueNumber,
  onEditStart,
  onEditingChange,
  hideActions = false,
  mobile = false,
  editLabel = '본문 편집',
  onDirtyChange,
  conflict,
  changedWhileEditing,
  onTakeLatest,
  onOverwrite,
  onRestoreMine,
  onEditEnd,
  currentVersion,
  draftBaseVersion,
  ref,
}: {
  body: string | null;
  // 저장 성공 여부 — false 면 입력을 버리지 않고 편집을 다시 연다(#611 충돌 시 본문 유실 방지).
  onSave: (next: string) => Promise<boolean>;
  disabled: boolean;
  projectKey: string;
  issueNumber: number;
  // 편집 진입 알림 — 호출부가 이 시점의 이슈 version 을 저장 기준으로 고정한다(#611).
  onEditStart?: () => void;
  // 편집 시작/종료 알림 — 편집 중엔 저장·취소 컨트롤을, 끝나면 null(모바일 하단 편집 바, WP-196).
  onEditingChange?: (controls: EditBarControls | null) => void;
  // 모바일 — 저장·취소는 하단 편집 바가 맡으므로 본문 아래 버튼을 숨긴다(이미지 버튼은 유지).
  hideActions?: boolean;
  // 모바일 — 편집 박스의 -mx-3(뷰 모드 박스 정렬용)을 빼서 16px 거터를 지킨다. 넣으면 테두리가 화면 끝 4px 까지 붙었다(디자인 리뷰).
  mobile?: boolean;
  // 보기 영역의 접근성 이름 — 개인 작업 메모는 「메모 편집」(WP-1374). 기본은 팀 이슈 본문의 「본문 편집」.
  editLabel?: string;
  // 고친 채 저장하지 않은 내용이 있는가 알림 — 감싼 모달이 닫기 전에 확인을 묻는 데 쓴다(개인 작업 상세, WP-1374). 사라질 때 false.
  onDirtyChange?: (dirty: boolean) => void;
  // WP-2095 충돌 안내 — 409 로 남이 먼저 저장한 것이 확인된 필드 충돌(없으면 안내 없음).
  conflict?: FieldConflict | null;
  // 편집 중 남이 저장했다(최신 값 보기만 안내).
  changedWhileEditing?: { latest: string } | null;
  // 「최신 본문으로 다시 쓰기」 — 훅이 기준을 최신으로 옮기고 최신 값을 돌려준다. 편집기는 그 전 내 글을 로컬 초안으로 남긴다.
  // 충돌이 없어 돌려줄 최신 값이 없으면 null — 편집칸을 그대로 둔다.
  onTakeLatest?: () => string | null;
  // 덮어쓰기 확인 뒤 — 훅이 기준을 안내에 보인 최신 version 으로 옮긴다. 편집기가 곧바로 지금 입력으로 다시 저장한다.
  onOverwrite?: () => void;
  // 「최신으로 다시 쓰기」 뒤 초안 [불러오기] 로 최신 값과 다른 내 글을 되살렸다 — 호출부가 그 필드의 충돌을 다시 열어
  // 이어지는 저장이 덮어쓰기 확인을 거치게 한다. 인자는 최신 값.
  // null 이면 그렇게 연 충돌을 닫는다 — 이어서 [불러오기] 한 글은 최신 본문 위에 쓴 것이라 덮어쓸 남의 글이 없다(WP-3480).
  onRestoreMine?: (latest: string | null) => void;
  // 편집이 끝났다(취소·저장 성공) — 훅이 기준·충돌을 지우게 알린다.
  onEditEnd?: () => void;
  // 지금 이슈 version — 되살리려는 초안의 기준 version 보다 크면 그 사이 본문이 바뀐 것이다(WP-2095).
  currentVersion?: number;
  // 지금 이 필드의 저장 기준 version(편집 진입 때 고정 — 호출부는 versioned.baseVersion('body')). 초안에 함께 적는다.
  draftBaseVersion?: () => number | undefined;
  // 바깥에서 초안을 지울 때(개인 작업 모달 「버리고 닫기」) — InlineEditableBodyHandle.
  ref?: Ref<InlineEditableBodyHandle>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body ?? '');
  // 기다리는 초안(WP-3480) — 편집에 들어올 때 남아 있던, 배너가 [불러오기] 를 권하는 글들. 비면 배너가 없다.
  // 저장소에는 [기다리는 초안들…, 편집칸의 글] 순서로 둔다 — 새로 친 글이 답하지 않은 옛 초안을 덮어쓰지 않는다.
  const [waitingDrafts, setPending] = useState<IssueBodyDraftEntry[]>([]);
  // 서버 본문과 같아진 글은 권하지도 다시 쓰지도 않는다 — 저장 응답을 기다리는 사이 떠났다 돌아오면, 그 저장이 쓴 글이 여기 남아 있다.
  const pending = useMemo(() => waitingDrafts.filter((e) => !isSameBody(e.text, body)), [waitingDrafts, body]);
  // [불러오기] 때 기다리는 초안 쪽으로 옮긴 편집칸의 글 — 배너가 「방금 쓰던 글」임을 알려, 이미 불러온 옛 초안으로 알고 버리지 않게 한다.
  const [setAside, setSetAside] = useState<IssueBodyDraftEntry | null>(null);
  // 자동 저장은 쓰는 때의 목록을 ref 로 읽는다 — 목록만 바뀐 렌더가 쓰기를 다시 예약하면, 방금 모두 지운 초안(작업 삭제)이
  // 내려가며 되살아난다. 목록을 바꾸는 동작은 모두 저장소를 그 자리에서 맞춘다.
  const pendingRef = useLatest(pending);
  // 이 편집을 시작한 글 — 편집 진입 때의 본문, 「최신으로 다시 쓰기」 뒤에는 그때 받은 최신 값(latest: true).
  // 이 값 그대로인 글은 사용자가 쓴 것이 아니라 초안으로 남기지 않는다(편집 중 남이 저장해 body 가 바뀌어도).
  const startRef = useRef<{ text: string; latest: boolean }>({ text: body ?? '', latest: false });
  // 지금 충돌이 [불러오기] 가 연 것인가 — 충돌 없는 글로 바꿔 불러오면 이것만 닫는다. 저장이 409 로 만난 진짜 충돌은 닫지 않는다.
  const restoredConflictRef = useRef(false);
  // 초안에 적을 저장 기준 하나 — 기준 version(v)과 그때의 본문(b). 초안에 함께 적어, 되살릴 때 본문이 실제로 바뀌었는지(version 만 오른 게 아닌지) 가린다.
  // v 가 LIVE 면 지금 편집 기준(호출부 draftBaseVersion)을 쓰고, 숫자·undefined 면 되살린 내 글이 충돌을 다시 연 동안 지키는 초안의 원래 기준이다.
  // 지키는 기준은 자동 저장·저장 쓰기가 기준을 지금 version 으로 올리지 않게 한다 — 올리면 충돌을 풀지 않고 떠났다 돌아와 [불러오기] 할 때
  // 기준=지금이라 충돌을 열지 않고 남의 글을 확인 없이 덮어쓴다(WP-2095 최종 리뷰). 「원래 기준 없음(undefined)」도 지킬 수 있게 LIVE 를 따로 둔다.
  // 편집 진입·다시 쓰기·덮어쓰기·저장 성공·취소 때 새 기준(resetBase)으로 바꾸고, 되살려 충돌을 다시 열 때 초안의 기준으로 바꾼다.
  const baseRef = useRef<{ v: number | undefined | typeof LIVE; b: string | undefined }>({ v: LIVE, b: undefined });
  const resetBase = (b: string | undefined) => {
    baseRef.current = { v: LIVE, b };
  };
  // 호출부가 인라인 화살표로 넘겨도 자동 저장 디바운스가 부모 리렌더마다 리셋되지 않게 최신 함수를 ref 로 들고 effect 의존성에서 뺀다.
  const draftBaseVersionRef = useLatest(draftBaseVersion);
  // 초안은 쓴 사람(사용자·워크스페이스) 몫 — 같은 기기의 다른 사용자에게 보이지 않게(WP-699).
  const { user, activeTenant } = useAuth();
  const draftKey = issueBodyDraftKey(
    { userId: user?.id ?? 0, tenantId: activeTenant?.tenantId ?? null },
    projectKey,
    issueNumber,
  );

  // 편집에 들어온 때의 로그아웃 횟수 — 그 뒤 로그아웃이 초안을 모두 지웠으면, 들고 있는 글을 다시 쓰지 않는다(WP-699·3455).
  // null 이면 다음 편집 진입까지 초안을 쓰지 않는다(작업을 지웠다).
  const generationRef = useRef<number | null>(getIssueBodyDraftGeneration());
  // 디바운스를 기다리는 초안 쓰기 — 화면이 내려갈 때 남아 있으면 그 자리에서 쓴다. 쓸 것이 없으면 null.
  const scheduledWriteRef = useRef<(() => void) | null>(null);

  // 저장소 쓰기 — 모든 쓰기가 여기를 거친다. 편집에 들어온 뒤 로그아웃이 초안을 지웠거나 작업을 지웠으면 쓰지 않는다.
  const writeStored = useCallback(
    (entries: IssueBodyDraftEntry[]) => {
      if (generationRef.current === getIssueBodyDraftGeneration()) writeIssueBodyDraftEntries(draftKey, entries);
    },
    [draftKey],
  );
  // 초안 저장 — 기다리는 초안들 뒤에 편집칸의 글(남길 것이 없으면 null)을 둔다.
  // 걸려 있던 디바운스 쓰기는 옛 목록을 들고 있으므로 함께 버린다.
  const persist = useCallback(
    (waiting: IssueBodyDraftEntry[], mine: IssueBodyDraftEntry | null) => {
      scheduledWriteRef.current = null;
      writeStored(mine ? [...waiting, mine] : waiting);
    },
    [writeStored],
  );
  // 편집칸의 글을 초안 한 건으로 — 지금 저장 기준을 함께 적는다.
  const entryOf = useCallback(
    (text: string): IssueBodyDraftEntry => {
      const { v, b } = baseRef.current;
      const baseVersion = v === LIVE ? draftBaseVersionRef.current?.() : v;
      return { text, ...(baseVersion !== undefined && { baseVersion }), ...(b !== undefined && { baseBody: b }) };
    },
    [draftBaseVersionRef],
  );
  // 저장소에서 이 글 한 건만 뺀다 — 들고 있는 목록이 아니라 지금 저장소를 고쳐, 그사이 다른 곳에서 바뀐 초안을 덮지 않는다.
  // 디바운스를 기다리는 쓰기는 버리지 않는다(persist 와 다르다).
  const dropStored = (text: string) => {
    const stored = readIssueBodyDraftEntries(draftKey);
    const index = stored.findIndex((e) => e.text === text);
    if (index >= 0) writeStored(stored.filter((_, i) => i !== index));
  };
  // 사용자가 쓴, 남겨야 하는 글인가 — 서버 본문 그대로이거나 이 편집을 시작한 글 그대로면 아니다.
  const isMine = useCallback(
    (text: string) => !isSameBody(text, body) && !isSameBody(text, startRef.current.text),
    [body],
  );

  // 바깥 동작 — 초안 키를 감싼 화면이 다시 만들지 않게 여기서 지운다.
  // 남은 쓰기도 함께 버린다 — 「버리고 닫기」로 내려갈 때 방금 지운 초안이 되살아나지 않게.
  useImperativeHandle(
    ref,
    () => ({
      discardDraft: (options) => {
        if (options?.all) {
          scheduledWriteRef.current = null;
          // 저장 응답을 기다리던 중이면 그 뒤의 정리가 지운 초안을 다시 쓰지 않게, 다음 편집 진입까지 쓰기를 막는다.
          generationRef.current = null;
          setPending([]);
          clearIssueBodyDraft(draftKey);
        } else if (editing) {
          persist(pending, null);
        }
      },
    }),
    [draftKey, editing, pending, persist],
  );

  // 편집칸(본문 모드 RichInput) 핸들 — 「이미지」 버튼이 커서 자리에 이미지를 넣는다(insertImages).
  const richRef = useRef<RichInputHandle | null>(null);
  // 편집칸을 새로 만드는 번호와 그때 넘길 원문 — RichInput 은 원문(initialBody)을 마운트 때 한 번만 읽으므로, 편집 진입·초안 불러오기마다
  // 번호를 올려 새 원문으로 연다. 원문을 draft 가 아니라 이 값으로 넘겨, 키를 누를 때마다 편집칸이 본문 전체를 다시 읽지 않게 한다(PR #1413 리뷰).
  const [editorSeed, setEditorSeed] = useState({ key: 0, body: '' });
  // 편집칸 안에 업로드 중인 이미지(자리표시)가 있는가 — RichInput 이 바뀔 때만 알린다(onUploadingChange). 저장·취소·단축키·모바일 바를 막는다.
  const [uploading, setUploading] = useState(false);
  // WP-885: 본문 상한(5만자) 초과 여부 — 넘으면 서버가 400 으로 돌려보내 토스트만 뜨므로 저장 전에 막고 입력창 아래에 안내한다.
  // 편집칸은 입력을 자르지 않는다(붙여넣기 내용 유실 방지) — 저장만 막는다.
  const overLimit = draft.length > ISSUE_BODY_MAX_LENGTH;

  // 저장 없이 새로고침/탭 닫기로 이탈 시 경고(#823) — 코멘트 작성창(#620)·이슈 생성
  // 다이얼로그와 동일 패턴. beforeunload 만 커버하므로 SPA 내부 네비게이션(사이드바 링크·
  // 뒤로가기)은 아래 localStorage 초안 자동저장(#824)으로 보완한다. 이 경고는 그대로 유지.
  const dirty = isBodyDraftDirty(editing, draft, body);
  useUnsavedChangesWarning(dirty);
  // 감싼 화면에 알린다 — 편집칸이 사라지면(모달째 닫힘·다른 작업으로 바뀜) 고친 내용도 함께 없어지므로 false 로 돌린다.
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // 편집 중 draft 변경을 디바운스(600ms)로 localStorage 에 저장(#824) — 라우터에 의존하지
  // 않으므로 사이드바 링크·뒤로가기·탭 종료·브라우저 크래시까지 전부 커버한다.
  // 주의: draft 가 서버 본문과 같아졌다고 여기서 즉시 지우지 않는다. 정리는 save/cancel/불러오기/버리기 시점에만.
  // 업로드 중엔 새로 쓰지 않는다(WP-1656) — 자리표시는 원문에 실리지 않아(빈 글자) 그대로 쓰면 이미지가 빠진 초안이 남고, 그 초안을 불러오면
  // 이미지가 조용히 사라진다. 마지막 초안을 둔 채 기다렸다가 업로드가 끝나면(uploading=false) 이미지가 든 원문으로 다시 쓴다.
  // 다만 업로드가 시작되는 순간 디바운스를 기다리던 쓰기는 버리지 않고 바로 쓴다(WP-3480) — 버리면 업로드 중에 떠날 때 방금 쓴 글이 사라진다.
  // RichInput 은 자리표시를 넣는 한 번의 처리(onUpdate) 안에서 onUploadingChange, onBodyChange 순으로 동기 호출해 두 상태가 같은 렌더로
  // 묶이므로, 남아 있는 쓰기는 이미지를 넣기 전 글(이미지로 바꾼 고른 글자도 포함)이다.
  useEffect(() => {
    const waitingWrite = scheduledWriteRef.current;
    scheduledWriteRef.current = null;
    if (editing && uploading) waitingWrite?.();
    if (!editing || uploading || !isMine(draft)) return;
    scheduledWriteRef.current = () => persist(pendingRef.current, entryOf(draft));
    // 타이머도 ref 를 거쳐 부른다 — discardDraft 가 ref 를 비우면 걸려 있던 쓰기도 함께 버려진다.
    const timer = window.setTimeout(() => scheduledWriteRef.current?.(), 600);
    return () => window.clearTimeout(timer);
  }, [editing, uploading, draft, pendingRef, isMine, persist, entryOf]);
  // 디바운스 중에 내려가면(다른 이슈로 이동·탭 전환) 타이머만 지워져 방금 쓴 글이 초안에서 빠졌다 — 남은 쓰기를 마저 한다(WP-3455).
  // 저장·취소는 위 effect 가 editing=false 로 다시 돌며 남은 쓰기를 비운 뒤라 해당하지 않는다.
  useEffect(() => () => scheduledWriteRef.current?.(), []);

  // 표시 → 편집 진입. 진입 시 최신 본문으로 draft 초기화하되, 저장된 글 중 서버 본문과
  // 다른 것은 조용히 덮어쓰지 않고 모두 기다리는 초안으로 두어 배너로 안내(다른 사람이 서버 본문을 바꿨을 수 있음).
  // 편집칸을 text 로 새로 만들고 draft 도 그 원문으로 둔다(편집칸은 원문을 마운트 때만 읽는다). 새 편집칸은 업로드 중 이미지가 없으므로
  // 업로드 상태도 푼다(옛 편집칸의 업로드는 그 편집칸과 함께 버려진다). 편집 진입·초안 불러오기·저장 실패 뒤 다시 열기가 같이 쓴다.
  const remountEditor = (text: string) => {
    setDraft(text);
    setEditorSeed((s) => ({ key: s.key + 1, body: text }));
    setUploading(false);
  };
  const enter = () => {
    startRef.current = { text: body ?? '', latest: false };
    restoredConflictRef.current = false;
    resetBase(body ?? '');
    generationRef.current = getIssueBodyDraftGeneration();
    const stored = readIssueBodyDraftEntries(draftKey);
    const waiting = stored.filter((e, i) => !isSameBody(e.text, body) && stored.findIndex((o) => isSameBody(o.text, e.text)) === i);
    setPending(waiting);
    // 걸러낸 목록으로 저장소도 맞춘다 — 이때부터 저장소와 배너가 같은 글을 가리킨다.
    persist(waiting, null);
    remountEditor(body ?? '');
    setEditing(true);
    onEditStart?.();
  };
  // 배너 [불러오기] — 맨 앞 초안을 편집칸에 열고 저장소도 바로 맞춘다. 편집칸에 쓴 글이 있으면 버리지 않고 기다리는 초안의
  // 맨 뒤로 보낸다 — 배너가 남아 다시 누르면 돌아온다.
  // 업로드 중에는 막는다(저장·취소와 같다, PR #1413 리뷰) — 편집칸을 새로 만들면 올리던 이미지가 안내 없이 사라지고 올라간 파일은 어디서도 쓰이지 않는다.
  const restoreDraft = (e: MouseEvent) => {
    const [entry, ...rest] = pending;
    if (isRepeatClick(e) || uploading || !entry) return;
    // 편집칸 글의 기준은 아래에서 기준을 바꾸기 전에 읽는다 — 그 글은 자기 기준을 지닌다.
    const keepMine = isMine(draft) && !pending.some((p) => isSameBody(p.text, draft));
    const mine = keepMine ? entryOf(draft) : null;
    const waiting = mine ? [...rest, mine] : rest;
    // 저장이 409 로 만난 충돌 — 안내가 이미 가장 새 본문과 version 을 쥐고 있어 다시 열지 않는다(다시 열면 더 옛 값으로 바뀐다).
    const saveConflict = restoredConflictRef.current ? null : conflict;
    // 지금 최신 본문 — 저장이 만난 충돌의 값, 없으면 최신으로 다시 쓰는 중에 받은 값이다(body 는 아직 옛 값일 수 있다).
    const received = saveConflict?.latest ?? (startRef.current.latest ? startRef.current.text : null);
    const current = received ?? body ?? '';
    // 그대로 저장하면 남의 글을 덮어쓰는가 — 최신 본문과 다르고, 최신 본문 위에 쓴 글도 아닐 때다.
    // 최신 값을 따로 받았으면 기준 본문을 모르는 글의 version 을 믿을 수 없어(currentVersion 도 옛 값일 수 있다) 바뀐 것으로 본다.
    const changed = (received !== null && entry.baseBody === undefined) || entryChanged(entry, current, currentVersion);
    if (changed && !isSameBody(entry.text, current)) {
      if (!saveConflict) {
        restoredConflictRef.current = true;
        onRestoreMine?.(current);
      }
      baseRef.current = { v: entry.baseVersion, b: entry.baseBody };
    } else {
      // 앞서 되살린 다른 글의 충돌·옛 기준이 남지 않게 지금 편집 기준으로 돌린다.
      if (restoredConflictRef.current) onRestoreMine?.(null);
      restoredConflictRef.current = false;
      resetBase(current);
    }
    setPending(waiting);
    setSetAside(mine);
    persist(waiting, entryOf(entry.text));
    remountEditor(entry.text);
  };
  // 배너 문구 — 둘 이상이면 개수를, 하나뿐인 것이 방금 쓰던 글이면 그 사실을 알린다.
  const bannerText =
    pending.length > 1
      ? `작성 중이던 내용이 ${pending.length}개 있습니다`
      : pending[0] === setAside
        ? '쓰던 글을 따로 남겨 두었습니다'
        : '작성 중이던 내용이 있습니다';
  // 배너 [버리기] — 맨 앞 초안만 버린다. 편집칸의 글은 저장소에도 그대로 둔다.
  const discardDraft = (e: MouseEvent) => {
    const [first, ...rest] = pending;
    if (isRepeatClick(e) || !first) return;
    setPending(rest);
    if (!uploading) {
      persist(rest, isMine(draft) ? entryOf(draft) : null);
      return;
    }
    // 업로드 중에는 편집칸의 글을 새로 쓰지 않는다(이미지가 빠진다, WP-1656) — 저장돼 있는 것에서 버린 초안만 뺀다.
    dropStored(first.text);
  };
  // 저장 — 빈 값 허용, 변화 없으면 무의미 요청 차단. 저장 후 편집칸의 글은 초안에서 지우고, 답하지 않은 초안은 남긴다.
  // next: 저장할 원문 — 단축키(Cmd/Ctrl+Enter)는 편집칸이 지금 원문을 넘기고, 버튼·모바일 바는 draft(편집칸이 알린 원문)를 쓴다. 둘은 같다.
  // force: 덮어쓰기 확인을 거친 저장 — 충돌 막기를 지난다(공개 시그니처 save(next?) 는 force 없이 막힌다).
  const saveInternal = async (next: string, force: boolean) => {
    // 충돌 안내가 떠 있으면 저장하지 않는다 — 단추·단축키·모바일 바가 같은 경로다. 편집은 그대로 두고, 덮어쓰기는 안내의 확인 창으로만 한다.
    if (conflict && !force) {
      toast.error(issueEditConflictBlockedMessage('body'));
      return;
    }
    // 업로드 중 이미지(자리표시)는 원문에 실리지 않으므로 그대로 저장하면 이미지가 빠진다 — 단축키·버튼·모바일 바 공통으로 막는다.
    // 단축키(Cmd/Ctrl+Enter)·모바일 하단 바 저장도 같은 경로라 여기서 한 번에 막는다(WP-885). overwrite 도 같은 판정(bodySaveBlock)을 쓴다.
    const block = bodySaveBlock(next, { uploading, body });
    if (block === 'uploading' || block === 'too-long') return;
    if (block === 'pending-token') {
      // 옛 Textarea 편집칸(WP-199)이 남긴 자리표시 토큰이 복원된 초안에 남아 있다 — 조용히 무시하면 저장이 안 되는 이유를 알 수 없다.
      toast.error('업로드가 끝나지 않은 이미지가 있습니다. 해당 줄을 지우고 다시 저장해 주세요');
      return;
    }
    setEditing(false);
    // 원문 그대로 비교(다듬지 않음) — 열고 그대로 저장하면 요청이 없다(WP-1656 원문 보존).
    // \r\n 원문은 편집칸이 \n 줄로 읽으므로 \n 으로 바꾼 모양과 같으면 바뀌지 않은 것이다(isSameBody).
    if (block === 'unchanged') {
      resetBase(baseRef.current.b);
      persist(pending, null);
      onEditEnd?.();
      return;
    }
    // #611 초안은 저장이 성공한 뒤에만 지운다 — 충돌(409)·오류로 실패하면 입력한 본문을 그대로 두고 편집을 다시 연다.
    // 다시 여는 편집칸은 이 원문으로 새로 만들어진다(remountEditor).
    setDraft(next);
    persist(pending, entryOf(next));
    // 이 편집칸의 글로 저장소에 실제로 있는 것 — 저장 공간이 모자라 위 쓰기가 실패했으면 앞서 자동 저장한 글이다.
    const written = readIssueBodyDraftEntries(draftKey).filter((e) => !waitingDrafts.some((w) => w.text === e.text)).at(-1)?.text ?? next;
    if (await onSave(next)) {
      resetBase(baseRef.current.b);
      // 응답을 기다리는 사이 다른 이슈에 갔다 돌아와 초안을 버리거나 새로 썼을 수 있다 — 이 저장이 쓴 글만 뺀다.
      dropStored(written);
      onEditEnd?.();
    } else {
      remountEditor(next);
      setEditing(true);
    }
  };
  const save = (next: string = draft) => saveInternal(next, false);
  // 취소 — draft 폐기, 편집 종료. 편집칸의 글은 초안에서도 지운다(#824 — 취소 시 남기지 않음).
  // 답하지 않은 초안은 남긴다 — 취소는 지금 편집칸을 버리는 것이지 옛 글을 버리는 게 아니다(WP-3480).
  const cancel = () => {
    setEditing(false);
    resetBase(baseRef.current.b);
    persist(pending, null);
    onEditEnd?.();
  };
  // 충돌 안내 [최신 본문으로 다시 쓰기] — 편집칸을 최신 값으로 새로 열고, 그 전 내 글은 기다리는 초안의 맨 앞에 넣어
  // 바로 누르는 [불러오기] 로 되살릴 수 있게 한다.
  // 업로드 중에는 막는다(편집칸을 새로 만들면 올리던 이미지가 사라진다 — 불러오기와 같다).
  const takeLatest = () => {
    if (uploading || !onTakeLatest) return;
    // 내 글의 기준 version 은 기준을 최신으로 옮기는 onTakeLatest 보다 먼저 읽는다 — 옮긴 뒤 값을 쓰면 되살릴 때 변경 판정이 빠진다.
    // 고치지 않은 글(편집을 시작한 본문 그대로)은 남기지 않는다 — 넣으면 [불러오기] 가 진짜 초안 대신 옛 본문을 연다.
    const mine = isMine(draft) ? entryOf(draft) : null;
    const latest = onTakeLatest();
    resetBase(latest ?? baseRef.current.b);
    // 충돌이 없으면(이미 풀렸거나 안내가 사라진 뒤) 바꿀 최신 값이 없다 — 편집칸을 그대로 둔다.
    if (latest === null) return;
    startRef.current = { text: latest, latest: true };
    restoredConflictRef.current = false;
    const waiting = !mine || isSameBody(mine.text, latest)
      ? pending
      : [mine, ...pending.filter((e) => !isSameBody(e.text, mine.text))];
    setPending(waiting);
    persist(waiting, null);
    remountEditor(latest);
  };
  // 충돌 안내 [내 글로 덮어쓰기] 확인 뒤 — 훅이 기준을 옮긴 다음 지금 입력으로 바로 다시 저장한다.
  // 저장이 실제로 나갈 때(막힘 없음)만 onOverwrite 로 충돌을 푼다 — 막히면 충돌 안내를 그대로 두고 saveInternal 이 같은 이유 안내를 낸다.
  const overwrite = () => {
    if (bodySaveBlock(draft, { uploading, body }) === null) {
      // 덮어쓰기를 확인했다 — 훅이 기준을 옮기므로 그 새 기준으로 초안을 쓴다.
      // 이 저장이 409 말고 다른 까닭으로 실패해도, 되살리는 글을 방금 확인한 최신 본문과 견준다.
      if (conflict) startRef.current = { text: conflict.latest, latest: true };
      resetBase(conflict?.latest ?? baseRef.current.b);
      restoredConflictRef.current = false;
      onOverwrite?.();
    }
    void saveInternal(draft, true);
  };
  // Esc 취소 — 업로드 중엔 무시한다(지금처럼). 취소하면 재진입 때 편집칸이 서버 본문으로 새로 열려 올리던 이미지를 잃는다.
  const cancelByEscape = () => {
    if (!uploading) cancel();
  };

  // 본문의 멘션 토큰 <@id> → 코멘트와 같은 칩(WP-1134). 이름표는 프로젝트 멤버(코멘트 목록과 같은 쿼리라 다시 받지 않는다) — 멤버가 아니면
  // 「알 수 없음」. 코드(`…`·펜스) 안의 토큰은 MarkdownMessage 가 글자 그대로 둔다. 멤버가 바뀔 때만 새로 만든다 — mentions 가 바뀌면
  // MarkdownMessage 가 렌더러를 다시 만들어 본문 이미지가 다시 마운트된다.
  const members = useProjectMembers(projectKey);
  const mentionUsers: MentionUser[] = useMemo(
    () => (members.data ?? []).map(toMentionUser),
    [members.data],
  );
  const renderMention = useCallback<RenderMention>(
    (seg, key) => <IssueMentionChip key={key} seg={seg} testId={`issue-body-mention-chip-${seg.id}`} />,
    [],
  );
  const renderImage = useCallback(
    (p: { src?: string; alt?: string }) => <IssueBodyImage projectKey={projectKey} {...p} />,
    [projectKey],
  );

  // 편집칸(본문 모드 RichInput)에 넘기는 객체·함수 — 키 입력마다 draft 가 바뀌어 다시 그려지므로, 값이 바뀔 때만 새로 만든다.
  // 본문 모드 설정(이 프로젝트), 입력칸 접근성 상태(5만 자 초과면 오류 — 아래 안내 문구를 가리킨다, 권한이 없어지면 비활성), 이미지 업로드.
  const bodyMode = useMemo(() => ({ imageSource: issueImageSource(projectKey) }), [projectKey]);
  const editorAria = useMemo(
    () => ({ invalid: overLimit, describedBy: overLimit ? 'issue-body-limit-error' : undefined, disabled }),
    [overLimit, disabled],
  );
  const imageUpload = useCallback((file: File) => uploadIssueImage(projectKey, file), [projectKey]);

  // 편집이 끝나면(Esc 취소·저장) 편집칸이 사라져 포커스가 body 로 빠졌다 — 「본문 편집」 영역으로 돌린다(WP-813).
  const viewRef = useRef<HTMLDivElement | null>(null);
  useRestoreFocusOnExit(editing, viewRef);
  // 보기 영역을 누른 순간의 선택 — click 이 글자를 고른(바꾼) 끝인지 그냥 누름인지 가르는 데 쓴다(WP-1412). 누름이 없으면 null.
  const pressSelection = useRef<{ before: SelectionSnapshot } | null>(null);

  // 모바일 하단 편집 바 — 제목과 같은 훅. 업로드 중엔 저장·취소 모두 막는다(기존 버튼과 같은 조건).
  useEditBarControls(editing, { save, cancel, disabled: disabled || uploading || overLimit }, onEditingChange);

  if (!editing) {
    return (
      // Jira 식 — 본문 영역 전체가 클릭 가능. 호버 시 배경 변화로 편집 가능 신호.
      // role/aria-label/키보드(Enter·Space) 로 접근성 확보(article 은 button 자식 불가라 div+role).
      <div
        ref={viewRef}
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-label={editLabel}
        aria-disabled={disabled}
        onPointerDown={() => {
          pressSelection.current = { before: snapshotSelection() };
        }}
        onPointerCancel={() => {
          // 브라우저가 누름을 거둔 경우(스크롤 시작 등) — 남은 기록이 다음 click 판정에 섞이지 않게 지운다.
          pressSelection.current = null;
        }}
        onClick={(e) => {
          const press = pressSelection.current;
          pressSelection.current = null;
          if (disabled || isFromInteractiveDescendant(e)) return;
          // 누른 뒤 본문 글자 선택이 바뀐 포인터 click(드래그·Shift+클릭)은 편집 진입이 아니다 — detail 0(키보드·보조기기·프로그램)은 늘 들어간다(WP-1412).
          if (e.detail !== 0 && press && selectionChangedSince(press.before) && hasTextSelectionWithin(e.currentTarget)) return;
          enter();
        }}
        onKeyDown={(e) => {
          if (disabled || isFromInteractiveDescendant(e)) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            enter();
          }
        }}
        // 호버 시 편집 모드(편집칸)와 동일한 border-input 테두리 + 패딩으로 "편집 필드" 미리보기.
        // 평소 border-transparent 로 두어 호버 시 레이아웃 시프트 방지.
        className="-mx-3 cursor-pointer rounded-md border border-transparent px-3 py-2 transition-colors hover:border-input hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {/* 뷰 모드 = 마크다운 렌더(## 제목·**볼드**·- [ ] 체크박스). 편집 모드(편집칸)는 원문 — 대비 확보. */}
        {body ? (
          // 본문 글자 크기(WP-2269) — 개인 설정을 따른다(bodyText). 주소 그대로인 앱 링크는 제목 칩(WP-3174, appLinkChips).
          <MarkdownMessage bodyText appLinkChips renderImage={renderImage} mentions={mentionUsers} renderMention={renderMention}>
            {body}
          </MarkdownMessage>
        ) : (
          <em className="text-sm text-muted-foreground">본문 없음</em>
        )}
      </div>
    );
  }

  return (
    // -mx-3 으로 뷰 모드 박스(-mx-3 px-3)와 좌우 위치를 일치시켜 전환 시 여백 변화 제거(데스크톱). 모바일은 거터 우선이라 뺀다.
    <div className={cn('space-y-2', !mobile && '-mx-3')}>
      {/* WP-2095 충돌 안내 — 409 로 확인된 충돌이 우선, 아니면 편집 중 남이 저장한 사실만 알린다. */}
      <IssueEditNotice
        field="body"
        conflict={conflict}
        changedWhileEditing={changedWhileEditing}
        onTakeLatest={onTakeLatest ? takeLatest : undefined}
        onOverwrite={onOverwrite ? overwrite : undefined}
      />
      {/* 초안 복구 배너(#824) — 기다리는 초안(서버 본문과 다른 남은 글)이 있을 때만 노출. 둘 이상이면 개수를 알린다(WP-3480). */}
      {pending.length > 0 && (
        <div
          data-testid="issue-body-draft-banner"
          className="flex items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          <span>{bannerText}</span>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={restoreDraft}
              onKeyDown={ignoreKeyRepeat}
              disabled={uploading}
              data-testid="issue-body-draft-restore"
            >
              불러오기
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={discardDraft}
              onKeyDown={ignoreKeyRepeat}
              data-testid="issue-body-draft-discard"
            >
              버리기
            </Button>
          </div>
        </div>
      )}
      {/* 편집칸(본문 모드 RichInput, WP-1656) — 원문 줄 = 문단, 이 프로젝트 이미지는 칸 안 그림(보기 화면 크기). 원문은 다듬지 않고 draft 로 받는다.
          권한이 없어지면(disabled) inert 로 입력·포커스를 막고 Textarea 의 비활성 모양(흐리게·금지 커서)으로 보인다 — RichInput 에는 편집 끄기 속성이 없다.
          바깥 모달이 막은 Esc 도 RichInput 본문 모드가 처리한다(멘션 팝업 우선 → 그 밖엔 onCancel). */}
      <div
        inert={disabled}
        aria-disabled={disabled || undefined}
        data-testid="issue-body-editor-frame"
        className={cn(disabled && 'cursor-not-allowed opacity-50')}
      >
        <RichInput
          key={editorSeed.key}
          ref={richRef}
          bodyMode={bodyMode}
          // 편집칸 글자도 보기와 같은 본문 글자 크기(WP-2269).
          bodyText
          // 마운트 때 한 번 읽는다 — 편집 진입·불러오기 때 그 원문으로 새로 만들어진다(editorSeed).
          initialBody={editorSeed.body}
          initialMentions={mentionUsers}
          members={members.data ?? []}
          // 접근성 이름 — 「본문 편집」→「본문」, 개인 작업 「메모 편집」→「메모」(보기 영역 이름에서 동작어를 뗀다).
          ariaLabel={editLabel.replace(/\s*편집$/, '')}
          // 예전 편집칸(Textarea)처럼 안내 문구 없음 — 기본값(「메시지 입력…」)은 채팅용이다.
          placeholder=""
          autoFocus
          inputTestId="issue-body-textarea"
          submitTestId="issue-body-submit"
          // 입력칸 자체의 접근성 상태 — 옛 Textarea 처럼 입력칸에 오류·비활성이 달린다.
          editorAria={editorAria}
          // 최대 높이만 넘긴다(최소 160px 는 본문 모드가 단다). 데스크톱: 70vh 에서 멈추고 그 뒤는 안에서 스크롤 — 편집칸이 화면을 다 차지해
          // 아래 저장·취소 버튼이 밀려나지 않게(WP-1411). 모바일: 상한 없음 — 저장·취소는 하단 편집 바(MobileEditBar)에 있고,
          // vh 상한은 화면 아래를 덮는 키보드 뒤로 캐럿을 숨긴다.
          editorMaxHeightClass={mobile ? '' : 'max-h-[70vh]'}
          imageUpload={imageUpload}
          onBodyChange={setDraft}
          onUploadingChange={setUploading}
          onSubmit={(next) => {
            void save(next);
          }}
          onCancel={cancelByEscape}
        />
      </div>
      {/* WP-885: 상한 초과 안내 — 저장 버튼은 비활성, 단축키·모바일 저장은 save() 가드가 막는다. */}
      {overLimit && (
        <p id="issue-body-limit-error" role="alert" data-testid="issue-body-limit-error" className="text-sm text-destructive">
          {issueTextOverLimitMessage('본문', draft.length)}
        </p>
      )}
      {/* 편집 액션 — 하단 좌측 저장/취소(Jira 식). 모바일(hideActions)은 하단 편집 바가 대신한다. */}
      <div className="flex items-center gap-2">
        {!hideActions && (
          <>
            <Button
              size="sm"
              onClick={() => void save()}
              disabled={disabled || uploading || overLimit}
              data-testid="issue-body-save"
            >
              저장
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={cancel}
              disabled={disabled || uploading}
              data-testid="issue-body-cancel"
            >
              취소
            </Button>
          </>
        )}
        {/* 이미지 첨부 — 버튼 선택 외에 붙여넣기·드롭도 지원함을 안내(우측 정렬). */}
        <IssueBodyImageButton className="ml-auto" onFiles={(files) => richRef.current?.insertImages(files)} disabled={disabled} />
      </div>
    </div>
  );
}

