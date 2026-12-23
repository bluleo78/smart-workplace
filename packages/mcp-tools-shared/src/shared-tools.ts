// src/shared-tools.ts — 두 앱이 노출하는 공유 도구 전체를 한 번에 구성한다(#846).
// workplace-mcp 는 전부 노출하고, ai-agent 는 프로필별로 이름을 골라 쓴다. 어느 쪽도 같은 이름의 도구를 따로 정의하지 않는다
// (각 앱의 패리티 테스트가 이를 강제) — 정의가 두 벌이면 파라미터 이름·기본값이 조용히 어긋난다.
import { buildApprovalTools } from './approval-tools.js';
import { buildAttachmentTools } from './attachment-tools.js';
import { buildBoardTools } from './board-tools.js';
import { buildCalendarTools } from './calendar-tools.js';
import { buildContactTools } from './contact-tools.js';
import { buildDriveTools } from './drive-tools.js';
import { buildFileTools, type FileToolOptions } from './file-tools.js';
import { buildHelpTools } from './help-tools.js';
import { buildHomeTools } from './home-tools.js';
import type { IssueToolClient } from './tool-client.js';
import { buildSharedIssueTools } from './issue-tools.js';
import { buildMailTools } from './mail-tools.js';
import type { SharedTool } from './mcp-tool.js';
import { buildMemberTools } from './member-tools.js';
import { buildMessagingTools, type MessagingToolOptions } from './messaging-tools.js';
import { buildNotifyTools } from './notify-tools.js';
import { buildProjectTools } from './project-tools.js';
import { buildReactionTools } from './reaction-tools.js';
import type {
  ApprovalToolClient,
  AttachmentToolClient,
  BoardToolClient,
  CalendarToolClient,
  ContactToolClient,
  DriveToolClient,
  FileToolClient,
  HelpToolClient,
  HomeToolClient,
  MailToolClient,
  MemberToolClient,
  MessagingToolClient,
  NotificationToolClient,
  ProjectToolClient,
  WikiToolClient,
  WorkflowToolClient,
} from './tool-client.js';
import { buildWikiTools } from './wiki-tools.js';
import { buildWorkflowTools } from './workflow-tools.js';

/** 공유 도구 전체가 요구하는 클라이언트 — 각 앱이 자기 API 클라이언트를 이 모양으로 어댑팅한다. */
export type SharedToolClient = IssueToolClient &
  ProjectToolClient &
  WikiToolClient &
  CalendarToolClient &
  MailToolClient &
  MemberToolClient &
  ContactToolClient &
  MessagingToolClient &
  DriveToolClient &
  NotificationToolClient &
  HomeToolClient &
  AttachmentToolClient &
  FileToolClient &
  HelpToolClient &
  WorkflowToolClient &
  ApprovalToolClient &
  BoardToolClient;

/**
 * 앱별 옵션 — 메시징(parentMessageIdFor)과 read_file 의 이미지 입력(WP-250: imageInput 기본 true)·이슈 챗 출처 안내(WP-392: issueChatSource
 * 기본 true, get_issue_chat 을 싣지 않는 앱은 false)·upload_file 업로드 링크(WP-421: allowUploadLink 기본 true, AI Chat 은 false).
 * 기본값은 예전 동작과 같아 옵션을 안 주는 호출부도 그대로 컴파일·동작한다.
 */
export type SharedToolOptions = MessagingToolOptions & FileToolOptions & { imageInput?: boolean; issueChatSource?: boolean };

/** 공유 도구 전체(이슈·프로젝트·노트·캘린더·메일·구성원/연락처·연락처 그룹·메시징·드라이브·알림·홈 개요·첨부 읽기·첨부용 파일 올리기·제품 매뉴얼·워크플로우·결재·게시판). 이름 목록은 스냅샷 테스트가 고정한다. */
export function buildSharedTools(client: SharedToolClient, opts: SharedToolOptions = {}): SharedTool[] {
  return [
    ...buildSharedIssueTools(client),
    ...buildProjectTools(client),
    ...buildWikiTools(client, opts),
    ...buildCalendarTools(client),
    ...buildMailTools(client),
    ...buildMemberTools(client),
    ...buildContactTools(client),
    ...buildMessagingTools(client, opts),
    ...buildReactionTools(client),
    ...buildDriveTools(client),
    ...buildNotifyTools(client),
    ...buildHomeTools(client),
    ...buildAttachmentTools(client, opts.imageInput, opts.issueChatSource),
    ...buildFileTools(client, opts),
    ...buildHelpTools(client),
    // WP-1988: 이슈 워크플로우 실행(issue 앱). 뒤에 붙여 기존 도구 순서(스냅샷)를 흔들지 않는다.
    ...buildWorkflowTools(client, opts),
    // WP-3197: 결재(approval 앱). 같은 이유로 맨 뒤에 붙인다.
    ...buildApprovalTools(client),
    // WP-3169: 게시판(board 앱). 같은 이유로 맨 뒤에 붙인다.
    ...buildBoardTools(client),
  ];
}
