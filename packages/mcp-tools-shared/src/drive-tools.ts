// src/drive-tools.ts — 드라이브 읽기 도구 + 폴더·파일 정리(생성·이름변경·이동·복사) + 첨부 가져오기 + 휴지통 복원. 두 앱 공유(#846, #850, #854, WP-354).
// WP-369: 파일·폴더 이름변경·이동을 rename_drive_item·move_drive_item 하나씩으로 합쳤고, 전송 링크(create_drive_download_link)와
// 파일 올리기(create_drive_file: 내용으로 쓰기 또는 업로드 링크 — 새 파일(spaceId+name) 또는 기존 파일의 새 버전(driveFileId))를 더했다.
// 파일 행은 toDriveItemsView 로 core fileId 를 지우고 driveFileId 로만 노출한다(#840).
// WP-1700: 내 최근·별표 목록(list_my_drive_files — view 로 GET /drive/recent·/drive/starred)과 별표 넣기·빼기(star_drive_item — starred 최종 상태,
// 입력 driveFileId·folderId 를 서버 PUT·DELETE /drive/stars 의 {kind, id} 로 옮긴다)를 더했다. 외부 MCP 정의 크기 상한 때문에 기획의 4개를 2개로 합쳤다.
import { z } from 'zod';
import { cursorPageView, omitKeys } from './compact.js';
import {
  toDriveBacklinksView,
  toDriveContentHitsView,
  toDriveDownloadLinkView,
  toDriveFileView,
  toDriveFolderView,
  toDriveItemsView,
  toDriveRecentView,
  toDriveStarredView,
  toDriveTrashView,
  toDriveUploadLinkView,
  toDriveVersionsView,
} from './drive-view.js';
import type { SharedTool } from './mcp-tool.js';
import { nullAsOmitted } from './tool-definitions.js';
import type { DriveToolClient } from './tool-client.js';

type DriveItems = Parameters<typeof toDriveItemsView>[0];

export const listDriveItemsInput = z.object({
  spaceId: z.number().int().positive(),
  parentId: z.number().int().positive().optional(),
  // WP-352: 폴더 하나에 항목이 수천 개일 수 있어 서버가 limit·offset 페이지를 지원한다(서버 상한 1000 — 다음 페이지 확인용 +1 을 보내므로 500).
  limit: z.number().int().min(1).max(500).default(200),
  offset: z.number().int().min(0).default(0),
});
export const searchDriveInput = z.object({
  spaceId: z.number().int().positive(),
  q: z.string().min(1),
  // 서버는 폴더·파일을 각각 최대 SEARCH_SERVER_CAP 건까지만 준다 — 그 안에서 도구가 한 번에 보여 줄 수를 정한다.
  limit: z.number().int().min(1).max(200).default(50),
});

/**
 * 서버 이름 검색이 폴더·파일 각각에 거는 상한(DriveFolderRepository.searchByName·DriveFileRepository.searchByName 의 .limit(200)).
 * 서버가 잘렸는지는 알리지 않아, 이 수에 닿으면 더 있을 수 있다고 본다. 서버 상한을 바꾸면 이 값도 맞춘다.
 */
const SEARCH_SERVER_CAP = 200;
// WP-354: 버전 목록·백링크는 별도 도구가 아니라 파일 상세 도구의 옵션이다(앱당 도구 상한). 모델이 쓰지 않는 옵션을 null 로 채워 보내도 받는다.
export const getDriveFileSummaryInput = z.object({
  driveFileId: z.number().int().positive(),
  includeVersions: nullAsOmitted(z.boolean()),
  includeBacklinks: nullAsOmitted(z.boolean()),
});
export const searchDriveContentInput = z.object({
  query: z.string().min(1),
  spaceId: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(50).default(10),
});

// 폴더·파일 쓰기 — 폴더는 folderId, 파일은 driveFileId 로 통일한다(#840: 목록 응답의 core fileId 와 혼동 방지).
// 상위·대상 폴더는 생략과 null 이 모두 "스페이스 루트" 라(핸들러가 ?? null) nullAsOmitted — 외부 MCP 정의에는 null 갈래를 숨긴다(WP-340 웨이브 5).
export const createDriveFolderInput = z.object({
  spaceId: z.number().int().positive(),
  parentId: nullAsOmitted(z.number().int().positive()),
  name: z.string().min(1).max(255),
});
// 이름변경·이동은 파일·폴더를 한 도구로 받는다(WP-369: 드라이브 앱 도구 15개 상한 안에 전송 도구 자리를 만들려고 둘씩 합쳤다).
// restore_drive_item·copy_drive_item 과 같은 이유로 driveFileId·folderId 중 정확히 하나만 받는다 — 둘은 다른 시퀀스라 둘 다 오면 모호하다.
// 모델은 쓰지 않는 id 를 null 로 채워 보내기도 해(WP-346 read_file 사례) 두 id 는 nullAsOmitted 이고, null 은 생략과 같게 센다(== null).
const exactlyOneItem = (v: { driveFileId?: number | null; folderId?: number | null }) => (v.driveFileId == null) !== (v.folderId == null);
const exactlyOneItemMessage = { message: 'driveFileId 와 folderId 중 정확히 하나만 주세요.' };
export const renameDriveItemInput = z
  .object({
    driveFileId: nullAsOmitted(z.number().int().positive()),
    folderId: nullAsOmitted(z.number().int().positive()),
    name: z.string().min(1).max(255),
  })
  .refine(exactlyOneItem, exactlyOneItemMessage);
// 대상은 파일·폴더 모두 targetFolderId 하나다(copy_drive_item 과 같은 이름) — 폴더 이동 API 의 targetParentId 로는 핸들러가 옮겨 담는다.
// 생략과 null 이 모두 스페이스 루트다(서버 move 가 null 폴더를 루트로 받는다).
// targetSpaceId(WP-3319)는 다른 공간으로 옮길 때만 준다 — 생략·null 은 같은 공간이라 클라이언트에 넘기지 않는다(복사도 같다).
export const moveDriveItemInput = z
  .object({
    driveFileId: nullAsOmitted(z.number().int().positive()),
    folderId: nullAsOmitted(z.number().int().positive()),
    targetFolderId: nullAsOmitted(z.number().int().positive()),
    targetSpaceId: nullAsOmitted(z.number().int().positive()),
  })
  .refine(exactlyOneItem, exactlyOneItemMessage);
// 복사 원본은 파일·폴더 중 하나다(restore_drive_item 과 같은 이유로 둘 다 오면 모호). 대상 폴더는 생략과 null 이 모두 스페이스 루트.
export const copyDriveItemInput = z
  .object({
    driveFileId: nullAsOmitted(z.number().int().positive()),
    folderId: nullAsOmitted(z.number().int().positive()),
    targetFolderId: nullAsOmitted(z.number().int().positive()),
    targetSpaceId: nullAsOmitted(z.number().int().positive()),
  })
  .refine(exactlyOneItem, exactlyOneItemMessage);
// WP-1400: 첨부 출처는 서로 다른 인자로 받는다 — attachmentId(이슈·채팅 첨부 core file id) 또는 mailAttachmentId(get_mail 의
// attachments[].attachmentId). 출처 플래그(source)를 기본값과 함께 두면 메일 첨부 번호를 플래그 없이 넘겼을 때 같은 번호의 엉뚱한
// 이슈·채팅 파일을 조용히 가져오므로, 인자 이름 자체로 출처를 드러내고 정확히 하나만 받는다(null 은 생략과 같다).
// 메일 첨부는 file 행이 없어 서버 경로가 다르다(메일 서버에서 받아 새 드라이브 파일로 만든다).
export const importAttachmentToDriveInput = z
  .object({
    spaceId: z.number().int().positive(),
    attachmentId: nullAsOmitted(z.number().int().positive()),
    mailAttachmentId: nullAsOmitted(z.number().int().positive()),
    folderId: nullAsOmitted(z.number().int().positive()),
  })
  .refine((v) => (v.attachmentId == null) !== (v.mailAttachmentId == null), {
    message: 'attachmentId(이슈·채팅 첨부) 와 mailAttachmentId(메일 첨부) 중 정확히 하나만 주세요.',
  });

// WP-369: 전송 링크·텍스트로 만들기. 바이트는 MCP 를 거치지 않는다 — 다운로드·업로드 링크를 받은 쪽(curl·브라우저)이 공개 경로로 주고받는다.
export const createDriveDownloadLinkInput = z.object({ driveFileId: z.number().int().positive() });
// content 가 있으면(빈 문자열 포함 — 서버가 빈 파일을 받는다) 텍스트로 쓰고, 없거나 null 이면 업로드 링크를 발급한다.
// 대상은 둘 중 하나다: spaceId+name(folderId 는 선택) 이면 그 위치에 새 파일(같은 이름이 있으면 새 버전), driveFileId 면 그 파일의 새 버전
// (이름·폴더 그대로, WP-369 Task 3). 둘을 섞으면 어느 쪽인지 모호하고 name 을 이름변경으로 오해할 수 있어 거절한다. 모든 입력은 null = 생략.
// MCP JSON 본문 상한(4MB)과 서버 텍스트 상한(10MB) 안에서만 content 를 받을 수 있다 — 큰 파일은 링크로 올린다.
export const createDriveFileInput = z
  .object({
    driveFileId: nullAsOmitted(z.number().int().positive()),
    spaceId: nullAsOmitted(z.number().int().positive()),
    folderId: nullAsOmitted(z.number().int().positive()),
    name: nullAsOmitted(z.string().min(1).max(255)),
    content: nullAsOmitted(z.string()),
  })
  .refine(
    (v) => (v.driveFileId == null ? v.spaceId != null && v.name != null : v.spaceId == null && v.folderId == null && v.name == null),
    { message: 'driveFileId(기존 파일의 새 버전)를 주면 spaceId·folderId·name 은 빼고, 새 파일이면 driveFileId 없이 spaceId 와 name 을 주세요.' },
  );

export const listDriveTrashInput = z.object({ spaceId: z.number().int().positive() });
// 파일과 폴더는 id 시퀀스가 달라 한쪽만 받는다 — 둘 다 오면 어느 것을 복원할지 모호하다.
export const restoreDriveItemInput = z
  .object({ driveFileId: nullAsOmitted(z.number().int().positive()), folderId: nullAsOmitted(z.number().int().positive()) })
  .refine(exactlyOneItem, exactlyOneItemMessage);

// WP-1700: 내 최근 파일·별표 목록을 한 도구로 본다(드라이브 앱 도구 상한 안에서 두 목록을 view 로 가른다).
// cursor 는 앞 응답의 nextCursor 를 그대로 받는다. 빈 문자열은 첫 쪽과 같아 보내지 않는다(rest-client). 모두 null = 생략.
export const listMyDriveFilesInput = z
  .object({
    view: z.enum(['recent', 'starred']),
    limit: nullAsOmitted(z.number().int().min(1).max(50).describe('recent only')),
    cursor: nullAsOmitted(z.string()),
  })
  // 별표 목록은 서버가 쪽 크기를 고정해(limit 인자 없음) 받은 limit 을 조용히 버리면 모델이 그만큼만 왔다고 오해한다 — 받지 않고 오류로 알린다.
  // 잘라서 맞추면 nextCursor 와 어긋나 다음 쪽에서 항목이 빠진다.
  .refine((v) => v.view === 'recent' || v.limit == null, { message: 'limit 은 view: recent 에서만 씁니다(별표 목록은 서버가 정한 쪽 크기)', path: ['limit'] });
// WP-1700: 별표 넣기·빼기를 starred(최종 상태) 하나로 받는다(watch_issue·react 와 같은 상태 짝 규칙). 대상은 다른 파일·폴더 쓰기 도구와 같이
// driveFileId·folderId 중 정확히 하나 — 맨 이름 id 는 입력으로 쓰지 않는다(README 파라미터 명명 규칙 1). 서버 {kind, id} 로는 핸들러가 옮긴다.
export const starDriveItemInput = z
  .object({
    driveFileId: nullAsOmitted(z.number().int().positive()),
    folderId: nullAsOmitted(z.number().int().positive()),
    starred: z.boolean(),
  })
  .refine(exactlyOneItem, exactlyOneItemMessage);

// WP-3319: 비서 지침을 못 보는 외부 클라이언트도 읽을 수 있게 결과의 뜻을 note 에 싣는다(정의 크기와 무관).
const ALREADY_IN_SPACE_RESULT = JSON.stringify({
  moved: true,
  alreadyInSpace: true,
  revokedLinks: 'unknown',
  note: 'This call revoked no links; if an earlier call moved it across spaces, that count is unknown.',
});

// WP-369: 전송 도구 설명. 정의 크기 상한(15,000 근사 토큰) 안에 맞추려고 실패·재시도 절차는 응답(note·howTo)에도 싣는다.
const DOWNLOAD_LINK_DESCRIPTION =
  'Creates a download link for a drive file, valid 10 minutes, no login: show it only to the user. Works once; a failed or ' +
  'interrupted download needs a new link. Shell: curl -o "<name>" "<downloadUrl>". To read content, use read_file.';
/**
 * create_drive_file 설명의 content 모드 부분(대상 고르기·텍스트 쓰기). AI Chat 판(ai-agent)은 업로드 링크를 쓸 수 없어 이 부분만 한국어 머리말 뒤에
 * 붙인다 — 문장을 나눠 두어야 공유 설명이 바뀌어도 AI Chat 판이 따라오고, 링크 안내만 정확히 빠진다.
 */
export const CREATE_DRIVE_FILE_CONTENT_DESCRIPTION =
  'Uploads a drive file: new at spaceId+name (folderId or root; a taken name becomes a new version), or a new version of driveFileId ' +
  '(same name and folder); needs EDITOR. With content: writes text (md, csv, html, svg…; up to a few MB); driveFileId must ' +
  'be a text file.';
/** create_drive_file 설명의 업로드 링크 부분 — 셸이 있는 외부 클라이언트용. */
const CREATE_FILE_LINK_DESCRIPTION =
  'Without: a one-time upload link valid 10 minutes, up to maxBytes: curl -T <file> "<uploadUrl>", no -H Content-Type; ' +
  'for driveFileId, the same file type; a failure needs a new link. For chat-attached files, ask the user to upload in the web ' +
  'drive.';
const CREATE_FILE_DESCRIPTION = `${CREATE_DRIVE_FILE_CONTENT_DESCRIPTION} ${CREATE_FILE_LINK_DESCRIPTION}`;

/** 드라이브 도구(읽기 + 폴더 생성 + 파일·폴더 이름변경·이동·복사 + 첨부 가져오기 + 휴지통 목록·복원 + 전송 링크·텍스트로 만들기). 영구 삭제·휴지통 비우기는 되돌릴 수 없어 두지 않는다(삭제는 propose_* 확인 카드). */
export function buildDriveTools(client: DriveToolClient): SharedTool[] {
  return [
    {
      name: 'list_drive_spaces',
      app: 'drive',
      kind: 'read',
      description:
        'Lists drive (드라이브) spaces I belong to: id (spaceId of other drive tools), type (PERSONAL = my drive, TEAM, CHANNEL = linked to a ' +
        'channel), role (OWNER, EDITOR, VIEWER), archived (true = read-only).',
      inputSchema: z.object({}),
      async handler() {
        // 스페이스 소유자 ownerId 는 숫자 사용자 ID 라 내보내지 않는다(#833, WP-353) — 내 역할은 role 로 알 수 있다.
        return JSON.stringify(((await client.listDriveSpaces()) as Record<string, unknown>[]).map((space) => omitKeys(space, 'ownerId')));
      },
    },
    {
      name: 'list_drive_items',
      app: 'drive',
      kind: 'read',
      description:
        'Lists folders then files (folderId, driveFileId) at a drive space root or in folder parentId (a folderId, not a row parentId) as ' +
        '{folders, files, hasMore?, nextOffset?}. If hasMore, pass nextOffset as offset, or say the list is partial.',
      inputSchema: listDriveItemsInput,
      async handler(args) {
        const { spaceId, parentId, limit, offset } = listDriveItemsInput.parse(args);
        // 한 건 더 달라고 해 다음 페이지가 있는지 확인한다(서버는 총 개수를 주지 않는다). 폴더 먼저·파일 다음 순서라 넘친 한 건은 항상 끝에 있다.
        const view = toDriveItemsView((await client.listDriveItems(spaceId, parentId, { limit: limit + 1, offset })) as DriveItems);
        const hasMore = view.folders.length + view.files.length > limit;
        const folders = view.folders.slice(0, limit);
        const files = view.files.slice(0, limit - folders.length);
        return JSON.stringify({
          folders,
          files,
          ...(hasMore && { hasMore: true, nextOffset: offset + folders.length + files.length }),
        });
      },
    },
    {
      name: 'search_drive',
      app: 'drive',
      kind: 'read',
      description:
        'Searches a drive space for folders and files by name substring: {folders, files, truncated?}, up to limit each. truncated:true = ' +
        'more may exist, no next page: refine q, or say the result is partial.',
      inputSchema: searchDriveInput,
      async handler(args) {
        const { spaceId, q, limit } = searchDriveInput.parse(args);
        const view = toDriveItemsView((await client.searchDrive(spaceId, q)) as DriveItems);
        // 도구 limit 으로 잘렸거나(원본이 limit 보다 많음) 서버 상한에 닿았으면(서버가 더 자른 것일 수 있음) 잘림으로 알린다.
        const truncated = [view.folders, view.files].some((rows) => rows.length > limit || rows.length >= SEARCH_SERVER_CAP);
        return JSON.stringify({
          folders: view.folders.slice(0, limit),
          files: view.files.slice(0, limit),
          ...(truncated && { truncated: true }),
        });
      },
    },
    {
      name: 'get_drive_file_summary',
      app: 'drive',
      kind: 'read',
      description:
        'AI summary of a drive file: {summary, status, reason}. Only DONE has a summary; otherwise reason set = not summarizable, no ' +
        'reason = not ready yet; never guess. includeVersions adds versions (newest first); includeBacklinks adds issues and messages ' +
        'linking it.',
      inputSchema: getDriveFileSummaryInput,
      async handler(args) {
        const { driveFileId, includeVersions, includeBacklinks } = getDriveFileSummaryInput.parse(args);
        // 옵션이 켜진 조회만 병렬로 보낸다 — 요약만 필요한 일반 호출은 요청 수가 그대로다.
        const [summary, versions, backlinks] = await Promise.all([
          client.getDriveFileSummary(driveFileId),
          includeVersions ? client.listDriveFileVersions(driveFileId) : undefined,
          includeBacklinks ? client.listDriveFileBacklinks(driveFileId) : undefined,
        ]);
        return JSON.stringify({
          ...(summary as Record<string, unknown>),
          ...(versions && { versions: toDriveVersionsView(versions) }),
          ...(backlinks && { backlinks: toDriveBacklinksView(backlinks) }),
        });
      },
    },
    {
      name: 'search_drive_content',
      app: 'drive',
      kind: 'read',
      description:
        'Searches drive file content (extracted text, semantic too): {hits (driveFileId, snippet…), semantic}. ' +
        'spaceId narrows to one space. For file names use search_drive.',
      inputSchema: searchDriveContentInput,
      async handler(args) {
        const { query, spaceId, limit } = searchDriveContentInput.parse(args);
        return JSON.stringify(toDriveContentHitsView(await client.searchDriveContent({ q: query, spaceId, limit })));
      },
    },
    {
      name: 'list_drive_trash',
      app: 'drive',
      kind: 'read',
      description:
        "Lists a drive space's trash: originalPath, trashedAt, autoPurgeAt (permanent deletion time), driveFileId or folderId.",
      inputSchema: listDriveTrashInput,
      async handler(args) {
        const { spaceId } = listDriveTrashInput.parse(args);
        return JSON.stringify(toDriveTrashView(await client.listDriveTrash(spaceId)));
      },
    },
    {
      name: 'list_my_drive_files',
      app: 'drive',
      kind: 'read',
      description:
        'Lists my drive files across spaces: view recent (opened/uploaded by me, newest first: lastAction, lastAt) or starred ' +
        '(files and folders, by starredAt) as {items, hasMore?, nextCursor?}. If hasMore, pass nextCursor as cursor, or say the list is partial.',
      inputSchema: listMyDriveFilesInput,
      async handler(args) {
        const { view, limit, cursor } = listMyDriveFilesInput.parse(args);
        // 서버 nextCursor 를 그대로 이어 읽기 값으로 싣는다(없으면 hasMore·nextCursor 키 없음 = 끝 — cursorPageView 규칙).
        if (view === 'recent') {
          const page = await client.listRecentDriveFiles({ limit: limit ?? undefined, cursor: cursor ?? undefined });
          return JSON.stringify(cursorPageView(page.items.map(toDriveRecentView), page));
        }
        const page = await client.listStarredDriveItems(cursor ?? undefined);
        return JSON.stringify(cursorPageView(page.items.map(toDriveStarredView), page));
      },
    },
    {
      name: 'star_drive_item',
      app: 'drive',
      kind: 'write',
      // starred 가 최종 상태라 멱등이다(서버 PUT·DELETE 모두 이미 그 상태면 그대로). 빼기 갈래가 있어 destructive — watch_issue·react 와 같은 기준.
      hints: { destructive: true, idempotent: true },
      description: 'Stars (starred: true) or unstars a file (driveFileId) or folder (folderId), for me only; give exactly one.',
      inputSchema: starDriveItemInput,
      async handler(args) {
        const { driveFileId, folderId, starred } = starDriveItemInput.parse(args);
        // refine 이 정확히 하나를 보장한다 — 파일이 아니면 폴더다.
        const target = driveFileId != null ? { kind: 'FILE' as const, id: driveFileId } : { kind: 'FOLDER' as const, id: folderId! };
        if (starred) await client.starDriveItem(target);
        else await client.unstarDriveItem(target);
        return 'ok';
      },
    },
    {
      name: 'restore_drive_item',
      app: 'drive',
      kind: 'write',
      // 다시 부르면 휴지통에 없다는 오류가 난다(DriveNotInTrashException) — 멱등이 아니다.
      hints: { destructive: false, idempotent: false },
      description:
        'Restores a trashed file (driveFileId) or folder (folderId) from list_drive_trash; give exactly one. Items deleted together return ' +
        'together; lacking its folder it goes to the root; a name clash gets a new name.',
      inputSchema: restoreDriveItemInput,
      async handler(args) {
        const { driveFileId, folderId } = restoreDriveItemInput.parse(args);
        if (driveFileId != null) await client.restoreDriveFile(driveFileId);
        else await client.restoreDriveFolder(folderId!);
        return 'ok';
      },
    },
    {
      name: 'create_drive_folder',
      app: 'drive',
      kind: 'write',
      // 같은 위치에 같은 이름이 있으면 서버가 409(DriveDuplicateNameException) — 다시 부르면 오류라 멱등이 아니다.
      hints: { destructive: false, idempotent: false },
      description:
        'Creates a folder in a drive space, inside parentId (a folderId) or at the root when omitted; needs EDITOR.',
      inputSchema: createDriveFolderInput,
      async handler(args) {
        const { spaceId, parentId, name } = createDriveFolderInput.parse(args);
        return JSON.stringify(toDriveFolderView((await client.createDriveFolder(spaceId, parentId ?? null, name)) as { id: number }));
      },
    },
    {
      name: 'rename_drive_item',
      app: 'drive',
      kind: 'write',
      // 이전 이름을 덮어쓴다(destructive). 같은 이름으로 다시 불러도 저장 상태가 그대로이고 이력·알림이 쌓이지 않는다(멱등).
      hints: { destructive: true, idempotent: true },
      description:
        'Renames a file (driveFileId) or folder (folderId); give exactly one. Needs EDITOR; fails if the name is taken there.',
      inputSchema: renameDriveItemInput,
      async handler(args) {
        const { driveFileId, folderId, name } = renameDriveItemInput.parse(args);
        if (driveFileId != null) {
          return JSON.stringify(toDriveFileView((await client.renameDriveFile(driveFileId, name)) as { id: number; fileId: number }));
        }
        return JSON.stringify(toDriveFolderView((await client.renameDriveFolder(folderId!, name)) as { id: number }));
      },
    },
    {
      name: 'move_drive_item',
      app: 'drive',
      kind: 'write',
      // 위치를 바꾼다(destructive, move_wiki_page 와 같은 기준). 이미 그 위치면 서버가 no-op 이라 다시 불러도 같은 결과(멱등).
      hints: { destructive: true, idempotent: true },
      description:
        'Moves driveFileId or folderId (exactly one) into targetFolderId (a folderId) or root; needs EDITOR. targetSpaceId (from ' +
        'list_drive_spaces) moves across spaces (EDITOR on both), permanently revoking share links: tell the user the counts.',
      inputSchema: moveDriveItemInput,
      async handler(args) {
        const { driveFileId, folderId, targetFolderId, targetSpaceId } = moveDriveItemInput.parse(args);
        const spaceId = targetSpaceId ?? undefined;
        const moved =
          driveFileId != null
            ? await client.moveDriveFile(driveFileId, targetFolderId ?? null, spaceId)
            : await client.moveDriveFolder(folderId!, targetFolderId ?? null, spaceId);
        // 같은 공간 이동은 204 라 결과가 없다. 다른 공간 이동은 끊긴 공유 링크 수를 알려야 해 0 이어도 그대로 돌려준다(WP-3319).
        // 대상 공간을 줬는데 204 면 이미 그 공간이었다는 뜻이다(응답을 잃고 다시 부른 경우 포함) — 'ok' 만 주면 끊긴 링크가 없다고 읽힌다.
        if (!moved) return spaceId === undefined ? 'ok' : ALREADY_IN_SPACE_RESULT;
        const { revokedExternalLinks, revokedInternalLinks } = moved;
        return JSON.stringify({ moved: true, revokedExternalLinks, revokedInternalLinks });
      },
    },
    {
      name: 'copy_drive_item',
      app: 'drive',
      kind: 'write',
      // 새 항목을 만든다(destructive 아님). 같은 이름이 이미 있으면 서버가 409 라 다시 부르면 오류 — 멱등이 아니다.
      hints: { destructive: false, idempotent: false },
      description:
        'Copies driveFileId or folderId with contents (exactly one) into targetFolderId (a folderId) or root; targetSpaceId (from ' +
        'list_drive_spaces) copies to another space. Keeps name, fails if taken there (always in its own folder). EDITOR (both spaces).',
      inputSchema: copyDriveItemInput,
      async handler(args) {
        const { driveFileId, folderId, targetFolderId, targetSpaceId } = copyDriveItemInput.parse(args);
        const spaceId = targetSpaceId ?? undefined;
        if (driveFileId != null) {
          return JSON.stringify(toDriveFileView((await client.copyDriveFile(driveFileId, targetFolderId ?? null, spaceId)) as { id: number; fileId: number }));
        }
        return JSON.stringify(toDriveFolderView((await client.copyDriveFolder(folderId!, targetFolderId ?? null, spaceId)) as { id: number }));
      },
    },
    {
      name: 'create_drive_download_link',
      app: 'drive',
      // 링크 행만 만들고 사용자 데이터는 바꾸지 않지만 read 로 두지 않는다 — 읽기 전용을 자동 승인하는 클라이언트가 묻지 않고
      // 로그인 없이 받을 수 있는 링크를 만들게 되기 때문이다(WP-369 R1). 10분·한 번·발급자 권한 재확인이라 외부 공개 링크(destructive)는 아니다.
      kind: 'write',
      // 부를 때마다 새 링크를 만든다(비멱등). 기존 데이터를 덮어쓰거나 지우지 않는다.
      hints: { destructive: false, idempotent: false },
      description: DOWNLOAD_LINK_DESCRIPTION,
      inputSchema: createDriveDownloadLinkInput,
      async handler(args) {
        const { driveFileId } = createDriveDownloadLinkInput.parse(args);
        // 서버 응답에서 {url→downloadUrl, expiresAt, name, sizeBytes, mimeType, singleUse} 만 고른다(허용 목록 — 이유는 toDriveDownloadLinkView).
        return JSON.stringify(toDriveDownloadLinkView(await client.createDriveDownloadLink(driveFileId)));
      },
    },
    {
      name: 'create_drive_file',
      app: 'drive',
      kind: 'write',
      // 새 파일이나 새 버전을 만든다 — 이전 버전은 버전 목록에 남아 되돌릴 수 있어 destructive 가 아니다. 다시 부르면 버전이 또 쌓이거나 링크가 또 생겨 비멱등.
      hints: { destructive: false, idempotent: false },
      description: CREATE_FILE_DESCRIPTION,
      inputSchema: createDriveFileInput,
      async handler(args) {
        const { driveFileId, spaceId, folderId, name, content } = createDriveFileInput.parse(args);
        // 빈 문자열도 content 다(빈 파일) — 진릿값으로 가르면 ""가 업로드 링크로 새어 나간다.
        if (driveFileId != null) {
          // 기존 파일의 새 버전 — 이름·폴더는 서버가 그대로 둔다. 텍스트 갱신은 현재 버전이 텍스트일 때만 된다(아니면 서버 409).
          if (content != null) {
            return JSON.stringify(toDriveFileView((await client.updateDriveTextFile(driveFileId, content)) as { id: number; fileId: number }));
          }
          return JSON.stringify(toDriveUploadLinkView(await client.createDriveVersionUploadLink(driveFileId), driveFileId));
        }
        // refine 이 driveFileId 가 없으면 spaceId·name 이 있음을 확인했으므로 단정(!)해도 된다.
        if (content != null) {
          return JSON.stringify(
            toDriveFileView((await client.createDriveTextFile(spaceId!, folderId ?? null, name!, content)) as { id: number; fileId: number }),
          );
        }
        return JSON.stringify(toDriveUploadLinkView(await client.createDriveUploadLink(spaceId!, folderId ?? null, name!)));
      },
    },
    {
      name: 'import_attachment_to_drive',
      app: 'drive',
      kind: 'write',
      // 새 drive 파일을 만든다(destructive 아님). 같은 첨부를 같은 위치에 다시 가져오면 이름이 겹쳐 409 — 멱등이 아니다.
      hints: { destructive: false, idempotent: false },
      description:
        'Saves an attachment to a drive space (folderId or root); needs EDITOR. Exactly one of attachmentId (get_issue_detail, ' +
        'list_channel_messages fileId) or mailAttachmentId (get_mail). Keeps name; fails if taken.',
      inputSchema: importAttachmentToDriveInput,
      async handler(args) {
        const { spaceId, attachmentId, mailAttachmentId, folderId } = importAttachmentToDriveInput.parse(args);
        // 메일 첨부 번호면 메일 첨부 저장 경로로, 이슈·채팅 첨부 번호면 기존 가져오기 경로로 — 응답은 둘 다 같은 드라이브 파일 행이다.
        // refine 이 둘 중 정확히 하나를 보장하지만 타입은 좁혀지지 않으므로, 단언(!) 대신 가드로 갈라 마지막 분기는 방어용으로 둔다.
        let row: unknown;
        if (mailAttachmentId != null) {
          row = await client.saveMailAttachmentToDrive(mailAttachmentId, spaceId, folderId ?? null);
        } else if (attachmentId != null) {
          row = await client.importAttachmentToDrive(spaceId, folderId ?? null, attachmentId);
        } else {
          throw new Error('attachmentId 또는 mailAttachmentId 중 하나가 필요합니다.');
        }
        return JSON.stringify(toDriveFileView(row as { id: number; fileId: number }));
      },
    },
  ];
}
