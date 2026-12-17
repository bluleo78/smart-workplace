// src/mail-tools.ts — 메일 읽기 도구 + 메일 AI(요약·답장 초안·이슈 초안) + 메일→이슈·회신필요 처리. 두 앱 공유(#846, #855).
// 발송은 ai-agent 의 propose_send_mail(확인 카드)만 — 답장 초안 도구는 본문을 돌려줄 뿐 저장·발송하지 않는다.
import { z } from 'zod';
import { dropEmpty, omitKeys } from './compact.js';
import { htmlToText } from './html-text.js';
import type { SharedTool } from './mcp-tool.js';
import {
  createdLabelsField,
  splitLabelNames,
  resolveAssigneeIds,
  resolveTypeId,
  type AssigneeResolverClient,
  type ProjectMetaClient,
} from './resolve.js';
import { ISSUE_BODY_MAX_LENGTH, issuePriorityInput, mailCategoryInput } from './schemas.js';
import type { MailToolClient } from './tool-client.js';

export const listMailInput = z.object({
  accountId: z.number().int().positive(),
  // WP-1681: TRASH = 메일 서버 휴지통(안 읽은 수·요약·AI 에서 빠진 메일). 서버 메일함 이름도 그대로 받으므로 자유 문자열이다 —
  // 없는 이름은 서버가 빈 목록으로 돌려준다.
  folder: z.string().default('INBOX').describe('INBOX, SENT, TRASH'),
  query: z.string().optional(),
  // #466: 안 읽은 메일만. 검색어("is:unread")로 흉내 내면 서버가 본문 검색으로 처리해 결과가 틀린다.
  unreadOnly: z.boolean().optional(),
  // WP-357: 서버 category 는 값을 검증하지 않아 오타가 조용히 빈 목록이 된다 — enum 으로 막는다(값은 서버 EmailMessageRepository.CATEGORIES).
  category: mailCategoryInput.optional().describe('업무 includes unclassified'),
  needsReply: z.boolean().optional().describe('AI-marked, still unread'),
  // WP-1742: 별표 메일 모아 보기. true 면 서버가 그 계정의 모든 메일함(휴지통 제외)에서 별표 메일을 모은다 — folder·category·needsReply 는
  // 서버가 무시하고, 행마다 원래 메일함 이름(folderName)이 실린다(toMailListItem 은 제거 목록 방식이라 그대로 나간다).
  flagged: z.boolean().optional().describe('starred, all folders; ignores folder/category/needsReply'),
  limit: z.number().int().min(1).max(100).default(20),
});
// WP-2396: 메일 할 일 제안 — 상태는 서버 값 그대로(기본 SUGGESTED = 아직 안 담은 제안).
export const listMailTodosInput = z.object({
  status: z.enum(['SUGGESTED', 'ACCEPTED', 'DONE', 'DISMISSED']).default('SUGGESTED'),
});
export const acceptMailTodoInput = z.object({
  id: z.number().int().positive(),
  projectKey: z.string().min(1).optional(),
  // 리뷰 후속(WP-2396): 공백만 있는 제목은 서버가 원래 제목으로 대신 써 도구가 거짓 성공을 알리므로 trim 뒤 검사한다.
  title: z.string().trim().min(1).max(200).optional(),
  // null = 마감일 없이 담기(서버 clearDueDate), 생략 = 제안의 마감일 그대로.
  // 형식만 보면 2026-02-30 같은 없는 날짜가 서버 LocalDate 파싱에서 뭉뚱그린 400 이 되므로, 실제 달력 날짜인지도 본다(코드 리뷰 지적).
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    // 리뷰 후속(WP-2396): zod 는 regex 실패 뒤에도 refine 을 돌려 'tomorrow'·'2026-13-01' 이 Invalid Date → toISOString RangeError 로 새던 것을
    // getTime NaN 검사로 먼저 거른다 — 그래야 「실제 날짜」 검증 오류로 돌아간다.
    .refine((s) => {
      const d = new Date(`${s}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
    }, 'dueDate must be a real date (yyyy-MM-dd)')
    .nullable()
    .optional(),
  // WP-2973: true = 담으면서 만든 이슈를 바로 닫는다(「완료로 담기」 — 이미 끝낸 일을 기록으로 남길 때). 생략·false 면 열린 이슈.
  done: z.boolean().optional(),
});
export const dismissMailTodoInput = z.object({ id: z.number().int().positive() });
// WP-2973: 이미 처리한 제안을 이슈 없이 완료로 옮긴다.
export const completeMailTodoInput = z.object({ id: z.number().int().positive() });
export const getMailInput = z.object({ messageId: z.number().int().positive() });
export const createIssueFromMailInput = z.object({
  messageId: z.number().int().positive(),
  projectKey: z.string().min(1),
  title: z.string().min(1).max(200),
  body: z.string().max(ISSUE_BODY_MAX_LENGTH).optional(),
  priority: issuePriorityInput.optional(),
  assignees: z.array(z.string()).optional(), // username[] → assigneeIds
  // WP-356: 유형·라벨 이름(get_project) → id. 서버 승격 요청이 이슈 생성과 같은 트랜잭션에서 붙인다.
  type: z.string().min(1).optional(),
  labels: z.array(z.string()).optional(),
  // WP-954: 보고자 — me(기본) 또는 sender(보낸 사람이 워크스페이스 구성원이고 프로젝트를 볼 수 있어야 함, 아니면 서버 400).
  reporter: z.enum(['me', 'sender']).optional(),
});
// WP-146: 처리완료 도구를 대신하는 명시적 읽음 처리 입력. WP-357: read:false 면 안 읽음으로 되돌린다(짝 도구를 따로 두지 않는다).
export const markMailReadInput = z.object({
  messageId: z.number().int().positive(),
  read: z.boolean().default(true),
});
// WP-1741: 별표 켜기/끄기 입력. mark_mail_read 처럼 짝 도구 대신 flagged:false 로 끈다(기본은 켜기 — 빠뜨려도 별표를 지우지 않는다).
export const flagMailInput = z.object({
  messageId: z.number().int().positive(),
  flagged: z.boolean().default(true),
});
// WP-1681: 한 번에 옮길 수 있는 메일 수 상한 — API MailMoveRequest 의 messageIds 상한과 같다(어긋나면 API 가 400 으로 거절한다).
const MAIL_MOVE_MAX_MESSAGES = 100;

// WP-1681: 휴지통 메일 되살리기 입력. 한 번에 최대 MAIL_MOVE_MAX_MESSAGES 통.
export const restoreMailInput = z.object({
  accountId: z.number().int().positive(),
  messageIds: z.array(z.number().int().positive()).min(1).max(MAIL_MOVE_MAX_MESSAGES),
});
export const syncMailInput = z.object({ accountId: z.number().int().positive() });
// WP-1341: 내 메일 분류 바꾸기 입력. null 은 「비우기」(AI 분류로 되돌리기) 뜻이라 nullAsOmitted 를 쓰지 않고 정의에 null 갈래를 그대로 보인다.
// 생략은 허용하지 않는다 — 모델이 인자를 빠뜨려 의도치 않게 되돌리는 일을 막는다.
export const updateMailCategoryInput = z.object({
  messageId: z.number().int().positive(),
  category: mailCategoryInput.nullable(),
});

type Raw = Record<string, unknown>;

/**
 * 메일 목록 행(EmailMessageSummary) → LLM 뷰(WP-353). 호출자가 이미 아는 accountId 와 쓸 곳 없는 threadId 를 빼고, 값이 없는 키(aiCategory·
 * aiNeedsReply 가 null 인 미분류 메일)를 지운다. categoryPending(분류가 아직 없음 — 분류 전이거나 분류하지 못함)은 true 일 때만 싣는다 — 대부분의 행에서 false 라 반복 노이즈다. categoryFailed(REST 전용 배지 title 용)는 LLM 에 낼 이유가 없어 늘 뺀다(WP-1347).
 * 회신 필요 = aiNeedsReply 가 true 이고 seen 이 false(서버 단일 술어).
 */
export function toMailListItem(row: Raw): Raw {
  // WP-1742: folderId·folderRole 은 웹 화면의 옮기기 판정용 내부 값이라 AI 에 내지 않는다 — 원래 메일함은 folderName(표시 이름)으로 충분하다.
  const { categoryPending, flagged, confidential, ...rest } = omitKeys(row, 'accountId', 'threadId', 'categoryFailed', 'folderId', 'folderRole');
  return dropEmpty({
    ...rest,
    ...(categoryPending === true && { categoryPending: true }),
    // WP-1741: 별표도 대부분 false 라 true 일 때만 싣는다(categoryPending 과 같은 이유).
    ...(flagged === true && { flagged: true }),
    // WP-2029: 기밀 표시도 true 일 때만 싣는다(대부분 false 라 반복 노이즈).
    ...(confidential === true && { confidential: true }),
  });
}

/**
 * 메일 상세(EmailMessageDetail) → LLM 뷰(WP-353). 본문은 bodyText 하나만 준다 — 서버는 text·html 을 둘 다 보내는데 HTML 은 같은 내용을
 * 태그·인라인 스타일로 부풀린 것이라 토큰만 먹는다. 평문이 비어 있고 HTML 만 있는 메일(HTML 전용 발송)은 HTML 을 평문으로 바꿔 채운다.
 * 헤더 메시지 id(messageId)·스레드 id 는 답장 헤더용 내부 값이라 뺀다. 첨부의 인라인 이미지 참조(contentId)도 빼고, 첨부 id 는 attachmentId 로 이름을 바꾼다(WP-358).
 */
export function toMailDetailView(raw: Raw): Raw {
  const { bodyText, bodyHtml, attachments, confidential, ...rest } = omitKeys(raw, 'threadId', 'messageId');
  const text = typeof bodyText === 'string' ? bodyText : '';
  const html = typeof bodyHtml === 'string' ? bodyHtml : '';
  const body = text.trim() === '' && html.trim() !== '' ? htmlToText(html) : text;
  return dropEmpty({
    ...rest,
    // WP-2030: 기밀 표시는 목록과 같이 true 일 때만 싣는다(false 는 반복 노이즈).
    ...(confidential === true && { confidential: true }),
    bodyText: body,
    // 첨부 식별자는 이슈 첨부와 같은 이름 attachmentId 로 준다(read_file 입력, WP-358).
    attachments: Array.isArray(attachments)
      ? attachments.map((a) => {
          const { id, ...row } = omitKeys(a as Raw, 'contentId');
          return { attachmentId: id, ...row };
        })
      : attachments,
  });
}

/**
 * sync_mail 결과 → LLM 뷰(WP-353). 서버 MailSyncResult 의 건수(fetched 처리 항목, saved 새로 적재, seenChanged 읽음 상태 반영)를 그대로 준다 —
 * 예전에는 결과를 버리고 늘 "완료" 만 돌려줘 새 메일이 있었는지 알 수 없었다.
 */
export function toSyncResultView(raw: unknown): { fetched: number; saved: number; seenChanged: number } {
  const r = (raw ?? {}) as Raw;
  const n = (v: unknown) => (typeof v === 'number' ? v : 0);
  return { fetched: n(r.fetched), saved: n(r.saved), seenChanged: n(r.seenChanged) };
}

/**
 * 할 일 제안 행 → LLM 뷰(WP-2396). 앱 내부 경로(mailUrl·replyMailUrl·likelyDoneMailUrl)와 숫자 accountId 는 AI 가 쓸 수 없어 빼고,
 * 대부분 false 인 delayed·undoable 은 true 일 때만 싣는다(categoryPending 과 같은 이유). null 값 키는 dropEmpty 가 지운다.
 */
export function toMailTodoView(row: Raw): Raw {
  const { delayed, undoable, ...rest } = omitKeys(row, 'accountId', 'mailUrl', 'replyMailUrl', 'likelyDoneMailUrl');
  return dropEmpty({
    ...rest,
    ...(delayed === true && { delayed: true }),
    ...(undoable === true && { undoable: true }),
  });
}

/**
 * DONE 목록 행의 status(리뷰 후속 WP-2396). 서버 DONE 목록에는 답장으로 자동 완료된 행과 「완료된 듯」(내 회신으로 끝난 듯 보이나 이슈는 아직 열려
 * 사람의 완료 확정을 기다림) 행이 섞여 온다 — 둘 다 DONE 으로 덮으면 AI 가 확정 전의 일을 끝났다고 말하므로, 「완료된 듯」은 LIKELY_DONE 으로 가른다.
 * 서버는 이슈가 닫히면 likelyDoneKind 를 null 로 주고 「완료된 듯」을 자동 완료보다 앞에 두므로 likelyDoneKind 를 먼저 본다.
 */
function doneListStatus(row: Raw): 'DONE' | 'LIKELY_DONE' | 'COMPLETED' {
  // WP-2973: 사람이 「이미 완료」·「완료로 담기」로 직접 끝낸 행은 서버가 COMPLETED 로 주므로 그대로 둔다(자동 완료 DONE·완료된 듯과 구분).
  if (row.status === 'COMPLETED') return 'COMPLETED';
  return row.likelyDoneKind ? 'LIKELY_DONE' : 'DONE';
}

/** 목록 응답의 items — 응답이 이상해 배열이 아니면 빈 목록으로 본다(목록 도구·409 복구 공통 방어). */
function todoRows(items: unknown): Raw[] {
  return Array.isArray(items) ? (items as Raw[]) : [];
}

/**
 * 이미 담은 제안의 이슈 키를 찾는다(accept_mail_todo 의 409 복구). 서버는 자동 완료됐거나 「완료된 듯」 표시된 담은 제안을 ACCEPTED 에서 빼고
 * DONE 에만 싣는다(WP-2973: 완료로 담아 COMPLETED 가 된 행도 issueKey 가 있어 DONE 목록에서 찾는다) — 흔한 경우(아직 열린 담은 할 일)에 목록 한 번으로 끝나게 ACCEPTED 를 먼저 본다. 없으면 undefined.
 */
async function findAcceptedIssueKey(client: Pick<MailToolClient, 'listMailTodos'>, id: number): Promise<string | undefined> {
  for (const status of ['ACCEPTED', 'DONE'] as const) {
    const found = todoRows((await client.listMailTodos(status)).items).find((r) => r.id === id);
    if (typeof found?.issueKey === 'string' && found.issueKey) return found.issueKey;
  }
  return undefined;
}

/**
 * 메일 도구(list_mail_accounts/list_mail/get_mail/get_mail_conversation/get_mail_summary/draft_mail_reply/draft_issue_from_mail/
 * create_issue_from_mail/mark_mail_read/flag_mail/update_mail_category/sync_mail/list_mail_todos/accept_mail_todo/complete_mail_todo/dismiss_mail_todo). 모두 내 메일만 다룬다(남의 메일이면 서버가 404).
 */
export function buildMailTools(
  client: MailToolClient & AssigneeResolverClient & Pick<ProjectMetaClient, 'getProjectTypes' | 'getProjectLabels'>,
): SharedTool[] {
  return [
    {
      name: 'list_mail_accounts',
      app: 'mail',
      kind: 'read',
      description:
        'Lists my mail (메일) accounts; id = accountId of other mail tools.',
      inputSchema: z.object({}),
      async handler() {
        return JSON.stringify(await client.listMailAccounts());
      },
    },
    {
      name: 'list_mail',
      app: 'mail',
      kind: 'read',
      description:
        'Lists mail in an account folder, newest first, up to limit, no paging. id = messageId; ' +
        'categoryPending:true = unclassified or failed; flagged = starred. query matches sender (substring), subject/body words; for unread use ' +
        'unreadOnly, not "is:unread".',
      inputSchema: listMailInput,
      async handler(args) {
        const { accountId, folder, limit, query, unreadOnly, category, needsReply, flagged } = listMailInput.parse(args);
        const rows = (await client.listMail(accountId, { folder, limit, query, unread: unreadOnly, category, needsReply, flagged })) as Raw[];
        return JSON.stringify(Array.isArray(rows) ? rows.map(toMailListItem) : rows);
      },
    },
    {
      name: 'get_mail',
      app: 'mail',
      kind: 'read',
      description:
        'One mail by messageId: plain-text bodyText (HTML-only mail converted, no formatting, link URLs, ' +
        'images) and attachments. issueKey: issue made from it, if any. Does not mark it read.',
      inputSchema: getMailInput,
      async handler(args) {
        const { messageId } = getMailInput.parse(args);
        // 연결 이슈는 부가 정보라 조회 실패가 메일 읽기를 막지 않는다(없으면 issueKey 를 생략).
        const [mail, linked] = await Promise.all([client.getMail(messageId), client.getMailLinkedIssue(messageId).catch(() => null)]);
        return JSON.stringify({ ...toMailDetailView(mail as Raw), ...(linked && { issueKey: linked.issueKey }) });
      },
    },
    {
      name: 'get_mail_conversation',
      app: 'mail',
      kind: 'read',
      description:
        'Messages in the same conversation as messageId, newest first, up to 200, all folders except trash/spam; each with folder name.',
      // 입력은 get_mail 과 같은 기준 메일 id 하나(WP-2981)
      inputSchema: getMailInput,
      async handler(args) {
        const { messageId } = getMailInput.parse(args);
        const rows = (await client.getMailConversation(messageId)) as Raw[];
        // 목록 행 뷰에 folderRole 을 더한다 — 대화는 받은/보낸/보관함을 가로지르므로 어느 메일함 메일인지(folderName·folderRole)가 필요하다.
        return JSON.stringify(rows.map((r) => dropEmpty({ ...toMailListItem(r), folderRole: r.folderRole })));
      },
    },
    // AI 세 도구는 메일·사용자 데이터를 바꾸지 않아 read 다(요약은 서버 캐시만 채운다). 단 LLM 호출 비용이 든다.
    {
      name: 'get_mail_summary',
      app: 'mail',
      kind: 'read',
      description:
        'AI summary of one mail; quicker than get_mail for long mail.',
      inputSchema: getMailInput,
      async handler(args) {
        const { messageId } = getMailInput.parse(args);
        return JSON.stringify(await client.getMailSummary(messageId));
      },
    },
    {
      name: 'draft_mail_reply',
      app: 'mail',
      kind: 'read',
      description:
        'Returns an AI-drafted reply as {draftBody}. Saves or sends nothing (no send tool): show the draft to the user.',
      inputSchema: getMailInput,
      async handler(args) {
        const { messageId } = getMailInput.parse(args);
        return JSON.stringify(await client.draftMailReply(messageId));
      },
    },
    {
      name: 'draft_issue_from_mail',
      app: 'mail',
      kind: 'read',
      description:
        'Drafts an issue from a mail: {title, body, priority, suggestedProjectKey, candidateProjects (senderSelectable, senderDefault), sender}. ' +
        'Creates nothing; confirm with the user (reporter: me or sender; per-project default senderDefault), then ' +
        'create_issue_from_mail.',
      inputSchema: getMailInput,
      async handler(args) {
        const { messageId } = getMailInput.parse(args);
        return JSON.stringify(await client.draftIssueFromMail(messageId));
      },
    },
    {
      name: 'create_issue_from_mail',
      app: 'mail',
      kind: 'write',
      // 이미 이 메일로 만든 이슈가 있으면 새로 만들지 않고 기존 키를 돌려준다 — 멱등.
      hints: { destructive: false, idempotent: true },
      description:
        'Creates an issue (이슈) from a mail. assignees: project member usernames ("me" = caller), notified; type, labels: ' +
        'project names (unknown labels created, gray; createdLabels). reporter: me (default) or sender (a workspace member ' +
        'who can see the project). Returns {issueKey, created}; created:false = the mail\'s existing issue.',
      inputSchema: createIssueFromMailInput,
      async handler(args) {
        const { messageId, assignees, type, labels, reporter, ...rest } = createIssueFromMailInput.parse(args);
        // 이름 → id 해석을 승격 전에 모두 끝낸다 — 하나라도 실패하면 이슈를 만들지 않는다(서로 독립 조회라 병렬).
        const [assigneeIds, typeId, existingLabels] = await Promise.all([
          assignees ? resolveAssigneeIds(client, rest.projectKey, assignees) : undefined,
          type ? resolveTypeId(client, rest.projectKey, type) : undefined,
          labels?.length ? client.getProjectLabels(rest.projectKey) : undefined,
        ]);
        // WP-394: 있는 라벨은 id, 없는 라벨은 이름으로 — 없는 라벨은 서버가 이슈와 같은 트랜잭션에서 만든다(이미 승격된 메일이면 만들지 않는다).
        const labelPart = existingLabels && labels ? splitLabelNames(labels, existingLabels) : undefined;
        try {
          const { issueKey } = await client.promoteMailToIssue(messageId, {
            ...rest,
            assigneeIds,
            typeId,
            labelIds: labelPart?.ids,
            labelNames: labelPart?.created,
            // WP-954: 보낸 사람만 싣는다 — 생략은 나(서버 기본).
            ...(reporter === 'sender' ? { reporter: 'SENDER' as const } : {}),
          });
          return JSON.stringify({ issueKey, created: true, ...createdLabelsField(labelPart) });
        } catch (e) {
          // 중복은 서버가 메일 행 잠금으로 원자적으로 막고 409 로 알린다(#859) — 기존 연결 이슈를 찾아 안내한다.
          if ((e as { response?: { status?: number } })?.response?.status !== 409) throw e;
          const linked = await client.getMailLinkedIssue(messageId);
          if (!linked) throw e;
          return JSON.stringify({ issueKey: linked.issueKey, created: false });
        }
      },
    },
    {
      name: 'mark_mail_read',
      app: 'mail',
      kind: 'write',
      // 읽음 상태가 원본 메일 서버(Graph/IMAP)로 역동기화된다 — 워크스페이스 밖에 닿으므로 openWorld.
      hints: { destructive: true, idempotent: true, openWorld: true },
      description:
        'Marks a mail read (read:false: unread), also on the server; only when asked. Read mail leaves needs-reply; ' +
        'unread AI-marked mail joins it.',
      inputSchema: markMailReadInput,
      async handler(args) {
        const { messageId, read } = markMailReadInput.parse(args);
        await (read ? client.markMailRead(messageId) : client.markMailUnread(messageId));
        return 'ok';
      },
    },
    {
      name: 'flag_mail',
      app: 'mail',
      kind: 'write',
      // WP-1741: 별표가 원본 메일 서버(IMAP \Flagged·Graph flag)로 역동기화된다 — mark_mail_read 와 같은 이유로 openWorld·destructive(서버 값을 덮는다)·멱등.
      hints: { destructive: true, idempotent: true, openWorld: true },
      description: 'Stars a mail (flagged:false: unstars), also on the server; only when asked.',
      inputSchema: flagMailInput,
      async handler(args) {
        const { messageId, flagged } = flagMailInput.parse(args);
        await client.setMailFlagged(messageId, flagged);
        return 'ok';
      },
    },
    {
      name: 'restore_mail',
      app: 'mail',
      kind: 'write',
      // WP-1681: 휴지통에서 원래 메일함(없으면 받은편지함)으로 옮긴다. 메일 서버에도 반영돼 openWorld. 메일을 지우지 않고 되돌릴 수 있어(다시 지우면 휴지통)
      // destructive 가 아니며, 이미 되살린 메일은 서버가 400 으로 거절해 같은 인자를 다시 불러도 결과가 같지 않으므로 멱등이 아니다.
      hints: { destructive: false, idempotent: false, openWorld: true },
      description:
        'Restores trashed mail (list_mail folder:TRASH) to its original folder (else the inbox), also on the server. Returns {results:[{messageId, ok, error?}]}.',
      inputSchema: restoreMailInput,
      async handler(args) {
        const { accountId, messageIds } = restoreMailInput.parse(args);
        return JSON.stringify(await client.restoreMail(accountId, messageIds));
      },
    },
    {
      name: 'update_mail_category',
      app: 'mail',
      kind: 'write',
      // WP-1341: 내 사본(email_message.user_category)만 바꾼다 — 같은 메일을 받은 동료의 분류는 그대로다. null 로 AI 분류에 되돌릴 수 있어
      // destructive 가 아니고, 같은 값을 다시 보내도 결과가 같아 멱등이다. 원본 메일 서버에는 닿지 않는다.
      hints: { destructive: false, idempotent: true, openWorld: false },
      description: 'Sets my category for one mail; null = back to the AI category.',
      inputSchema: updateMailCategoryInput,
      async handler(args) {
        const { messageId, category } = updateMailCategoryInput.parse(args);
        // 응답의 learnable(웹이 교정 학습을 부를지 정하는 값)은 도구 쓰임새가 없어 뺀다 — 대화에서는 라우터가 기억을 직접 남긴다.
        const { aiCategory, categoryByMe } = await client.setMailCategory(messageId, category);
        return JSON.stringify({ aiCategory, categoryByMe });
      },
    },
    {
      name: 'list_mail_todos',
      app: 'mail',
      kind: 'read',
      description:
        'Lists mail to-do suggestions (할 일 제안): kind MY_TASK/AWAITING_REPLY, title, dueDate, evidence, messageId (get_mail). ' +
        'status SUGGESTED, ACCEPTED (issueKey; reopened = done-marked issue reopened), DONE (row DONE = closed by reply; LIKELY_DONE = unconfirmed, why: likelyDoneKind; ' +
        'COMPLETED = marked done by me, decidedAt), DISMISSED.',
      inputSchema: listMailTodosInput,
      async handler(args) {
        const { status } = listMailTodosInput.parse(args);
        const { items, suggestedCount, acceptedCount, doneCount, defaultProjectKey } = await client.listMailTodos(status);
        // defaultProjectKey 는 null 이면 생략한다(빠진 키 = 기본값 없음).
        return JSON.stringify({
          // 서버는 DONE 목록을 담은(ACCEPTED) 행으로 만들어 행 status 가 ACCEPTED 로 온다 — 열린 담은 할 일과 헷갈리지 않게 행마다 고쳐 싣는다(doneListStatus).
          // ACCEPTED 목록에는 「완료로 담기」 뒤 이슈가 다시 열린 행이 status COMPLETED 로 섞여 온다 — 끝난 일로 읽히지 않게 ACCEPTED·reopened 로 싣는다(WP-2973 리뷰 후속).
          items: todoRows(items).map((r) => {
            const view = toMailTodoView(r);
            if (status === 'DONE') return { ...view, status: doneListStatus(r) };
            if (status === 'ACCEPTED' && r.status === 'COMPLETED') return { ...view, status: 'ACCEPTED', reopened: true };
            return view;
          }),
          suggestedCount,
          acceptedCount,
          doneCount,
          ...(defaultProjectKey ? { defaultProjectKey } : {}),
        });
      },
    },
    {
      name: 'accept_mail_todo',
      app: 'mail',
      kind: 'write',
      // 이슈를 만들 뿐 지우거나 덮지 않아 비파괴, 이미 담은 제안은 담은 이슈 키를 돌려줘 같은 인자를 다시 불러도 결과가 같다(멱등). 워크스페이스 안에서만 일어난다.
      // 리뷰 후속(WP-2396): 멱등이라 두 번째 호출(created:false)의 projectKey·title·dueDate 는 반영되지 않는다 — description 에 밝혀 AI 가 고쳐 담았다고 말하지 않게.
      hints: { destructive: false, idempotent: true, openWorld: false },
      description:
        'Accepts a suggestion as an issue (이슈) assigned to me (due date, evidence, mail link). projectKey: any I belong to; ' +
        'omitted = defaultProjectKey (list_mail_todos). dueDate null = none. done:true = close it at once (already finished). ' +
        'Returns {issueKey, created}; created:false = already accepted, args ignored.',
      inputSchema: acceptMailTodoInput,
      async handler(args) {
        const { id, projectKey, title, dueDate, done } = acceptMailTodoInput.parse(args);
        // projectKey 를 생략하면 목록 응답의 기본 프로젝트(서버 판단)를 쓴다 — 없으면 임의로 고르지 않고 알려 준다.
        let key = projectKey;
        if (!key) {
          key = (await client.listMailTodos('SUGGESTED')).defaultProjectKey ?? undefined;
          if (!key) throw new Error('projectKey is required: no default project. Pass projectKey of a project I am a member of (list_projects).');
        }
        // WP-2973: 완료로 담기 — done 이 참일 때만 요청·응답에 싣는다(false·생략은 기존과 같다).
        const doneFlag = done ? { done: true } : {};
        try {
          const { issueKey } = await client.acceptMailTodo(id, {
            projectKey: key,
            ...(title !== undefined ? { title } : {}),
            // null 은 「마감일 없이」 — 서버는 dueDate 생략을 「제안 마감일 유지」로 읽으므로 clearDueDate 로 보낸다.
            ...(dueDate === null ? { clearDueDate: true } : dueDate ? { dueDate } : {}),
            // 서버가 이슈를 만들자마자 닫는다.
            ...doneFlag,
          });
          return JSON.stringify({ issueKey, created: true, ...doneFlag });
        } catch (e) {
          // 이미 처리된 제안은 서버가 409 — 담은 목록에서 이슈 키를 찾아 안내한다(create_issue_from_mail 과 같다). 못 찾으면(할 일 아님 등) 원래 오류.
          if ((e as { response?: { status?: number } })?.response?.status !== 409) throw e;
          const issueKey = await findAcceptedIssueKey(client, id);
          if (issueKey) return JSON.stringify({ issueKey, created: false });
          throw e;
        }
      },
    },
    {
      name: 'complete_mail_todo',
      app: 'mail',
      kind: 'write',
      // 제안을 완료 상태로 옮길 뿐 이슈·메일을 지우거나 만들지 않고 앱 완료 탭에서 되돌릴 수 있어 비파괴. 이미 처리된 제안은 서버가 409 로 거절해 두 번째 호출이
      // 성공하지 않으므로 멱등이 아니다. 워크스페이스 안에서만 일어난다. kind 는 dismiss_mail_todo 와 같은 이유로 'write'.
      hints: { destructive: false, idempotent: false, openWorld: false },
      description:
        'Moves a suggestion I already handled to done (완료), no issue made. Undo only in the app 완료 tab.',
      inputSchema: completeMailTodoInput,
      async handler(args) {
        const { id } = completeMailTodoInput.parse(args);
        await client.completeMailTodo(id);
        return JSON.stringify({ id, status: 'COMPLETED' });
      },
    },
    {
      name: 'dismiss_mail_todo',
      app: 'mail',
      kind: 'write',
      // 같은 메일은 다시 제안되지 않고 되돌리는 도구가 없어 destructive 힌트를 단다. 이미 처리된 제안은 서버가 409 로 거절해 두 번째 호출이 성공하지 않으므로 멱등이 아니다.
      // kind 는 'destructive'(외부 MCP 비노출·확인 카드 전용)가 아니라 'write' 다 — 메일·이슈 데이터를 지우지 않고 AI 제안 하나를 거르는 분류이고,
      // 기획(WP-2151 완료 기준 12)이 외부 MCP 에서도 할 일 아님을 하도록 정했다. 확인은 destructive 힌트를 읽는 클라이언트와 「요청할 때만」 안내가 맡는다.
      hints: { destructive: true, idempotent: false, openWorld: false },
      description: 'Marks a suggestion not a to-do (할 일 아님); that mail is not suggested again. No undo; only when asked.',
      inputSchema: dismissMailTodoInput,
      async handler(args) {
        const { id } = dismissMailTodoInput.parse(args);
        await client.dismissMailTodo(id);
        return 'ok';
      },
    },
    {
      name: 'sync_mail',
      app: 'mail',
      kind: 'write',
      // 원본 메일 서버(IMAP/Graph)에 접속하므로 openWorld. 새 메일을 적재하는 데 그치지 않고 기존 로컬 메일의 읽음 상태를 서버 값으로
      // 덮어쓰며(WP-148, mark_mail_read 와 같은 이유로 destructive) Graph 는 서버에서 지워진 항목을 로컬에서도 지운다.
      // 호출마다 last_synced_at 이 갱신되고 그 사이 도착한 메일 때문에 같은 인자도 결과가 달라지므로 멱등이 아니다(true 는 자동 재시도를 부른다).
      hints: { destructive: true, idempotent: false, openWorld: true },
      description:
        'Syncs an account inbox with its server (M365/IMAP): fetches new mail, overwrites read/star states (IMAP: last 14 days, 500 ' +
        'items); M365 also deletes mail removed there. Returns {fetched, saved (new), seenChanged}; all 0 = no change (best effort: or a ' +
        'sync just started). Already running: {alreadySyncing:true, phase, done, total}; retry later or use list_mail.',
      inputSchema: syncMailInput,
      async handler(args) {
        const { accountId } = syncMailInput.parse(args);
        // 서버는 이미 동기화 중이면 건수 0·0·0 을 돌려줘 "새 메일 없음" 과 구분되지 않는다 — 진행 상태를 먼저 보고 구분해 알린다.
        // best-effort: 확인과 호출 사이에 다른 동기화가 시작되면 서버가 0·0·0 을 돌려 "새것 없음" 으로 읽힌다. 호출 뒤에 다시 확인하지 않는 이유는
        // 본문 백필이 BODIES 단계에서 running 을 남겨 우리 자신의 동기화를 "이미 동기화 중" 으로 오판하기 때문이다.
        const status = await client.getMailSyncStatus(accountId);
        if (status.running) {
          return JSON.stringify({ alreadySyncing: true, phase: status.phase, done: status.done, total: status.total });
        }
        return JSON.stringify(toSyncResultView(await client.syncMail(accountId)));
      },
    },
  ];
}
