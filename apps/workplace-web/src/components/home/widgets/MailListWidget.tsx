import { Mail, Paperclip } from 'lucide-react';
import { Link } from 'react-router-dom';

import { EmptyState } from '@/components/layout/EmptyState';
import { MailConfidentialBadge } from '@/components/mail/MailConfidentialBadge';
import { Skeleton } from '@/components/ui/skeleton';
import { useMailAccounts } from '@/hooks/queries/useMailAccounts';
import { useMailMessages } from '@/hooks/queries/useMailMessages';
import { mailDisplaySubject, mailOpenLabel } from '@/lib/mailConfidentialSubject';
import type { EmailMessageSummary, MailFolder } from '@/types/mailMessage';

import { useWidgetLoadError } from './useWidgetLoadError';
import { WidgetError } from './WidgetError';
import { WidgetFrame } from './WidgetFrame';

// 발신자 표시명 — name 우선, 없으면 주소, 둘 다 없으면 '(알 수 없음)'.
function sender(m: EmailMessageSummary): string {
  return m.fromName?.trim() || m.fromAddress || '(알 수 없음)';
}

// 수신 일시 → MM/DD. null 이면 빈 문자열(표 정렬 깨짐 방지).
function shortDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

// 메시지 목록 행 마크업 — 실데이터 렌더와 프리뷰(previewData) 렌더가 공유.
function MessageRows({ items }: { items: EmailMessageSummary[] }) {
  return (
    <ul className="divide-y" data-testid="maillist-items">
      {items.map((m) => (
        <li key={m.id}>
          {/* 메시지 전용 상세 라우트가 없어 메일함(/mail)으로 딥링크(UnreadMailBody 와 동일 폴백). */}
          <Link
            to="/mail"
            aria-label={mailOpenLabel(m)}
            className="flex items-center gap-2 py-2 text-sm hover:text-ai-accent"
          >
            {/* 미읽음 표식 — primary 점(메일함 행 막대와 같은 색, WP-155). 읽음이면 자리만 차지(정렬 유지). */}
            <span
              aria-hidden
              className={`size-1.5 shrink-0 rounded-full ${m.seen ? 'bg-transparent' : 'bg-primary'}`}
            />
            <span className="w-10 shrink-0 text-xs text-muted-foreground">
              {shortDate(m.receivedAt)}
            </span>
            {/* 잘린 보낸이·제목은 호버로 전체를 읽게 title 을 단다(WP-2754). */}
            <span className="w-24 shrink-0 truncate text-xs text-muted-foreground" title={sender(m)}>
              {sender(m)}
            </span>
            <span className={`flex-1 truncate ${m.seen ? '' : 'font-medium'}`} title={mailDisplaySubject(m)}>
              {mailDisplaySubject(m)}
            </span>
            {/* 받은 기밀 메일 배지 — 메일함 목록 행과 같은 배지(WP-2030 리뷰 후속). 제목 머리말 「[기밀]」 은 위에서 뺐다. */}
            {m.confidential && <MailConfidentialBadge className="py-0" />}
            {m.hasAttachment && (
              <Paperclip className="size-3 shrink-0 text-muted-foreground" aria-label="첨부 있음" />
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

// 메일 없음 빈 상태 — 실데이터/프리뷰 공유.
function MailEmptyState({ title }: { title: string }) {
  return (
    <EmptyState
      icon={Mail}
      title="메일이 없습니다"
      description={<>{title}에 표시할 메일이 없습니다.</>}
      testId="maillist-empty"
      variant="widget"
    />
  );
}

/**
 * #431: 메일 목록 위젯 — show_mail_list 위젯 지시를 받아 받은편지함 목록을 표시한다.
 * LLM 이 20행 마크다운 표를 토큰으로 생성하던 비용(약 2,500토큰/50초)을 클라이언트 렌더로 대체.
 * params: { accountId?, folder?, query?, unreadOnly?, limit? }. accountId 미지정 시 첫 계정을 기본으로 해석한다.
 * previewData 가 있으면(위젯 카탈로그 미리보기) 계정/메시지 훅을 모두 비활성화하고 바로 렌더한다.
 */
export default function MailListWidget({
  params,
  previewData,
}: {
  params?: Record<string, unknown>
  previewData?: EmailMessageSummary[]
}) {
  const folder = ((params?.folder as string) || 'INBOX') as MailFolder;
  const query = (params?.query as string) || '';
  // #469: unreadOnly=true 면 안 읽은 메일만 표시(AI 가 "안 읽은 메일" 위젯 요청 시 사용).
  const unreadOnly = params?.unreadOnly === true;
  const limit = typeof params?.limit === 'number' ? params.limit : 20;

  const accounts = useMailAccounts({ enabled: !previewData });
  // accountId 가 지정되면 그대로, 아니면 첫 계정. 계정 로딩 전엔 undefined(목록 쿼리 비활성).
  const accountId =
    (params?.accountId as number | undefined) ?? accounts.data?.[0]?.id ?? undefined;
  const messages = useMailMessages(accountId, folder, query, unreadOnly, '', false, {
    enabled: !previewData,
  });

  const title = folder === 'SENT' ? '보낸편지함' : '받은편지함';

  // 지정한 계정의 메일을 이미 갖고 있으면 계정 조회는 화면에 쓰지 않는다 — 그 조회가 끊기거나 늦어도 메일을 가리지 않는다.
  const hasPinnedMail = params?.accountId != null && messages.data !== undefined;

  // 계정·메시지 조회의 실패·끊김을 함께 본다 — 메시지 목록은 계정이 정해진 경우에만 본다(계정이 없으면 꺼져 있다).
  const loadError = useWidgetLoadError(
    previewData ? [] : hasPinnedMail ? [messages] : accountId ? [accounts, messages] : [accounts],
    params,
  );

  // 프리뷰 데이터가 있으면 계정 로딩/에러/미설정 분기를 모두 건너뛰고 바로 콘텐츠를 렌더한다.
  if (previewData) {
    return (
      <WidgetFrame title={title}>
        {previewData.length > 0 ? (
          <MessageRows items={previewData.slice(0, limit)} />
        ) : (
          <MailEmptyState title={title} />
        )}
      </WidgetFrame>
    );
  }

  // fetch 실패·끊김 — 거짓 빈 상태 대신 안내+재시도(#205).
  // 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 그대로 둬야 다시 시도의 초점이 남는다(WP-881).
  if (loadError) {
    return (
      <WidgetFrame title={title}>
        <WidgetError {...loadError} testId="maillist-error" />
      </WidgetFrame>
    );
  }
  // 계정 목록 또는 메시지 목록 로딩 — 스켈레톤.
  if ((!hasPinnedMail && accounts.isLoading) || (accountId && messages.isLoading)) {
    return (
      <WidgetFrame title={title}>
        <Skeleton className="h-24 w-full" />
      </WidgetFrame>
    );
  }
  // 메일 계정 미등록 — 설정 안내.
  if (!accountId) {
    return (
      <WidgetFrame title={title}>
        <EmptyState
          icon={Mail}
          title="연결된 메일 계정이 없습니다"
          description="메일 화면에서 계정을 추가해 보세요."
          testId="maillist-no-account"
          variant="widget"
        />
      </WidgetFrame>
    );
  }

  const items = (messages.data ?? []).slice(0, limit);
  return (
    <WidgetFrame title={title}>
      {items.length > 0 ? <MessageRows items={items} /> : <MailEmptyState title={title} />}
    </WidgetFrame>
  );
}
