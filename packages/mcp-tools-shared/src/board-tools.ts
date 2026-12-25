// src/board-tools.ts — 게시판 도구(WP-3169). 두 앱 공유. 읽기 4종(게시판·글 목록·글·확인할 필독)과 게시 초안 저장,
// 옮긴 글 게시(WP-3447) 1종. 새 글의 게시(초안 게시)·필독 「확인」·조회수 올리기는 사람의 몫이라 도구도 클라이언트 메서드도 두지 않는다.
// 바로 게시하는 것은 테넌트 관리자가 시켜 다른 게시판의 글을 옮길 때뿐이다. 서버의 숫자 user id 는 출력에 싣지 않는다(WP-353).
import { z } from 'zod';
import { readRangeShape, resolveRange } from './attachment-read.js';
import { dropEmpty, numberedPageView } from './compact.js';
import { normalizeTimezone } from './calendar-tools.js';
import type { SharedTool } from './mcp-tool.js';
import { requireMember } from './member-tools.js';
import { resolveMentionTokens } from './messaging-tools.js';
import { bodyRange, people, UNAVAILABLE_PERSON, UNKNOWN_PERSON } from './people-view.js';
import type { BoardPage, BoardPersonRow, BoardPostListRow, BoardToolClient } from './tool-client.js';
import { nullAsOmitted } from './tool-definitions.js';

/** 사람 → 도구 출력. 서버 PersonRef 에는 username 이 없어 목록은 이름만 준다(숫자 id·아바타는 버린다). */
const personView = (p: BoardPersonRow) => dropEmpty({ name: p.name, kind: p.kind });

/** 사람 한 명 → username 까지 붙인 출력. 서버가 id 를 주지 않은 사람(떠난 사람)은 이름만. */
async function onePersonView(client: BoardToolClient, p: BoardPersonRow, options?: { strict?: boolean }) {
  if (p.userId == null) return personView(p);
  return (await people(client, [p.userId], options)).view(p.userId, p.name);
}

/** 요약에 남은 멘션 토큰(코드 안의 것·잘려 끝난 것)을 지운다 — 요약에는 이름 사전이 없다. */
const withoutTokens = (text: string) => text.replace(/<@\d*>|<@\d*$/g, '').trim();

/** 목록 한 줄. false·빈 값은 실지 않는다. */
function rowView(row: BoardPostListRow) {
  return dropEmpty({
    id: row.id,
    boardId: row.boardId,
    boardName: row.boardName,
    title: row.title,
    author: personView(row.author),
    createdAt: row.createdAt,
    commentCount: row.commentCount || undefined,
    hasAttachment: row.hasAttachment || undefined,
    summary: withoutTokens(row.summary) || undefined,
    mustRead: row.mustRead || undefined,
    pinned: row.pinned || undefined,
    url: row.url,
    // WP-3451: 첨부에서 맞은 글 — 파일 이름은 다른 첨부 출력과 같이 name 으로 낸다.
    matchedAttachment: row.matchedAttachment
      ? dropEmpty({ name: row.matchedAttachment.fileName, excerpt: row.matchedAttachment.excerpt })
      : undefined,
  });
}

/** 서버 쪽 응답 → 도구의 번호 페이지. */
function pageView(res: BoardPage) {
  return numberedPageView(res.content.map(rowView), {
    total: res.totalElements,
    page: res.page,
    hasMore: res.page + 1 < res.totalPages,
  });
}

const id = z.number().int().positive();
// 서버가 한 쪽을 50 으로 자르므로 그보다 크게 받지 않는다.
const paging = { page: nullAsOmitted(z.number().int().min(0)), size: nullAsOmitted(z.number().int().min(1).max(50)) };
const resolvePaging = (p: { page?: number | null; size?: number | null }) => ({ page: p.page ?? 0, size: p.size ?? 20 });

export const listBoardsInput = z.object({});
export const listBoardPostsInput = z.object({ boardId: nullAsOmitted(id), q: nullAsOmitted(z.string()), ...paging });
export const getBoardPostInput = z.object({ postId: id, ...readRangeShape });
export const listMustReadPostsInput = z.object(paging);
export const createBoardPostDraftInput = z.object({
  boardId: id,
  // 서버의 제목 상한 — 서버는 앞뒤 공백 등을 다듬은 뒤 잰다.
  title: z.string().min(1).max(200),
  body: z.string(),
  reviewer: nullAsOmitted(z.string()),
});

// WP-3447: 다른 게시판에서 옮기는 글 — 작성자·작성일이 반드시 있어야 원래 글 그대로가 된다.
export const importBoardPostInput = z.object({
  boardId: id,
  title: z.string().min(1).max(200),
  body: z.string(),
  author: z.string().min(1),
  createdAt: z.string().min(1),
  fileIds: nullAsOmitted(z.array(id).max(20)),
});

// 날짜만, 또는 T 로 이은 시각(초·소수 초·시간대는 선택).
const ORIGINAL_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * 원래 작성일 → 서버에 보낼 OffsetDateTime 문자열. 날짜만이면 그날 0시, 시간대가 없으면 +09:00 이다.
 * 달력에 없는 날(2024-02-30)은 다른 날로 저장되지 않게 여기서 거절한다.
 */
export function parseOriginalDate(value: string): string {
  const m = ORIGINAL_DATE.exec(value);
  if (m) {
    const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = m.slice(1).map((v) => Number(v ?? 0));
    const date = new Date(Date.UTC(year, month - 1, day));
    const onCalendar = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    if (onCalendar && hour < 24 && minute < 60 && second < 60) {
      return normalizeTimezone(m[4] === undefined ? `${value}T00:00:00` : value);
    }
  }
  throw new Error(`createdAt 을 읽을 수 없습니다: ${value}. 2024-03-05T09:30:00+09:00 이나 2024-03-05 처럼 적으세요.`);
}

/**
 * 저장 실패 → 도구 오류. 권한 코드는 서버가 작성자·작성일 거절에만 싣는다. 응답이 없거나 5xx 면 저장됐을 수도 있어
 * 실패로 단정하지 않는다(다시 보내면 같은 글이 둘이 된다). 그 밖에는 서버 문구가 전해지게 원래 오류를 그대로 돌려준다.
 */
function importError(e: unknown): unknown {
  const res = (e as { response?: { status?: number; data?: { errors?: { code?: unknown } } } }).response;
  if (res?.status === 403 && res.data?.errors?.code === 'BOARD_AUTHORSHIP_ADMIN_ONLY') {
    return new Error(
      '작성자와 작성일을 정해 글을 옮기려면 테넌트 관리자 본인의 토큰으로 연결해야 합니다. 일반 구성원과 AI 계정의 토큰으로는 할 수 없습니다.',
    );
  }
  if (res?.status === undefined || res.status >= 500) {
    return new Error(
      '저장 결과를 확인하지 못했습니다. 글이 이미 올라갔을 수 있으니 다시 보내기 전에 list_board_posts 로 제목·작성자·작성일이 같은 글이 있는지 확인하세요.',
    );
  }
  return e;
}

/** 게시판 도구 — 게시판·글 목록·글·확인할 필독 읽기, 게시 초안 저장, 옮긴 글 게시. */
export function buildBoardTools(client: BoardToolClient): SharedTool[] {
  return [
    {
      name: 'list_boards',
      app: 'board',
      kind: 'read',
      description: 'Boards (게시판) I can read: {items:[{id (boardId), name, scope, canWrite}]}.',
      inputSchema: listBoardsInput,
      async handler() {
        const boards = await client.listBoards();
        return JSON.stringify({
          items: boards.map(({ id: boardId, name, description, scope, departmentName, canWrite }) =>
            dropEmpty({ id: boardId, name, description: description || undefined, scope, departmentName, canWrite }),
          ),
        });
      },
    },
    {
      name: 'list_board_posts',
      app: 'board',
      kind: 'read',
      description:
        'Board posts (게시글), newest first: all readable boards, or boardId (pinned first); q searches title, body, author, attachments. ' +
        'page from 0, size default 20. items.id = postId.',
      inputSchema: listBoardPostsInput,
      async handler(args) {
        const input = listBoardPostsInput.parse(args);
        const boardId = input.boardId ?? undefined;
        // 공백뿐인 검색어를 보내면 전체 목록이 검색 결과로 읽힌다 — 생략한 것으로 본다.
        const q = input.q?.trim() || undefined;
        const params = { ...(q && { q }), ...resolvePaging(input) };
        // 게시판을 고르지 않으면 내가 읽을 수 있는 모든 게시판에서 최근 글을 읽거나 q 로 찾는다.
        const res = boardId === undefined
          ? await client.listRecentBoardPosts(params)
          : await client.listBoardPosts(boardId, params);
        return JSON.stringify(pageView(res));
      },
    },
    {
      name: 'get_board_post',
      app: 'board',
      kind: 'read',
      description:
        'One board post (게시글): body, attachments (read_file source board), mustReadUntil, canConfirm (I still have to confirm it: only a person can, ' +
        'in the app). Not counted as a view. Long body is cut: pass nextOffset as offset.',
      inputSchema: getBoardPostInput,
      async handler(args) {
        const input = getBoardPostInput.parse(args);
        const post = await client.getBoardPost(input.postId);
        // 토큰이 구간 경계에서 쪼개지지 않고 offset 이 흔들리지 않게, 전체를 푼 뒤 자른다.
        const body = resolveMentionTokens(post.body, post.mentions);
        return JSON.stringify({
          ...dropEmpty({
            id: post.id,
            boardId: post.boardId,
            boardName: post.boardName,
            title: post.title,
            author: { ...(await onePersonView(client, post.author, { strict: true })), ...dropEmpty({ kind: post.author.kind }) },
            createdAt: post.createdAt,
            updatedAt: post.edited ? post.updatedAt : undefined,
            // WP-3450: read_file(source board)이 받는 이름으로 — 서버의 core fileId 는 attachmentId 로만 내보낸다.
            attachments: post.attachments.map((a) => ({ name: a.name, attachmentId: a.fileId })),
            mustRead: post.mustRead,
            // 필독을 끄면 끝 날짜는 서버에 남는다 — 지금 필독일 때만 기한으로 알린다.
            mustReadUntil: post.mustRead ? post.mustReadUntil : undefined,
            confirmedAt: post.confirmedAt,
            canConfirm: post.canConfirm,
            aiDrafted: post.aiDrafted,
            url: post.url,
          }),
          body,
          ...bodyRange(body, resolveRange(input)),
        });
      },
    },
    {
      name: 'list_must_read_posts',
      app: 'board',
      kind: 'read',
      description: 'Must-read posts (필독) I have not confirmed. You cannot confirm them: the person does in the app.',
      inputSchema: listMustReadPostsInput,
      async handler(args) {
        const res = await client.listMustReadPosts(resolvePaging(listMustReadPostsInput.parse(args)));
        // AI 계정의 빈 목록을 「모두 확인함」으로 읽지 않게 알린다. 신원 조회가 실패하면 그대로 오류다.
        if (res.totalElements === 0 && (await client.getMe()).kind === 'AGENT') {
          return JSON.stringify({ notice: 'AI 계정은 필독 대상이 아닙니다' });
        }
        return JSON.stringify(pageView(res));
      },
    },
    {
      name: 'create_board_post_draft',
      app: 'board',
      kind: 'write',
      hints: { destructive: false, idempotent: false },
      description:
        'Saves a board post draft (게시글 초안). It is NOT published: a person checks and publishes it at url. ' +
        'If you are an AI account, reviewer (username of that person) is required. @name stays plain text. No files.',
      inputSchema: createBoardPostDraftInput,
      async handler(args) {
        const { boardId, title, body, reviewer } = createBoardPostDraftInput.parse(args);
        // 글 읽기가 조회하지 못한 사람 자리에 넣은 표시를 그대로 돌려보낸 경우.
        if (reviewer === UNKNOWN_PERSON || reviewer === UNAVAILABLE_PERSON) {
          throw new Error('reviewer 에는 실제 username 을 넣으세요. 조회되지 않은 사람 표시는 쓸 수 없습니다.');
        }
        const draft = await client.createBoardPostDraft(boardId, { title, body, ...(reviewer && { reviewer }) });
        // 이미 저장됐으므로 사람 조회가 실패해도 오류로 만들지 않는다(strict 아님).
        return JSON.stringify({
          draftId: draft.id,
          title: draft.title,
          boardName: draft.boardName,
          reviewer: await onePersonView(client, draft.reviewer),
          url: draft.url,
          published: false,
        });
      },
    },
    {
      name: 'import_board_post',
      app: 'board',
      kind: 'write',
      hints: { destructive: false, idempotent: false },
      description:
        'Publishes one post moved from another board at once (not a draft), keeping author and date. ' +
        'author: username. createdAt: +09:00 if no zone; date only ok. ' +
        'Only if the user asked to move posts; new notices: create_board_post_draft. Needs a workspace admin\'s own token. ' +
        'First and after interruptions, check list_board_posts for same title/author/date. ' +
        'Images: ![alt](file:<fileId>) in body; other files: fileIds.',
      inputSchema: importBoardPostInput,
      async handler(args) {
        const { boardId, title, body, author, createdAt, fileIds } = importBoardPostInput.parse(args);
        const originalDate = parseOriginalDate(createdAt);
        // 정지된(퇴사한) 사람의 글도 옮기므로 비활성 계정까지 찾는다.
        const found = await requireMember(client, author);
        if ('error' in found) throw new Error(`${found.error} 정지된 구성원은 includeInactive 로 찾습니다.`);
        let post;
        try {
          post = await client.createBoardPost(boardId, {
            title,
            body,
            authorId: found.member.userId,
            createdAt: originalDate,
            ...(fileIds?.length && { attachmentFileIds: fileIds }),
          });
        } catch (e) {
          throw importError(e);
        }
        // 이미 게시됐으므로 사람 조회가 실패해도 오류로 만들지 않는다(strict 아님).
        return JSON.stringify({
          postId: post.id,
          url: post.url,
          boardName: post.boardName,
          title: post.title,
          author: await onePersonView(client, post.author),
          createdAt: post.createdAt,
          ...(post.attachments.length > 0 && { attachments: post.attachments.map((a) => a.name) }),
        });
      },
    },
  ];
}
