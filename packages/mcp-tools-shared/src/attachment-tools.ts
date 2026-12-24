// src/attachment-tools.ts — 이슈·노트·메시지·메일·게시글(WP-3450) 첨부와 드라이브 파일 내용 읽기 도구 read_file(WP-346, WP-358, WP-369 에서 read_attachment 를 바꿈). 두 앱 공유.
// 텍스트는 서버가 업로드 때 추출해 둔 텍스트를 구간으로 읽는다(원본을 받지 않는다). 이미지는 추출 대상이 아니라 서버가
// SKIPPED(reasonCode IMAGE)로 표시하므로, 그때만 이미지를 MCP image 블록으로 돌려준다(WP-345 McpToolResult).
// 이미지는 원본이 아니라 서버가 줄인 변환본(/view)을 준다 — HEIC·TIFF·BMP·큰 이미지도 같은 길이다(WP-250). 메일 첨부도 같다(WP-388 — 서버가
// 요청마다 원본을 받아 그린다).
// PDF 는 원본이 아니라 서버가 그린 페이지 이미지만 돌려준다(WP-250) — pages:[n] 로 고른 쪽만, 호출당 3장까지.
import { z } from 'zod';

import { readRangeShape, resolveRange } from './attachment-read.js';
import { imageViewBlocks, imageViewBlocksIfImage, pageBlocks, withPages } from './attachment-view.js';
import type { McpToolResult } from './mcp-content.js';
import type { SharedTool } from './mcp-tool.js';
import { checkSourceFields } from './source-fields.js';
import { nullAsOmitted } from './tool-definitions.js';
import type { AttachmentToolClient, ExtractedTextSlice } from './tool-client.js';

/**
 * read_file 입력 스키마를 만든다. 입력은 source 로 대상을 고르는 평평한 객체다. 판별 유니온(z.discriminatedUnion)을 쓰지 않는 이유: 두 앱 서버 레이어가
 * inputSchema.shape 를 registerTool 에 넘기므로 최상위가 z.object 여야 한다(workplace-mcp 테스트가 강제). source 별 필수 필드는
 * superRefine 이 확인하고, 핸들러가 parse 로 다시 검사한다(SDK 는 shape 만 검증한다).
 * WP-358: 정의 크기(도구 설명·입력 설명)를 아끼려고 첨부 id 는 attachmentId 하나를 이슈·노트·메시지·메일·게시글(WP-3450)이 같이 쓰고,
 * 첨부가 달린 곳은 pageId·channelId·messageId·postId 로 가리킨다(이름은 다른 도구의 입력 이름과 같다).
 * WP-250: imageInput 이면 pages(PDF 쪽 이미지)를 더한다 — 이미지를 볼 수 없는 모델에는 못 쓰는 인자를 보이지 않는다(메일도 WP-388 부터 같다).
 */
export function readFileInputFor(imageInput: boolean) {
  const base = z.object({
    source: z.enum(['issue', 'issue_chat', 'drive', 'wiki', 'message', 'mail', 'board']),
    // 쓰지 않는 source 의 식별자를 모델이 null 로 채워 보내는 경우가 있어 nullish — null 은 "없음"으로 본다(범위 인자와 같은 이유).
    issueKey: nullAsOmitted(z.string().min(1)),
    // WP-353: 이슈 첨부의 id. 서버는 core file id 로 가리키지만 도구 표면에서는 드라이브 driveFileId·채팅 첨부 fileId 와 섞이지 않게 attachmentId 로 부른다.
    // WP-358: 노트·메시지 첨부의 file id 와 메일 첨부 id(WP-3450: 게시글 첨부의 file id)도 같은 이름이다(source 가 어느 것인지 정한다).
    attachmentId: nullAsOmitted(z.number().int().positive()),
    driveFileId: nullAsOmitted(z.number().int().positive()),
    pageId: nullAsOmitted(z.number().int().positive()),
    channelId: nullAsOmitted(z.number().int().positive()),
    messageId: nullAsOmitted(z.number().int().positive()),
    postId: nullAsOmitted(z.number().int().positive()), // WP-3450: 게시글 번호(source board)
    ...readRangeShape,
  });
  return withPages(base, imageInput).superRefine(checkSourceFields);
}

/** 기본(이미지 입력 가능) 스키마 — 테스트·외부에서 스키마 모양을 볼 때 쓴다. */
export const readFileInput = readFileInputFor(true);

/** 서버가 이미지로 판정해 추출을 건너뛴 파일인지 — 이때만 이미지(변환본)를 받는다. */
export const isImageSkip = (s: Pick<ExtractedTextSlice, 'status' | 'reasonCode'>) => s.status === 'SKIPPED' && s.reasonCode === 'IMAGE';

/**
 * 드라이브 read_file 응답의 고쳐 쓰기 안내(WP-369 최종 리뷰 I4) — 외부 MCP 클라이언트가 일부만 읽고 create_drive_file(driveFileId, content)
 * 로 덮어 뒷부분을 잃지 않게 한다. 응답 글은 도구 정의 크기에 들지 않아(메일 PENDING note 와 같은 길) 설명 대신 여기서 알린다.
 * 추출이 잘렸으면(truncated) 끝까지 읽어도 전문이 아니므로 그 안내가 우선이다 — 서버도 그 파일의 내용 갱신을 409 로 막는다.
 */
function driveRewriteNote(slice: ExtractedTextSlice): string | undefined {
  if (slice.truncated) return 'Extraction is capped: do not rewrite via content; use the upload link (create_drive_file without content).';
  if (slice.nextOffset != null) {
    return `Partial text: continue with offset=${slice.nextOffset}; read to the end before rewriting with create_drive_file(driveFileId).`;
  }
  return undefined;
}

/**
 * PDF 응답 note(WP-250) — 텍스트로 못 읽는 쪽(그림·도표·스캔)을 pages 로 볼 수 있다고 알린다. 이미지를 볼 수 없는 모델(imageInput false)에는
 * READY 면 아무 말도 하지 않고, 스캔 PDF 면 연결 설정의 '이미지 입력' 지정이나 모델 변경으로 볼 수 있다고 알린다(사용자에게 다시 올려 달라고 하지 않게).
 * 쪽수(pageCount)는 이전 추출 행이면 null 이라 그때는 쪽수 없이 말한다.
 */
export function pdfNote(slice: Pick<ExtractedTextSlice, 'status' | 'reasonCode' | 'pageCount'>, imageInput: boolean): string | undefined {
  if (slice.status === 'SKIPPED' && slice.reasonCode === 'SCANNED_PDF') {
    // imageInput false 는 "못 본다"가 아니라 "볼 수 있다고 확인되지 않았다"일 수 있다(자동 감지 실패) — 단정하지 않고 수동 지정 길을 함께 알린다.
    if (!imageInput) {
      return (
        `글자가 없는 스캔 PDF${slice.pageCount ? `(${slice.pageCount}쪽)` : ''}라 글자로는 읽을 수 없고, 지금 설정으로는 페이지 이미지를 볼 수 없습니다. ` +
        "모델이 이미지를 볼 수 있다면 AI 연결 설정에서 '이미지 입력'을 '볼 수 있음'으로 지정하거나, 이미지를 볼 수 있는 모델로 바꾸면 페이지를 볼 수 있다고 사용자에게 안내하세요."
      );
    }
    return `글자가 없는 스캔 PDF${slice.pageCount ? `(${slice.pageCount}쪽)` : ' '}입니다. pages 로 페이지 이미지를 읽으세요.`;
  }
  if (imageInput && slice.status === 'READY' && slice.pageCount) return '그림·도표·스캔 페이지는 pages 로 이미지를 볼 수 있습니다.';
  return undefined;
}

/**
 * 이슈 챗 첨부의 추출 대기(PENDING) 재시도 안내(WP-392) — 방금 올라온 질문·답의 첨부를 곧바로 읽는 일이 잦아 PENDING 을 자주 만나므로, 메일 첫
 * 호출과 같은 문구로 응답에 직접 싣는다(노트·메시지는 WP-358 대로 상태만). 응답 글이라 도구 정의 크기에 들지 않는다.
 */
const RETRY_LATER = '잠시(수 초~1분) 뒤 같은 인자로 다시 호출하세요.';
const pendingNote = (slice: Pick<ExtractedTextSlice, 'status'>) =>
  slice.status === 'PENDING' ? `텍스트를 추출하는 중입니다. ${RETRY_LATER}` : undefined;

/**
 * 게시글 첨부의 NONE 안내(WP-3450) — 이 기능 전에 올린 첨부는 백필이 닿을 때까지 추출 행이 없고 사유도 비어 있다. 「읽을 수 없는 파일」로
 * 답하지 않게 까닭을 싣는다. 쪽 이미지는 추출과 상관없이 그릴 수 있어, 이미지를 볼 수 있는 모델에는 pages 도 알린다.
 */
const notPreparedNote = (slice: Pick<ExtractedTextSlice, 'status'>, imageInput: boolean) =>
  slice.status === 'NONE'
    ? `텍스트가 아직 준비되지 않았습니다(예전에 올린 첨부는 차례로 추출합니다). 나중에 다시 읽을 수 있습니다.${imageInput ? ' PDF 는 지금도 pages 로 볼 수 있습니다.' : ''}`
    : undefined;

/** 여러 안내를 한 note 로 — 없는 것은 빼고, 하나도 없으면 note 를 싣지 않는다. */
function noteField(...notes: (string | undefined)[]): { note?: string } {
  const text = notes.filter(Boolean).join(' ');
  return text ? { note: text } : {};
}

/**
 * 파일·첨부 읽기 도구(read_file). kind read — 상태를 바꾸지 않는다(외부 MCP 노출).
 * imageInput(WP-250): 모델이 이미지를 볼 수 있는지(기본 true) — false 면 pages 인자·안내를 뺀다.
 * issueChatSource(WP-392): get_issue_chat 을 함께 받는지(기본 true) — 서버 실행 AI(ai-agent)는 그 도구가 없어(이슈 챗은 스레드 도구로 읽는다)
 * false 로 주고, 설명에서 issue_chat 안내를 뺀다. 입력 스키마는 두 앱이 같게 두려고 그대로 둔다(안내만 없으면 모델이 고르지 않는다).
 */
export function buildAttachmentTools(client: AttachmentToolClient, imageInput = true, issueChatSource = true): SharedTool[] {
  const input = readFileInputFor(imageInput);

  /** 이슈 첨부 이미지 — 변환본(/view). 라벨은 다른 source 처럼 식별자만 싣는다(목록 조회 없음). */
  function issueImage(issueKey: string, attachmentId: number): Promise<McpToolResult> {
    return imageViewBlocks(`이슈 ${issueKey} 첨부 이미지(attachmentId ${attachmentId})`, () => client.viewIssueAttachment(issueKey, attachmentId, undefined));
  }

  /** pages 요청 — source 별 /view 로 쪽 이미지를 받는다(메일은 WP-388). superRefine 이 식별자를 확인했다. */
  function pagesFor(p: z.infer<typeof input>, pages: number[]): Promise<McpToolResult> {
    switch (p.source) {
      case 'issue':
        return pageBlocks(`이슈 ${p.issueKey} 첨부(attachmentId ${p.attachmentId})`, pages, (n) => client.viewIssueAttachment(p.issueKey!, p.attachmentId!, n));
      case 'issue_chat':
        return pageBlocks(`이슈 ${p.issueKey} 챗 첨부(attachmentId ${p.attachmentId})`, pages, (n) =>
          client.viewIssueChatAttachment(p.issueKey!, p.attachmentId!, n),
        );
      case 'drive':
        return pageBlocks(`드라이브 파일(driveFileId ${p.driveFileId})`, pages, (n) => client.viewDriveFile(p.driveFileId!, n));
      case 'wiki':
        return pageBlocks(`노트(pageId ${p.pageId}) 첨부(attachmentId ${p.attachmentId})`, pages, (n) => client.viewWikiAttachment(p.pageId!, p.attachmentId!, n));
      case 'message':
        return pageBlocks(
          `메시지(messageId ${p.messageId}) 첨부(attachmentId ${p.attachmentId})`,
          pages,
          (n) => client.viewMessageAttachment(p.channelId!, p.messageId!, p.attachmentId!, n),
        );
      case 'mail':
        // 차례로 — 쪽마다 서버가 원본을 메일 서버에서 받으므로 첫 쪽이 첨부 캐시를 채우게 한다(동시 IMAP/Graph 왕복 방지).
        return pageBlocks(`메일 첨부(attachmentId ${p.attachmentId})`, pages, (n) => client.viewMailAttachment(p.attachmentId!, n), { sequential: true });
      case 'board': // WP-3450
        return pageBlocks(`게시글(postId ${p.postId}) 첨부(attachmentId ${p.attachmentId})`, pages, (n) => client.viewBoardAttachment(p.postId!, p.attachmentId!, n));
    }
  }

  return [
    {
      name: 'read_file',
      app: ['issue', 'drive', 'wiki', 'mail', 'messaging', 'board'],
      kind: 'read',
      // WP-369 R7: 전송 도구 두 개를 정의 크기 상한 안에 넣으려고 압축했다 — 드라이브 id 출처(드라이브 앱의 목록·검색이 다 준다)·기본 길이·
      // 메일 첫 호출 안내(응답 note 가 알린다)·출력 필드 나열(응답에 그대로 보인다)·"원본은 주지 않음"(원본은 create_drive_download_link) 문장을 뺐다.
      // WP-1510: manual 도구 자리를 내려고 앞머리의 대상 나열(source 목록과 같은 말)을 빼고 한국어 제품명은 source 갈래 쪽에 붙였다.
      description:
        'Reads a drive file or attachment by source: drive (드라이브) {driveFileId}; issue (이슈) {issueKey, attachmentId from get_issue_detail or ' +
        'body …/issue-images/{id}}; ' +
        (issueChatSource ? 'issue_chat {issueKey, messageId, attachmentId from get_issue_chat}; ' : '') +
        'wiki (노트) image {pageId, attachmentId in …/attachments/{id}/content}; message (메시지) {channelId, messageId, attachmentId = ' +
        'attachments[].fileId from list_channel_messages/list_thread_replies}; mail (메일) {attachmentId from get_mail}; ' +
        'board (게시판) {postId, attachmentId from get_board_post}. Text comes in slices (nextOffset → offset); ' +
        'truncated:true = extraction capped. Only READY has text: ' +
        'PENDING = extracting (retry soon), SKIPPED/FAILED = unreadable (relay reason), NONE = never extracted; never guess. ' +
        // WP-250: 정의 크기 상한(16,000토큰) 때문에 한 문장씩만 — 이미지를 볼 수 없는 모델에는 pages 문장을 싣지 않는다.
        // WP-388: 메일 첨부도 변환본·pages 를 지원해 "not mail" 단서를 뺐다(모든 source 공통).
        'Images return as images (large/HEIC converted).' +
        // WP-1705: 쪽 수 상한은 pages 스키마(maxItems)가 말해 설명에서 「(max 3)」을 뺐다(정의 크기).
        (imageInput ? ' PDF: pages:[n] returns page images (figures, charts, scans).' : ''),
      inputSchema: input,
      async handler(args) {
        const p = input.parse(args);
        // pages 가 있으면 텍스트 대신 쪽 이미지만 준다(텍스트는 pages 없이 다시 부르면 된다).
        if (p.pages) return pagesFor(p, p.pages);
        const range = resolveRange(p);
        // superRefine 이 source 별 필수 식별자를 확인했으므로 단정(!)해도 된다.
        switch (p.source) {
          case 'issue': {
            const issueKey = p.issueKey!;
            const attachmentId = p.attachmentId!;
            const slice = await client.readIssueAttachmentText(issueKey, attachmentId, range);
            if (isImageSkip(slice)) return issueImage(issueKey, attachmentId);
            // 서버 응답의 core fileId 는 입력과 같은 이름 attachmentId 로 돌려준다(입출력 이름 일치, WP-353).
            const { fileId: _coreFileId, ...rest } = slice;
            return JSON.stringify({ attachmentId, ...rest, ...noteField(pdfNote(slice, imageInput)) });
          }
          case 'issue_chat': {
            const issueKey = p.issueKey!;
            const messageId = p.messageId!;
            const attachmentId = p.attachmentId!;
            const slice = await client.readIssueChatAttachmentText(issueKey, messageId, attachmentId, range);
            if (isImageSkip(slice)) {
              return imageViewBlocks(`이슈 ${issueKey} 챗 첨부 이미지(attachmentId ${attachmentId})`, () =>
                client.viewIssueChatAttachment(issueKey, attachmentId, undefined),
              );
            }
            const { fileId: _coreFileId, ...rest } = slice;
            return JSON.stringify({ attachmentId, ...rest, ...noteField(pendingNote(slice), pdfNote(slice, imageInput)) });
          }
          case 'drive': {
            const driveFileId = p.driveFileId!;
            const slice = await client.readDriveFileText(driveFileId, range);
            if (isImageSkip(slice)) return imageViewBlocks(`드라이브 이미지(driveFileId ${driveFileId})`, () => client.viewDriveFile(driveFileId, undefined));
            // #840: 드라이브 표면에는 core fileId 를 내보내지 않는다 — 다른 드라이브 도구와 같이 driveFileId 로만 가리킨다.
            const { fileId: _coreFileId, ...rest } = slice;
            return JSON.stringify({ driveFileId, ...rest, ...noteField(driveRewriteNote(slice), pdfNote(slice, imageInput)) });
          }
          case 'wiki': {
            const pageId = p.pageId!;
            const attachmentId = p.attachmentId!;
            const slice = await client.readWikiAttachmentText(pageId, attachmentId, range);
            // 노트 업로드는 지금 이미지만 받는다 — 그래서 새 첨부는 SKIPPED·IMAGE 이고 변환본을 이미지 블록으로 돌려준다.
            // 배포 전에 올린 첨부는 추출 행이 없어 NONE 인데(노트는 백필하지 않는다) 이것도 이미지라서 같은 길로 받는다 — 이미지가 아니면
            // 서버가 형식을 거절하고(415) 그 사유를 text 로 준다(WP-250).
            if (isImageSkip(slice) || slice.status === 'NONE') {
              return imageViewBlocks(`노트(pageId ${pageId}) 첨부 이미지(attachmentId ${attachmentId})`, () =>
                client.viewWikiAttachment(pageId, attachmentId, undefined),
              );
            }
            const { fileId: _coreFileId, ...rest } = slice;
            return JSON.stringify({ attachmentId, ...rest, ...noteField(pdfNote(slice, imageInput)) });
          }
          case 'message': {
            const channelId = p.channelId!;
            const messageId = p.messageId!;
            const attachmentId = p.attachmentId!;
            const slice = await client.readMessageAttachmentText(channelId, messageId, attachmentId, range);
            if (isImageSkip(slice)) {
              return imageViewBlocks(`메시지(messageId ${messageId}) 첨부 이미지(attachmentId ${attachmentId})`, () =>
                client.viewMessageAttachment(channelId, messageId, attachmentId, undefined),
              );
            }
            const { fileId: _coreFileId, ...rest } = slice;
            return JSON.stringify({ attachmentId, ...rest, ...noteField(pdfNote(slice, imageInput)) });
          }
          case 'board': {
            // WP-3450: 게시글 첨부 — 방금 올린 글의 첨부도 곧바로 읽으므로 PENDING 이면 다시 부르라고 알린다.
            // 아직 추출 전(NONE)이면 형식을 모르므로 이미지로 먼저 보고(예전 글의 그림은 지금도 볼 수 있다), 이미지가 아닐 때만 그 까닭을 알린다.
            const postId = p.postId!;
            const attachmentId = p.attachmentId!;
            const slice = await client.readBoardAttachmentText(postId, attachmentId, range);
            const label = `게시글(postId ${postId}) 첨부 이미지(attachmentId ${attachmentId})`;
            const view = () => client.viewBoardAttachment(postId, attachmentId, undefined);
            if (isImageSkip(slice)) return imageViewBlocks(label, view);
            if (slice.status === 'NONE') {
              const image = await imageViewBlocksIfImage(label, view);
              if (image) return image;
            }
            const { fileId: _coreFileId, ...rest } = slice;
            return JSON.stringify({ attachmentId, ...rest, ...noteField(pendingNote(slice), notPreparedNote(slice, imageInput), pdfNote(slice, imageInput)) });
          }
          case 'mail': {
            const attachmentId = p.attachmentId!;
            const slice = await client.readMailAttachmentText(attachmentId, range);
            // WP-388: 메일도 다른 source 처럼 서버 변환본(/view) — 서버가 원본을 받아 줄이고 HEIC 를 바꿔 준다(원본 크기·형식 제한이 없다).
            if (isImageSkip(slice)) {
              return imageViewBlocks(`메일 첨부 이미지(attachmentId ${attachmentId})`, () => client.viewMailAttachment(attachmentId, undefined));
            }
            // 메일은 서버가 요청한 attachmentId 를 fileId 로 돌려준다(내부 사본 id 는 내보내지 않는다). 첫 호출은 서버가 사본을 만들며 추출을 시작해 PENDING 이다.
            // WP-388: 메일 PDF 도 pages 로 볼 수 있어 pages 안내(pdfNote)를 함께 싣는다.
            const { fileId: _requestedId, ...rest } = slice;
            return JSON.stringify({
              attachmentId,
              ...rest,
              ...noteField(slice.status === 'PENDING' ? `첨부를 가져와 텍스트를 추출하는 중입니다. ${RETRY_LATER}` : undefined, pdfNote(slice, imageInput)),
            });
          }
        }
      },
    },
  ];
}
