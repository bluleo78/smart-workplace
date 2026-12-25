// 설정 › 메일 계정 「서명」 카드(WP-1517) — 사용자당 하나인 메일 서명을 만들고 자동으로 넣을 메일 종류를 고른다.
// Outlook 서명을 복사해 붙여 넣는 것이 주 경로라 안내문을 편집기 위에 둔다. 「비우기」는 편집기만 비우고, 서버 반영은 「저장」이 한다.
// 저장하면 서버가 정리한 HTML(이미지는 서명 이미지 경로로 바뀜)로 편집기를 갈아 끼우고, 가져오지 못한 이미지가 있으면 개수를 알린다.
// 다만 저장하는 동안 편집기·스위치를 더 고쳤으면 그 고친 값을 덮지 않는다(바뀜으로 남겨 다시 저장하게 한다).
// 표·인라인 style·글꼴·클래스 서식이 든 서명을 붙여 넣으면(WP-1726) 편집기 대신 「붙여넣은 서명 · 원본 그대로」 미리 보기로 바뀌고
// pasted=true 로 저장한다 — 원본 HTML 은 서버 정리만 거쳐 작성창·발송에 그대로 쓰인다. 다시 열어도 미리 보기로 열린다.
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { SettingsSection, SettingsToggleGroup, SettingsToggleRow } from '@/components/layout/SettingsSection';
import { LoadErrorState } from '@/components/LoadErrorState';
import {
  MailSignatureEditor,
  type MailSignatureEditorHandle,
} from '@/components/mail/signature/MailSignatureEditor';
import { PastedSignaturePreview, type SignatureClipboard } from '@/components/mail/signature/PastedSignaturePreview';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useMailSignature, useUpdateMailSignature } from '@/hooks/queries/useMailSignature';
import { useListUnavailable } from '@/hooks/useListUnavailable';
import { BUSY_OUTLINE_CLASS, busyPrimaryProps } from '@/lib/busyControl';
import { plainTextToMailHtml } from '@/lib/mailQuote';
import { toPastedSignatureHtml } from '@/lib/mailSignaturePaste';
import type { MailSignature } from '@/types/mailSignature';

/**
 * 「서명」 카드 — 서명을 불러오는 동안은 편집기 자리 스켈레톤, 첫 조회가 실패하면 다시 시도.
 * 서명이 있으면 재조회가 실패해도 폼을 유지한다(고치던 내용을 잃지 않게). 다시 부르는 동안에도 실패 안내를 남겨
 * 누른 「다시 시도」의 초점이 사라지지 않고, 성공하면 LoadErrorState 가 초점을 옮긴다(WP-3612).
 * 받은 적 없이 연결이 끊겨 멈춰도 같은 안내로 끊김을 알린다.
 */
export function MailSignatureCard() {
  const signature = useMailSignature();
  const { errorProps } = useListUnavailable(signature, 'mail-signature', '서명을 불러오지 못했습니다');

  return (
    // 도움말 문맥(WP-1506) — 매뉴얼 14장 「메일 서명을 만든다」 절과 짝. 값은 글자 그대로 둔다(manual:check 가 소스에서 본다).
    <div data-help="mail-signature">
      <SettingsSection title="서명" data-testid="mail-signature-card">
        {signature.data ? (
          <SignatureForm saved={signature.data} />
        ) : errorProps ? (
          <LoadErrorState
            variant="inline"
            {...errorProps}
            testId="mail-signature-error"
            className="items-start px-0 py-0 text-left"
          />
        ) : (
          <Skeleton className="h-48 w-full max-w-3xl" data-testid="mail-signature-loading" />
        )}
      </SettingsSection>
    </div>
  );
}

/** 서명 카드 모드 — 편집기(tiptap) 또는 붙여넣은 서명 「원본 그대로」 미리 보기(WP-1726). */
type SignatureMode = 'editor' | 'pasted';

/**
 * 서명 편집 폼 — 처음 불러온 서명으로 한 번 마운트된다. 그 뒤 서버 값은 저장 응답으로 갈아 끼우고, 연 뒤 새로 받은 값(다른 기기에서
 * 바꾼 서명)은 손대지 않은 칸(서명 내용·스위치 각각)에만 채운다 — 낡은 캐시로 연 폼이 저장하면서 새 서명을 덮지 않게.
 * 「바뀜」은 모드, 모드별 지금 값과 기준값, 스위치 저장값으로 판정한다.
 * - 편집기: 편집기 출력 기준(baseline) — 서버 HTML 과 편집기 출력은 글자 단위로 다를 수 있다. 서버 값이 아닌 HTML 로 편집기를 열면
 *   (미리 보기에서 넘어옴) 기준이 없어(null) 저장할 것이 있는 상태다.
 * - 미리 보기: 서버가 붙여넣은 서명으로 저장했고(savedPasted) 그 HTML(savedHtml)과 같으면 바뀌지 않음.
 * 편집기는 편집기 모드일 때만 마운트한다 — 미리 보기에서 넘어올 때 editorSeed 로 새로 연다.
 */
function SignatureForm({ saved }: { saved: MailSignature }) {
  const update = useUpdateMailSignature();
  const editorRef = useRef<MailSignatureEditorHandle>(null);
  const [mode, setMode] = useState<SignatureMode>(saved.pasted ? 'pasted' : 'editor');
  const [savedPasted, setSavedPasted] = useState(saved.pasted);
  // 서버에 저장된 서명 HTML — 미리 보기에서 편집기로 돌아올 때 그 내용이 서버 값과 같은지 본다(같으면 「바뀜」이 아니다).
  const [savedHtml, setSavedHtml] = useState(saved.html);
  // 편집기 모드: 마운트할 때 넣을 내용, 편집기 지금 값과 기준값(서버 값으로 갈아 끼운 직후의 편집기 출력, 없으면 null).
  const [editorSeed, setEditorSeed] = useState(saved.pasted ? '' : saved.html);
  const [html, setHtml] = useState(saved.pasted ? '' : saved.html);
  const [baseline, setBaseline] = useState<string | null>(saved.pasted ? null : saved.html);
  // 편집기가 처음 알리는 값을 기준으로 삼을지 — 서버 값으로 연 편집기만 기준이 된다.
  const seedIsServer = useRef(!saved.pasted);
  // 미리 보기 모드: 그리는 HTML.
  const [pastedHtml, setPastedHtml] = useState(saved.pasted ? saved.html : '');
  // 붙여넣기·「편집기로 바꾸기」로 편집기↔미리 보기가 바뀌면 초점이 있던 칸이 사라져 초점을 잃는다 — 새로 열린 쪽이 초점을 받게 한다(WP-3562·WP-3612).
  // 처음 열 때와 「비우기」로 바뀔 때는 받지 않고, 서버 값(재조회·저장 응답)으로 바뀔 때는 초점이 그 안에 있었을 때만 받는다(누른 단추에 초점이 남는다).
  const [focusOnOpen, setFocusOnOpen] = useState(false);
  const [autoNew, setAutoNew] = useState(saved.autoNew);
  const [autoReply, setAutoReply] = useState(saved.autoReply);
  const [savedFlags, setSavedFlags] = useState({ autoNew: saved.autoNew, autoReply: saved.autoReply });

  const isPasted = mode === 'pasted';
  // 지금 모드의 서명 값 — 저장 payload·「비우기」 판정에 쓴다.
  const current = isPasted ? pastedHtml : html;
  const isEmpty = current === '';

  // 저장 응답이 올 때 「저장을 누른 뒤 더 고쳤는가」를 보려면 지금 값이 필요하다 — onSuccess 클로저의 state 는 누른 순간 값이라 ref 로 둔다.
  const latest = useRef({ html: current, pasted: isPasted, autoNew: saved.autoNew, autoReply: saved.autoReply });
  useEffect(() => {
    latest.current = { html: current, pasted: isPasted, autoNew, autoReply };
  }, [current, isPasted, autoNew, autoReply]);

  // 서명 내용이 서버와 다른가 — 모드가 서버와 다르면 늘 다르다.
  const contentDirty = isPasted
    ? !savedPasted || pastedHtml !== savedHtml
    : savedPasted || baseline === null || html !== baseline;
  const isDirty = contentDirty || autoNew !== savedFlags.autoNew || autoReply !== savedFlags.autoReply;

  const onEditorChange = (next: string, initial: boolean) => {
    setHtml(next);
    // 렌더를 기다리지 않고 ref 도 바로 새 값을 보게 한다 — 응답이 렌더 사이에 와도 고친 것을 놓치지 않게.
    latest.current = { ...latest.current, html: next };
    if (initial) setBaseline(seedIsServer.current ? next : null);
  };

  /** 붙여넣은 서명 미리 보기로 바꾼다(편집기·다시 붙여넣기에서 서식 있는 서명을 받았다). */
  const showPasted = (next: string) => {
    setPastedHtml(next);
    setMode('pasted');
    setFocusOnOpen(true);
    latest.current = { ...latest.current, html: next, pasted: true };
  };

  /**
   * 편집기 모드로 바꾸고 next 로 편집기를 연다. 그 내용이 서버 상태(편집기 서명 + 같은 HTML)와 같으면 「바뀌지 않음」 기준이 된다 —
   * 예: 빈 서명에 붙여넣은 서명을 넣었다가 「비우기」, 편집기 서명으로 같은 내용을 되돌림. fromServer 는 저장 응답으로 여는 경우,
   * focus 는 열린 편집기가 초점을 받는 경우.
   */
  const showEditor = (next: string, { fromServer = false, focus = false } = {}) => {
    seedIsServer.current = fromServer || (!savedPasted && next === savedHtml);
    setEditorSeed(next);
    setHtml(next);
    setBaseline(null);
    setMode('editor');
    setFocusOnOpen(focus);
    latest.current = { ...latest.current, html: next, pasted: false };
  };

  const contentRef = useRef<HTMLDivElement>(null);
  /**
   * 서버 서명을 폼에 넣는다(저장 응답·재조회 공용) — wasPasted 는 지금 미리 보기인가.
   * 편집기↔미리 보기가 바뀌면 그 안에 있던 초점이 사라지므로, 초점이 있었을 때만 새로 열린 쪽이 받는다.
   * 편집기는 처음 내용을 마운트 때만 읽어, 편집기끼리는 reset 으로 갈아 끼우고 새 baseline 은 편집기가 initial 로 알린다.
   */
  const applyServerContent = (next: MailSignature, wasPasted: boolean) => {
    const focus = contentRef.current?.contains(document.activeElement) ?? false;
    if (next.pasted) {
      setPastedHtml(next.html);
      if (!wasPasted) {
        setMode('pasted');
        setFocusOnOpen(focus);
      }
    } else if (wasPasted) {
      showEditor(next.html, { fromServer: true, focus });
    } else {
      seedIsServer.current = true;
      editorRef.current?.reset(next.html);
    }
  };

  // 저장 중의 두 번째 누름을 막는다 — isPending 은 다시 그려야 바뀌어 같은 틱의 누름을 놓친다.
  const savingRef = useRef(false);

  // 연 뒤 서버 값이 바뀌었다(staleTime 이 지난 캐시로 열어 재조회가 뒤늦게 온 경우 등). 저장 중에는 저장 응답 처리가 맡는다.
  // 새 값은 받은 그때 한 번만 반영한다(saved* 를 늘 새 값으로 옮긴다) — 고친 서명은 덮지 않고, 나중에 비우거나 되돌려도 끼워 넣지 않는다.
  // 마지막으로 처리한 서버 값 — 폼의 saved* 가 저장 응답으로 먼저 옮겨지고 캐시가 뒤늦게 바뀌어도, 옛 캐시 값을 새 값으로 읽지 않는다.
  const seenRef = useRef(saved);
  useEffect(() => {
    if (update.isPending || savingRef.current || saved === seenRef.current) return;
    seenRef.current = saved;
    // 스위치 — 서버 값이 바뀐 것만 보고, 손대지 않은 스위치만 따라간다.
    if (saved.autoNew !== savedFlags.autoNew || saved.autoReply !== savedFlags.autoReply) {
      if (autoNew === savedFlags.autoNew) setAutoNew(saved.autoNew);
      if (autoReply === savedFlags.autoReply) setAutoReply(saved.autoReply);
      setSavedFlags({ autoNew: saved.autoNew, autoReply: saved.autoReply });
    }
    if (saved.html === savedHtml && saved.pasted === savedPasted) return;
    setSavedPasted(saved.pasted);
    setSavedHtml(saved.html);
    if (contentDirty) {
      // 옛 내용으로 되돌려도 「바뀌지 않음」이 되지 않게 기준을 없앤다 — 서버에는 이미 다른 서명이 있다.
      setBaseline(null);
      return;
    }
    applyServerContent(saved, isPasted);
    // 다시 볼 때는 서버 값이 바뀌었거나 저장이 끝났을 때뿐이다(seenRef) — 나머지 값은 그때의 것을 읽으면 된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, update.isPending]);

  /** 「다시 붙여넣기」 칸에 붙였다 — 서식 있는 서명이면 미리 보기를 바꾸고, 아니면 편집기로 넘어가 그 글을 넣는다. */
  const onRepaste = ({ html: pastedRaw, text }: SignatureClipboard) => {
    const pasted = toPastedSignatureHtml(pastedRaw);
    if (pasted !== null) showPasted(pasted);
    else showEditor(pastedRaw.trim() ? pastedRaw : plainTextToMailHtml(text), { focus: true });
  };

  /** 「비우기」 — 편집기 모드면 편집기만 비우고, 미리 보기면 빈 편집기로 돌아간다. 서버 반영은 「저장」이 한다. */
  const clear = () => {
    // 단추를 끄지 않으므로 비울 것이 없을 때의 누름은 여기서 무시한다.
    if (isEmpty) return;
    if (isPasted) showEditor('');
    else editorRef.current?.clear();
  };

  const save = () => {
    // 단추를 끄지 않으므로 저장할 수 없는 때의 누름은 여기서 무시한다.
    // isPending 도 본다 — 저장이 끝난 직후 다시 그리기 전에는 savingRef 만 풀려 있어, 같은 값을 한 번 더 저장하게 된다.
    if (!isDirty || update.isPending || savingRef.current) return;
    const pressed = { html: current, autoNew, autoReply, pasted: isPasted };
    // 손대지 않은 칸은 훅이 최신 서버 값으로 바꿔 보낼 수 있다(WP-3619).
    const untouched = {
      content: !contentDirty,
      autoNew: autoNew === savedFlags.autoNew,
      autoReply: autoReply === savedFlags.autoReply,
    };
    savingRef.current = true;
    update.mutate({ body: pressed, untouched }, {
      onSettled: () => {
        savingRef.current = false;
      },
      onSuccess: (res) => {
        const now = latest.current;
        if (now.html === pressed.html && now.pasted === pressed.pasted) {
          // 저장하는 동안 서명을 건드리지 않았다 — 서버가 정리한 HTML 로 갈아 끼운다.
          // 저장한 서명의 모드가 다르면(빈 서명, 다른 기기에서 바꾼 서명) 편집기↔미리 보기도 바뀐다.
          applyServerContent(res, pressed.pasted);
        } else if (!pressed.pasted) {
          // 저장하는 동안 더 고쳤다 — 고친 내용을 덮지 않는다. 기준은 보낸 값(=서버에 저장된 내용)이라 지금 값은 바뀜으로 남는다.
          // 손대지 않은 채 눌러 폼이 모르던 최신 서명이 저장됐으면 기준을 없앤다 — 옛 내용으로 되돌려도 서버와 다르다(WP-3619).
          // (미리 보기는 아래 savedHtml 이 기준이라 따로 맞출 것이 없다.)
          const serverMoved = untouched.content && (res.html !== savedHtml || res.pasted !== savedPasted);
          setBaseline(serverMoved ? null : pressed.html);
        }
        setSavedPasted(res.pasted);
        setSavedHtml(res.html);
        // 스위치도 같은 규칙 — 그동안 바꾸지 않은 것만 서버 값으로 맞춘다. 저장값(savedFlags)은 언제나 서버 값.
        if (now.autoNew === pressed.autoNew) setAutoNew(res.autoNew);
        if (now.autoReply === pressed.autoReply) setAutoReply(res.autoReply);
        setSavedFlags({ autoNew: res.autoNew, autoReply: res.autoReply });
        if (res.droppedImageCount > 0) {
          // 서명은 저장됐지만 일부 이미지(file:·받기 실패·형식·크기 초과)는 빠졌다 — 직접 붙여 넣는 길을 알려 준다.
          toast.warning(`이미지 ${res.droppedImageCount}개를 가져오지 못해 뺐습니다`, {
            description: '서명은 저장했습니다. 이미지를 복사해 서명 칸에 직접 붙여 넣으세요',
          });
        } else {
          toast.success('서명을 저장했습니다');
        }
      },
    });
  };

  return (
    <div className="max-w-3xl space-y-4">
      <p className="text-sm text-muted-foreground">
        Outlook 서명을 쓰려면 Outlook 의 <strong className="font-semibold text-foreground">설정 › 계정 › 서명</strong>에서 서명을
        모두 선택해 복사(Ctrl+C)한 뒤 아래에 붙여 넣으세요. 글꼴·색·로고 이미지·링크가 그대로 들어옵니다.
      </p>
      <div ref={contentRef}>
        {isPasted ? (
          <PastedSignaturePreview
            html={pastedHtml}
            autoFocus={focusOnOpen}
            onRepaste={onRepaste}
            onSwitchToEditor={() => showEditor(pastedHtml, { focus: true })}
          />
        ) : (
          <MailSignatureEditor
            ref={editorRef}
            initialHtml={editorSeed}
            autoFocus={focusOnOpen}
            onChange={onEditorChange}
            onRichPaste={showPasted}
          />
        )}
      </div>

      <div className="space-y-3">
        <h3 className="text-sm font-medium">서명을 자동으로 넣을 메일</h3>
        <SettingsToggleGroup>
          <SettingsToggleRow
            label="새 메일"
            control={<Switch aria-label="새 메일" checked={autoNew} onCheckedChange={setAutoNew} />}
          />
          <SettingsToggleRow
            label="답장·전달"
            control={<Switch aria-label="답장·전달" checked={autoReply} onCheckedChange={setAutoReply} />}
          />
        </SettingsToggleGroup>
      </div>

      <div className="flex justify-end gap-2">
        {/* disabled 로 끄면 방금 누른 단추의 초점이 본문으로 떨어진다(WP-3562) — aria-disabled 와 옅은 모양으로 알린다. */}
        <Button
          variant="outline"
          aria-disabled={isEmpty || undefined}
          className={isEmpty ? `cursor-not-allowed ${BUSY_OUTLINE_CLASS}` : undefined}
          onClick={clear}
        >
          비우기
        </Button>
        <Button {...busyPrimaryProps(update.isPending, !isDirty)} onClick={save}>
          {update.isPending ? '저장 중…' : '저장'}
        </Button>
      </div>
    </div>
  );
}
