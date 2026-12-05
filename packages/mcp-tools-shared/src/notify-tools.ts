// src/notify-tools.ts — 알림 인박스 도구. 두 앱 공유(#850).
// 서버가 호출자 본인 알림만 돌려준다(recipientId=callerId). ai-agent AI Chat 은 요청한 사람 신원으로 호출하므로
// 사람의 알림이 보이지만, 에이전트 신원으로 도는 프로필(메시징·이슈 채팅)에서는 에이전트 자신의 알림이 되므로 노출하지 않는다.
// 읽음 처리는 본인 알림 상태만 바꾸는 비파괴 쓰기라 확인 카드 없이 직접 실행한다.
import { z } from 'zod';
import { dropEmpty } from './compact.js';
import type { SharedTool } from './mcp-tool.js';
import { formatIssueKey } from './parse.js';
import type { NotificationPageCursor, NotificationRow, NotificationToolClient } from './tool-client.js';

/** 서버 목록 한 페이지 상한(GET /notifications limit 최대값). */
const PAGE_SIZE = 100;
/** unreadOnly 로 넘겨 읽을 최대 페이지 — 오래된 알림이 매우 많아도 요청이 끝없이 늘지 않게 막는다. */
const MAX_PAGES = 10;

/**
 * 커서 문자열 형식 `<목록 표지>|<시각>|<id>|<다음 offset>` — 표지는 인박스 i·보관함 a, 시각은 서버가 준 문자열 그대로라 '|' 만 없으면 된다.
 * 표지는 두 목록의 시각 열(createdAt ↔ archivedAt)이 달라 커서를 다른 목록에 넘기면 조용히 엉뚱한 구간이 오는 것을 막으려는 것이다(WP-2390 후속).
 */
const CURSOR_PATTERN = /^([ia])\|([^|]+)\|(\d+)\|(\d+)$/;

/** 목록 표지 — 인박스(i)·보관함(a). unreadOnly 는 인박스만 읽는다. */
function listMarker(archived: boolean | undefined): 'i' | 'a' {
  return archived ? 'a' : 'i';
}

/**
 * 커서 문자열 형식 검사 — 4칸 형식에 더해 시각 자리가 날짜로 읽히는지 본다.
 * 시각이 날짜가 아닌 커서(예: i|t|1|1)가 스키마를 지나 서버 400 이 되면 AI 가 원인을 알기 어려워, 도구가 먼저 안내한다(WP-2390 후속).
 * 서버가 주는 시각은 ISO-8601 이라 Date.parse 로 충분하다.
 */
function isValidCursor(s: string): boolean {
  const m = CURSOR_PATTERN.exec(s);
  return m != null && !Number.isNaN(Date.parse(m[2]));
}

export const listNotificationsInput = z
  .object({
    unreadOnly: z.boolean().default(false),
    // WP-1690: true 면 보관함(자동·수동 보관한 알림)을 최근 보관순으로 본다. 보관함 알림은 모두 읽은 것이라 unreadOnly 와 뜻이 겹쳐 함께 못 준다.
    archived: z.boolean().optional(),
    limit: z.number().int().min(1).max(PAGE_SIZE).default(20),
    // WP-352: 서버 GET /notifications 의 offset(NotificationController). nextCursor 를 못 준 폴백 응답의 nextOffset 을 그대로 넘긴다. cursor 가 있으면 무시.
    // WP-2390 후속: 설명을 되살렸다 — 폴백 경로에서 모델이 offset+limit 을 스스로 계산하지 않게(WP-352 안내).
    offset: z.number().int().min(0).default(0).describe('nextOffset only, no math'),
    // WP-2390: 이전 호출이 돌려준 nextCursor(<표지>|<시각>|<id>|<다음 offset>)를 그대로 넘긴다 — 앞 쪽 알림이 읽음·보관으로 빠져도 경계를 건너뛰지 않는다.
    // 형식 검사는 regex 가 아니라 refine 으로 한다 — regex 는 JSON 스키마의 pattern 으로 나가 도구 정의 토큰(상한 있음)만 늘린다.
    cursor: z
      .string()
      .refine(isValidCursor, 'nextCursor 값을 그대로 넘겨 주세요.')
      .optional()
      .describe('nextCursor'),
  })
  .superRefine((v, ctx) => {
    // 커서의 목록 표지가 이번 호출의 목록(인박스·보관함)과 다르면 거절한다 — 다른 시각 열과 비교돼 엉뚱한 구간이 오는 것을 막는다.
    if (v.cursor && !v.cursor.startsWith(`${listMarker(v.archived)}|`)) {
      ctx.addIssue({ code: 'custom', message: 'cursor 는 같은 archived 값으로 받은 nextCursor 여야 합니다.' });
    }
    // 보관함은 전부 읽은 알림이라 unreadOnly 와 함께면 항상 빈 결과 — 조용히 비우지 않고 거절한다.
    if (v.archived && v.unreadOnly) {
      ctx.addIssue({ code: 'custom', message: 'archived 와 unreadOnly 는 함께 쓸 수 없습니다.' });
    }
  });
/**
 * 읽음 처리 입력 — 알림 하나(notificationId) 또는 한 이슈의 내 알림 전부(issueKey, WP-720: AI 가 그 이슈를 처리한 뒤 한 번에) 중 하나만.
 * 서버 레이어가 shape 를 등록하므로 superRefine 뒤에도 z.object 다(attachment-tools 와 같음).
 */
export const markNotificationReadInput = z
  .object({
    notificationId: z.number().int().positive().optional(),
    issueKey: z.string().min(1).optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.notificationId == null) === (v.issueKey == null)) {
      ctx.addIssue({ code: 'custom', message: 'notificationId 와 issueKey 중 하나만 주세요.' });
    }
  });

/**
 * 알림 행 → LLM 뷰. 사람은 이름으로만 드러내고(actorId 제거, #833), 이슈는 숫자 id 대신 issueKey 로 합친다 —
 * 후속 도구(get_issue_detail)가 issueKey 를 받기 때문이다. 알림 id 는 읽음 처리 입력과 같은 이름(notificationId)으로 옮긴다.
 * 종류별로 비는 필드(이슈 알림의 event*, 일정 알림의 issue* 등)는 지우고, 나머지는 그대로 넘긴다(서버 필드 추가 시 누락 방지).
 */
export function toNotificationView({
  id,
  actorId: _actorId,
  issueId: _issueId,
  commentId: _commentId,
  projectKey,
  issueNumber,
  ...rest
}: NotificationRow) {
  return dropEmpty({ notificationId: id, ...rest, issueKey: formatIssueKey(projectKey, issueNumber) });
}

/**
 * 마지막 행으로 이어 읽을 커서 문자열 `<목록 표지>|<시각>|<id>|<다음 offset>` 을 만든다(WP-2390).
 * 시각은 서버가 정렬에 쓴 필드를 문자열 그대로 쓴다 — 인박스는 createdAt, 보관함은 archivedAt(Instant 를 다시 포맷하면 정밀도가 달라져 경계가 어긋난다).
 * 시각 필드가 없거나 비었으면(옛 서버의 보관함 행 등) undefined — 호출부가 nextOffset 으로 폴백한다.
 */
export function encodeCursor(row: NotificationRow, archived: boolean, nextOffset: number): string | undefined {
  const at = archived ? row.archivedAt : row.createdAt;
  if (typeof at !== 'string' || at === '' || at.includes('|')) return undefined;
  return `${listMarker(archived)}|${at}|${row.id}|${nextOffset}`;
}

/** encodeCursor 의 역 — 스키마가 형식을 이미 검사했다. 시각에는 '|' 가 없어 '|' 로 나눈 둘째 칸부터가 시각·id·offset 이다(첫 칸은 목록 표지). */
export function decodeCursor(s: string): { cursor: NotificationPageCursor; offset: number } {
  const [, at, id, offset] = s.split('|');
  return { cursor: { at, id: Number(id) }, offset: Number(offset) };
}

/** 서버 목록 행에서 이어 읽을 커서({at,id}) — 인박스 행의 createdAt. 시각 필드가 없으면 undefined(offset 만으로 이어 읽는다). */
function inboxCursorOf(row: NotificationRow): NotificationPageCursor | undefined {
  const at = row.createdAt;
  return typeof at === 'string' && at !== '' ? { at, id: row.id } : undefined;
}

/**
 * 안 읽은 알림을 최신순으로 limit 건까지 모은다. 서버에 안 읽음 필터가 없어 offset 에서부터 페이지를 넘겨 가며 거른다.
 * 처음부터(offset 0) 읽을 때는 전체 안 읽음 수(unreadCount)만큼 모였거나 마지막 페이지면 멈춘다 — 대부분 첫 페이지에서 끝난다.
 * offset > 0 이면 앞쪽 안 읽음이 몇 건인지 몰라 unreadCount 로 목표를 줄일 수 없어 끝이나 limit 까지 읽는다.
 *
 * 이어 읽을 위치 next 는 **서버 목록 기준**이다(WP-352) — 마지막으로 담은 행(row) 바로 뒤(offset). 페이지 끝으로 잡으면 그 사이의 안 읽음이 빠진다.
 * 더 읽을 게 없으면 undefined. limit 을 채운 경우는 뒤에 안 읽음이 더 남았는지 확실하지 않을 수 있어(offset > 0) 빈 페이지가 올 수 있다.
 *
 * WP-2390: 서버 쪽마다 그 쪽 마지막 행으로 커서를 갱신해 이어 읽는다 — 순회 도중 앞 행이 읽음·보관으로 빠져도 offset 만 쓸 때처럼 밀려 건너뛰지 않는다.
 * 첫 호출은 입력 cursor(있으면)와 offset 에서 시작한다. 커서를 못 만드는 행(시각 필드 없음)이면 그 쪽은 offset 만으로 읽는다.
 */
async function collectUnread(
  client: NotificationToolClient,
  limit: number,
  unreadCount: number,
  offset: number,
  startCursor?: NotificationPageCursor,
) {
  const target = offset === 0 && !startCursor ? Math.min(limit, unreadCount) : limit;
  const items: NotificationRow[] = [];
  if (target === 0) return { items, next: undefined };
  let pos = offset;
  let cursor = startCursor;
  let last: NotificationRow | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await client.listNotifications({ limit: PAGE_SIZE, offset: pos, ...(cursor && { cursor }) });
    for (const [i, row] of rows.entries()) {
      if (row.read) continue;
      items.push(row);
      if (items.length === target) {
        const more = offset > 0 || startCursor != null || unreadCount > items.length;
        return { items, next: more ? { row, offset: pos + i + 1 } : undefined };
      }
    }
    pos += rows.length;
    if (rows.length < PAGE_SIZE) return { items, next: undefined };
    last = rows[rows.length - 1];
    cursor = inboxCursorOf(last);
  }
  // 최대 페이지만큼 훑고도 목표를 못 채웠다 — 오래된 쪽에 더 있을 수 있어 마지막으로 훑은 행 뒤에서 이어 읽게 한다.
  return { items, next: { row: last, offset: pos } };
}

/** 알림 도구(list_notifications/mark_notification_read/mark_all_notifications_read/archive_read_notifications). */
export function buildNotifyTools(client: NotificationToolClient): SharedTool[] {
  return [
    {
      name: 'list_notifications',
      app: 'notify',
      kind: 'read',
      description:
        'Lists my inbox (인박스) newest first: {unreadCount (total), items, hasMore?, nextCursor?}; items have issueKey or eventId. ' +
        'archived=true: archive (보관함) by archive time; auto-archived 7d after read, deleted 90d later. ' +
        'If hasMore, pass nextCursor as cursor (or nextOffset as offset) same args, or say partial.',
      inputSchema: listNotificationsInput,
      async handler(args) {
        const { unreadOnly, archived, limit, offset: offsetInput, cursor: cursorInput } = listNotificationsInput.parse(args);
        // WP-2390: cursor 는 `<표지>|<시각>|<id>|<offset>` 이라 풀어 {at,id} 와 offset 을 함께 보낸다 — offset 입력은 무시.
        const decoded = cursorInput ? decodeCursor(cursorInput) : undefined;
        const offset = decoded ? decoded.offset : offsetInput;
        const cursor = decoded?.cursor;
        // unreadOnly 는 모을 목표치(unreadCount)가 먼저 필요하고, 아니면 두 조회가 독립이라 병렬로 부른다.
        let unreadCount: number;
        let rows: NotificationRow[];
        // 이어 읽을 위치 — 마지막으로 담은 행과 그 뒤 offset. 행이 없으면(옛 서버 등) 커서를 못 만든다.
        let next: { row?: NotificationRow; offset: number } | undefined;
        if (unreadOnly) {
          unreadCount = await client.countUnreadNotifications();
          ({ items: rows, next } = await collectUnread(client, limit, unreadCount, offset, cursor));
        } else {
          // 인박스·보관함(WP-1690)은 가져오는 함수만 다르다 — 보관함은 서버가 최근 보관순으로 한 페이지를 준다.
          // 안 읽은 수는 어느 쪽이든 인박스 기준으로 함께 돌려준다(archived 와 unreadOnly 동시 입력은 스키마가 거절).
          [unreadCount, rows] = await Promise.all([
            client.countUnreadNotifications(),
            archived
              ? client.listArchivedNotifications({ limit, offset, ...(cursor && { cursor }) })
              : client.listNotifications({ limit, offset, ...(cursor && { cursor }) }),
          ]);
          // 서버는 총 개수·마지막 페이지 여부를 주지 않는다 — 한 페이지가 꽉 찼으면 더 있을 수 있다고 본다.
          if (rows.length >= limit) next = { row: rows[rows.length - 1], offset: offset + rows.length };
        }
        // 평소엔 nextCursor 만 낸다(AI 가 cursor·offset 중 무엇을 넘길지 헷갈리지 않게). 시각 필드가 없어 커서를 못 만들 때만 nextOffset 으로 폴백.
        const nextCursor = next?.row && encodeCursor(next.row, archived === true, next.offset);
        return JSON.stringify({
          unreadCount,
          items: rows.map(toNotificationView),
          ...(next && { hasMore: true, ...(nextCursor ? { nextCursor } : { nextOffset: next.offset }) }),
        });
      },
    },
    {
      name: 'mark_notification_read',
      app: 'notify',
      kind: 'write',
      hints: { destructive: true, idempotent: true },
      description:
        'Marks notifications read: one by notificationId, or all of an issue by issueKey.',
      inputSchema: markNotificationReadInput,
      async handler(args) {
        const { notificationId, issueKey } = markNotificationReadInput.parse(args);
        // superRefine 이 둘 중 하나만 있음을 확인했다.
        if (issueKey != null) await client.markIssueNotificationsRead(issueKey);
        else await client.markNotificationRead(notificationId!);
        return 'ok';
      },
    },
    {
      name: 'mark_all_notifications_read',
      app: 'notify',
      kind: 'write',
      hints: { destructive: true, idempotent: true },
      description:
        'Marks all my notifications read; only if the user asks for all.',
      inputSchema: z.object({}),
      async handler() {
        await client.markAllNotificationsRead();
        return 'ok';
      },
    },
    {
      // WP-1689: 읽은 알림을 목록에서 치운다. 지우지 않고 되돌릴 수 있어 비파괴(「지우기 없음」 원칙과 부딪히지 않음),
      // 다시 불러도 보관된 상태 그대로라 멱등. AI 에게 id 는 쓸모가 없어 개수만 돌려준다.
      name: 'archive_read_notifications',
      app: 'notify',
      kind: 'write',
      hints: { destructive: false, idempotent: true },
      description: 'Archives my read inbox notifications; unread stay. Returns {archived}.',
      inputSchema: z.object({}),
      async handler() {
        const ids = await client.archiveReadNotifications();
        return JSON.stringify({ archived: ids.length });
      },
    },
  ];
}
