import { type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Path } from 'react-router-dom';

import { useAiPanelAwareDialog } from '@/components/ai/useAiPanelAwareDialog';
import { useNavigationHold } from '@/components/board-app/useNavigationHold';
import { useKeepTopCenterFloating } from '@/components/layout/HeaderDensityContext';
import { BELOW_TOP_CENTER_MAX_HEIGHT } from '@/components/layout/topCenterButton';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/overlay/select';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useAllProjects } from '@/hooks/queries/useProjects';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useMountAfterPaint } from '@/hooks/useMountAfterPaint';
import { isRichBodyTarget } from '@/lib/richBodyTarget';
import { preventDismissOnSearch } from '@/lib/searchDismiss';
import { cn } from '@/lib/utils';

import { CreateComponentsField } from '../../../components/components/CreateComponentsField';
import { AiClassifyButton } from '../../../components/issue/AiClassifyButton';
import { IssueBodyImageButton } from '../../../components/issue/IssueBodyImageButton';
import { RichInput } from '../../../components/mentions/RichInput';
import { ISSUE_PRIORITY_OPTIONS } from '../../../lib/issueGrouping';
import { getIssueTypeLabel } from '../../../lib/issueTypeLabels';
import { selectableCreateProjects } from '../../../lib/projectPermissions';
import { SUPPORTED_DATE_MAX, SUPPORTED_DATE_MIN } from '../../../lib/supportedDate';
import type { IssuePriority } from '../../../types/issue';
import { type ProjectLock, useIssueCreateForm } from '../hooks/useIssueCreateForm';
import { CreateAiHandoffSection } from './CreateAiHandoffSection';
import { CreateLabelsField } from './CreateLabelsField';
import { CreateTemplateField } from './CreateTemplateField';
import { IssueCreateProjectField } from './IssueCreateProjectField';
import { MobileIssueCreateSheet } from './mobile/MobileIssueCreateSheet';

type Props = {
  projectKey: string; open: boolean; onOpenChange: (v: boolean) => void; personal?: boolean;
  // 유형 기본값 오버라이드 — 에픽 패널 「＋ 에픽 만들기」가 EPIC id 를 넘긴다. 미지정 시 기존 TASK 기본.
  initialTypeId?: number;
  // 처음 상태(WP-464·WP-808) — 보드 컬럼의 「이슈 추가」가 그 컬럼의 프로젝트 상태 id 를 넘긴다.
  initialStatusId?: number;
  // 맡길 AI 미리 채우기(WP-1767) — 열리면 「AI 에게 맡기기」가 펼쳐져 그 AI 가 골라진다.
  initialAgentId?: number;
  // 창 안에서 프로젝트를 고른다(WP-1768) — 프로젝트가 정해지지 않은 곳(채팅·노트의 사람 카드)에서 연다. projectKey 는 처음 값 힌트(없으면 목록 첫 프로젝트).
  selectProject?: boolean;
  // 이 주소로 옮겨도 창을 품은 곳이 남는가(WP-3640) — 남으면 적던 내용이 사라지지 않으므로 이동을 붙들지 않는다.
  // 앱 셸의 전역 「일 맡기기」 창은 늘, 프로젝트 탭 틀은 탭 사이에서만 남는다. 없으면 pathname 이 바뀌는 이동을 모두 붙든다.
  outlivesRoute?: (to: Partial<Path>) => boolean;
};

/**
 * 데스크톱·모바일 구현이 받는 것 — renderProjectField 는 프로젝트 고르기 모드일 때 폼 맨 위에 그릴 칸.
 * lock(칸을 잠근 까닭)은 폼 훅만 알아 칸을 그리는 쪽에 넘겨 받는다.
 */
export type IssueCreateFormProps = Omit<Props, 'selectProject'> & { renderProjectField?: (lock: ProjectLock) => ReactNode };

// 새 이슈 생성 진입점 — 모바일(<1024px)은 전체 화면 시트(WP-196), 데스크톱은 기존 모달.
// 훅 순서가 바뀌지 않도록 분기는 이 얇은 래퍼에서만 하고 각 구현이 자기 훅을 쓴다.
export function IssueCreateDialog({ selectProject, ...props }: Props) {
  const isMobile = useIsMobile();
  if (selectProject) return <ProjectPickingIssueCreate {...props} isMobile={isMobile} />;
  return isMobile ? <MobileIssueCreateSheet {...props} /> : <DesktopIssueCreateDialog {...props} />;
}

/**
 * 프로젝트를 고르는 새 이슈 창(WP-1768) — 고른 프로젝트 키를 여기서 들고 폼(데스크톱·모바일)에 넘긴다. 폼 훅은 키가 바뀌면
 * 제목·본문만 남기고 나머지(유형·담당자·AI 맡기기 등)를 처음으로 돌린다. 폼 훅은 프로젝트 키가 있어야 유형·후보를 받으므로,
 * 목록을 받기 전이나 고를 프로젝트가 없으면 폼 대신 작은 안내 창을 그린다.
 */
function ProjectPickingIssueCreate({ isMobile, ...props }: Omit<Props, 'selectProject'> & { isMobile: boolean }) {
  const { open, onOpenChange } = props;
  const all = useAllProjects();
  const projects = selectableCreateProjects(all.data?.content);
  // 사용자가 고른 키 — 없으면 힌트, 그것도 목록에 없으면 첫 프로젝트.
  const [picked, setPicked] = useState<string | undefined>(undefined);
  // 힌트는 연 때의 것으로 둔다 — 앱 전역의 창은 화면을 옮겨도 남는데(outlivesRoute), 힌트를 따라가면 적던 이슈의 프로젝트가 말없이 바뀐다(WP-3640).
  const [hint, setHint] = useState(props.projectKey);
  // 다시 열면 고른 값을 버린다 — 렌더 중에 맞춰 효과 뒤 한 번 더 그리지 않게(열린 첫 렌더부터 처음 값으로 폼 훅이 열린다).
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setPicked(undefined);
      setHint(props.projectKey);
    }
  }
  const projectKey = [picked, hint].find((k) => k && projects.some((p) => p.key === k)) ?? projects[0]?.key;

  // 안내 창에서 폼으로 넘길 때는 한 번 거친다(WP-3640) — 폼의 도움말 공존 훅은 첫 렌더에 DOM 의 aria-modal 창을 「품은 모달」로
  // 세는데, 그때 안내 창이 아직 남아 있으면 공존을 포기해 나중에 「?」를 누를 때 폼이 다시 붙으며 본문이 비었다. 그래서 먼저 안내 창의
  // aria-modal 만 내려 그리고, 화면에 그리기 전(layout 효과)에 폼으로 바꾼다 — 빈 화면이 끼지 않는다.
  const [waited, setWaited] = useState(false);
  if (!projectKey && open && !waited) setWaited(true);
  useLayoutEffect(() => {
    if (projectKey && waited) setWaited(false);
  }, [projectKey, waited]);

  if (!projectKey || waited) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-testid="issue-create-project-pending"
          // 폼으로 넘길 때는 닫힘 포커스 복원도 막는다 — 늦게 도는 복원이 막 열린 폼(모달이 아니라 포커스를 가두지 않는다)에서 초점을 빼 간다.
          {...(projectKey ? { 'aria-modal': false, onCloseAutoFocus: (e: Event) => e.preventDefault() } : {})}
        >
          <DialogHeader><DialogTitle>새 이슈</DialogTitle><DialogDescription className="sr-only">새 이슈</DialogDescription></DialogHeader>
          <p className="text-sm text-muted-foreground" role={all.isPending ? 'status' : undefined}>
            {all.isPending
              ? '프로젝트를 불러오는 중…'
              : all.isError ? '프로젝트 목록을 불러오지 못했습니다' : '이슈를 만들 수 있는 팀 프로젝트가 없습니다'}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>닫기</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  const renderProjectField = (lock: ProjectLock) => (
    <IssueCreateProjectField projects={projects} value={projectKey} onChange={setPicked} lock={lock} />
  );
  // 고를 수 있는 것은 팀 프로젝트뿐이라 personal 은 기본값(false) 그대로 둔다.
  const formProps = { ...props, projectKey, renderProjectField };
  return isMobile ? <MobileIssueCreateSheet {...formProps} /> : <DesktopIssueCreateDialog {...formProps} />;
}

// 새 이슈 생성 모달. priority 기본 MID, dueDate 미지정 시 빈 문자열 → API 호출 직전 undefined 변환.
// 유형 select 의 기본값은 프로젝트 유형 목록에서 name === 'TASK' 인 id (없으면 첫 번째).
// personal=true 면 개인 프로젝트(#226) — 유형 select 를 숨긴다. 기본값 effect 가 typeId 를 TASK 로
// 채우므로 셀렉트가 없어도 payload 의 typeId 는 TASK 로 유지된다.
function DesktopIssueCreateDialog({ projectKey, open, onOpenChange, personal = false, initialTypeId, initialStatusId, initialAgentId, renderProjectField, outlivesRoute }: IssueCreateFormProps) {
  // 버림 확인(null 이면 닫힘) — 닫기 요청은 {}, 다른 화면으로 가려다 붙든 이동은 { run }(WP-3640).
  // ref 는 같은 값이다 — 저장 성공은 누를 때의 렌더에 묶인 handleOpenChange 를 부르므로, 그 뒤에 붙든 이동은 ref 로 읽는다.
  const [confirm, setConfirmState] = useState<{ run?: () => void } | null>(null);
  const confirmRef = useRef(confirm);
  const setConfirm = (next: { run?: () => void } | null) => {
    confirmRef.current = next;
    setConfirmState(next);
  };
  // 붙든 이동의 확인 창은 닫힌 검색 팔레트에서 열려 돌려줄 초점이 없다 — 「계속 작성」이면 이 창으로 돌린다.
  const contentRef = useRef<HTMLDivElement>(null);
  const focusBackRef = useRef(false);
  // 창이 닫히는 공통 경로(「버리기」·저장 성공) — 확인 창을 끝내 다시 열 때 남지 않게 하고, 붙든 이동이 있으면 한 번 한다.
  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      onOpenChange(nextOpen);
      return;
    }
    const run = confirmRef.current?.run;
    setConfirm(null);
    focusBackRef.current = false;
    onOpenChange(nextOpen);
    run?.();
  };
  // 품은 쪽이 바로 닫은 때(프로젝트가 바뀜)도 확인·붙든 이동을 버린다 — 남으면 다음에 연 빈 창이 버릴지 묻고 옛 곳으로 옮긴다.
  useEffect(() => {
    if (open) return;
    confirmRef.current = null;
    setConfirmState(null);
    focusBackRef.current = false;
  }, [open]);
  // 도움말을 열면 창이 그 옆으로 비켜서 적으며 찾아볼 수 있다(WP-3640, 일정 창과 같은 배치).
  const aiAware = useAiPanelAwareDialog({
    open,
    avoidHelp: true,
    handlers: {
      onEscapeKeyDown: (e) => { if (isRichBodyTarget(e.target)) e.preventDefault(); },
      // 상단 검색을 열어도 닫지 않는다 — 결과로 옮겨 갈 때는 아래 useNavigationHold 가 다룬다.
      onInteractOutside: preventDismissOnSearch,
    },
  });
  // 창이 열린 동안 검색·「?」를 흐린 막 위에 둔다 — 좁은 창에서 도움말을 열면 두 단추가 막 아래 헤더로 들어가, 누르면 닫기 요청이 됐다(WP-3640).
  useKeepTopCenterFloating(open);
  const f = useIssueCreateForm({ projectKey, open, onOpenChange: handleOpenChange, initialTypeId, initialStatusId, initialAgentId, contentKey: aiAware.modal });
  // 검색 결과·AI 답변 링크처럼 다른 화면으로 가는 앱 안 이동은 창째 지우므로, 적던 내용이 있으면 붙들고 버릴지 묻는다(WP-3640).
  // 빈 창은 묻지 않고 닫고 옮긴다 — 남겨 두면 옮겨 간 화면을 덮는다.
  useNavigationHold(
    open,
    (run) => {
      if (!f.hasContent) {
        handleOpenChange(false);
        run();
        return;
      }
      focusBackRef.current = true;
      setConfirm({ run });
    },
    (to, from, replace) => {
      const samePath = to.pathname === from;
      // 같은 주소의 replace(AI 채팅을 연 뒤 ?aiChat= 을 걷는 것 등)는 화면을 바꾸지 않아 늘 남는다 — 홈의 탭 되돌리기도 새로 들어올 때만 한다(shouldRestoreTab).
      if (replace && samePath) return true;
      if (!outlivesRoute) return samePath;
      // 빈 창은 품은 곳이 남더라도 pathname 이 바뀌면 닫는다.
      return outlivesRoute(to) && (f.hasContent || samePath);
    },
  );
  const { register, watch, setValue, formState: { errors } } = f.form;
  const { types, classify, classifyReason, isSubtaskSelected, intakeOnly } = f;
  // 본문 칸(본문 모드 RichInput)에 넘길 것 — 훅이 메모해 둔 같은 참조들.
  const { ref: bodyEditorRef, bodyMode, imageUpload, members, onBodyChange, onUploadingChange, key: bodyKey, initialBody, initialMentions } = f.bodyEditor;
  const currentTypeId = watch('typeId');
  // 제목 아래 칸은 첫 페인트 뒤에 그린다(WP-2531) — 클릭 처리 안의 마운트(본문 편집기·셀렉트 등)가 창이 보이는 것을 늦추지 않게.
  // 칸이 붙기 전(두 프레임 안, 길어야 200ms)의 제출은 바로 보내지 않고 미뤄 두었다가 칸이 붙으면 보낸다 —
  // 아래 칸 검증(하위 작업 부모 번호·날짜)에 걸려도 포커스할 칸이 있게, 그리고 빠른 Enter·클릭을 버리지 않게.
  const fieldsReady = useMountAfterPaint(open);
  const formRef = useRef<HTMLFormElement>(null);
  const [pendingSubmit, setPendingSubmit] = useState<'run' | 'only' | null>(null);
  const submitWhenReady = (e: FormEvent<HTMLFormElement>) => {
    if (!fieldsReady) {
      e.preventDefault();
      setPendingSubmit('run');
      return;
    }
    void f.onSubmit(e);
  };
  const submitOnlyWhenReady = () => {
    if (!fieldsReady) {
      setPendingSubmit('only');
      return;
    }
    void f.onSubmitOnly();
  };
  // 미뤄 둔 제출은 칸이 붙은 뒤 한 번만 보낸다. 그사이 창이 닫히면 버린다.
  useEffect(() => {
    if (!open) {
      setPendingSubmit(null);
      return;
    }
    if (!fieldsReady || pendingSubmit === null) return;
    setPendingSubmit(null);
    if (pendingSubmit === 'run') formRef.current?.requestSubmit();
    else void f.onSubmitOnly();
  }, [open, fieldsReady, pendingSubmit, f]);
  // 닫기 요청 공통 경로 — 제목·본문이 있으면 확인하고, 빈 폼은 바로 닫는다.
  const requestClose = () => {
    if (f.hasContent) setConfirm({});
    else handleOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (o) onOpenChange(true); else requestClose(); }} modal={aiAware.modal}>
      {aiAware.overlay}
      {/* 본문 칸 안의 Esc 는 창을 닫지 않고 칸(RichInput)에 맡긴다 — 멘션 팝업이 열려 있으면 팝업만 닫고, 아니면 onCancel(=닫기 요청).
          바로 닫으면 Esc 한 번에 팝업과 창이 함께 닫힌다. 칸 밖 Esc 는 지금처럼 닫기 요청. */}
      {/* 옆 패널이 열리면 창이 왼쪽으로 옮겨 떠 있는 검색·「?」 밑에 오므로, 닫기 단추가 덮이지 않게 그 아래로 내린다(WP-3640). */}
      <DialogContent
        ref={contentRef}
        className={cn(aiAware.contentClassName, !aiAware.covers && BELOW_TOP_CENTER_MAX_HEIGHT)}
        {...aiAware.contentProps}
      >
        {/* 유형 드롭다운(에픽/버그/스토리 등)과 무관한 중립 문구로 통일 — 유형별 동적 제목보다 단순하고 확장에 안전 (#641) */}
        <DialogHeader><DialogTitle>새 이슈</DialogTitle><DialogDescription className="sr-only">새 이슈</DialogDescription></DialogHeader>
        {/* noValidate — 날짜 칸 min/max·부모 번호 칸 min/step 을 넘는 값이면 브라우저 기본 검증(영문 말풍선)이 제출을 먼저
            막아 zod 의 한국어 안내가 그려지지 않는다(WP-900·WP-906). 검증은 zod 스키마 한 곳에서 한다. */}
        <form ref={formRef} noValidate onSubmit={submitWhenReady} className="space-y-4">
          {/* 프로젝트 고르기(WP-1768) — 프로젝트 없이 연 창만. 맨 위에 둔다(유형·담당 AI 후보가 이 값에 따라 바뀐다). */}
          {renderProjectField?.(f.projectLock)}
          {/* 보드 컬럼에서 연 경우 그 상태로 만들어진다는 것을 알린다(WP-464). */}
          {f.statusNote && (
            <p className="text-sm text-muted-foreground" data-testid="create-status-note">상태: {f.statusNote}</p>
          )}
          {/* 제목 — 필수 필드: FormField required 로 붉은 별표 표시 (캘린더 EventDialog 동일 패턴) */}
          <FormField label="제목" htmlFor="issue-title" required error={errors.title?.message}>
            <Input id="issue-title" {...register('title')} />
          </FormField>
          {fieldsReady && (<>
          {/* 이슈 템플릿(WP-2311) — 본문 바로 위. 프로젝트에 템플릿이 하나라도 있으면 그린다(지금 유형에 없어도 다른 유형 것을 고른다). 접수 전용·개인 프로젝트는 그리지 않는다. */}
          <CreateTemplateField
            groups={f.templateGroups}
            types={f.types.data ?? []}
            currentTypeId={currentTypeId}
            selectedId={f.selectedTemplateId}
            onSelect={f.selectTemplate}
            blocked={f.templateBlocked}
            onReplace={f.forceApplyTemplate}
            replaceDisabled={f.uploading}
          />
          {/* 라벨→입력 간격은 이 폼 전체에서 `space-y-2`(8px) 로 한 값이다(WP-3095) — FormField(제목) 가
              쓰는 값과 같아야 한다. 예전엔 이 자리만 `space-y-1`(4px) 이라 같은 폼 안에서 4px/8px 이 섞였다.
              본문·유형·우선순위·시작일·마감일·부모 칸과 함께 쓰는 프로젝트·라벨·템플릿·담당 AI 칸도 같은 값.
              더하여 라벨을 직접 자식으로 두는 칸에는 `block` 을 준다 — `<label>` 은 기본이 `inline` 인데
              인라인 박스는 세로 여백을 무시해 space-y 가 눈으로 보이지 않고(실측 3px) 제목(FormField·flex 라벨)만
              8px 로 어긋나기 때문이다. block 이 돼야 여백이 적용돼 간격이 실제로 8px 로 맞는다. */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              {/* 편집칸은 contenteditable 이라 <label htmlFor> 로 이어지지 않는다 — 이름은 편집칸의 ariaLabel 로 준다. */}
              <span className="text-sm font-medium">본문</span>
              <IssueBodyImageButton onFiles={(files) => bodyEditorRef.current?.insertImages(files)} />
            </div>
            {/* 본문 칸(WP-1657) — 본문 모드 RichInput: 원문(마크다운)을 그대로 두면서 붙여넣기·드롭·버튼으로 넣은 이미지를 칸 안에 그림으로 보인다.
                Enter 는 줄바꿈, Cmd/Ctrl+Enter 는 폼 제출(업로드 중엔 RichInput 이 부르지 않는다). 창이 열릴 때마다 새로 마운트돼 빈 칸으로 시작한다.
                창 안에서 프로젝트를 바꾸면(WP-1768) key 가 바뀌어 새 프로젝트 설정으로 다시 마운트되고 지금 본문(initialBody)을 잇는다.
                템플릿을 넣을 때도 key(templateVersion)로 다시 마운트된다.
                최대 40vh 에서 멈추고 안에서 스크롤 — 아래 칸·버튼이 밀려나지 않게. */}
            <RichInput
              key={bodyKey}
              ref={bodyEditorRef}
              bodyMode={bodyMode}
              imageUpload={imageUpload}
              members={members}
              initialBody={initialBody}
              initialMentions={initialMentions}
              ariaLabel="본문"
              placeholder=""
              inputTestId="issue-body"
              submitTestId="issue-body-submit"
              editorAria={{ invalid: !!errors.body, describedBy: errors.body ? 'issue-body-error' : undefined }}
              editorMaxHeightClass="max-h-[40vh]"
              onBodyChange={onBodyChange}
              onUploadingChange={onUploadingChange}
              // Cmd/Ctrl+Enter — 「생성」 버튼과 같은 폼 제출 경로(제목 검사·업로드 중 막기).
              onSubmit={() => void f.onSubmit()}
              onCancel={requestClose}
            />
            {/* 본문 상한(5만자) 초과 검증 실패를 그리지 않으면 「생성」이 아무 반응 없이 멈춘다(WP-929·WP-885). */}
            {errors.body && (
              <p id="issue-body-error" role="alert" className="text-sm text-destructive">
                {errors.body.message}
              </p>
            )}
          </div>
          {/* OPEN 프로젝트 비멤버는 접수만 한다(WP-477) — 유형·우선순위·일정·부모 칸과 AI 분류(유형·우선순위 제안) 대신 안내 한 줄. */}
          {intakeOnly ? (
            <p className="text-sm text-muted-foreground" data-testid="create-intake-notice">우선순위·일정은 처리팀이 정합니다</p>
          ) : (<>
          {/* AI 분류 제안 버튼 — 제목이 있을 때만 활성화. */}
          <AiClassifyButton
            hasTitle={!!(watch('title') ?? '').trim()}
            isPending={classify.isPending}
            reason={classifyReason}
            onClick={f.handleClassify}
          />
          {/* 유형(팀만)/우선순위/시작일/마감일 — 필드 수에 맞춰 컬럼 수를 맞춰 마지막 줄이 혼자 남지 않게 한다.
              팀은 4칸 한 줄이면 칸이 약 106px 라 날짜 입력의 연도가 잘려(WP-463) 2×2(유형·우선순위 / 시작일·마감일)로 둔다. */}
          <div className={personal ? 'grid grid-cols-3 gap-3' : 'grid grid-cols-2 gap-3'}>
            {/* 개인 프로젝트는 TASK 단일 유형(#226) — 유형 select 를 숨긴다(typeId 는 effect 가 TASK 로 채움). */}
            {!personal && (
              <div className="space-y-2">
                <label className="block text-sm font-medium" htmlFor="issue-type">유형</label>
                {/* shadcn Select — native <select> 대신 사용(다크모드 스타일 일관성 #270) */}
                {/* shadcn Select — value 는 항상 string 이어야 controlled 유지(undefined 면 mount→로드 사이 uncontrolled→controlled 전환 경고, #364). 미선택은 '' 로 표현. */}
                <Select
                  value={currentTypeId !== undefined ? String(currentTypeId) : ''}
                  // 빈 값은 무시 — 유형 목록이 캐시된 채 다시 열면 마운트 때 onValueChange('') 가 불려 typeId 가 0 이 되고 「생성」이 막혔다(WP-2531, issueCreateBody 회귀 테스트).
                  // 원인은 Radix SelectBubbleInput 의 마운트 change 로 추정(미확정).
                  onValueChange={(v) => { if (v) setValue('typeId', Number(v)); }}
                >
                  <SelectTrigger
                    id="issue-type"
                    data-testid="create-type-select"
                    aria-label="이슈 유형"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(types.data ?? []).map((t) => (
                      <SelectItem key={t.id} value={String(t.id)}>
                        {getIssueTypeLabel(t.name)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-2">
              <label className="block text-sm font-medium" htmlFor="issue-priority">우선순위</label>
              {/* shadcn Select — native <select> 대신 사용(다크모드 스타일 일관성 #270) */}
              <Select
                value={watch('priority') ?? 'MID'}
                // 유형 칸과 같은 이유로 빈 값(마운트 때 항목 등록 전 change)은 무시한다.
                onValueChange={(v) => { if (v) f.setPriority(v as IssuePriority); }}
              >
                <SelectTrigger id="issue-priority" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {/* 공용 5단계 선택지(매우 높음→매우 낮음, WP-886). */}
                  {ISSUE_PRIORITY_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <label className="block text-sm font-medium" htmlFor="issue-start">시작일</label>
              <Input
                id="issue-start"
                type="date"
                min={SUPPORTED_DATE_MIN}
                max={SUPPORTED_DATE_MAX}
                aria-invalid={!!errors.startDate || undefined}
                aria-describedby={errors.startDate ? 'issue-start-error' : undefined}
                {...f.dateField('startDate')}
              />
              {errors.startDate && (
                <p id="issue-start-error" role="alert" className="text-sm text-destructive">
                  {errors.startDate.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <label className="block text-sm font-medium" htmlFor="issue-due">마감일</label>
              <Input
                id="issue-due"
                type="date"
                min={SUPPORTED_DATE_MIN}
                max={SUPPORTED_DATE_MAX}
                aria-invalid={!!errors.dueDate || undefined}
                aria-describedby={errors.dueDate ? 'issue-due-error' : undefined}
                {...f.dateField('dueDate')}
              />
              {/* 마감일 오류도 그린다 — 안 그리면 「생성」이 막혀도 아무 안내가 없었다(WP-900). */}
              {errors.dueDate && (
                <p id="issue-due-error" role="alert" className="text-sm text-destructive">
                  {errors.dueDate.message}
                </p>
              )}
            </div>
          </div>
          {/* AI 에게 맡기기(WP-1315) — 마감일 바로 아래 늘 보이는 한 줄. 접힌 칸에 숨기지 않는다(설계 §4). */}
          <CreateAiHandoffSection ai={f.ai} disabled={f.isSubmitting} />
          {/* 구성요소(WP-933) — 우선순위 묶음 바로 아래. 구성원이고 사용 중 구성요소가 있을 때만 보인다. */}
          {f.showComponents && (
            <CreateComponentsField components={f.componentList} value={f.componentIds} onChange={f.setComponentIds} />
          )}
          {/* 라벨(WP-2311) — 우선순위·시작일 그리드 아래. 라벨은 프로젝트 공통이라 개인 프로젝트도 그린다. */}
          <CreateLabelsField labels={f.labelList} value={f.labelIds} onChange={f.setLabelIds} />
          {/* SUBTASK 선택 시에만 부모 number 입력 노출 (Phase 4a).
              valueAsNumber 로 number 변환 — 빈 값은 NaN 이 되어 송신 시 undefined. */}
          {isSubtaskSelected && (
            <div className="space-y-2">
              <label className="block text-sm font-medium" htmlFor="create-parent-number">
                부모 이슈 번호
              </label>
              <Input
                id="create-parent-number"
                type="number"
                min={1}
                aria-invalid={!!errors.parentNumber || undefined}
                aria-describedby={errors.parentNumber ? 'create-parent-number-error' : undefined}
                {...register('parentNumber', { valueAsNumber: true })}
                data-testid="create-parent-number"
              />
              {errors.parentNumber && (
                <p id="create-parent-number-error" role="alert" className="text-sm text-destructive">
                  {errors.parentNumber.message}
                </p>
              )}
            </div>
          )}
          </>)}
          </>)}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={requestClose}>취소</Button>
            {/* AI 에게 맡겼으면(WP-1315) 주 버튼이 「만들고 지금 실행」, 옆에 「만들기만」(일정만 저장). 아니면 지금처럼 「생성」 하나. */}
            {/* 담당 AI 후보를 받는 중이면 같은 두 버튼을 잠가 둔다 — 받기 전에 눌러 맡기기가 빠진 채 만들어지지 않게. */}
            {/* 「직접 실행」(WP-2291)이면 지금 실행이 없으므로 「만들기」 하나 — 만든 뒤 맡기기만 저장한다. */}
            {f.aiActions && f.ai.manual ? (
              <Button type="submit" disabled={f.isSubmitting || f.ai.loading} data-testid="create-manual">
                {f.isCreating ? '만드는 중…' : '만들기'}
              </Button>
            ) : f.aiActions ? (
              <>
                <Button type="button" variant="outline" disabled={f.isSubmitting || f.ai.loading} onClick={submitOnlyWhenReady} data-testid="create-only">
                  만들기만
                </Button>
                <Button type="submit" disabled={f.isSubmitting || f.ai.loading} data-testid="create-and-run">
                  {f.isCreating ? '만드는 중…' : '만들고 지금 실행'}
                </Button>
              </>
            ) : (
              <Button type="submit" disabled={f.isSubmitting}>{f.isCreating ? '생성 중…' : '생성'}</Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
      {/* 저장 성공은 훅의 부모 콜백으로 바로 닫고, 사용자의 닫기 요청·다른 화면으로의 이동만 폐기를 확인한다. */}
      <AlertDialog open={open && confirm !== null} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent
          data-testid="issue-create-discard-dialog"
          onCloseAutoFocus={(e) => {
            if (!focusBackRef.current) return;
            focusBackRef.current = false;
            e.preventDefault();
            contentRef.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>작성 중인 내용을 버릴까요?</AlertDialogTitle>
            <AlertDialogDescription>입력한 제목과 설명이 사라집니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="issue-create-discard-keep">계속 작성</AlertDialogCancel>
            <AlertDialogAction variant="destructive" data-testid="issue-create-discard-confirm" onClick={() => handleOpenChange(false)}>
              버리기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
