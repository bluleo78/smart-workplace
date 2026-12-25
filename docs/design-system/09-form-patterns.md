# 09. Form Patterns

폼 구성, 유효성 검사, 상태 표시에 관한 패턴을 정의한다.

**기술 스택**: React Hook Form(`^7.76`) + Zod(`^4.4`) via `@hookform/resolvers/zod`(`^5.2`). Zod 스키마는 `src/lib/validations/` 에 도메인별로 둔다(`auth.ts`, `contact.ts`, `issue.ts`, `project.ts`, `user.ts`, `userGroup.ts` 등). 폼 필드 래퍼는 `components/ui/form-field.tsx` 의 `FormField`([04 §B-2](./04-components.md))를 사용한다.

> 관련 문서: [04. Components](./04-components.md) · [06. Feedback States](./06-feedback-states.md) · [07. Iconography](./07-iconography.md)

> 설정·관리 화면의 폼 배치는 [03-spacing-layout.md — 설정 폼 = 주석 섹션](./03-spacing-layout.md#설정-폼--주석-섹션-wp-397) 을 따른다.

---

## A. Field Anatomy (필드 구조)

각 폼 필드는 **Label → Input → Hint(선택) → Error** 로 구성된다. 지켜야 할 입력 규칙은 `hint` 로 칸 아래에 늘 보인다 — placeholder 는 입력을 시작하면 사라지므로 규칙을 적지 않는다.

```
┌─ Label (Label 컴포넌트, required 시 빨간 *) ──┐
├─ Input (h-9, px-3 py-2, text-sm) ────────────┤
│  Hint (text-xs text-muted-foreground, 선택) ─┤
│  Error (text-sm text-destructive) ───────────┘
```

`FormField` 구조(aria 연결은 생략 — `hint`·`error` 는 `aria-describedby` 로 칸에 이어진다):

```tsx
// components/ui/form-field.tsx
export function FormField({ label, htmlFor, error, hint, required, children, className }: FormFieldProps) {
  return (
    <div className={cn('space-y-2', className)}>
      <Label htmlFor={htmlFor}>
        {label}
        {required && <span className="text-destructive ml-0.5">*</span>}
      </Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
```

---

## B. Spacing (간격 규칙)

| 위치 | Tailwind |
|------|----------|
| Label → Input → Hint → Error (필드 내부) | `space-y-2` (FormField 가 적용) |
| 필드 → 필드 (기본) | `space-y-4` |
| 필드 → 필드 (컴팩트, 다이얼로그) | `space-y-3` |
| 섹션 → 섹션 | `space-y-8` |

```tsx
// 기본 폼
<form className="space-y-4">
  <FormField label="제목" required>...</FormField>
  <FormField label="설명">...</FormField>
</form>

// 다이얼로그 폼(컴팩트) — 실측: GroupForm.tsx 가 space-y-3 사용
<form onSubmit={onSubmit} className="space-y-3">
  <FormField label="이름" htmlFor="g-name" error={form.formState.errors.name?.message}>
    <Input id="g-name" {...form.register('name')} />
  </FormField>
</form>

// 섹션 구분 폼
<form className="space-y-8">
  <section className="space-y-4">
    <h3 className="text-sm font-semibold">기본 정보</h3>
    <FormField label="제목">...</FormField>
  </section>
</form>
```

---

## C. Input States (입력 상태)

`Input`(`input.tsx`)은 4가지 상태를 가진다 (모두 shadcn 기본 클래스로 제공).

| 상태 | 시각적 표현 | Tailwind |
|------|-----------|---------|
| Default | 회색 테두리 | `border-input` |
| Focus | Ring + 테두리 강조 | `focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px]` |
| Error | 빨간 테두리 + Ring | `aria-invalid:border-destructive aria-invalid:ring-destructive/20` |
| Disabled | 50% 투명도, not-allowed | `disabled:opacity-50 disabled:pointer-events-none` |

```tsx
<Input
  {...form.register("name")}
  aria-invalid={!!errors.name}   // Error 상태 활성화 (빨간 테두리/Ring)
  disabled={!canEdit}            // Disabled 상태 활성화(편집 권한 없음 등)
/>
```

저장하는 동안의 입력 잠금에는 `disabled` 를 쓰지 않는다 — [저장 중 제출 단추](#저장-중-제출-단추)를 따른다.

---

## D. Input Heights (입력 높이)

| 크기 | 높이 | 사용 맥락 |
|------|------|----------|
| Default | `h-9` (36px) | 표준 폼 입력 |
| Small | `h-8` (32px) | 컴팩트/인라인 폼, 필터 |

```tsx
<Input className="h-9" placeholder="이슈 제목" />        {/* 기본 */}
<Input className="h-8 text-xs" placeholder="필터..." />  {/* 소형 */}
```

---

## E. Validation Timing (유효성 검사 시점)

워크플레이스 폼은 **대부분 기본 모드(`onSubmit`)** 를 사용한다 — `useForm()` 에 `mode` 를 지정하지 않으면 제출 시 검사하고, 이후 에러가 표시된 필드는 변경 시 재검사한다. 즉시 피드백이 필요한 일부 폼(예: `ProfileSettingsPage`)만 `mode: 'onChange'` 를 명시한다.

```tsx
// 기본 (대부분) — 제출 시 검사
const form = useForm<FormData>({
  resolver: zodResolver(schema),
  defaultValues: { name: '', parentId: null },
});

// 즉시 피드백이 필요한 폼만 명시
const form = useForm<FormData>({
  resolver: zodResolver(schema),
  mode: 'onChange',
});
```

> fire-hub 템플릿의 `mode: 'onBlur'` 표는 워크플레이스에 적용하지 않는다. 코드베이스 실측: 기본(onSubmit) + 일부 `onChange`.

---

## F. Standard Form Structure (표준 폼 구조)

React Hook Form + Zod 표준 패턴. Zod 스키마는 `lib/validations/` 에서 import 한다.

```tsx
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import { useEffect, useRef, type FormEvent } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { handleApiError } from "@/lib/api-error";
import { BUSY_PRIMARY_CLASS } from "@/lib/busyControl";
import { cn } from "@/lib/utils";
import { issueSchema, type IssueFormData } from "@/lib/validations/issue";

// 저장 중 잠근 입력의 모양 — opacity 를 쓰지 않아 초점 링은 그대로 남는다
const LOCKED_FIELD_CLASS =
  "cursor-progress border-input/50 text-foreground/50 placeholder:text-muted-foreground/50";

// 닫으면 언마운트되는 폼이다. open 만 바뀌고 남아 있는 창은 아래 「저장 중 제출 단추」를 본다
function IssueForm({ onSuccess, onCancel }: { onSuccess: () => void; onCancel: () => void }) {
  const form = useForm<IssueFormData>({
    resolver: zodResolver(issueSchema),
    defaultValues: { title: "", description: "" },
  });
  const { errors, isSubmitting } = form.formState;

  // 저장 중의 제출을 막는 표시와, 폼이 아직 화면에 있는지 — 아래 「저장 중 제출 단추」
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = form.handleSubmit(
    async (data) => {
      try {
        await createIssue(data); // useMutation 의 mutateAsync — 목록 갱신은 그 훅의 onSuccess 가 한다
        toast.success("이슈가 생성되었습니다");
        // 저장 중에 취소해 닫은 폼이면 다시 연 창을 닫지 않는다
        if (mountedRef.current) onSuccess();
      } catch (err) {
        submittingRef.current = false;
        handleApiError(err, "이슈 생성에 실패했습니다");
      }
    },
    () => {
      submittingRef.current = false; // 검증 실패
    },
  );

  // 저장 중의 제출은 handleSubmit 을 부르기 전에 무시한다
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    void submit(e);
  };

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {/* 폼 수준 에러 (선택) */}
      {errors.root && (
        <p className="text-sm text-destructive">{errors.root.message}</p>
      )}

      <FormField label="제목" htmlFor="title" error={errors.title?.message} required>
        <Input
          id="title"
          {...form.register("title")}
          readOnly={isSubmitting}
          className={cn(isSubmitting && LOCKED_FIELD_CLASS)}
          aria-invalid={!!errors.title}
          placeholder="이슈 제목을 입력하세요"
        />
      </FormField>

      <FormField label="설명" htmlFor="description" error={errors.description?.message}>
        <Textarea
          id="description"
          {...form.register("description")}
          readOnly={isSubmitting}
          className={cn(isSubmitting && LOCKED_FIELD_CLASS)}
          aria-invalid={!!errors.description}
          placeholder="설명을 입력하세요 (선택)"
          rows={4}
        />
      </FormField>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          취소
        </Button>
        <Button
          type="submit"
          aria-disabled={isSubmitting || undefined}
          aria-busy={isSubmitting || undefined}
          className={cn(isSubmitting && ["cursor-progress", BUSY_PRIMARY_CLASS])}
        >
          {isSubmitting && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
          저장
        </Button>
      </div>
    </form>
  );
}
```

### 저장 중 제출 단추

- 제출 단추를 저장 중에 `disabled` 로 끄지 않는다. 삭제·보내기처럼 누른 뒤 처리하는 동안 못 쓰게 되는 다른 단추도 같다. 방금 누른 단추가 꺼지면 키보드 초점이 본문으로 떨어져, 저장이 실패하거나 확인 창이 닫힌 뒤 돌아올 곳이 없다. `aria-disabled`·`aria-busy` 로 알린다.
- `aria-disabled` 는 누르기를 막지 않으므로 저장 중의 제출은 처리 함수에서 무시한다. `handleSubmit` 을 부르기 전에 ref 로 막는다 — `isSubmitting` 상태만 보면 다시 그리기 전의 두 번째 제출을 놓치고, `handleSubmit` 안에서 막으면 무시한 제출이 끝나며 `isSubmitting` 을 먼저 false 로 돌린다.
- 꺼지지 않는 단추는 Enter 를 누르고 있으면 반복해서 눌린다 — 저장이 바로 실패해 막기가 풀리면 요청이 되풀이된다. 누르고 있는 Enter 의 반복 입력(`e.repeat`)은 막는다. `busyPrimaryProps`(`lib/busyControl.ts`)를 펼치면 함께 막히고, 쓰지 않는 단추는 같은 파일의 `preventHeldEnter` 를 `onKeyDown` 에 건다. 저장 뒤에도 남는 `<form>` 은 입력칸에서 누르고 있는 Enter 로도 되풀이해 제출되므로 `<form>` 의 `onKeyDown` 에 건다 — Textarea 가 있으면 줄바꿈의 반복까지 막히니 한 줄 칸에만 건다.
- 저장이 끝나면 닫히는 폼은 검증·저장이 실패했을 때만 막기를 푼다 — 성공 뒤 닫히는 동안 다시 누르면 두 번 만들어진다. 저장 뒤에도 남는 폼은 `finally` 에서 푼다([05 설정/폼 페이지](./05-page-patterns.md)).
- 위 예시는 **닫으면 언마운트되는 폼**용이다. `DialogContent` 안의 폼은 닫히는 애니메이션 동안 남아 있으므로, 그사이 다시 열려도 새 폼이 되게 열 때마다 `key` 를 바꾼다. `open` 만 바뀌고 계속 마운트돼 있는 창에 그대로 쓰면 막기가 풀리지 않아 다시 연 창의 저장이 무시되고, 저장 중에 취소하고 다시 연 창을 앞 저장이 닫는다. 이런 창은 이렇게 한다(참조: `GroupForm` 의 `sessionRef`·`locked`).
  - 여닫을 때마다 막기 표시를 담은 회차 객체를 새로 만들고(`sessionRef.current = { saving: false }`), 열 때 잠금 상태를 풀고 폼을 초기화한다.
  - 저장은 시작할 때의 회차를 끝까지 쓴다. 창을 닫거나 잠금을 푸는 일은 `sessionRef.current` 가 아직 그 회차일 때만 한다.
  - 잠금 표시는 `isSubmitting` 대신 따로 둔 상태로 한다 — `isSubmitting` 은 앞 회차의 저장이 끝날 때도 바뀐다.
  - 닫히는 동안(`open` 이 false)의 제출은 무시한다.
  - 위 네 가지는 공용 훅 `useSaveSession`(`apps/workplace-web/src/hooks/useSaveSession.ts`)이 한다. `react-hook-form` 을 쓰지 않는 대화상자는 직접 만들지 않고 이 훅을 쓴다 — 저장 함수에서 `begin()` 이 null 이면 그만두고, 성공하면 `attempt.isCurrent()` 일 때만 닫고, 실패하면 `attempt.release()` 를 부른다. 닫으면 언마운트되는 폼도 같다(부모가 다시 연 창을 앞 저장이 닫지 않게).
- 저장이 끝나면 닫히거나 저장된 값으로 다시 맞춰지는 폼은 저장 중에 입력도 잠근다 — 그동안 고친 글은 저장되지 않고 사라진다. `disabled` 는 초점을 잃으므로 `readOnly` 를 쓴다. Select 처럼 `readOnly` 가 듣지 않는 것은 `aria-disabled` 로 알리고, `open` 을 제어해 목록이 열리지 않게 하며, 변경을 처리 함수에서 무시한다 — 공용 `Select`(`components/overlay/select`)는 `locked` 를 넘기면 이 셋과 잠긴 모양을 함께 한다.
- 잠근 입력은 잠긴 것이 보이게 한다 — `readOnly` 만으로는 평소와 똑같아 보인다. 초점 링은 두고 글자·테두리 색만 옅게 하며(`lib/busyControl.ts` 의 `LOCKED_FIELD_CLASS`), Select 처럼 호버로 바탕색이 바뀌는 칸은 그 색도 멈춘다. Input·Textarea 는 `lockedFieldProps(saving)`, 체크박스는 `lockedCheckboxProps(saving, 바꾸는 함수)`, 기본 단추는 `busyPrimaryProps(saving)`(같은 파일)를 펼쳐 쓴다. 색상 견본·아이콘 고르개(`ColorTokenPicker`·`IssueTypeIconPicker`)는 `locked` 를 넘긴다.
- 단추든 입력이든 저장 중에도 초점 표시가 흐려지지 않아야 한다. 단추에 `opacity-*` 를 주면 초점 링까지 옅어지고, 바탕색만 옅게 하면 바탕이 거의 없는 outline·link 는 잠긴 것이 보이지 않는다. 색을 직접 적지 않고 `apps/workplace-web/src/lib/busyControl.ts` 의 변형별 클래스를 쓴다 — 기본(default) 단추는 `BUSY_PRIMARY_CLASS`, outline 은 `BUSY_OUTLINE_CLASS` 이고, 나머지는 그 파일의 주석을 본다. 맞는 것이 없는 변형은 이 파일에 더한다. `cn()` 에서는 단추에 직접 준 색 클래스보다 뒤에 둔다(앞에 두면 그 색에 밀린다).
- 취소 단추는 저장 중에도 끄지 않는다. 닫은 뒤 끝난 저장이 다시 연 창을 닫지 않게, 폼이 아직 화면에 있을 때만 `onSuccess` 를 부른다. 그래서 `onSuccess` 는 창 닫기만 맡는다. 목록 갱신처럼 창이 닫혀도 해야 하는 일은 mutation 훅(`useMutation`)의 `onSuccess` 에서 한다 — 폼의 `onSuccess` 에 두면 저장 중에 취소했을 때 빠진다.
- 권한이 없거나 고른 것이 없는 등 누르기 전부터 쓸 수 없는 단추는 `disabled` 를 써도 된다. 저장을 마치면 「바뀐 것 없음」이 되는 저장 단추는 예외다 — 방금 누른 단추가 꺼지므로 `busyPrimaryProps(saving, !isDirty)` 로 알리고 제출을 처리 함수에서 무시한다(참조: 프로젝트 설정 `RepositorySettings`).
- 참조 구현: `apps/workplace-web/src/components/contacts/GroupForm.tsx`. 계속 마운트돼 있는 창의 회차 처리와 단추·잠근 입력의 모양을 참조한다. 이 창은 `isSubmitting` 을 쓰지 않아 `handleSubmit` 안에서 막는다 — `isSubmitting` 으로 표시하는 폼은 위 예시처럼 앞에서 막는다. 이미 `disabled` 를 쓰는 화면은 그 화면을 고칠 때 함께 바꾼다.

### 입력 대화상자는 Enter 로 제출한다

- 입력 대화상자의 이름·제목 같은 한 줄 입력칸에서 Enter 는 주 단추(저장·만들기 등)와 같은 동작을 한다.
- react-hook-form 등 폼으로 만든 창은 `<form onSubmit>` 과 submit 단추를 쓴다. 그 밖에는 `useSingleLineEnter` 를 입력칸에 건다. 이름·제목처럼 한글을 넣는 칸은 훅을 쓴다 — 훅은 글자를 확정하는 조합 Enter, 확정 직후의 꼬리 Enter, 누르고 있어 생긴 자동 반복 Enter 를 동작으로 보지 않는다.

```tsx
const enterKey = useSingleLineEnter(); // @/hooks/useSingleLineEnter
const { saving, begin } = useSaveSession(open); // @/hooks/useSaveSession

const submit = async () => {
  if (!name.trim()) return; // 단추의 비활성 조건
  const attempt = begin(); // 저장 중이거나 닫히는 중이면 null
  if (!attempt) return;
  try {
    await save({ name });
    if (attempt.isCurrent()) onOpenChange(false);
  } catch {
    attempt.release();
  }
};

<Input
  value={name}
  {...lockedFieldProps(saving)}
  onChange={(e) => setName(e.target.value)}
  onCompositionEnd={enterKey.onCompositionEnd}
  onKeyDown={(e) => enterKey.handleEnter(e, () => void submit())}
/>
<Button onClick={() => void submit()} disabled={!name.trim()} {...busyPrimaryProps(saving)}>저장</Button>
```

- 단추와 Enter 는 같은 함수를 부른다. Enter 는 단추의 `disabled` 를 거치지 않으므로, 그 함수 맨 앞에서 비활성 조건을 보고 `begin()` 으로 저장 중·닫히는 중을 거른다([저장 중 제출 단추](#저장-중-제출-단추)).
- 날짜·시각 칸은 그 칸 하나만 있는 창(예: 메일 예약, 녹음 시각 고치기)에서만 Enter 로 제출한다. 다른 칸과 함께 있는 날짜 칸에는 걸지 않는다 — 날짜를 고르는 중에 나머지를 채우지 못한 채 제출된다.
- 예외: 여러 줄 칸(Textarea)의 Enter 는 줄바꿈이다. 검색칸은 제출 대상이 아니다. 이름을 입력해 확인하는 삭제 창(`DeleteBoardDialog`)은 Enter 로 지우지 않는다.
- 참조 구현(Enter 연결·저장 중 잠금·회차): `apps/workplace-web/src/pages/projects/components/SaveAsTemplateDialog.tsx`.

---

## G. Error Display Pattern (에러 표시 패턴)

에러 발생 위치에 따라 표시 방법이 다르다.

### 폼 수준 에러 (Form-level)

폼 전체에 영향을 주는 에러(서버 충돌, 권한 없음 등)는 폼 상단에 표시한다.

```tsx
{errors.root && <p className="text-sm text-destructive">{errors.root.message}</p>}

// API 에러를 폼 수준으로 끌어올릴 때
catch (err) {
  form.setError("root", { message: extractApiError(err, "저장에 실패했습니다") });
}
```

### 필드 수준 에러 (Field-level)

`FormField` 가 `error` prop 을 받아 입력 아래에 자동 표시한다.

```tsx
<FormField label="제목" htmlFor="title" error={errors.title?.message}>
  <Input id="title" {...form.register("title")} aria-invalid={!!errors.title} />
</FormField>
```

### API 에러 (Toast)

비동기 에러는 토스트로 표시한다. 워크플레이스는 `handleApiError(err, fallback)` 래퍼를 표준으로 쓴다 — **`fallback`(두 번째 인자)은 필수**다([06 §C](./06-feedback-states.md)).

```tsx
catch (err) {
  handleApiError(err, "삭제에 실패했습니다");
}
```

> TanStack Query mutation 을 쓰는 폼은 `mutation.onError` 에서 `handleApiError` 를 한 번만 처리하고, 컴포넌트 `catch` 는 비워두기도 한다(`GroupForm.tsx`). 에러 토스트가 중복되지 않게 한 곳에서만 처리한다.

---

## H. Select / Combobox 패턴

워크플레이스 폼은 `Controller` 대신 RHF 의 `watch`/`setValue` 로 비제어 입력(native `select`, shadcn `Select`)을 연결하는 경우가 많다(실측: `GroupForm.tsx`).

```tsx
// native select + setValue/watch (GroupForm 패턴)
<FormField label="상위 그룹" htmlFor="g-parent">
  <select
    id="g-parent"
    className="w-full rounded-md border bg-background px-3 py-2 text-sm"
    value={form.watch('parentId') ?? ''}
    onChange={(e) => form.setValue('parentId', e.target.value ? Number(e.target.value) : null)}
  >
    <option value="">최상위</option>
    {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
  </select>
</FormField>
```

shadcn `Select` 를 RHF 와 쓸 때도 동일하게 `value`/`onValueChange` 를 `watch`/`setValue` 에 연결한다:

```tsx
<FormField label="가시성" error={errors.visibility?.message} required>
  <Select
    value={form.watch('visibility')}
    onValueChange={(v) => form.setValue('visibility', v as Visibility, { shouldValidate: true })}
  >
    <SelectTrigger aria-invalid={!!errors.visibility}>
      <SelectValue placeholder="선택하세요" />
    </SelectTrigger>
    <SelectContent>
      <SelectItem value="SHARED">공유</SelectItem>
      <SelectItem value="PERSONAL">개인</SelectItem>
    </SelectContent>
  </Select>
</FormField>
```

옵션이 많아 검색이 필요하면 `@/components/overlay/popover` 의 `Popover`·`PopoverContent`(`aria-label` 또는 `aria-labelledby` 필수 — 타입이 막는다) 안에 `Command` 를 둔다. 따라 할 실제 예는 `pages/projects/components/MemberSearchPopover.tsx`(`Command` 만 쓰는 목록은 `IssueParentPicker.tsx`). 단일 선택 콤보박스는 아래 규칙을 지킨다:

- 트리거는 `role="combobox"`·`aria-expanded={open}` — 스크린리더가 펼침 상태를 읽는다.
- 내용은 `className="w-(--radix-popover-trigger-width) p-0"` — 트리거 폭에 맞추고 `Command` 가 여백을 가진다.
- `open` 을 제어형으로 두고 후보를 고르면 닫는다.
- `CommandList` 에도 한국어 `label` 을 준다 — 없으면 스크린리더가 cmdk 기본 이름 「Suggestions」로 읽는다(WP-731).

```tsx
const [open, setOpen] = useState(false)

<Popover open={open} onOpenChange={setOpen}>
  <PopoverTrigger asChild>
    <Button variant="outline" role="combobox" aria-expanded={open}>
      {selected?.name ?? '담당자 선택'}
    </Button>
  </PopoverTrigger>
  <PopoverContent aria-label="담당자 검색" className="w-(--radix-popover-trigger-width) p-0">
    <Command>
      <CommandInput placeholder="멤버 검색..." />
      <CommandList label="멤버 후보">
        <CommandEmpty>결과 없음</CommandEmpty>
        <CommandGroup>
          {members.map((m) => (
            <CommandItem key={m.id} value={m.name} onSelect={() => { onChange(m); setOpen(false) }}>
              {m.name}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  </PopoverContent>
</Popover>
```

---

## I. 리치 텍스트 / 멘션 입력 (tiptap)

이슈 댓글, 팀 채팅, 메일 본문처럼 **멘션·리치 입력**이 필요한 곳은 `Textarea` 대신 tiptap(`@tiptap/*`) 기반 컴포넌트를 사용한다. 이는 RHF `register` 대상이 아니라, 자체 상태(에디터)를 갖고 `onSubmit(body)` 콜백으로 직렬화된 본문을 넘긴다.

| Component | File | 용도 |
|-----------|------|------|
| `RichInput` | `components/mentions/RichInput.tsx` | 멘션 칩 + `@` suggestion. **Enter=전송, Shift+Enter=줄바꿈, Esc=취소**. 한글 IME 조합은 ProseMirror 가 처리 |
| `MailComposer` | `components/mail/MailComposer.tsx` | 메일 본문 작성 |

```tsx
// 이슈 댓글/채팅 입력 — RHF 가 아닌 자체 onSubmit 콜백
<RichInput
  members={mentionCandidates}
  placeholder="댓글 입력 (Shift+Enter 로 줄바꿈)"
  onSubmit={(body) => createComment({ body })}
  submitLabel="등록"
  clearOnSubmit
  inputTestId="comment-input"
  submitTestId="comment-submit"
/>
```

> 멘션 본문 직렬화/역직렬화는 `components/mentions/mentionSerialize.ts` 의 `serializeToBody`/`bodyToDoc` 이 담당한다. 단순 텍스트 입력에는 tiptap 을 쓰지 않고 `Input`/`Textarea` 를 쓴다.

---

## J. 비밀번호 입력

인증 폼의 비밀번호는 `PasswordInput`([04 §B-5](./04-components.md))를 쓴다 — 표시/숨김 토글 내장, 표준 input 속성 forwarding.

```tsx
<FormField label="비밀번호" htmlFor="password" error={errors.password?.message} required>
  <PasswordInput
    id="password"
    {...form.register("password")}
    autoComplete="current-password"
    aria-invalid={!!errors.password}
  />
</FormField>
```

---

## K. Zod 스키마 컨벤션

스키마는 `src/lib/validations/<domain>.ts` 에 두고, 타입은 `z.infer` 로 도출한다. optional 필드는 빈 문자열을 허용하고 백엔드가 null 로 정규화하는 패턴을 쓴다(실측: `contact.ts`).

```ts
// lib/validations/contact.ts (발췌)
import { z } from "zod";

export const externalContactSchema = z.object({
  name: z.string().trim().min(1, "이름을 입력하세요").max(120, "120자 이내"),
  email: z.string().trim().max(255, "255자 이내")
    .refine((v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "유효한 이메일을 입력하세요"),
  visibility: z.enum(["SHARED", "PERSONAL"]),
});

export type ExternalContactFormData = z.infer<typeof externalContactSchema>;
```

> 에러 메시지는 **한국어**로 작성한다. 서버 검증 메시지도 한국어이며, `extractApiError` 가 필드 검증 오류(`errors`)의 첫 메시지를 우선 토스트로 노출한다([06 §C](./06-feedback-states.md)).

---

## L. 접근성 (Accessibility)

- `<label>` 과 입력은 반드시 연결한다 — `FormField` 의 `htmlFor` + 입력의 `id`.
- 필수 필드는 `required` prop(시각적 `*`)을 제공한다.
- 에러 상태는 입력에 `aria-invalid={!!errors.field}` 로 전달한다.
- 단독 아이콘 컨트롤(비밀번호 토글, 검색 clear)은 `aria-label` 을 갖는다(공통 컴포넌트에 내장됨).

```tsx
<FormField label="이름" htmlFor="name" error={errors.name?.message} required>
  <Input id="name" {...form.register("name")} aria-invalid={!!errors.name} />
</FormField>
```

---

## M. 설정 화면 설명은 매뉴얼 도움말 (WP-1508)

폼형 설정 화면(`SettingsPage width="form"`)을 새로 만들면 화면 안 가이드 문구를 코드에 두지 않는다. 매뉴얼 해당 장에 절을 쓰고(manual-authoring 스킬 — 제목에 `{help=<id>}`), 화면은 `SettingsPage help={{ id, name }}` 을 넘기고 화면 칸에 `data-help="<id>"` 를 단다. 배치는 [03 §설정 화면 설명](03-spacing-layout.md), 구성은 [04 §A-3](04-components.md).

- 문구 규칙(합니다체, 코드로 확인한 사실만)은 매뉴얼 문체·용어 계약을 따르고, 어미 변환은 [06 §F 문구 문체](06-feedback-states.md)를 본다.
- 대상에 따라 규칙이 다르면(팀 vs 개인 프로젝트) 절을 나눈다 — 한 문단에 조건을 섞지 않는다.
