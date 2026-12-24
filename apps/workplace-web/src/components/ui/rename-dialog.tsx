// 이름 변경 Dialog — window.prompt() 대체용 재사용 컴포넌트 (#160).
// trigger 없이 open/onClose prop 으로 제어하는 제어 컴포넌트 방식.

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { FieldError, FormError } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useFieldHint } from '@/hooks/useFieldHint';
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './dialog';

interface RenameDialogProps {
  /** 다이얼로그 열림 여부 */
  open: boolean;
  /** 제목 (예: "라벨 이름 변경") */
  title: string;
  /** 초기 값 (현재 이름) */
  initialValue: string;
  /**
   * 확인 클릭 시 새 이름 전달. 빈 문자열이면 호출 안 됨.
   * Promise 를 반환하면(비동기 API 호출) 완료까지 대기 후 닫고, reject 되면 다이얼로그를
   * 유지한 채 인라인 에러로 표시한다(#696 — 컨테이너류 이름 중복 하드 차단 정책과 함께 도입).
   * 동기 함수(기존 호출부)는 그대로 즉시 닫힘 동작을 유지한다.
   */
  onConfirm: (newName: string) => void | Promise<void>;
  /** 취소/외부 클릭 시 닫힘 콜백 */
  onClose: () => void;
  /** reject 된 에러에서 표시할 메시지를 추출 — 미지정 시 인라인 에러를 표시하지 않고 그대로 전파(throw)한다. */
  extractError?: (error: unknown) => string;
  /** 확인 버튼 라벨 — 기본 "확인" */
  confirmLabel?: string;
  /** 입력 최대 길이 — 기본 40 */
  maxLength?: number;
  /**
   * true 이면 입력이 maxLength 에 닿았을 때 「최대 N자까지 입력할 수 있습니다.」 안내를 보인다(WP-2675).
   * 이름보다 긴 글(AI 초안 주제 등)을 받는 호출부가, 더 못 쳐지는 이유를 알리려고 켠다. 서버 오류가 있으면 그것이 우선.
   */
  limitNotice?: boolean;
  /**
   * 열릴 때 처음 선택할 범위 [시작, 끝] — 미지정 시 선택 없이 커서를 끝에 둔다. 파일 이름에서 확장자 앞까지만 선택할 때 쓴다(WP-335).
   * 고치기 전이면 포커스를 받을 때마다 다시 건다.
   */
  initialSelection?: (value: string) => [number, number];
  /**
   * 입력 칸의 접근 이름(aria-label) — 기본 "이름". 화면에 라벨이 없는 칸이라 스크린리더가 "편집 가능"으로만 읽지 않도록 항상 준다.
   * 무엇의 이름인지 구체적으로 알릴 호출부(예: "파일 이름")만 넘긴다(WP-2673).
   */
  inputLabel?: string;
  /**
   * 대화상자 설명(sr-only) — 기본 "새 이름을 입력하세요". 제목을 그대로 반복하지 않고 할 일을 안내한다(WP-2673).
   */
  description?: string;
  /**
   * 닫힐 때 초점 처리를 호출부가 맡는다(WP-3356, DeleteConfirmDialog 와 같은 모양) — preventDefault 하면 기본 복원을 건너뛴다.
   * 이름을 바꾸려던 행이 없어진 경우처럼 연 요소가 곧 사라질 때 쓴다.
   */
  onCloseAutoFocus?: (event: Event) => void;
}

/** initialSelection 미지정 시 — 선택 없이 커서를 끝에 둔다. */
const caretAtEnd = (value: string): [number, number] => [value.length, value.length];

export function RenameDialog({
  open,
  title,
  initialValue,
  onConfirm,
  onClose,
  extractError,
  confirmLabel = '확인',
  maxLength = 40,
  limitNotice = false,
  initialSelection = caretAtEnd,
  inputLabel = '이름',
  description = '새 이름을 입력하세요',
  onCloseAutoFocus,
}: RenameDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // 열린 뒤 고쳤는지 — 고친 뒤엔 포커스를 되찾아도 처음 선택을 다시 걸지 않는다.
  const [dirty, setDirty] = useState(false);
  // Enter 확인 — 한글 조합 Enter·macOS Chrome 확정 직후 꼬리 Enter 는 확인으로 보지 않는다(WP-331).
  const enterKey = useSingleLineEnter();
  // 실패 안내(FormError)와 입력 칸을 aria-describedby 로 잇는다 — 칸에 다시 초점이 올 때 실패 까닭도 함께 읽히게(WP-2674).
  const errorHint = useFieldHint(!!error);

  // 열리는 렌더에서 바로 초기값을 맞춘다 — 효과로 맞추면 Radix 자동 포커스(자식 효과)가 빈 값을 보고, 그걸 고치려 두었던 늦은
  // 포커스 타이머가 부하에서 사용자가 친 글자를 덮어썼다. 열린 동안 initialValue 가 바뀌어도 고치던 값은 그대로 둔다.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setValue(initialValue);
      setDirty(false);
      setError(null);
      setSubmitting(false);
    }
  }

  // 상한 도달 안내(limitNotice 일 때만) — 서버 오류(alert)가 있으면 내지 않는다. 오류가 아니라 알림이라 role=status 로 그리고,
  // 색도 오류색(text-destructive)이 아니라 흐린 글자로 그린다 — 스크린리더가 오류로 오해하지 않고, 시각적으로도 「지금 더 못 쳐짐」을 알린다(WP-2675 리뷰 후속).
  const notice = !error && limitNotice && value.length >= maxLength ? `최대 ${maxLength}자까지 입력할 수 있습니다.` : null;
  const noticeHint = useFieldHint(notice != null);
  // 실패 안내와 상한 안내는 함께 뜨지 않는다(notice 는 오류가 없을 때만) — 떠 있는 쪽과 잇되, 상한 안내는 알림이라
  // aria-invalid(오류 표시)는 오류가 있을 때만 건다(useFieldHint 는 aria-invalid 를 같이 주므로 안내 쪽은 id 만 쓴다).
  const hintInputProps = error
    ? errorHint.inputProps
    : notice != null
      ? { 'aria-describedby': noticeHint.id }
      : {};

  async function handleConfirm() {
    const trimmed = value.trim();
    if (!trimmed || submitting) return;
    setError(null);
    try {
      // onConfirm 이 Promise 를 반환하지 않는 기존 호출부는 즉시 resolve 되어 아래 onClose 로 이어진다.
      setSubmitting(true);
      await onConfirm(trimmed);
      onClose();
    } catch (err) {
      if (!extractError) throw err;
      setError(extractError(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent onClick={(e) => e.stopPropagation()} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{description}</DialogDescription>
        </DialogHeader>
        <Input
          value={value}
          aria-label={inputLabel}
          onChange={(e) => { setValue(e.target.value); setDirty(true); setError(null); }}
          onFocus={(e) => {
            // 고치기 전, 전체 선택으로 포커스를 받았을 때만 처음 선택 범위로 좁힌다. Radix 포커스 트랩은 열 때와 (⋯ 메뉴가 잠깐 가져간)
            // 포커스를 되찾을 때 focus() 직후 같은 호출에서 select() 하므로, 그 뒤·사용자 입력 전에 도는 마이크로태스크에서 본다.
            const el = e.currentTarget;
            if (dirty) return;
            queueMicrotask(() => {
              if (el.selectionStart === 0 && el.selectionEnd === el.value.length) {
                el.setSelectionRange(...initialSelection(el.value));
              }
            });
          }}
          onCompositionEnd={enterKey.onCompositionEnd}
          onKeyDown={(e) => enterKey.handleEnter(e, () => void handleConfirm())}
          maxLength={maxLength}
          {...hintInputProps}
          data-testid="rename-dialog-input"
        />
        <FormError id={errorHint.id} data-testid="rename-dialog-error">{error}</FormError>
        {limitNotice && (
          <FieldError
            id={noticeHint.id}
            className="text-muted-foreground"
            data-testid="rename-dialog-notice"
          >
            {notice}
          </FieldError>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button
            onClick={() => void handleConfirm()}
            disabled={!value.trim() || submitting}
            data-testid="rename-dialog-confirm"
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
