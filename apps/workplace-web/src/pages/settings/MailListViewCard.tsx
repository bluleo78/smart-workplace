// 설정 › 메일 계정 「목록 보기」 카드(WP-2982) — 메일 목록을 한 통씩 보일지, 같은 대화끼리 묶어 보일지 고른다.
// 「작성 방식」 카드(MailComposeModeCard)와 같은 모양·같은 저장 방식이다: 고르는 즉시 저장(낙관적 갱신, 실패하면 이전 값 + 오류 토스트).
// 저장은 listView 한 필드만 보내는 부분 갱신이라 작성 방식 값은 그대로 남는다.
import { useId } from 'react';

import { SettingsSection } from '@/components/layout/SettingsSection';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { DEFAULT_LIST_VIEW, useMailListView, useMailSettings, useUpdateMailSettings } from '@/hooks/queries/useMailSettings';
import type { MailListView } from '@/types/mailSettings';

/** 고를 수 있는 목록 보기 — 화면 순서(한 통씩 → 대화로 묶기)와 문구. testId 는 마지막 조각(message·conversation). */
const OPTIONS: { value: MailListView; title: string; description: string; testId: string }[] = [
  { value: 'MESSAGE', title: '한 통씩', description: '받은 메일을 한 통씩 목록에 보여 줍니다', testId: 'mail-list-view-message' },
  { value: 'CONVERSATION', title: '대화로 묶기', description: '같은 대화의 메일을 한 줄로 묶어 보여 줍니다', testId: 'mail-list-view-conversation' },
];

const isListView = (v: string): v is MailListView => OPTIONS.some((o) => o.value === v);

/** 「목록 보기」 카드 — 불러오는 동안은 카드 자리 스켈레톤, 실패하면 다시 시도. */
export function MailListViewCard() {
  const settings = useMailSettings();
  // 옛 서버는 listView 를 주지 않는다 — useMailListView 가 기본(한 통씩)으로 채워 선택이 비거나 제어 상태가 바뀌지 않게 한다.
  // 받는 중(undefined)에는 선택지를 그리지 않지만(스켈레톤) 타입상 기본으로 채운다.
  const current = useMailListView() ?? DEFAULT_LIST_VIEW;
  const update = useUpdateMailSettings();
  const baseId = useId();

  // 상태별 본문 — 불러오는 중 → 실패 → 선택지 순으로 이른 return.
  const renderBody = () => {
    if (settings.isPending) return <Skeleton className="h-16 w-full max-w-3xl" data-testid="mail-list-view-loading" />;
    if (settings.isError) {
      return (
        <div className="flex items-center gap-3">
          <p className="text-sm text-destructive">목록 보기를 불러오지 못했습니다</p>
          <Button variant="outline" size="sm" onClick={() => void settings.refetch()}>
            다시 시도
          </Button>
        </div>
      );
    }
    return (
      <RadioGroup
        aria-label="목록 보기"
        value={current}
        onValueChange={(v) => {
          // 지금 값과 같으면 저장하지 않는다 — 고르는 즉시 저장이라 같은 값 PUT 을 보내지 않게.
          if (isListView(v) && v !== current) update.mutate({ listView: v });
        }}
        className="grid max-w-3xl grid-cols-1 gap-2 sm:grid-cols-2"
      >
        {OPTIONS.map((o) => {
          const itemId = `${baseId}-${o.value}`;
          return (
            <Label
              key={o.value}
              htmlFor={itemId}
              className="flex cursor-pointer items-start gap-2 rounded-md border p-3 text-sm font-normal has-[[data-state=checked]]:border-primary"
            >
              {/* 이름은 제목, 설명은 aria-describedby — 화면 낭독기가 「한 통씩, 라디오」 다음에 설명을 읽는다. */}
              <RadioGroupItem
                id={itemId}
                value={o.value}
                aria-labelledby={`${itemId}-title`}
                aria-describedby={`${itemId}-desc`}
                data-testid={o.testId}
                className="mt-0.5"
              />
              <span className="space-y-0.5">
                <span id={`${itemId}-title`} className="block font-medium">
                  {o.title}
                </span>
                <span id={`${itemId}-desc`} className="block text-muted-foreground">
                  {o.description}
                </span>
              </span>
            </Label>
          );
        })}
      </RadioGroup>
    );
  };

  return (
    // 도움말 문맥: 매뉴얼 「목록 보기」 절(help=mail-list-view)과 짝 — manual:check 가 소스에서 글자 그대로 짝을 본다.
    <SettingsSection
      data-help="mail-list-view"
      title="목록 보기"
      description="받은 메일 목록을 한 통씩 볼지, 같은 대화끼리 묶어 볼지 고릅니다."
      data-testid="mail-list-view-card"
    >
      {renderBody()}
    </SettingsSection>
  );
}
