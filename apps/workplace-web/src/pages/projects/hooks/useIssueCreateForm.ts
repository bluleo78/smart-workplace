import { zodResolver } from '@hookform/resolvers/zod';
import { type FocusEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type FieldErrors, type Resolver, useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { ISSUE_IMAGE_PATH_SOURCE, uploadIssueImage } from '../../../api/issueImages';
import { issueImageSource } from '../../../components/mentions/bodyImageSource';
import type { RichInputHandle } from '../../../components/mentions/RichInput';
import type { MentionCandidate, MentionUser } from '../../../components/mentions/types';
import { useComponents } from '../../../hooks/queries/useComponents';
import { useIssueAiClassify } from '../../../hooks/queries/useIssueAiClassify';
import { useCreateIssue } from '../../../hooks/queries/useIssues';
import { useIssueTemplates } from '../../../hooks/queries/useIssueTemplates';
import { useIssueTypes } from '../../../hooks/queries/useIssueTypes';
import { useLabels } from '../../../hooks/queries/useLabels';
import { useProjectMembers } from '../../../hooks/queries/useProjectMembers';
import { useProject } from '../../../hooks/queries/useProjects';
import { isStatusGoneError, useProjectStatusList } from '../../../hooks/queries/useProjectStatuses';
import { useUnsavedChangesWarning } from '../../../hooks/useUnsavedChangesWarning';
import { extractApiError, handleApiError } from '../../../lib/api-error';
import { INCOMPLETE_DATE_MESSAGE, isIncompleteDateInput } from '../../../lib/dateInput';
import { hasActiveComponents } from '../../../lib/issueComponents';
import { type CreateEpicChoice, resolveCreateParent } from '../../../lib/issueCreateParent';
import { hasIssueDraftContent } from '../../../lib/issueDraft';
import { defaultTemplateOf, isBodyReplaceable, planTemplateFill } from '../../../lib/issueTemplateFill';
import { isContainerType } from '../../../lib/issueTypeParentLink';
import { isIntakeOnly } from '../../../lib/projectPermissions';
import { defaultStatusOf } from '../../../lib/projectStatuses';
import { type CreateIssueFormData, createIssueSchema } from '../../../lib/validations/issue';
import type { IssuePriority } from '../../../types/issue';
import type { IssueTemplateResponse } from '../../../types/issueTemplate';
import { type CreateMode, useCreateAiHandoff } from './useCreateAiHandoff';

// 본문 속 이슈 이미지 주소 전부 — 첫 묶음이 프로젝트 키. 모듈에 한 번만 만든다(렌더마다 새로 만들지 않게).
// g 플래그는 matchAll 용이다 — matchAll 은 정규식을 복제해 쓰므로 공유 lastIndex 상태가 남지 않는다(test()/exec() 로는 쓰지 않는다).
const ISSUE_IMAGE_PATH_ALL = new RegExp(ISSUE_IMAGE_PATH_SOURCE, 'g');

/** 본문에 projectKey 프로젝트의 이슈 이미지 주소가 하나라도 있는지 — 다른 프로젝트 이미지는 세지 않는다. */
function bodyHasProjectImage(body: string, projectKey: string): boolean {
  for (const m of body.matchAll(ISSUE_IMAGE_PATH_ALL)) if (m[1] === projectKey) return true;
  return false;
}

const zodIssueCreateResolver = zodResolver(createIssueSchema);
const DATE_FIELDS = ['startDate', 'dueDate'] as const;
// 검사 실패 때 포커스를 옮길 칸 — 화면 위에서 아래 순서(두 화면 모두 이 순서로 그린다).
const ERROR_FOCUS_ORDER = ['title', 'body', 'startDate', 'dueDate', 'parentNumber'] as const;
// 멘션 후보를 아직 받지 못했을 때 — 렌더마다 새 빈 배열을 만들지 않게 하나를 쓴다.
const NO_MEMBERS: MentionCandidate[] = [];
// 다시 마운트할 본문 칸에 넘길 멘션 이름표가 없을 때 — 렌더마다 새 빈 배열을 만들지 않게 하나를 쓴다.
const NO_MENTIONS: MentionUser[] = [];

/**
 * 이슈 만들기 폼 검사 — zod 검사에 「덜 넣은 날짜」 판정을 더한다(WP-1644, 이유는 lib/dateInput).
 * 값이 '' 라 zod 로는 못 거르므로 react-hook-form 이 넘겨 주는 칸 요소(fields[name].ref)를 읽는다. 검사 안에 두어
 * 제출(주 단추·「만들기만」)·다른 오류 함께 보이기·첫 오류 칸 포커스·제출 뒤 다시 검사가 다른 오류와 똑같이 움직인다.
 * 모바일 시트는 날짜 칸이 달력이라(ref 가 input 이 아님) 판정이 늘 false 다.
 */
const issueCreateResolver: Resolver<CreateIssueFormData> = async (values, context, options) => {
  const result = await zodIssueCreateResolver(values, context, options);
  const incomplete = DATE_FIELDS.filter((name) => isIncompleteDateInput(options.fields[name]?.ref));
  if (incomplete.length === 0) return result;
  const errors = { ...result.errors };
  for (const name of incomplete) errors[name] = { type: 'incomplete', message: INCOMPLETE_DATE_MESSAGE };
  return { values: {}, errors };
};

/** 프로젝트 고르기 칸을 잠근 까닭 — 본문에 이슈 이미지가 있거나 올리는 중(WP-1768) · 만드는 중(WP-3640) · 잠그지 않음. */
export type ProjectLock = 'image' | 'creating' | null;

// 이슈 생성 폼 로직 — 데스크톱 다이얼로그와 모바일 시트가 공유한다(WP-196). 렌더링은 각 컴포넌트 몫.
export function useIssueCreateForm({
  projectKey, open, onOpenChange, initialTypeId, initialStatusId, initialAgentId, contentKey,
}: {
  projectKey: string; open: boolean; onOpenChange: (v: boolean) => void;
  // 유형 기본값 오버라이드 — 에픽 패널 「＋ 에픽 만들기」가 EPIC id 를 넘긴다. 미지정 시 기존 TASK 기본.
  initialTypeId?: number;
  // 처음 프로젝트 상태 id(WP-464·WP-808) — 보드 컬럼의 「이슈 추가」가 그 컬럼 상태를 넘긴다. 미지정이면 할 일(범주 기본 상태).
  initialStatusId?: number;
  // 맡길 AI 미리 채우기(WP-1767) — 사람 카드의 「일 맡기기」. 열리면 「AI 에게 맡기기」가 펼쳐져 그 AI 가 골라진다.
  initialAgentId?: number;
  // 창 본체가 다시 붙을 때 바뀌는 값(WP-3640) — 데스크톱 창의 modal 여부. 바뀌면 본문 칸이 지금 본문을 이어받아 다시 시작한다.
  contentKey?: boolean;
}) {
  const create = useCreateIssue(projectKey);
  const classify = useIssueAiClassify(projectKey);
  // AI 제안 이유 — 제안 후 버튼 아래 표시.
  const [classifyReason, setClassifyReason] = useState<string | null>(null);
  const types = useIssueTypes(projectKey);
  // 처음 상태 안내 문구용 — 넘겨받은 상태 id 의 이름(WP-808).
  const statuses = useProjectStatusList(projectKey);
  const initialStatus = statuses.find((s) => s.id === initialStatusId);
  // OPEN 프로젝트 비멤버는 접수만 한다(WP-477) — 화면은 유형·우선순위·일정·담당자·부모 칸을 숨기고 송신도 제목·본문만 한다.
  const project = useProject(projectKey).data;
  const intakeOnly = isIntakeOnly(project);
  // 구성요소(WP-933) — 만들 때 고르는 것은 구성원만(서버도 비구성원 componentIds 를 거절). 개인 프로젝트는 구성요소가 없어 요청하지 않는다.
  // 사용 중 구성요소가 하나도 없으면 칸을 그리지 않는다(showComponents) — 구성요소를 안 쓰는 프로젝트의 만들기 창은 그대로.
  const components = useComponents(projectKey, { enabled: !!project && project.type !== 'PERSONAL' && !intakeOnly });
  const componentList = components.data ?? [];
  const showComponents = !intakeOnly && hasActiveComponents(componentList);
  const [componentIds, setComponentIds] = useState<number[]>([]);
  // 라벨(WP-2311) — 라벨은 프로젝트 공통이라 개인 프로젝트도 칸을 그린다. 접수 전용은 칸도 송신도 없다. 폼 스키마 밖 상태(구성요소와 같은 방식).
  // labelsTouched — 사람이 라벨을 한 번이라도 바꿨는가(이슈 템플릿이 채운 값을 사람 손질이 덮이지 않게 가르는 표시). 열 때·프로젝트 전환 때 함께 되돌린다.
  // 닫힌 채 마운트된 생성 창이 프로젝트 화면마다 조회를 내지 않게 열려 있을 때만 받는다.
  const labels = useLabels(projectKey, { enabled: open && !!project && !intakeOnly });
  const labelList = useMemo(() => labels.data ?? [], [labels.data]);
  const [labelIds, setLabelIdsState] = useState<number[]>([]);
  // 렌더에는 안 쓰고 템플릿 적용 때만 읽으므로 ref — priorityTouched 와 같은 방식.
  const labelsTouched = useRef(false);
  // 사람이 바꿀 때 쓰는 setter — 바꿨다는 표시를 함께 남긴다. 고른 집합이 그대로(순서 무시)면 무시한다:
  // 모바일 시트처럼 열었다 닫기만 해도 부르는 호출부가 템플릿 라벨을 막는 「손댄 값」으로 만들지 않게.
  const setLabelIds = useCallback((ids: number[]) => {
    setLabelIdsState((prev) => {
      if (ids.length === prev.length && ids.every((id) => prev.includes(id))) return prev;
      labelsTouched.current = true;
      return ids;
    });
  }, []);
  // 「AI 에게 맡기기」(WP-1315) — 만든 뒤 실행 일정을 저장하고, 「만들고 지금 실행」이면 시험 실행을 보낸다.
  const ai = useCreateAiHandoff(projectKey, open, initialAgentId);
  // 만들기 뒤 일정 저장·지금 실행까지 도는 동안 버튼을 잠근다(만들기 요청만 끝나도 두 번 누를 수 없게).
  const [submitting, setSubmitting] = useState(false);
  // 지금 창이 보낸 만들기의 표식(없으면 null). 같은 틱에 두 번 눌러도(버튼 비활성이 그려지기 전 — Enter 연타·더블클릭) 만들기·지금 실행이 두 번
  // 나가지 않게 막는 동기 잠금이자, 늦게 온 응답이 자기를 보낸 그 창에 온 것인지 가르는 기준이다(WP-3640).
  const pending = useRef<symbol | null>(null);
  // 보낸 만들기를 놓는다 — 창을 닫거나 다시 열거나 프로젝트를 바꾸면 늦은 응답이 새로 적던 내용을 지우고 창을 닫지 않게, 「생성」도 옛 응답을 기다리며 잠기지 않게.
  const abandonPending = useCallback(() => {
    pending.current = null;
    setSubmitting(false);
  }, []);
  // 모바일 에픽 칩 값(R8) — 폼 스키마 밖 별도 상태. 일반 이슈의 부모로 송신되고(다른 프로젝트 에픽은 parentKey, WP-1039), EPIC·SUBTASK 유형이면 해제된다.
  const [epic, setEpic] = useState<CreateEpicChoice | null>(null);
  const form = useForm<CreateIssueFormData>({
    resolver: issueCreateResolver,
    defaultValues: { priority: 'MID' },
    // 첫 오류 칸 포커스는 아래 focusFirstError 가 화면 순서대로 직접 한다 — 본문 칸은 DOM 입력이 아닌 편집칸이라
    // react-hook-form 의 등록 순서 포커스로는 본문을 화면 순서에 끼울 수 없다.
    shouldFocusError: false,
  });
  const { register, handleSubmit, reset, setValue, watch, getFieldState, trigger, setFocus } = form;

  // 본문 칸(WP-1657) — 본문 모드 RichInput(칸 안 이미지). 편집칸은 비제어(마운트 때 원문을 한 번 읽음)라 DOM ref 를 react-hook-form 에 걸 수 없다.
  // 그래서 register('body') 는 ref 없이 검사 대상(5만 자 상한)으로만 두고, 값은 편집칸이 알리는 원문(onBodyChange)으로 넣는다.
  // (ref 에 오래 사는 가짜 객체를 걸면 react-hook-form 이 그 객체에 값을 써 두었다가 reset 뒤 다시 등록할 때 지난 본문을 읽어 온다.)
  // 편집칸 핸들 — 데스크톱 「이미지」 버튼이 커서 자리에 이미지를 넣고(insertImages), 검사 실패 때 본문 끝으로 포커스한다(focus).
  const bodyEditorRef = useRef<RichInputHandle | null>(null);
  register('body');
  // 편집칸 안에 업로드 중 이미지(자리표시)가 있는가. 자리표시는 원문에 실리지 않으므로(빈 글자) 토큰 검사 대신 이 상태로 생성을 막는다.
  // ref 로도 들고 있어 같은 틱의 제출(onUploadingChange 직후 Enter 등)도 다시 그리기 전 최신 값을 읽는다.
  const [uploading, setUploading] = useState(false);
  const uploadingRef = useRef(false);
  const onUploadingChange = useCallback((next: boolean) => {
    uploadingRef.current = next;
    setUploading(next);
  }, []);
  // 창 본체가 다시 붙으면(contentKey) 앞 칸이 올리던 이미지는 버려지고 끝났다는 알림도 오지 않는다 — 그대로 두면 「생성」이 계속 막히므로
  // 잠금을 풀고 다시 넣으라고 알린다(WP-3640). 템플릿·프로젝트 바꾸기는 올리는 중에 칸을 다시 붙이지 않아 해당하지 않는다.
  const prevContentKey = useRef(contentKey);
  useEffect(() => {
    if (prevContentKey.current === contentKey) return;
    prevContentKey.current = contentKey;
    if (!uploadingRef.current) return;
    onUploadingChange(false);
    toast.error('창 배치가 바뀌어 올리던 이미지가 빠졌습니다. 이미지를 다시 넣어 주세요');
  }, [contentKey, onUploadingChange]);
  // 편집칸 원문 → 폼 값. 다듬지 않는다(앞뒤 공백·빈 줄 그대로 보낸다). 제출한 뒤에는 바로 다시 검사해 줄이면 5만 자 오류가 걷힌다
  // (예전 Textarea 는 react-hook-form 의 onChange 재검사가 했다). form 은 렌더마다 같은 객체라 지금 제출 상태를 읽는다.
  const onBodyChange = useCallback(
    (next: string) => setValue('body', next, { shouldDirty: true, shouldValidate: form.formState.isSubmitted }),
    [form, setValue],
  );
  // 본문 모드 설정·이미지 업로드 함수 — 편집칸이 마운트 때 읽거나 ref 로 최신 값을 읽지만, 렌더마다 새로 만들지 않게 메모한다.
  const bodyMode = useMemo(() => ({ imageSource: issueImageSource(projectKey) }), [projectKey]);
  const imageUpload = useCallback((file: File) => uploadIssueImage(projectKey, file), [projectKey]);
  // 멘션 후보(@) — 프로젝트 구성원.
  const members = useProjectMembers(projectKey).data ?? NO_MEMBERS;
  // 본문 칸을 프로젝트마다 새로 마운트할 때 처음 원문·멘션 이름표(WP-1768) — 편집칸은 본문 모드 설정(이미지 노드·업로드 경로·붙여넣기 판정)을
  // 마운트 때 한 번만 정하므로, 창 안에서 프로젝트를 바꾸면 화면이 key={projectKey} 로 칸을 다시 마운트하고 지금 본문을 이 값으로 넘겨 글을 잇는다.
  // 멘션 이름표는 아직 마운트돼 있는 앞 칸에서 읽는다(칸이 아는 이름 — 앞 프로젝트 멤버 포함). 넘기지 않으면 새 칸의 <@id> 칩이 「알 수 없음」이 된다.
  // 렌더 중에 맞춘다 — effect 로 하면 새 칸이 빈 값으로 먼저 마운트되고, 그때는 앞 칸이 이미 사라져 멘션 이름표도 못 읽는다.
  // 창을 다시 열거나 닫힌 동안 바뀐 키는 빈 칸으로 시작한다(닫힌 동안 폼 값엔 지난 본문이 남아 있다가 여는 effect 의 reset 이 지운다).
  // 아래 「프로젝트가 바뀌면 폼을 처음으로」 effect 와 감지를 합치지 않는다 — 그쪽 reset·setState 는 렌더 중에 부를 수 없고(react-hook-form 구독·
  // 다른 상태를 그리는 중에 바꾸게 된다), 이쪽은 앞 칸이 살아 있는 렌더 중이어야 해서 시점이 서로 다르다.
  // 창 본체가 다시 붙을 때(contentKey, WP-3640 — 모달 안에서 연 창에서 AI 패널을 열면 Radix 가 Content 를 갈아 끼운다)도 같게 잇는다.
  const [bodySeed, setBodySeed] = useState<{ projectKey: string; open: boolean; contentKey?: boolean; body: string; mentions: MentionUser[] }>(
    { projectKey, open, contentKey, body: '', mentions: NO_MENTIONS },
  );
  // 화면에 그려진(커밋된) 적 있는 열림인지 — 여는 중에는 렌더가 여러 번 돌고(도움말 공존 훅이 렌더 중에 modal 을 정해 contentKey 가 바뀐다),
  // 그때 폼 값은 아직 reset 전이라 지난번에 버린 본문이다. bodySeed.open 은 첫 번째 렌더에서 이미 참이 되므로 이것으로 가른다(WP-3640).
  const openCommitted = useRef(false);
  useLayoutEffect(() => {
    openCommitted.current = open;
  }, [open]);
  if (bodySeed.projectKey !== projectKey || bodySeed.open !== open || bodySeed.contentKey !== contentKey) {
    // 렌더 중 ref 읽기 — 커밋 전의 렌더끼리는 같은 값(거짓)을 봐야 해서 state 가 아닌 ref 다.
    const carry = open && openCommitted.current;
    setBodySeed({
      projectKey,
      open,
      contentKey,
      body: carry ? (form.getValues('body') ?? '') : '',
      // 렌더 중 ref 읽기 — 앞 칸이 아직 마운트돼 있는 이 렌더에서만 읽을 수 있다(위 설명). 칸이 다시 붙게 된 그 한 번만 읽는다.
      mentions: carry ? (bodyEditorRef.current?.mentionUsers() ?? NO_MENTIONS) : NO_MENTIONS,
    });
  }

  /**
   * 시작일·마감일 칸(WP-1644) — 덜 넣은 날짜 판정은 위 resolver 가 하고, 여기서는 안내를 거두는 때만 더한다.
   * 칸을 비우면 값이 '' 그대로라 change 가 오지 않고, 제출 뒤 react-hook-form 은 blur 에서 다시 검사하지 않으므로
   * 오류가 서 있을 때 keyUp·blur 에서 그 칸을 다시 검사한다. 달력으로 고르는 change 는 react-hook-form 이 다시 검사한다.
   * 화면(JSX)에서 그 칸을 그릴 때 부른다(입력 요소 ref 를 react-hook-form 에 건다 — 덜 넣은 날짜 판정·오류 칸 포커스가 읽는다).
   */
  const dateField = (name: 'startDate' | 'dueDate') => {
    const field = register(name);
    const recheck = () => {
      if (getFieldState(name).error) void trigger(name);
    };
    return {
      ...field,
      onKeyUp: recheck,
      onBlur: (e: FocusEvent<HTMLInputElement>) => {
        recheck();
        return field.onBlur(e);
      },
    };
  };

  // 이슈 템플릿(WP-2311) — 지금 유형의 템플릿을 고르면 본문·우선순위·라벨을 채운다. 어느 칸을 덮을지는 lib/issueTemplateFill 이 정한다.
  // 접수 전용·개인 프로젝트는 유형이 없어 조회 결과를 쓰지 않는다. 로딩·실패면 [] (고르기가 안 보이고 창은 그대로 동작).
  const templatesUsable = !!project && !intakeOnly && project.type !== 'PERSONAL';
  // 쓸 수 없는 프로젝트(접수 전용 비멤버 등)는 조회 자체를 끈다 — 읽기 권한이 없으면 열 때마다 403 이 난다.
  const templateQuery = useIssueTemplates(projectKey, { enabled: open && templatesUsable });
  const watchedTypeId = watch('typeId');
  // 프로젝트 전체 템플릿 — 선택·「바꾸기」·안내는 지금 유형 것만이 아니라 여기서 찾는다(다른 유형 템플릿도 고를 수 있다, WP-2357).
  const allTemplates = useMemo<IssueTemplateResponse[]>(
    () => (templatesUsable ? (templateQuery.data ?? []) : []),
    [templatesUsable, templateQuery.data],
  );
  // 지금 유형 것(position 순)과 다른 유형 것(프로젝트 유형 목록 순·그 안에서 position 순, 목록에 없는 유형 제외) 두 묶음 — 고르기 목록이 쓴다.
  const templateGroups = useMemo<{ current: IssueTemplateResponse[]; other: IssueTemplateResponse[] }>(() => {
    const byPosition = (a: IssueTemplateResponse, b: IssueTemplateResponse) => a.position - b.position;
    const current = allTemplates.filter((t) => t.typeId === watchedTypeId).sort(byPosition);
    // 다른 유형은 프로젝트 유형 목록의 순서대로(그 안에서 position) — 유형 id 숫자순이 아니다.
    // 프로젝트 유형 목록에 없는 유형(보관·삭제 등)의 템플릿은 고를 수 없으니 뺀다 — 골라도 유형을 바꿀 수 없다.
    const typeOrder = (typeId: number) => (types.data ?? []).findIndex((ty) => ty.id === typeId);
    const other = allTemplates
      .filter((t) => t.typeId !== watchedTypeId && typeOrder(t.typeId) >= 0)
      .sort((a, b) => typeOrder(a.typeId) - typeOrder(b.typeId) || byPosition(a, b));
    return { current, other };
  }, [allTemplates, watchedTypeId, types.data]);
  // 지금 유형의 템플릿 — 유형별 기본 템플릿 자동 채우기가 쓴다.
  const templates = templateGroups.current;
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(null);
  // 직전에 본문 칸에 넣은 템플릿 원문 — 사람이 안 건드린 본문인지 가르는 기준(없으면 null).
  // state 인 이유 — 렌더에서도 읽어 hasContent(템플릿만 들어간 본문은 버릴 입력으로 안 센다)를 가른다.
  const [lastAppliedBody, setLastAppliedBody] = useState<string | null>(null);
  // 우선순위를 사람이 Select 로 바꿨는가 — AI 분류 제안(setValue)·템플릿 적용은 올리지 않는다.
  const priorityTouched = useRef(false);
  // 본문을 못 덮어 안내를 보이는 중인가(원문 플래그) — 실제 노출은 아래 templateBlocked 가 본문 상태를 보고 정한다.
  const [blockedFlag, setBlockedFlag] = useState(false);
  // 본문 칸을 다시 마운트시키는 번호(key 에 더한다) — 비제어 편집칸이라 key 를 바꿔야 새 원문을 읽는다.
  const [templateVersion, setTemplateVersion] = useState(0);
  // 유형별 기본 템플릿을 한 번만 넣기 위한 표시 — 마지막으로 기본값을 적용한 유형 id(열 때·프로젝트 전환 때 비운다).
  const autoAppliedType = useRef<number | null>(null);
  // 사람이 고른 템플릿이 「바꾸기」 대기 중인가 — (1) 같은 유형 템플릿을 골랐으나 본문을 못 덮은 경우(selectTemplate),
  // (2) 대기 중 유형을 그 템플릿의 유형으로 직접 바꾼 경우. 안내가 사라질 때(본문 비움 등) 고른 템플릿을 적용하는 데 쓴다.
  // 기본 템플릿 자동 적용이 막힌 경우는 세우지 않는다(나중에 본문을 비워도 기본 템플릿은 안 들어간다).
  // 렌더(templateBlocked 판정)와 effect 가 같은 값을 보도록 ref 없이 state 하나로만 둔다 — ref 를 따로 두면 두 곳이 어긋난다(WP-2379 리뷰 후속).
  const [keptPendingFlag, setKeptPending] = useState(false);
  // keepApplied 면 직전 템플릿 원문 기록은 남긴다(프로젝트 전환 — 손대지 않은 템플릿 본문이 새 프로젝트 템플릿으로 바뀌게).
  const resetTemplateState = (keepApplied = false) => {
    // 창 다시 열기·프로젝트 전환에서 유지 상태가 이어지지 않게 푼다.
    setKeptPending(false);
    setSelectedTemplateId(null);
    if (!keepApplied) setLastAppliedBody(null);
    priorityTouched.current = false;
    setBlockedFlag(false);
    autoAppliedType.current = null;
  };

  /**
   * 템플릿(없으면 null)을 폼에 채운다. force 면 사람이 쓴 본문·고른 우선순위·라벨도 템플릿 값으로 덮는다(「바꾸기」 확인 뒤).
   * 반환: 본문을 못 덮어 「바꾸기」 안내를 세웠으면 true, 아니면 false — 호출부가 대기 상태를 세울지 정한다.
   */
  const applyTemplate = (template: IssueTemplateResponse | null, force: boolean): boolean => {
    let blocked = false;
    // 본문 덮기 판정(plan.applyBody·uploadingRef)은 selectTemplate 의 다른 유형 사전 판정과 같은 규칙이다 — 한쪽을 바꾸면 다른 쪽도 맞춘다.
    const current = form.getValues('body') ?? '';
    const plan = planTemplateFill({
      body: current, lastAppliedBody, priorityTouched: priorityTouched.current, labelsTouched: labelsTouched.current,
    });
    const nextBody = template?.body ?? '';
    // 이미지 업로드 중엔 본문 칸을 다시 마운트하지 않는다 — 마운트가 올리던 이미지를 버려 uploading 이 true 로 남고 「생성」이 막힌다.
    // 못 덮은 본문은 업로드가 끝난 뒤 템플릿을 다시 고르거나 「바꾸기」로 넣는다.
    if (!uploadingRef.current && (force || plan.applyBody)) {
      if (nextBody !== current) {
        setValue('body', nextBody, { shouldDirty: true });
        // 본문 칸을 새 원문으로 다시 마운트 — 멘션 이름표는 템플릿 글에 없으니 비운다.
        setBodySeed((s) => ({ ...s, body: nextBody, mentions: NO_MENTIONS }));
        setTemplateVersion((v) => v + 1);
      }
      setLastAppliedBody(template ? nextBody : null);
      setBlockedFlag(false);
    } else {
      blocked = template !== null && nextBody !== current;
      setBlockedFlag(blocked);
    }
    // 손대지 않은 칸은 템플릿 값으로, 템플릿에 값이 없거나 「템플릿 없음」이면 기본값(MID·라벨 없음)으로 되돌린다 — 앞 템플릿 값이 남지 않게.
    // 「바꾸기」(force) 에서 우선순위 없는 템플릿이면 사람이 고른 우선순위를 그대로 둔다(확인 창 문구와 같게).
    if (template?.defaultPriority != null && (force || plan.applyPriority)) {
      setValue('priority', template.defaultPriority);
    } else if (!force && plan.applyPriority) {
      setValue('priority', 'MID');
    }
    if (force || plan.applyLabels) {
      // 라벨 목록이 아직 안 왔을 수 있어(템플릿 목록이 먼저 도착) 여기서는 거르지 않고 템플릿 라벨 id 를 그대로 둔다.
      // 지워졌거나 보관된 라벨은 칩에 안 보이고(CreateLabelsField 가 목록에 있는 것만 그림) 보낼 때 sendableLabelIds 가 거른다.
      setLabelIdsState(template?.labels.map((l) => l.id) ?? []);
    }
    return blocked;
  };

  // 고르기 — id null 이 「템플릿 없음」.
  // 다른 유형의 템플릿이면 유형까지 그 템플릿의 유형으로 바꾼다(WP-2357).
  const selectTemplate = (id: number | null) => {
    setKeptPending(false);
    const picked = id === null ? null : (allTemplates.find((t) => t.id === id) ?? null);
    if (picked && picked.typeId !== form.getValues('typeId')) {
      // 주의: 본문을 덮을 수 있는지의 이 사전 판정은 applyTemplate 안의 판정(plan.applyBody·uploadingRef)과 같은 규칙이다 — 한쪽을 바꾸면 다른 쪽도 맞춘다.
      const current = form.getValues('body') ?? '';
      const plan = planTemplateFill({
        body: current, lastAppliedBody, priorityTouched: priorityTouched.current, labelsTouched: labelsTouched.current,
      });
      if (uploadingRef.current || !(plan.applyBody || picked.body === current)) {
        // 본문을 못 덮으면 유형도 그대로 두고 「바꾸기」 안내만 띄운다 — 확인(forceApplyTemplate) 뒤에 유형까지 바꾼다.
        setSelectedTemplateId(picked.id);
        setBlockedFlag(true);
        return;
      }
      switchTypeTo(picked.typeId);
    }
    setSelectedTemplateId(id);
    // 같은 유형 템플릿을 골랐는데 본문을 못 덮었으면 대기로 둔다 — 안 그러면 나중에 본문을 비워도 안내만 사라지고 템플릿이 안 채워진다(WP-2366).
    setKeptPending(applyTemplate(picked, false));
  };
  // 템플릿 때문에 유형을 바꿀 때 — 아래 자동 기본 채우기 effect 가 새 유형 기본 템플릿으로 방금 고른 선택을 덮지 않게
  // 유형을 바꾸기 전에 「이 유형은 이미 적용했다」 표시를 먼저 맞춘다.
  const switchTypeTo = (typeId: number) => {
    autoAppliedType.current = typeId;
    setValue('typeId', typeId);
  };
  // 「바꾸기」 확인 뒤 — 고른 템플릿 값으로 본문·라벨·우선순위를 덮는다.
  const forceApplyTemplate = () => {
    setKeptPending(false);
    const picked = allTemplates.find((t) => t.id === selectedTemplateId);
    if (!picked) return;
    if (picked.typeId !== form.getValues('typeId')) switchTypeTo(picked.typeId);
    applyTemplate(picked, true);
  };
  // 우선순위를 사람이 바꿀 때 — 바꿨다는 표시를 남겨 이후 템플릿이 덮지 않게 한다.
  const setPriority = (p: IssuePriority) => {
    priorityTouched.current = true;
    setValue('priority', p);
  };

  // 유형이 정해지거나 바뀌면(자동 기본 유형 포함) 그 유형의 기본 템플릿을 넣는다. 템플릿 목록을 받기 전엔 기다린다.
  useEffect(() => {
    if (!open || !templatesUsable || watchedTypeId == null || !templateQuery.isSuccess) return;
    if (autoAppliedType.current === watchedTypeId) return;
    autoAppliedType.current = watchedTypeId;
    // 「바꾸기」 대기 중(다른 유형 템플릿을 골랐지만 유형은 그대로)에 사람이 유형을 그 템플릿의 유형으로 직접 바꾼 경우 —
    // 고른 템플릿이 이미 새 유형 것이니 기본 템플릿으로 갈아치우지 않고 선택·안내를 그대로 둔다(본문은 「바꾸기」 확인 때 바뀐다).
    const chosen = allTemplates.find((t) => t.id === selectedTemplateId);
    if (chosen && chosen.typeId === watchedTypeId) {
      setKeptPending(true);
      return;
    }
    const def = defaultTemplateOf(templates);
    // 기본 템플릿으로 고르기가 바뀌면 「유지한 상태」는 끝난다 — 남겨 두면 나중에 본문을 비울 때 그 기본 템플릿이 편집칸에 들어간다.
    setKeptPending(false);
    setSelectedTemplateId(def?.id ?? null);
    applyTemplate(def, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, templatesUsable, watchedTypeId, templateQuery.isSuccess, templates]);

  // 템플릿을 쓸 수 없는 프로젝트(개인 프로젝트 등)로 바뀌면 앞 프로젝트 템플릿이 넣은 본문을 거둔다 — 그대로 두면 버림 확인 없이 닫히고
  // 제출 때 앞 프로젝트 템플릿 본문이 간다. 사람이 고쳐 쓴 본문(템플릿 원문과 다름)은 두고 기록만 지운다. project 가 와야(!!project) 판정한다.
  useEffect(() => {
    if (!open || !project || templatesUsable || lastAppliedBody === null) return;
    if ((form.getValues('body') ?? '') === lastAppliedBody) {
      setValue('body', '', { shouldDirty: true });
      setBodySeed((s) => ({ ...s, body: '', mentions: NO_MENTIONS }));
      setTemplateVersion((v) => v + 1);
    }
    setLastAppliedBody(null);
    setSelectedTemplateId(null);
    setBlockedFlag(false);
  }, [open, project, templatesUsable, lastAppliedBody, form, setValue]);

  // 안내 노출 — 본문이 비거나 템플릿 원문이 되면 바꿀 것이 없으니 거둔다.
  const bodyNow = watch('body') ?? '';
  const pickedTemplate = allTemplates.find((t) => t.id === selectedTemplateId);
  // 업로드 중에 막힌 것은 본문이 아직 비어 있어도 보인다(화면이 업로드 중 문구로 가른다). 업로드가 끝나 본문이 차면 아래 판정으로 이어진다.
  // 「덮을 수 있는 본문」 판정 — 비었거나 고른 템플릿 원문이면 덮는다. 사람이 고른 같은 유형 템플릿이 「바꾸기」 대기 중일 때만
  // 직전에 넣은 템플릿 원문(lastAppliedBody)도 덮는 본문으로 본다(planTemplateFill 과 같은 규칙 — WP-2379).
  // 대기가 아닌 경우(기본 템플릿 자동 적용이 막힌 경우·다른 유형 템플릿 대기)에는 원문으로 돌아와도 안내를 유지한다 —
  // 안내만 사라지면 선택과 본문이 어긋난다.
  const bodyReplaceable = !!pickedTemplate
    && (isBodyReplaceable(bodyNow, pickedTemplate.body) || (keptPendingFlag && isBodyReplaceable(bodyNow, lastAppliedBody)));
  const templateBlocked = blockedFlag && !!pickedTemplate && (uploading || !bodyReplaceable);
  // 「바꾸기」 대기 중(다른 유형 템플릿을 골랐지만 유형은 그대로)에 안내가 사라지면(본문을 비움 등) 선택도 거둔다 —
  // 그대로 두면 선택 표시는 다른 유형 템플릿인데 유형은 그대로라 어긋난다.
  // 유형이 바뀐 커밋에서는 거두지 않는다 — 그 커밋의 기본 템플릿 effect 가 새 선택을 정했는데, 여기서 옛 pickedTemplate 로 null 을 덮으면 선택이 풀린다.
  const prevTypeId = useRef<number | null | undefined>(watchedTypeId);
  useEffect(() => {
    const typeUnchanged = prevTypeId.current === watchedTypeId;
    prevTypeId.current = watchedTypeId;
    // 「바꾸기」 대기 중 유형을 그 템플릿의 유형으로 직접 바꿔 선택을 유지한 경우 — 안내가 사라지면(본문을 비움 등) 고른 템플릿을 적용하고
    // 대기를 끝낸다. 그대로 두면 선택은 보이는데 값이 안 들어가고, 나중에 본문을 쓸 때 안내가 다시 뜬다.
    if (typeUnchanged && keptPendingFlag && pickedTemplate && pickedTemplate.typeId === watchedTypeId && !templateBlocked) {
      setBlockedFlag(false);
      // 적용이 다시 막혔으면(이론상 이 effect 는 안내가 사라진 때만 돌아 닿지 않지만 규칙을 selectTemplate 과 맞춘다) 대기를 유지한다.
      setKeptPending(applyTemplate(pickedTemplate, false));
      return;
    }
    if (typeUnchanged && pickedTemplate && watchedTypeId != null && pickedTemplate.typeId !== watchedTypeId && !templateBlocked) {
      setSelectedTemplateId(null);
      setBlockedFlag(false);
    }
  }, [pickedTemplate, watchedTypeId, templateBlocked, keptPendingFlag]);

  // dialog가 열릴 때 폼 상태 초기화 — 닫혀있는 동안 react-hook-form 상태가 유지되므로 재열기 시 reset 필요.
  useEffect(() => {
    // 기다리던 AI 제안 요청을 놓는다(WP-2783) — 닫을 때도 한다. reset 은 이 요청의 응답 콜백(onSuccess)을 끊어, 닫았다 같은 프로젝트로
    // 다시 열어도 늦게 온 옛 응답이 새 빈 폼에 유형·우선순위·이유를 넣지 않고, 새 폼의 AI 제안 단추도 옛 요청이 끝날 때까지 잠겨 있지 않는다.
    classify.reset();
    // 업로드 상태는 열 때·닫힐 때 모두 거둔다 — 편집칸은 닫히면서 버려져(올리던 이미지도 함께) 알림이 오지 않고, 열 때마다 새로 만들어진다.
    // 닫힐 때 거두지 않으면 다시 열린 첫 렌더에 옛 값(true)이 남아 잠깐 hasContent·isSubmitting 이 true 가 된다.
    uploadingRef.current = false;
    setUploading(false);
    abandonPending();
    if (!open) return;
    reset({ priority: 'MID' });
    setClassifyReason(null); // AI 제안 이유 초기화
    setEpic(null); // 에픽 칩 선택 초기화
    setComponentIds([]); // 구성요소 선택 초기화
    setLabelIdsState([]); // 라벨 선택·손질 표시 초기화
    labelsTouched.current = false;
    resetTemplateState(); // 템플릿 고름·적용 기록 초기화
  }, [open, reset, abandonPending]);

  // 열린 채 프로젝트가 바뀌면(WP-1768 창 안 프로젝트 고르기) 제목·본문만 남기고 나머지를 처음으로 — 유형·구성요소·에픽·부모·담당자는
  // 프로젝트마다 다른 값이라 앞 프로젝트의 것을 실으면 서버가 거절한다. 유형은 아래 effect 가 새 프로젝트 목록으로 다시 채운다
  // (이 effect 가 먼저 선언돼 같은 커밋에서도 비운 뒤 채운다). AI 맡기기는 useCreateAiHandoff 가 projectKey 로 따로 돌린다.
  const prevProjectKey = useRef(projectKey);
  useEffect(() => {
    if (prevProjectKey.current === projectKey) return;
    prevProjectKey.current = projectKey;
    // 닫힌 채 바뀐 키도 기다리던 AI 제안 요청을 놓는다 — 프로젝트를 바꿨다 되돌려도(A→B→A) 옛 응답이 폼에 들어가지 않는다(WP-2780·WP-2783).
    // reset 은 요청의 응답 콜백(onSuccess·onError)을 끊어 늦게 온 옛 프로젝트 기준 유형·우선순위·이유가 새 폼에 들어가지 않게 하고,
    // 새 폼의 AI 제안 단추가 옛 요청이 끝날 때까지 「분석 중」으로 잠기는 것도 푼다.
    classify.reset();
    abandonPending();
    if (!open) return;
    const { title, body } = form.getValues();
    reset({ priority: 'MID', title, body });
    // 업로드 상태는 거두지 않는다 — 올리는 중이면 프로젝트 칸이 잠겨(projectLock) 여기 올 때는 늘 false 다.
    setClassifyReason(null);
    setEpic(null);
    setComponentIds([]);
    // 라벨도 프로젝트마다 다른 id 라 비운다.
    setLabelIdsState([]);
    labelsTouched.current = false;
    // 템플릿도 프로젝트마다 달라 고름을 비운다. 직전 템플릿 원문 기록은 유지 — 손대지 않은 본문은 새 프로젝트 템플릿으로 바뀌고 가짜 「바꾸기」 안내가 안 뜬다.
    resetTemplateState(true);
  }, [projectKey, open, form, reset, abandonPending]);

  // 유형 목록 로드 시 기본값 세팅 — name === 'TASK' 우선, 없으면 첫 항목.
  useEffect(() => {
    const list = types.data;
    if (!list || list.length === 0) return;
    const currentTypeId = watch('typeId');
    if (currentTypeId) return;
    const task = list.find((t) => t.name === 'TASK');
    // initialTypeId 우선(존재하는 유형일 때만) → TASK → 첫 항목.
    const preferred = initialTypeId != null ? list.find((t) => t.id === initialTypeId) : undefined;
    setValue('typeId', preferred?.id ?? task?.id ?? list[0].id);
    // open 의존: 다이얼로그 재오픈 시 reset 이 typeId 를 지운 뒤 이 effect 가 다시 TASK 기본값을 채우도록 한다.
    // (개인 프로젝트는 select 가 숨겨져 사용자 보정이 불가하므로 payload typeId 누락을 막는 것이 특히 중요.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [types.data, open, projectKey]);

  const currentTypeId = watch('typeId');
  // 선택된 유형이 SUBTASK 인지 — parentNumber 입력 동적 노출 + 송신 분기에 사용 (Phase 4a).
  const selectedType = (types.data ?? []).find((t) => t.id === currentTypeId);
  const isSubtaskSelected = selectedType?.name === 'SUBTASK';
  // 에픽·이니셔티브(WP-2511)는 에픽 칩의 에픽을 상위로 둘 수 없다 — 서버가 400. 둘을 한 플래그로 다룬다.
  const isContainerSelected = isContainerType(selectedType?.name);

  // 유형이 EPIC/INITIATIVE/SUBTASK 로 바뀌면 에픽 해제 — 남은 값이 parentNumber 로 새면 백엔드가 400.
  useEffect(() => {
    if (isContainerSelected || isSubtaskSelected) setEpic(null);
  }, [isContainerSelected, isSubtaskSelected]);

  // 새로고침 시 입력값 유실 방지 (#620) — 모달이 열려 있고 제목/본문 중 하나라도
  // 입력되어 있으면 beforeunload 확인 다이얼로그를 띄운다.
  const titleValue = watch('title');
  const bodyValue = watch('body');
  // hasContent 는 버림 확인에도 쓰인다. 글자 없이 이미지만 올리는 중이어도(원문은 아직 빈 글자) 버리면 아까운 입력으로 본다.
  // 본문이 템플릿이 직전에 넣은 원문 그대로면 사람이 쓴 게 아니라 본문 내용으로 세지 않는다(제목이 있거나 업로드 중이면 그대로 센다).
  const bodyIsTemplateOnly = lastAppliedBody !== null && bodyValue === lastAppliedBody;
  const hasContent = hasIssueDraftContent(titleValue, bodyIsTemplateOnly ? '' : bodyValue) || uploading;
  // 프로젝트 칸 잠금(WP-1768) — 본문 이미지는 그 프로젝트 키 주소로 올라가고 서버는 같은 프로젝트 이미지만 이슈에 잇는다(나머지는 하루 뒤 정리).
  // 지금 프로젝트의 이미지를 넣었거나 올리는 중이면 프로젝트를 바꾸지 못하게 해 이미지가 조용히 사라지지 않게 한다.
  // 다른 프로젝트 이미지(다른 이슈 본문에서 붙여넣은 주소 등)는 어차피 이 이슈에 이어지지 않으므로 잠그지 않는다.
  const hasOwnImage = useMemo(() => bodyHasProjectImage(bodyValue ?? '', projectKey), [bodyValue, projectKey]);
  // 만드는 중에도 잠근다(WP-3640) — 응답 전에 프로젝트를 바꾸면 앞 프로젝트에 이미 만들어지는 이슈가 창에 그대로 남아, 새 프로젝트에 한 번 더 만들게 된다.
  // 이미지 잠금이 겹치면 「이미지」가 앞선다 — 안내 문구가 만드는 동안 사라졌다 나타나지 않게.
  const projectLock: ProjectLock = uploading || hasOwnImage ? 'image' : submitting ? 'creating' : null;
  useUnsavedChangesWarning(open && hasContent);

  // 제목이 비거나 공백만 남으면 AI 제안 이유를 지운다 — 옛 제목 기준 이유가 새 제목 아래 다시 뜨지 않게 한다.
  // 제목을 비우지 않고 고치기만 하면 이유를 남긴다(제안 직후 제목이 그대로여도 안 지워진다)(WP-2771).
  // 제목이 비워진 횟수(titleBlankCount)도 센다 — 제안 응답이 오기 전에 제목을 비웠다 다시 채운 경우를 응답 쪽이 알아보는 표시다(WP-2771).
  const titleBlankCount = useRef(0);
  useEffect(() => {
    if ((titleValue ?? '').trim() !== '') return;
    titleBlankCount.current += 1;
    setClassifyReason(null);
  }, [titleValue]);

  // AI 제안 핸들러 — 현재 폼 제목·본문으로 분류 요청.
  // 성공 시 type/priority 덮어쓰기, reason 표시. AI 제안 실패해도 폼 동작 보존.
  const handleClassify = () => {
    const title = watch('title') ?? '';
    const body = watch('body') ?? '';
    // 요청 시점에 제목이 비워진 횟수 — 응답 때 같지 않으면 그사이 제목을 비운 적이 있어 이유는 옛 제목 기준이다(WP-2771).
    const blankCountAtRequest = titleBlankCount.current;
    classify.mutate(
      { title, body },
      {
        onSuccess: (result) => {
          // 유형 제안 — 개인 프로젝트(personal=true)는 result.type 이 null 이므로 skip.
          if (result.type && types.data) {
            const matched = types.data.find((t) => t.name === result.type);
            if (matched) setValue('typeId', matched.id);
          }
          // 우선순위 덮어쓰기 — AI 제안도 사람 선택처럼 쳐 이후 템플릿 기본값이 덮지 않게 한다(라벨은 AI 가 안 건드린다).
          priorityTouched.current = true;
          setValue('priority', result.priority);
          // 응답을 기다리는 사이 제목을 비운 적이 있으면(지금 새 제목이 들어 있어도) 이유를 세우지 않는다 — 제목 비움 effect 가
          // 이미 지운 뒤라, 늦게 온 응답이 옛 제목 기준 이유를 되살려 새 제목 아래에 띄우지 않게 한다(WP-2771).
          if (titleBlankCount.current === blankCountAtRequest) setClassifyReason(result.reason);
        },
        // 서버 문구를 우선한다 — AI 연동 꺼짐(409 AI_DISABLED, WP-1640)·비서 없음(422)의 이유가 보이게.
        onError: (e) => {
          toast.error(extractApiError(e, 'AI 제안을 받지 못했습니다'));
        },
      },
    );
  };

  /**
   * 검사 실패 때 화면 위에서부터 첫 오류 칸으로 포커스한다(제목 → 본문 → 시작일 → 마감일 → 상위 이슈 번호) — 두 제출 경로가 함께 쓴다.
   * 본문은 편집칸 핸들(본문 끝으로 포커스), 나머지는 react-hook-form 이 쥔 입력 요소 ref(setFocus).
   * 모바일 시트의 날짜는 달력 칩이라 입력 요소가 없어 setFocus 가 아무것도 하지 않는다.
   */
  const focusFirstError = (errors: FieldErrors<CreateIssueFormData>) => {
    for (const name of ERROR_FOCUS_ORDER) {
      if (!errors[name]) continue;
      if (name === 'body') bodyEditorRef.current?.focus();
      else setFocus(name);
      return;
    }
  };

  const submit = async (data: CreateIssueFormData, mode: CreateMode) => {
    // 맡기기 일정이 틀리면(요일 없음·시각 형식) 만들지 않고 문구를 보인다 — 작업만 만들어지고 일정이 빠지지 않게 먼저 막는다.
    if (!intakeOnly && !ai.check()) return;
    // 업로드 중 이미지는 원문에 실리지 않아 그대로 만들면 이미지가 빠진다 — 마지막으로 막는다(버튼 비활성의 우회 경로 — 폼 제출 등).
    if (uploadingRef.current) {
      toast.error('이미지 업로드가 끝난 뒤 등록해 주세요');
      return;
    }
    const sendableLabelIds = labelIds.filter((id) => labelList.some((l) => l.id === id));
    const payload = intakeOnly ? { title: data.title, body: data.body || undefined } : {
      ...data,
      dueDate: data.dueDate || undefined,
      startDate: data.startDate || undefined,
      body: data.body || undefined,
      typeId: data.typeId ?? undefined,
      // 넘겨받은 상태가 지금 목록에 없으면(삭제돼 409 STATUS_DELETED·400 STATUS_NOT_FOUND 뒤 목록을 다시 받음, WP-936) 빼고 보낸다 — 서버가 할 일 기본
      // 상태로 만든다. 그대로 실으면 다시 눌러도 같은 409 만 되풀이한다. 목록을 아직 모르면(빈 배열) 넘겨받은 값을 그대로 싣는다.
      statusId: initialStatus?.id ?? (statuses.length === 0 ? initialStatusId : undefined),
      // SUBTASK=부모 태스크 번호, 일반 이슈=모바일 에픽 칩(R8, 백엔드는 일반 이슈 부모로 EPIC 만 허용 — 다른 프로젝트 에픽은 parentKey), EPIC=부모 불가.
      // 결과에 parentNumber 가 늘 있어 폼 값(...data)을 덮어쓴다.
      ...resolveCreateParent({
        isSubtask: isSubtaskSelected,
        // 에픽·이니셔티브는 에픽 칩의 상위를 보내지 않는다.
        isContainer: isContainerSelected,
        formParentNumber: data.parentNumber,
        epic,
        projectKey,
      }),
      // 고른 구성요소 — 칸이 보일 때만(구성원·사용 중 구성요소 있음). 담당자를 비워 두면 서버가 구성요소 담당자를 자동으로 붙인다.
      componentIds: showComponents && componentIds.length > 0 ? componentIds : undefined,
      // 고른 라벨 — 지금 프로젝트 라벨 목록에 있는 id 만(없어진 라벨 id 는 서버가 거절한다). 비면 생략.
      labelIds: sendableLabelIds.length > 0 ? sendableLabelIds : undefined,
    };
    if (pending.current) return;
    const sent = Symbol('issue-create');
    pending.current = sent;
    setSubmitting(true);
    try {
      const created = await create.mutateAsync(payload);
      // 맡기기가 켜져 있으면 일정 저장(·지금 실행)까지 하고 그 결과를 토스트로 알린다. 일정 저장이 실패해도 작업은 이미 있어 창을 닫는다.
      const handled = !intakeOnly && (await ai.afterCreate(created.number, mode));
      if (!handled) toast.success('이슈를 생성했습니다');
      // 응답을 기다리는 사이 놓은 만들기면 지금 창을 건드리지 않는다(abandonPending).
      if (pending.current !== sent) return;
      reset({ priority: 'MID' });
      onOpenChange(false);
    } catch (e) {
      // 처음 상태가 없어졌으면(WP-936) 서버 문구 「다른 상태를 골라 주세요」 대신 결과를 알린다 — 다이얼로그엔 상태 고르기가 없고,
      // 목록을 다시 받으면 위 statusId 가 빠져 다시 누르면 할 일 기본 상태로 만들어진다.
      if (isStatusGoneError(e)) {
        toast.error(`상태가 방금 삭제됐어요. 다시 만들면 '${defaultStatusOf(statuses, 'TODO')?.name ?? '할 일'}'로 만들어져요.`);
      } else {
        handleApiError(e, '이슈 생성에 실패했습니다');
      }
    } finally {
      if (pending.current === sent) abandonPending();
    }
  };

  return {
    // 할 일이 아닌 처음 상태면 다이얼로그에 「상태: 진행 중」처럼 보인다(접수 전용은 상태를 보내지 않으므로 없음).
    // 할 일 범주의 기본 상태(새 이슈 기본값)면 안내하지 않는다 — 「검토 중」처럼 다른 상태에서 연 경우만.
    statusNote: !intakeOnly && initialStatus && initialStatus.id !== defaultStatusOf(statuses, 'TODO')?.id ? initialStatus.name : null,
    form, types, intakeOnly, selectedType, isSubtaskSelected, isContainerSelected,
    classify, classifyReason, handleClassify,
    // 본문 칸(본문 모드 RichInput)에 넘길 것 — 두 화면이 같이 쓴다. bodyMode·imageUpload·두 콜백은 렌더마다 같은 참조.
    // key·initialBody·initialMentions — 프로젝트가 바뀌면 칸을 새 프로젝트 설정으로 다시 마운트하고 지금 본문·멘션 이름을 잇는다(WP-1768).
    bodyEditor: {
      ref: bodyEditorRef, bodyMode, imageUpload, members, onBodyChange, onUploadingChange,
      key: `${projectKey}:${templateVersion}`, initialBody: bodySeed.body, initialMentions: bodySeed.mentions,
    },
    // 시작일·마감일 칸에 펼치는 register 결과 — 덜 넣은 날짜 안내를 거두는 keyUp·blur 가 얹혀 있다(WP-1644).
    dateField,
    // 폼 제출(Enter·주 버튼) — 맡기기가 켜져 있으면 「만들고 지금 실행」, 아니면 만들기. 검사 실패면 첫 오류 칸으로 포커스.
    onSubmit: handleSubmit((d) => submit(d, 'run'), focusFirstError),
    // 「만들기만」 — 맡기기 일정은 저장하되 지금 실행하지 않는다.
    onSubmitOnly: handleSubmit((d) => submit(d, 'only'), focusFirstError),
    ai,
    // 버튼을 맡기기용(「만들고 지금 실행」/「만들기만」)으로 그릴지 — 맡겼거나 담당 AI 후보를 받는 중(그때는 잠가 둔다). 접수 전용은 맡기지 않는다.
    aiActions: !intakeOnly && (ai.active || ai.loading),
    // 버튼 비활성 = 생성 요청 중 또는 이미지 업로드 중. 「생성 중…」 문구는 실제 생성 요청 중일 때만(isCreating) — 업로드 중엔 「생성」 유지.
    // submitting 이 만들기 요청(create)부터 일정 저장·지금 실행까지 덮는다.
    isSubmitting: uploading || submitting,
    isCreating: submitting,
    hasContent, epic, setEpic,
    // 프로젝트 고르기 칸을 잠근 까닭(없으면 null).
    projectLock,
    // 구성요소(WP-933) — 칸 노출 여부·목록(보관 포함)·고른 id.
    showComponents, componentList, componentIds, setComponentIds,
    // 라벨(WP-2311) — 프로젝트 라벨 목록·고른 id·사람이 바꿨는가. setLabelIds 는 사람이 바꿀 때 쓴다(touched 표시).
    labelList, labelIds, setLabelIds,
    // 이슈 템플릿(WP-2311) — 지금 유형·프로젝트 유형 목록에 있는 다른 유형의 묶음·고른 것·고르기·본문을 못 덮었다는 안내·「바꾸기」. setPriority 는 사람이 우선순위를 바꿀 때 쓴다.
    templateGroups, selectedTemplateId, selectTemplate, templateBlocked, forceApplyTemplate, setPriority,
    // 이미지 업로드 중 — 「바꾸기」 잠금에 쓴다(isSubmitting 은 생성 요청까지 섞여 있다).
    uploading,
  };
}
