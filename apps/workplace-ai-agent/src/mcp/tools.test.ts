// ai-agent MCP 도구 테스트(#846 이후).
// 공유 도구(buildSharedTools)의 핸들러 동작은 packages/mcp-tools-shared 테스트가 담당한다.
// 여기서는 ai-agent 고유 영역만 검증한다: 프로필 구성, 스레드 바인딩 배선, propose_*(사이드카·브리지·사전검증),
// 구성원 해석, ai-agent 전용 도구 핸들러, 그리고 공유 도구를 로컬에서 재정의하지 않았는지(패리티).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { AGENT_TOOL_NAME_MAX_LENGTH, buildSharedTools, isDisplayableTool, MEMORY_TOOL_NAMES, toolAnnotations, toolNameViolations, TOOL_LABELS, type SharedToolClient, type UserGroupNodeRow } from '@smart-workplace/mcp-tools-shared';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { z } from 'zod';

import { loadSubagents } from '../agent/subagent-loader.js';
import type { WorkplaceApiClient } from '../clients/workplace-api.js';
import { AGENT_IDENTITY_OMITTED_FIELDS, AI_AGENT_EXCLUDED_SHARED_TOOLS, ASSISTANT_ROUTER_TOOLS, buildTools, CARD_ONLY_SHARED_TOOLS, confidentialSummary, RECURRING_RUN_DIRECT_ACTIONS, RECURRING_RUN_ISSUE_CHAT_TOOLS, RECURRING_RUN_SELF_WRITE_TOOLS, RECURRING_RUN_TOOLS, RECURRING_RUN_WRITE_TOOLS, RECURRING_TEST_GATED_TOOLS, RECURRING_TEST_PAUSED_MESSAGE, routerToolsFor, type HostBridge, type McpProfile } from './tools.js';

/** 반복·테스트 전용을 뺀 핵심 프로필 — 프로필별 도구 단언이 공통으로 도는 목록. */
const CORE_PROFILES: McpProfile[] = ['issue', 'issue-workflow', 'chat', 'home', 'messaging', 'assistant'];

// #842: 서버가 응답한 검증 실패(4xx)를 흉내 낸다 — 인터셉터가 message 를 서버 사유로 채운 AxiosError 형태.
function apiError(status: number, message: string): Error {
  return Object.assign(new Error(message), { response: { status } });
}

/** SharedToolClient 의 모든 메서드를 vi.fn 으로 채운 목 타입 — 테스트가 c.sc.X 로 꺼내 단언한다. */
type MockedShared = { [K in keyof SharedToolClient]: Mock<SharedToolClient[K]> };

/** 공유 도구용 클라이언트 목. 기본값은 "빈 성공" — 테스트가 필요한 것만 mockResolvedValue 로 덮어쓴다. */
function sharedMock(): MockedShared {
  return {
    // WP-2396: 메일 할 일 제안(조회·담기·할 일 아님)
    listMailTodos: vi.fn().mockResolvedValue({ items: [] }),
    acceptMailTodo: vi.fn().mockResolvedValue({ issueKey: 'WP-1', created: true }),
    dismissMailTodo: vi.fn().mockResolvedValue(undefined),
    completeMailTodo: vi.fn().mockResolvedValue(undefined),
    // 이슈(IssueToolClient)
    getIssueDetail: vi.fn().mockResolvedValue({}),
    createIssue: vi.fn().mockResolvedValue({}),
    updateIssueContent: vi.fn().mockResolvedValue({}),
    setIssueType: vi.fn().mockResolvedValue(undefined),
    setIssueParent: vi.fn().mockResolvedValue(undefined),
    replaceIssueAssignees: vi.fn().mockResolvedValue({}),
    changeIssueReporter: vi.fn().mockResolvedValue(undefined),
    replaceIssueLabels: vi.fn().mockResolvedValue({}),
    patchIssueAssignees: vi.fn().mockResolvedValue({}),
    patchIssueLabels: vi.fn().mockResolvedValue({}),
    replaceIssueComponents: vi.fn().mockResolvedValue([]),
    replaceIssueVersions: vi.fn().mockResolvedValue({}),
    addComment: vi.fn().mockResolvedValue(undefined),
    reportAgentWork: vi.fn().mockResolvedValue({ work: null, ended: true }),
    updateReviewNotes: vi.fn().mockResolvedValue({ updated: [] }),
    editComment: vi.fn().mockResolvedValue(undefined),
    addIssueDependency: vi.fn().mockResolvedValue({}),
    removeIssueDependency: vi.fn().mockResolvedValue(undefined),
    addCommentReaction: vi.fn().mockResolvedValue(undefined),
    removeCommentReaction: vi.fn().mockResolvedValue(undefined),
    addIssueRelation: vi.fn().mockResolvedValue([]),
    removeIssueRelation: vi.fn().mockResolvedValue(undefined),
    addIssueExternalLink: vi.fn().mockResolvedValue([]),
    removeIssueExternalLink: vi.fn().mockResolvedValue(undefined),
    listIssueRelationTypes: vi.fn().mockResolvedValue([]),
    replaceIssueCycles: vi.fn().mockResolvedValue([]),
    getIssueCycles: vi.fn().mockResolvedValue([]),
    createIssueWorklog: vi.fn().mockResolvedValue({ id: 1 }),
    watchIssue: vi.fn().mockResolvedValue(undefined),
    unwatchIssue: vi.fn().mockResolvedValue(undefined),
    // WP-356: 워처·드라이브 링크·커스텀 필드 값·드라이브 링크 추가
    getIssueWatchers: vi.fn().mockResolvedValue([]),
    getIssueDriveLinks: vi.fn().mockResolvedValue([]),
    getIssueDevelopment: vi.fn().mockResolvedValue(null),
    getInitiativeSummary: vi.fn().mockRejectedValue(new Error('not initiative')),
    updateIssueFields: vi.fn().mockResolvedValue({}),
    addIssueDriveLink: vi.fn().mockResolvedValue(undefined),
    claimIssueAttachments: vi.fn().mockResolvedValue([]),
    claimIssue: vi.fn().mockResolvedValue({ assignees: [], labels: [] }),
    createIssueTemplate: vi.fn().mockResolvedValue({}),
    // 프로젝트 메타·목록(ProjectToolClient)
    getProjectIssueTemplates: vi.fn().mockResolvedValue([]),
    getProjectTypes: vi.fn().mockResolvedValue([]),
    getProjectMembers: vi.fn().mockResolvedValue([]),
    getMe: vi.fn().mockResolvedValue({ id: 1, username: 'me' }),
    getProjectLabels: vi.fn().mockResolvedValue([]),
    getProjectComponents: vi.fn().mockResolvedValue([]),
    getProjectVersions: vi.fn().mockResolvedValue([]),
    getProjectMilestones: vi.fn().mockResolvedValue([]),
    getProjectCycles: vi.fn().mockResolvedValue([]),
    getCycleReview: vi.fn().mockResolvedValue({}),
    getProjectFields: vi.fn().mockResolvedValue([]),
    getProjectStatuses: vi.fn().mockResolvedValue([]),
    createProjectMeta: vi.fn().mockResolvedValue({}),
    updateProjectMeta: vi.fn().mockResolvedValue({}),
    releaseProjectVersion: vi.fn().mockResolvedValue({}),
    unreleaseProjectVersion: vi.fn().mockResolvedValue({}),
    updateProject: vi.fn().mockResolvedValue({}),
    createProject: vi.fn().mockResolvedValue({}),
    addProjectMember: vi.fn().mockResolvedValue({ userId: 0, username: '' }),
    listProjects: vi.fn().mockResolvedValue({ items: [], hasMore: false, page: 0 }),
    getProject: vi.fn().mockResolvedValue({}),
    listIssues: vi.fn().mockResolvedValue({ items: [] }),
    exportIssuesToDrive: vi.fn().mockResolvedValue({}), // WP-2315
    // 노트
    listWikiSpaces: vi.fn().mockResolvedValue([]),
    searchWikiPages: vi.fn().mockResolvedValue([]),
    getWikiPage: vi.fn().mockResolvedValue({}),
    createWikiPage: vi.fn().mockResolvedValue({}),
    updateWikiPage: vi.fn().mockResolvedValue({}),
    createWikiHtmlPage: vi.fn().mockResolvedValue({}),
    saveWikiHtml: vi.fn().mockResolvedValue({}),
    claimWikiImages: vi.fn().mockResolvedValue([]),
    listWikiPages: vi.fn().mockResolvedValue([]),
    getWikiBacklinks: vi.fn().mockResolvedValue([]),
    // WP-357: 노트 요약·판 기록·복원
    getWikiPageSummary: vi.fn().mockResolvedValue({}),
    listWikiRevisions: vi.fn().mockResolvedValue({ current: {}, items: [] }),
    restoreWikiRevision: vi.fn().mockResolvedValue({}),
    moveWikiPage: vi.fn().mockResolvedValue(undefined),
    // 캘린더
    listEvents: vi.fn().mockResolvedValue([]),
    getFreeBusy: vi.fn().mockResolvedValue({ users: [] }), // WP-3170
    getEvent: vi.fn().mockResolvedValue({}),
    rsvpEvent: vi.fn().mockResolvedValue(undefined),
    createEvent: vi.fn().mockResolvedValue({ id: 100 }),
    updateEvent: vi.fn().mockResolvedValue({ id: 100 }),
    addEventAttendees: vi.fn().mockResolvedValue(undefined),
    removeEventAttendee: vi.fn().mockResolvedValue(undefined),
    linkEventNote: vi.fn().mockResolvedValue({}), // WP-1704
    unlinkEventNote: vi.fn().mockResolvedValue(undefined),
    // 메일
    listMailAccounts: vi.fn().mockResolvedValue([]),
    listMail: vi.fn().mockResolvedValue([]),
    getMail: vi.fn().mockResolvedValue({}),
    getMailConversation: vi.fn().mockResolvedValue([]), // WP-2981
    getMailSummary: vi.fn().mockResolvedValue({}),
    draftMailReply: vi.fn().mockResolvedValue({}),
    draftIssueFromMail: vi.fn().mockResolvedValue({}),
    getMailLinkedIssue: vi.fn().mockResolvedValue(null),
    promoteMailToIssue: vi.fn().mockResolvedValue({ issueKey: 'WP-1' }),
    markMailRead: vi.fn().mockResolvedValue(undefined),
    restoreMail: vi.fn().mockResolvedValue({ results: [{ messageId: 7, ok: true }] }), // WP-1681
    markMailUnread: vi.fn().mockResolvedValue(undefined),
    setMailFlagged: vi.fn().mockResolvedValue(undefined), // WP-1741
    setMailCategory: vi.fn().mockResolvedValue({ aiCategory: '업무', categoryByMe: true, learnable: false }), // WP-1341
    syncMail: vi.fn().mockResolvedValue({ fetched: 3, saved: 2, seenChanged: 1 }),
    getMailSyncStatus: vi.fn().mockResolvedValue({ phase: 'IDLE', total: 0, done: 0, running: false }),
    // 구성원·연락처
    searchMembers: vi.fn().mockResolvedValue([]),
    searchMembersPage: vi.fn().mockResolvedValue({ items: [], hasMore: false, page: 0 }),
    getMember: vi.fn().mockResolvedValue({ userId: 1, username: 'me-user', name: '나' }),
    getMemberContact: vi.fn().mockResolvedValue({}),
    getAgentAvailability: vi.fn().mockResolvedValue({ agents: [], notFound: [] }),
    listContacts: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    getExternalContact: vi.fn().mockResolvedValue({}),
    // 연락처 부가 기능(#839)
    getContactFacets: vi.fn().mockResolvedValue({ organizations: [], titles: [] }),
    addContactFavorite: vi.fn().mockResolvedValue(undefined),
    removeContactFavorite: vi.fn().mockResolvedValue(undefined),
    listUserGroups: vi.fn().mockResolvedValue({ shared: [], personal: [] }),
    getUserGroup: vi.fn().mockResolvedValue({ id: 1, name: 'g', visibility: 'PERSONAL' }),
    createUserGroup: vi.fn().mockResolvedValue({ id: 1, name: 'g', visibility: 'PERSONAL' }),
    updateUserGroup: vi.fn().mockResolvedValue({ id: 1, name: 'g', visibility: 'PERSONAL' }),
    addUserGroupMember: vi.fn().mockResolvedValue({ id: 1, name: 'g', visibility: 'PERSONAL' }),
    removeUserGroupMember: vi.fn().mockResolvedValue(undefined),
    createExternalContact: vi.fn().mockResolvedValue({}),
    updateExternalContact: vi.fn().mockResolvedValue({}),
    // 메시징
    listChannels: vi.fn().mockResolvedValue([]),
    listChannelMessages: vi.fn().mockResolvedValue({ items: [] }),
    getThreadReplies: vi.fn().mockResolvedValue([]),
    addChannelMessage: vi.fn().mockResolvedValue(undefined),
    getChannel: vi.fn().mockResolvedValue({ id: 1, visibility: 'PUBLIC' }),
    createChannel: vi.fn().mockResolvedValue({}),
    openDm: vi.fn().mockResolvedValue({ id: 1, participants: [] }),
    leaveChannel: vi.fn().mockResolvedValue(undefined),
    hideDm: vi.fn().mockResolvedValue(undefined),
    addChannelMember: vi.fn().mockResolvedValue(undefined),
    // WP-355
    listChannelMembers: vi.fn().mockResolvedValue([]),
    joinChannel: vi.fn().mockResolvedValue(undefined),
    addReaction: vi.fn().mockResolvedValue(undefined),
    removeReaction: vi.fn().mockResolvedValue(undefined),
    updateChannelMessage: vi.fn().mockResolvedValue({}),
    markChannelRead: vi.fn().mockResolvedValue(undefined),
    discoverChannels: vi.fn().mockResolvedValue([]),
    // 드라이브
    listDriveSpaces: vi.fn().mockResolvedValue([]),
    listDriveItems: vi.fn().mockResolvedValue({ folders: [], files: [] }),
    searchDrive: vi.fn().mockResolvedValue({ folders: [], files: [] }),
    getDriveFileSummary: vi.fn().mockResolvedValue({}),
    // WP-3638: 삭제 확인 카드의 파일·폴더 이름 조회
    getDriveFileLocation: vi.fn().mockResolvedValue({ spaceId: 2, folderId: null }),
    getDriveFolderPath: vi.fn().mockResolvedValue([]),
    searchDriveContent: vi.fn().mockResolvedValue({ hits: [] }),
    listDriveTrash: vi.fn().mockResolvedValue([]),
    restoreDriveFile: vi.fn().mockResolvedValue(undefined),
    restoreDriveFolder: vi.fn().mockResolvedValue(undefined),
    createDriveFolder: vi.fn().mockResolvedValue({}),
    renameDriveFolder: vi.fn().mockResolvedValue({}),
    moveDriveFolder: vi.fn().mockResolvedValue(undefined),
    moveDriveFile: vi.fn().mockResolvedValue(undefined),
    renameDriveFile: vi.fn().mockResolvedValue({ id: 5, fileId: 812, name: '새이름.pdf' }),
    copyDriveFile: vi.fn().mockResolvedValue({ id: 6, fileId: 813, name: '보고서.pdf' }),
    copyDriveFolder: vi.fn().mockResolvedValue({ id: 11, name: '자료' }),
    listDriveFileBacklinks: vi.fn().mockResolvedValue([]),
    importAttachmentToDrive: vi.fn().mockResolvedValue({ id: 7, fileId: 900, name: 'a.png' }),
    saveMailAttachmentToDrive: vi.fn().mockResolvedValue({ id: 8, fileId: 901, name: '견적서.pdf' }),
    // WP-369: 전송 링크·텍스트로 만들기
    createDriveDownloadLink: vi.fn().mockResolvedValue({ url: 'https://w.example/dl', expiresAt: 't', name: 'a.pdf', sizeBytes: 5, mimeType: 'application/pdf', singleUse: true }),
    createDriveUploadLink: vi.fn().mockResolvedValue({ url: 'https://w.example/ul', method: 'PUT', expiresAt: 't', maxBytes: 10485760, name: 'a.md', singleUse: true }),
    createDriveTextFile: vi.fn().mockResolvedValue({ id: 8, fileId: 901, folderId: null, name: 'a.md' }),
    // WP-369 Task 3: 기존 파일의 새 버전(텍스트 갱신·파일에 묶인 업로드 링크)
    updateDriveTextFile: vi.fn().mockResolvedValue({ id: 8, fileId: 902, folderId: null, name: 'a.md', versionCount: 2 }),
    createDriveVersionUploadLink: vi.fn().mockResolvedValue({ url: 'https://w.example/ul2', method: 'PUT', expiresAt: 't', maxBytes: 10485760, name: 'a.md', singleUse: true }),
    // WP-1766: 내 최근·즐겨찾기 노트
    listRecentWikiPages: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    listStarredWikiPages: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    // WP-1700: 내 최근 파일·별표 목록과 별표 넣기·빼기
    listRecentDriveFiles: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    listStarredDriveItems: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    starDriveItem: vi.fn().mockResolvedValue(undefined),
    unstarDriveItem: vi.fn().mockResolvedValue(undefined),
    // WP-421: 첨부용 파일 스테이징(텍스트·일회용 링크)
    createStagedTextFile: vi.fn().mockResolvedValue({ fileId: 950, name: '요약.md', sizeBytes: 8, mimeType: 'text/markdown', expiresAt: 't' }),
    createStagedUploadLink: vi.fn().mockResolvedValue({ url: 'https://w.example/su', method: 'PUT', expiresAt: 't', maxBytes: 26214400, name: 'a.pdf', singleUse: true }),
    // WP-1705: 읽을 수 있는 첨부를 서버 안에서 복사해 스테이징(같은 StagedFileResponse)
    copyToStagedFile: vi.fn().mockResolvedValue({ fileId: 951, name: '화면.png', sizeBytes: 16, mimeType: 'image/png', expiresAt: 't' }),
    // 알림
    listNotifications: vi.fn().mockResolvedValue([]),
    listArchivedNotifications: vi.fn().mockResolvedValue([]),
    countUnreadNotifications: vi.fn().mockResolvedValue(0),
    // WP-357: 홈 개요
    getHomeActivity: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    getPriorityItems: vi.fn().mockResolvedValue([]),
    getHomeMailSummary: vi.fn().mockResolvedValue({ unreadCount: 0, needsReplyCount: 0, classificationActive: true, recent: [] }),
    getMessagingSummary: vi.fn().mockResolvedValue({ unreadConversationCount: 0, needsReplyCount: 0, aiAttentionCount: 0, attentionCount: 0, recent: [] }),
    getThreadInbox: vi.fn().mockResolvedValue({ items: [], nextCursor: null, hasMore: false }),
    markNotificationRead: vi.fn().mockResolvedValue(undefined),
    markIssueNotificationsRead: vi.fn().mockResolvedValue(undefined),
    markAllNotificationsRead: vi.fn().mockResolvedValue(undefined),
    archiveReadNotifications: vi.fn().mockResolvedValue([]),
    // 첨부·파일 내용 읽기(WP-346)
    readIssueAttachmentText: vi.fn().mockResolvedValue({ fileId: 1, status: 'NONE' }),
    readDriveFileText: vi.fn().mockResolvedValue({ fileId: 1, status: 'NONE' }),
    listDriveFileVersions: vi.fn().mockResolvedValue([]),
    // WP-358: 노트·메시지·메일 첨부 읽기
    readWikiAttachmentText: vi.fn(),
    readMessageAttachmentText: vi.fn(),
    readMailAttachmentText: vi.fn(),
    readBoardAttachmentText: vi.fn(), // WP-3450
    getIssueChatThreadId: vi.fn(),
    getIssueChatThread: vi.fn(),
    addIssueChatMessage: vi.fn(),
    listIssueChatMessages: vi.fn(),
    readIssueChatAttachmentText: vi.fn(),
    // WP-250: 모델 입력용 이미지(/view).
    viewIssueAttachment: vi.fn(),
    viewDriveFile: vi.fn(),
    viewWikiAttachment: vi.fn(),
    viewMessageAttachment: vi.fn(),
    viewIssueChatAttachment: vi.fn(),
    viewMailAttachment: vi.fn(),
    viewBoardAttachment: vi.fn(),
    // WP-3197: 결재(ApprovalToolClient) — 타입만 채운다(결재 도구는 ai-agent 에 싣지 않는다).
    listApprovalForms: vi.fn(),
    getApprovalForm: vi.fn(),
    listApprovals: vi.fn(),
    getApproval: vi.fn(),
    createApprovalDraft: vi.fn(),
    updateApprovalDraft: vi.fn(),
    submitApproval: vi.fn(),
    withdrawApproval: vi.fn(),
    // WP-3169: 게시판(BoardToolClient) — 타입을 채운다.
    listBoards: vi.fn(),
    listBoardPosts: vi.fn(),
    listRecentBoardPosts: vi.fn(),
    listMustReadPosts: vi.fn(),
    getBoardPost: vi.fn(),
    createBoardPostDraft: vi.fn(),
    createBoardPost: vi.fn(),
    // WP-1510: 제품 매뉴얼(manual) — SharedToolClient 모양을 채운다(WP-1511 부터 assistant 라우터가 직접 쓴다).
    searchManual: vi.fn(),
    getManualSection: vi.fn(),
    // WP-1988: 워크플로우(WorkflowToolClient) — 타입을 채운다(프로필 연결은 WP-1994).
    getIssueWorkflow: vi.fn(),
    startIssueWorkflow: vi.fn(),
    moveIssueWorkflow: vi.fn(),
    recoverIssueWorkflow: vi.fn(),
    reassignIssueWorkflow: vi.fn(),
    migrateIssueWorkflow: vi.fn(),
    migrateWorkflowRuns: vi.fn(),
    listMyWorkflowTurns: vi.fn(),
    listWorkflows: vi.fn(),
    getWorkflow: vi.fn(),
    getWorkflowVersionYaml: vi.fn(),
    createWorkflow: vi.fn(),
    saveWorkflowDraft: vi.fn(),
    renameWorkflow: vi.fn(),
    validateWorkflow: vi.fn(),
    publishWorkflow: vi.fn(),
    readStagedTextFile: vi.fn(),
    updateWorkflowAssignments: vi.fn(),
  };
}

type TestClient = WorkplaceApiClient & { sc: MockedShared };

/** ai-agent 클라이언트 목. toolClient() 는 항상 같은 sc 를 돌려주므로 c.sc 로 공유 호출을 단언할 수 있다. */
function client(): TestClient {
  const sc = sharedMock();
  const c: WorkplaceApiClient = {
    toolClient: vi.fn(() => sc),
    // #719: 이 스위트는 도구 핸들러 자체를 검증하므로 테넌트 스코프는 자기 자신을 반환.
    withOnBehalfOfTenant: () => c,
    // #842: 확인카드 사전검증 — propose_* 는 카드 등록 전에 반드시 이 호출을 통과해야 한다.
    validateAction: vi.fn().mockResolvedValue(undefined),
    executeAction: vi.fn().mockResolvedValue(null),
    countAssignedIssues: vi.fn().mockResolvedValue(0),
    unassignSelf: vi.fn().mockResolvedValue(undefined),
    getProviderCredential: vi.fn(),
    getChatMessages: vi.fn().mockResolvedValue([]),
    addChatMessage: vi.fn().mockResolvedValue(undefined),
    postChatProgress: vi.fn().mockResolvedValue(undefined),
    postMessagingProgress: vi.fn().mockResolvedValue(undefined),
    proposeCreateIssue: vi.fn().mockResolvedValue(undefined),
    proposeCreateEvent: vi.fn().mockResolvedValue(undefined),
    listDelegationCandidates: vi.fn().mockResolvedValue([]),
    // WP-989: 반복 회차 결과 보고
    reportRecurringRun: vi.fn().mockResolvedValue(undefined),
    // WP-1219: 이슈 실행 시작·끝 보고
    reportAgentRun: vi.fn().mockResolvedValue(undefined),
    acquireMessagingRun: vi.fn(),
    releaseMessagingRun: vi.fn(),
    reportAiRuns: vi.fn().mockResolvedValue({ accepted: 0, dropped: 0 }),
    listThreadIssueAttachments: vi.fn().mockResolvedValue([]),
    downloadThreadIssueAttachment: vi.fn(),
    readChatAttachmentText: vi.fn(),
    downloadChatAttachment: vi.fn(),
    viewChatAttachment: vi.fn(),
    // WP-234: 메인 AI 채팅 세션 첨부
    listHomeSessionAttachments: vi.fn().mockResolvedValue([]),
    readHomeAttachmentText: vi.fn(),
    viewHomeAttachment: vi.fn(),
    // WP-55: 메모리 도구
    createAiMemory: vi.fn(),
    updateAiMemory: vi.fn(),
    deleteAiMemory: vi.fn(),
    searchAiMemories: vi.fn(),
    searchConversations: vi.fn(),
    requestSharedMemory: vi.fn(), // WP-386
  };
  return Object.assign(c, { sc });
}

const AGENT_ID = 201;
/** 첨부 없는 add_channel_message 호출의 4번째 인자(WP-423) — 빈 첨부는 클라이언트가 요청 본문에 싣지 않는다. */
const NO_ATTACHMENTS = { fileIds: undefined, driveFileIds: undefined };

/** WP-3360: list_user_groups 트리 노드 목 — 삭제 도구는 id 와 children 만 본다. */
function groupNode(id: number, children: UserGroupNodeRow[] = []): UserGroupNodeRow {
  return { id, name: `g${id}`, visibility: 'SHARED', children };
}

function find(tools: ReturnType<typeof buildTools>, name: string) {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`tool ${name} not found`);
  return t;
}

/** 제안을 배열에 모으는 브리지 — 카드 생성 여부·params 를 단언하는 데 쓴다. */
function collectingBridge(proposals: { actionType: string; summary: string; params: Record<string, unknown> }[]): HostBridge {
  return { onProposal: (p) => {
    proposals.push(p);
  }, onSubmitResponse: () => {}, onUnassignResult: () => {} };
}

/** 사이드카(WORKPLACE_PENDING_ACTION_PATH) 경로를 임시로 세팅하고 본문 실행 후 정리한다. */
async function withSidecar(fn: (sidecar: string) => Promise<void>, envKey = 'WORKPLACE_PENDING_ACTION_PATH') {
  const dir = mkdtempSync(path.join(tmpdir(), 'sidecar-'));
  const sidecar = path.join(dir, 'sidecar.ndjson');
  process.env[envKey] = sidecar;
  try {
    await fn(sidecar);
  } finally {
    delete process.env[envKey];
    rmSync(dir, { recursive: true, force: true });
  }
}
const readLines = (p: string) => readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// ---------------------------------------------------------------------------
// 프로필 구성(멤버십)
// ---------------------------------------------------------------------------
describe('프로필 구성', () => {
  it('issue 프로필(기본): 이슈 읽기/쓰기 + 프로젝트 조회(get_project) + 위키 읽기 도구', () => {
    const names = buildTools(client(), AGENT_ID).map((t) => t.name).sort();
    expect(names).toEqual([
      'add_comment',
      'add_issue_relation',
      'create_issue',
      'get_issue_detail',
      'get_issue_workflow', // WP-1994: 워크플로우 노드 지시 실행(조회)
      'get_project',
      'get_wiki_page',
      'link_issues',
      'list_wiki_spaces',
      'react', // WP-812: 이슈 코멘트 반응
      'remove_issue_relation',
      'search_wiki',
      'unassign_self',
      'update_comment',
      'update_issue',
    ]);
  });

  it('chat 프로필: 이슈 조회·chat 읽기/쓰기 + 위키 읽기 도구', () => {
    const names = buildTools(client(), AGENT_ID, 'chat').map((t) => t.name).sort();
    expect(names).toEqual([
      'add_chat_message',
      'get_issue_detail',
      'get_wiki_page',
      'list_chat_messages',
      'list_wiki_spaces',
      'read_chat_thread_attachment',
      'search_wiki',
    ]);
  });

  it('home 프로필: show_* 표시 도구만 노출(#431 show_mail_list 포함)', () => {
    const names = buildTools(client(), AGENT_ID, 'home').map((t) => t.name).sort();
    expect(names).toEqual(['show_activity', 'show_issue_detail', 'show_issue_list', 'show_mail_list', 'show_my_tasks']);
  });

  it('messaging 프로필: 위임 컨텍스트가 없으면 채널 도구 4종만', () => {
    const names = buildTools(client(), AGENT_ID, 'messaging').map((t) => t.name).sort();
    expect(names).toEqual(['add_channel_message', 'list_channel_messages', 'list_channels', 'list_thread_replies']);
  });

  it('messaging 프로필 + delegationContext: propose_create_issue/propose_create_event + 참석자 조회용 search_members 추가', () => {
    const names = buildTools(client(), AGENT_ID, 'messaging', undefined, { actorId: 7, channelId: 9 }).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['propose_create_issue', 'propose_create_event', 'search_members']));
    expect(names).toHaveLength(7);
  });

  // WP-355: 리액션·메시지 수정·읽음 처리·채널 참여는 사용자 신원(assistant)에만 싣는다 — 채널에서 멘션된 에이전트 신원(messaging)에는 주지 않는다(정책 보류).
  // WP-421: 리액션 추가·제거는 react 하나로 합쳐졌다(WP-812: 이슈 코멘트 반응까지 같은 도구).
  it('WP-355: 채널 참여·리액션·메시지 수정·읽음 처리는 assistant 에만 있고 messaging 프로필·라우터 목록에는 없다', () => {
    const added = ['join_channel', 'react', 'update_channel_message', 'mark_channel_read'];
    const assistant = buildTools(client(), AGENT_ID, 'assistant').map((t) => t.name);
    for (const n of added) {
      expect(assistant, n).toContain(n);
      expect(ASSISTANT_ROUTER_TOOLS, n).not.toContain(n); // 쓰기는 담당 subagent(messaging-agent)에만
    }
    for (const ctx of [undefined, { actorId: 7, channelId: 9 }] as const) {
      const names = buildTools(client(), AGENT_ID, 'messaging', undefined, ctx).map((t) => t.name);
      for (const n of added) expect(names, n).not.toContain(n);
    }
  });

  // WP-357: 홈 현황 읽기는 라우터가 직접 읽는 도구(읽기라 라우터 목록에 둔다). 판 복원은 확인 카드가 없는 쓰기라 wiki-agent 에만(라우터에 싣지 않는다).
  it('WP-357: get_home_overview 는 라우터 목록(읽기 전용 힌트)에 있고, restore_wiki_revision 은 assistant 에만 있고 라우터·카드 전용 목록에는 없다', () => {
    const tools = buildTools(client(), AGENT_ID, 'assistant');
    const home = tools.find((t) => t.name === 'get_home_overview')!;
    expect(home).toBeDefined();
    expect(ASSISTANT_ROUTER_TOOLS).toContain('get_home_overview');
    expect(home.annotations?.readOnlyHint).toBe(true);
    expect(tools.map((t) => t.name)).toContain('restore_wiki_revision');
    expect(ASSISTANT_ROUTER_TOOLS).not.toContain('restore_wiki_revision');
    expect(CARD_ONLY_SHARED_TOOLS).not.toHaveProperty('restore_wiki_revision');
    // 에이전트 신원으로 도는 프로필에는 사람의 홈 현황·노트 복원을 싣지 않는다.
    for (const profile of ['issue', 'chat', 'home', 'messaging'] as const) {
      const names = buildTools(client(), AGENT_ID, profile).map((t) => t.name);
      expect(names, profile).not.toContain('get_home_overview');
      expect(names, profile).not.toContain('restore_wiki_revision');
    }
  });

  // WP-356: 라벨·마일스톤·사이클 생성·수정은 대응 확인 카드가 없어 직접 실행(project-agent) — 라우터 목록에는 싣지 않는다.
  it('WP-356: create_project_meta·update_project_meta 는 assistant 에만 있고 라우터 목록·카드 전용 목록에는 없다', () => {
    const assistant = buildTools(client(), AGENT_ID, 'assistant').map((t) => t.name);
    for (const n of ['create_project_meta', 'update_project_meta']) {
      expect(assistant, n).toContain(n);
      expect(ASSISTANT_ROUTER_TOOLS, n).not.toContain(n);
      expect(CARD_ONLY_SHARED_TOOLS, n).not.toHaveProperty(n);
    }
  });

  // WP-1341: 메일 분류 바꾸기는 되돌릴 수 있는 쓰기라 mail-agent 가 직접 실행한다 — 라우터 목록·카드 전용 목록에는 없고, 반복 회차는 쓰기로 싣는다.
  it('WP-1341: update_mail_category 는 assistant·recurring 에 있고 라우터 목록·카드 전용 목록에는 없다', () => {
    expect(buildTools(client(), AGENT_ID, 'assistant').map((t) => t.name)).toContain('update_mail_category');
    expect(ASSISTANT_ROUTER_TOOLS).not.toContain('update_mail_category');
    expect(CARD_ONLY_SHARED_TOOLS).not.toHaveProperty('update_mail_category');
    expect(RECURRING_RUN_WRITE_TOOLS).toContain('update_mail_category');
  });

  // WP-2396: 지켜보는 사람 없는 반복 회차가 메일 할 일 제안을 담거나 버리지 않게 쓰기 목록에 없다.
  it('WP-2396: accept_mail_todo·dismiss_mail_todo 는 recurring 쓰기 목록에 없다', () => {
    expect(RECURRING_RUN_WRITE_TOOLS).not.toContain('accept_mail_todo');
    expect(RECURRING_RUN_WRITE_TOOLS).not.toContain('dismiss_mail_todo');
    expect(RECURRING_RUN_WRITE_TOOLS).not.toContain('complete_mail_todo'); // WP-2973
  });

  // WP-1766: 내 최근·즐겨찾기 노트는 읽기 도구라 비서 라우터와 반복 실행 허용 목록에 모두 든다.
  it('list_my_wiki_pages 는 비서 라우터·반복 실행 목록에 든다 (WP-1766)', () => {
    expect(ASSISTANT_ROUTER_TOOLS).toContain('list_my_wiki_pages');
    expect(RECURRING_RUN_TOOLS).toContain('list_my_wiki_pages');
  });

  it('assistant 프로필: 전 앱 도구 union 을 노출한다', () => {
    const names = buildTools(client(), AGENT_ID, 'assistant').map((t) => t.name);
    for (const n of [
      // 이슈
      'get_issue_detail', 'list_issues', 'add_comment', 'update_comment', 'create_issue', 'update_issue',
      'unassign_self', 'link_issues', 'react', 'add_issue_relation', 'remove_issue_relation',
      // 노트
      'list_wiki_spaces', 'search_wiki', 'get_wiki_page', 'create_wiki_page', 'update_wiki_page',
      'list_wiki_pages', 'list_wiki_backlinks', 'list_my_wiki_pages', // WP-1766: 내 최근·즐겨찾기 노트
      // 캘린더
      'list_events', 'get_event', 'propose_create_event', 'propose_update_event', 'propose_delete_event',
      // 메시징
      'list_channel_messages', 'list_thread_replies', 'add_channel_message', 'list_channels',
      // 메일
      'list_mail', 'get_mail', 'get_mail_conversation', 'propose_send_mail', 'list_mail_accounts', 'sync_mail',
      // 연락처·구성원(#833)
      'list_contacts', 'get_external_contact', 'create_external_contact', 'update_external_contact', 'propose_delete_contact',
      'search_members', 'get_member', 'get_member_contact', 'propose_update_member_role', 'propose_update_member_active',
      // 연락처 부가 기능(#839)
      'get_contact_facets', 'add_contact_favorite', 'remove_contact_favorite', 'list_user_groups', 'get_user_group',
      'create_user_group', 'update_user_group', 'add_user_group_member', 'remove_user_group_member', 'propose_delete_user_group',
      // 프로젝트
      'list_projects', 'get_project',
      'propose_create_project', 'propose_delete_project', 'propose_add_project_member',
      // 드라이브
      'list_drive_spaces', 'list_drive_items', 'search_drive', 'get_drive_file_summary', 'search_drive_content',
      // 알림(#850)
      'list_notifications', 'mark_notification_read', 'mark_all_notifications_read', 'archive_read_notifications',
      // 메인 AI 채팅 첨부(WP-234) + 이슈 첨부·드라이브 파일 읽기(WP-346)
      'read_chat_attachment', 'read_file',
      'create_drive_folder', 'rename_drive_item', 'move_drive_item', 'propose_delete_file', 'propose_delete_folder', // WP-369: 이름변경·이동 통합
      // WP-354
      'copy_drive_item', 'import_attachment_to_drive',
      // WP-369: 다운로드 링크·파일 올리기
      'create_drive_download_link', 'create_drive_file',
      // #856 확인카드 제안
      'propose_add_attendees', 'propose_remove_attendee', 'propose_update_project_member_role', 'propose_remove_project_member',
      'propose_add_channel_member', 'propose_leave_channel', 'propose_delete_issue', 'propose_delete_comment', 'propose_delete_wiki_page',
      // 위임 답 제출 + 표시 위젯
      'submit_response',
      'show_my_tasks', 'show_issue_list', 'show_issue_detail', 'show_activity', 'show_mail_list',
      'show_calendar', 'show_event', 'show_channels', 'show_wiki', 'show_wiki_page',
      'show_contacts', 'show_contact', 'show_projects', 'show_project', 'show_drive',
      // WP-3169: 게시판 도구(board-agent 가 쓴다)와 초안 카드.
      'list_boards', 'list_board_posts', 'get_board_post', 'list_must_read_posts', 'create_board_post_draft', 'show_board_post_draft',
    ]) {
      expect(names).toContain(n);
    }
    // 미구현 경계(search_issues)·제거된 도구(respond_chat, #463)는 없어야 한다.
    expect(names).not.toContain('search_issues');
    expect(names).not.toContain('respond_chat');
  });

  // WP-351: 라우터(assistant 메인 스레드)는 직접 쓰는 도구만 싣는다 — 쓰기·확인 카드·답 제출은 서브에이전트에만.
  it('assistant 라우터 도구: 읽기·표시·알림·첨부·메모리만 — 쓰기는 알림 읽음·읽은 알림 보관과 메모리 도구뿐, propose_*·submit_response·unassign_self 없음', () => {
    const tools = buildTools(client(), AGENT_ID, 'assistant');
    const router = tools.filter((t) => ASSISTANT_ROUTER_TOOLS.includes(t.name));
    expect(router.map((t) => t.name).sort()).toEqual([...ASSISTANT_ROUTER_TOOLS].sort()); // 전부 프로필에 있다
    expect(new Set(ASSISTANT_ROUTER_TOOLS).size).toBe(ASSISTANT_ROUTER_TOOLS.length); // 중복 없음
    // 공유 도구는 kind 에서 계산한 readOnlyHint 를 싣는다(로컬 show_*·read_chat_attachment 는 힌트 없음 — 데이터를 바꾸지 않는다).
    const writes = router.filter((t) => t.annotations && t.annotations.readOnlyHint !== true).map((t) => t.name);
    expect(writes.sort()).toEqual(['archive_read_notifications', 'mark_all_notifications_read', 'mark_notification_read']);
    // 힌트 없는 로컬 도구는 정확히 표시 위젯(show_*)·세션 첨부 읽기·WP-55 메모리 도구(이름 붙은 쓰기 예외)다 — 다른 쓰기 도구가 힌트 없이 끼어들면 여기서 잡힌다.
    const unannotated = router.filter((t) => !t.annotations).map((t) => t.name);
    expect(unannotated.filter((n) => !n.startsWith('show_')).sort()).toEqual(['read_chat_attachment', ...MEMORY_TOOL_NAMES].sort());
    for (const n of ASSISTANT_ROUTER_TOOLS) {
      expect(n.startsWith('propose_'), n).toBe(false);
      expect(['submit_response', 'unassign_self']).not.toContain(n);
    }
    // 표시 위젯은 전부 라우터에 있다
    for (const t of tools.filter((x) => x.name.startsWith('show_'))) expect(ASSISTANT_ROUTER_TOOLS).toContain(t.name);
  });

  // WP-3169: 게시판 읽기·초안 저장은 board-agent 만 — 라우터는 초안 카드 표시만 한다.
  it('라우터에는 게시판 도구가 없고 초안 카드(show_board_post_draft)만 있다', () => {
    for (const n of ['list_boards', 'list_board_posts', 'get_board_post', 'list_must_read_posts', 'create_board_post_draft']) {
      expect(ASSISTANT_ROUTER_TOOLS, n).not.toContain(n);
    }
    expect(ASSISTANT_ROUTER_TOOLS).toContain('show_board_post_draft');
  });

  // WP-55: 메모리 도구는 "라우터는 쓰기 도구 없음" 규칙의 이름 붙은 예외 — assistant 프로필·라우터 목록에만 있고(로컬 도구라 힌트 없음),
  // 이 대화 세션과 요청자 신원에 묶인다.
  it('메모리 도구(MEMORY_TOOL_NAMES)는 assistant 프로필과 라우터 목록에만 있고 요청자·세션으로 호출한다', async () => {
    const c = client();
    const tools = buildTools(c, AGENT_ID, 'assistant', undefined, undefined, undefined, undefined, 'sid-1');
    for (const n of MEMORY_TOOL_NAMES) {
      expect(tools.map((t) => t.name)).toContain(n);
      expect(ASSISTANT_ROUTER_TOOLS).toContain(n);
    }
    for (const p of ['issue', 'chat', 'home', 'messaging'] as McpProfile[]) {
      const names = buildTools(c, AGENT_ID, p).map((t) => t.name);
      for (const n of MEMORY_TOOL_NAMES) expect(names, `${p}:${n}`).not.toContain(n);
    }
    vi.mocked(c.createAiMemory).mockResolvedValue({
      id: 1, kind: 'CONTEXT', content: 'c', source: 'AI', createdAt: 't', updatedAt: 't',
    });
    await tools.find((t) => t.name === 'remember_memory')!.handler({ kind: 'CONTEXT', content: 'c' });
    expect(c.createAiMemory).toHaveBeenCalledWith(AGENT_ID, { kind: 'CONTEXT', content: 'c', source: 'AI', sessionId: 'sid-1' });
  });

  // WP-386: 공용 메모리 직접 요청도 라우터 전용 쓰기 예외 — assistant 프로필에만 있고 요청자·이 대화 세션으로 부른다.
  it('remember_shared_memory 는 assistant 프로필과 라우터 목록에만 있고 요청자·세션으로 호출한다', async () => {
    const c = client();
    const tools = buildTools(c, AGENT_ID, 'assistant', undefined, undefined, undefined, undefined, 'sid-1');
    expect(ASSISTANT_ROUTER_TOOLS).toContain('remember_shared_memory');
    for (const p of ['issue', 'chat', 'home', 'messaging'] as McpProfile[]) {
      expect(buildTools(c, AGENT_ID, p).map((t) => t.name), p).not.toContain('remember_shared_memory');
    }
    vi.mocked(c.requestSharedMemory).mockResolvedValue({
      changeId: 1, memoryId: 2, spaceType: 'PROJECT', spaceId: 3, spaceName: 'WP', content: 'c',
    });
    await tools.find((t) => t.name === 'remember_shared_memory')!.handler({ content: 'c' });
    expect(c.requestSharedMemory).toHaveBeenCalledWith(AGENT_ID, { content: 'c', sessionId: 'sid-1' });
  });

  // WP-383: search_memory 는 라우터 전용 로컬 읽기 도구 — 힌트 readOnly 라 "쓰기"·"힌트 없음" 목록을 바꾸지 않는다.
  it('search_memory 는 assistant 프로필·라우터 목록에만 있고 읽기 힌트로 요청자 신원을 쓴다', async () => {
    const c = client();
    const tools = buildTools(c, AGENT_ID, 'assistant');
    const t = tools.find((x) => x.name === 'search_memory')!;
    expect(ASSISTANT_ROUTER_TOOLS).toContain('search_memory');
    expect(t.annotations).toEqual({ readOnlyHint: true });
    for (const p of ['issue', 'chat', 'home', 'messaging'] as McpProfile[]) {
      expect(buildTools(c, AGENT_ID, p).map((x) => x.name), p).not.toContain('search_memory');
    }
    vi.mocked(c.searchAiMemories).mockResolvedValue({ memoryEnabled: true, items: [] });
    await t.handler({ query: '고양이' });
    expect(c.searchAiMemories).toHaveBeenCalledWith(AGENT_ID, { q: '고양이' });
  });

  // WP-384: search_conversations 도 라우터 전용 로컬 읽기 도구 — 지금 대화(homeSessionId)를 도구가 묶는다.
  it('search_conversations 는 assistant 프로필·라우터 목록에만 있고 지금 대화를 빼고 찾는다', async () => {
    const c = client();
    const tools = buildTools(c, AGENT_ID, 'assistant', undefined, undefined, undefined, undefined, 'sid-1');
    const t = tools.find((x) => x.name === 'search_conversations')!;
    expect(ASSISTANT_ROUTER_TOOLS).toContain('search_conversations');
    expect(t.annotations).toEqual({ readOnlyHint: true });
    for (const p of ['issue', 'chat', 'home', 'messaging'] as McpProfile[]) {
      expect(buildTools(c, AGENT_ID, p).map((x) => x.name), p).not.toContain('search_conversations');
    }
    vi.mocked(c.searchConversations).mockResolvedValue({ memoryEnabled: true, items: [] });
    await t.handler({ query: '보고서' });
    expect(c.searchConversations).toHaveBeenCalledWith(AGENT_ID, { q: '보고서', excludeSessionId: 'sid-1' });
  });

  it('routerToolsFor: assistant 만 라우터 도구로 좁히고 나머지 프로필은 undefined', () => {
    expect(routerToolsFor('assistant')).toBe(ASSISTANT_ROUTER_TOOLS);
    for (const p of ['issue', 'chat', 'home', 'messaging'] as const) expect(routerToolsFor(p)).toBeUndefined();
    expect(routerToolsFor(undefined)).toBeUndefined();
  });

  // WP-1511: 사용법 질문은 라우터가 매뉴얼(manual)을 직접 찾는다 — 제외 목록에서 빠지고 라우터 도구에 든다.
  it('WP-1511: manual 은 라우터 도구이고 서버 AI 제외 목록에 없다', () => {
    expect(ASSISTANT_ROUTER_TOOLS).toContain('manual');
    expect(AI_AGENT_EXCLUDED_SHARED_TOOLS.has('manual')).toBe(false);
  });

  // WP-1511: 라우터의 manual 은 요청자 신원 클라이언트(toolClient(agentId))로 매뉴얼 검색을 부른다 — 공유 정의의 search 분기.
  it('WP-1511: assistant 프로필 manual(search) 은 요청자 신원 클라이언트로 searchManual 을 부른다', async () => {
    const c = client();
    vi.mocked(c.sc.searchManual).mockResolvedValue({ results: [] });
    const t = find(buildTools(c, AGENT_ID, 'assistant'), 'manual');
    expect(t.annotations).toMatchObject({ readOnlyHint: true });
    await t.handler({ action: 'search', query: '토큰' });
    expect(c.toolClient).toHaveBeenCalledWith(AGENT_ID);
    expect(c.sc.searchManual).toHaveBeenCalledWith('토큰');
  });

  // WP-1511: manual(get) 도 같은 요청자 신원 클라이언트로 절 읽기(getManualSection)를 부른다 — search 분기와 짝.
  it('WP-1511: assistant 프로필 manual(get) 은 요청자 신원 클라이언트로 getManualSection 을 부른다', async () => {
    const c = client();
    vi.mocked(c.sc.getManualSection).mockResolvedValue({ id: 'x' });
    const t = find(buildTools(c, AGENT_ID, 'assistant'), 'manual');
    await t.handler({ action: 'get', id: 'x' });
    expect(c.toolClient).toHaveBeenCalledWith(AGENT_ID);
    expect(c.sc.getManualSection).toHaveBeenCalledWith('x');
  });

  // WP-343: update_status(→ update_issue 의 status)·list_project_members(→ get_project.members)는 폐지 — 어느 프로필에도 없어야 한다.
  it('폐지된 update_status·list_project_members 는 어느 프로필에도 노출되지 않는다', () => {
    for (const profile of ['issue', 'chat', 'home', 'messaging', 'assistant'] as const) {
      const names = buildTools(client(), AGENT_ID, profile).map((t) => t.name);
      expect(names).not.toContain('update_status');
      expect(names).not.toContain('list_project_members');
    }
  });

  it('상태 변경은 공유 update_issue 의 status 로 가능하다(issue·assistant 프로필 모두 update_issue 노출)', () => {
    for (const profile of ['issue', 'assistant'] as const) {
      const tool = find(buildTools(client(), AGENT_ID, profile), 'update_issue');
      expect(tool.inputSchema.parse({ issueKey: 'WP-1', status: 'IN_PROGRESS' })).toMatchObject({ status: 'IN_PROGRESS' });
      // WP-807·WP-870: 범주가 아닌 값은 프로젝트 상태 이름으로 받는다 — 핸들러가 statusName 으로 보내고 모르는 이름은 서버가 사용 가능 목록과 함께 거절한다.
      expect(tool.inputSchema.parse({ issueKey: 'WP-1', status: '검토 중' })).toMatchObject({ status: '검토 중' });
    }
  });

  // WP-989·WP-1311: 반복 회차 실행은 사람이 없어 확인 카드를 띄울 수 없다 — 읽기 도구와 함께, 카드로만 하던 작업까지 카드 없이 바로 하는 쓰기 도구를 싣는다.
  it('recurring 프로필은 소유자 권한의 읽기·쓰기 도구를 싣고 확인 카드 도구는 없다', () => {
    const tools = buildTools(client(), AGENT_ID, 'recurring', undefined, undefined, undefined, undefined, undefined, true, [], true);
    const names = tools.map((t) => t.name);
    expect(names).toEqual([...RECURRING_RUN_TOOLS, ...RECURRING_RUN_WRITE_TOOLS, ...RECURRING_RUN_SELF_WRITE_TOOLS, ...Object.keys(RECURRING_RUN_DIRECT_ACTIONS)]);
    expect(new Set(names).size).toBe(names.length);
    for (const r of RECURRING_RUN_TOOLS) expect(find(tools, r).annotations?.readOnlyHint, r).toBe(true);
    // 소유자 권한으로 메일·일정·연락처·노트·드라이브·이슈를 읽는다(홈 비서의 읽기 도구).
    for (const r of ['list_mail', 'get_mail', 'get_mail_conversation', 'list_events', 'get_event', 'list_contacts', 'search_wiki', 'search_drive', 'list_issues', 'read_file']) {
      expect(names).toContain(r);
    }
    // 이슈 본문이 시킨 쓰기 — 코멘트·이슈·일정·메시지·노트·드라이브, 카드 전용이던 일정·프로젝트·채널 초대와 메일 발송·지우기까지.
    for (const w of [
      'add_comment', 'update_issue', 'create_issue', 'add_channel_message', 'create_event', 'update_event', 'create_project',
      'add_project_member', 'add_channel_member', 'create_wiki_page', 'create_drive_file', 'upload_file', 'mark_mail_read', 'flag_mail',
      'send_mail', 'delete_event', 'delete_external_contact', 'delete_user_group',
    ]) {
      expect(names).toContain(w);
    }
    // 사람이 승인하는 확인 카드·화면 표시 도구는 없다. 담당 빠지기(이슈 AI 전용)·다운로드 링크(받을 사람이 없다)도 싣지 않는다.
    expect(names.filter((n) => n.startsWith('propose_') || n.startsWith('show_'))).toEqual([]);
    for (const n of ['unassign_self', 'create_drive_download_link', 'add_chat_message']) expect(names).not.toContain(n);
    // WP-1816: 이슈챗 두 도구는 반복 실행만 예외로 싣는다 — 나머지 제외 도구는 그대로 없다.
    for (const n of AI_AGENT_EXCLUDED_SHARED_TOOLS) {
      if (RECURRING_RUN_ISSUE_CHAT_TOOLS.has(n)) expect(names).toContain(n);
      else expect(names).not.toContain(n);
    }
    expect(routerToolsFor('recurring')).toBeUndefined();
  });

  it('WP-1816: AI 자신 신원의 recurring·recurring-test 는 get_issue_chat·add_issue_chat 을 싣고 report_agent_work·claim_issue 는 싣지 않는다', () => {
    for (const p of ['recurring', 'recurring-test'] as const) {
      const names = buildTools(client(), AGENT_ID, p, undefined, undefined, undefined, undefined, undefined, true, [], true).map((t) => t.name);
      expect(names, p).toContain('get_issue_chat');
      expect(names, p).toContain('add_issue_chat');
      expect(names, p).not.toContain('report_agent_work');
      expect(names, p).not.toContain('claim_issue');
    }
    expect(RECURRING_RUN_TOOLS).toContain('get_issue_chat');
    expect(RECURRING_RUN_SELF_WRITE_TOOLS).toEqual(['add_issue_chat']);
    expect(RECURRING_RUN_WRITE_TOOLS).not.toContain('add_issue_chat');
  });

  // 주인(사람) 대행이면 add_issue_chat 글이 사람 글이 되어 반복의 대기 질문을 소비하거나 AI 를 깨울 수 있어 읽기만 싣는다.
  it('WP-1816: 주인(사람) 대행 신원의 recurring·recurring-test 는 get_issue_chat 만 싣고 add_issue_chat 은 싣지 않는다', () => {
    for (const p of ['recurring', 'recurring-test'] as const) {
      const defaultNames = buildTools(client(), AGENT_ID, p).map((t) => t.name);
      const explicitNames = buildTools(client(), AGENT_ID, p, undefined, undefined, undefined, undefined, undefined, true, [], false).map((t) => t.name);
      for (const names of [defaultNames, explicitNames]) {
        expect(names, p).toContain('get_issue_chat');
        expect(names, p).not.toContain('add_issue_chat');
        expect(names, p).toContain('add_comment'); // 다른 쓰기 도구는 그대로
      }
    }
  });

  it('WP-1816: 반복 실행 밖 프로필(issue·chat·home·messaging·assistant)은 이슈챗 도구를 싣지 않는다', () => {
    for (const p of ['issue', 'chat', 'home', 'messaging', 'assistant'] as const) {
      const names = buildTools(client(), AGENT_ID, p).map((t) => t.name);
      expect(names, p).not.toContain('get_issue_chat');
      expect(names, p).not.toContain('add_issue_chat');
    }
  });

  it('WP-1816: recurring 의 read_file 설명에 issue_chat 출처가 있고 assistant 에는 없다', () => {
    expect(find(buildTools(client(), AGENT_ID, 'recurring'), 'read_file').description).toContain('issue_chat');
    expect(find(buildTools(client(), AGENT_ID, 'assistant'), 'read_file').description).not.toContain('issue_chat');
  });

  it('WP-1816: recurring-test 의 add_issue_chat 은 멈추지 않고 바로 실행한다', async () => {
    const c = client();
    const b = { onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() } satisfies HostBridge;
    const tools = buildTools(c, AGENT_ID, 'recurring-test', undefined, undefined, b, undefined, undefined, true, [], true);
    await find(tools, 'add_issue_chat').handler({ issueKey: 'WP-5', body: '보충 요청' });
    expect(b.onProposal).not.toHaveBeenCalled();
    expect(c.sc.addIssueChatMessage).toHaveBeenCalled();
  });

  // 공유 도구와 이름이 같은 도구는 공유 스키마 그대로여야 하고(카드 전용 도구도), 서버 레이어가 shape 를 쓰므로 모두 ZodObject 다.
  it('recurring 의 공유 도구 스키마는 공유본과 같고 모든 inputSchema 는 ZodObject 다', () => {
    const c = client();
    const shared = new Map(buildSharedTools(c.sc).map((t) => [t.name, t]));
    for (const t of buildTools(c, AGENT_ID, 'recurring')) {
      expect(t.inputSchema, t.name).toBeInstanceOf(z.ZodObject);
      const s = shared.get(t.name);
      if (s) expect(z.toJSONSchema(t.inputSchema), t.name).toEqual(z.toJSONSchema(s.inputSchema));
    }
  });

  // WP-1311: 카드로만 하던 작업 중 공유 도구가 없는 것은 카드 승인과 같은 실행 경로(/actions/confirm)로 바로 실행한다 — 입력 매핑은 카드 도구와 같다.
  it('recurring 의 바로 실행 도구는 카드 승인과 같은 actionType·params 로 executeAction 을 부른다', async () => {
    const c = client();
    (c.executeAction as Mock).mockResolvedValue({ id: 9 });
    const tools = buildTools(c, AGENT_ID, 'recurring');
    const cases: Array<[string, Record<string, unknown>, string, Record<string, unknown>]> = [
      ['send_mail', { accountId: 3, to: ['a@x.com'], subject: '주간 보고', bodyText: '본문' }, 'mail.send', { accountId: 3, to: ['a@x.com'], subject: '주간 보고', bodyText: '본문' }],
      ['send_mail', { accountId: 3, to: ['a@x.com'], subject: '단가', bodyText: '본문', confidential: true }, 'mail.send', { accountId: 3, subject: '단가', confidential: true }],
      ['delete_event', { eventId: 7, scope: 'THIS', occurrenceDate: '2026-11-02T09:00:00+09:00' }, 'calendar.delete_event', { id: 7, scope: 'THIS', occurrenceDate: '2026-11-02T09:00:00+09:00' }],
      ['delete_external_contact', { externalId: 5 }, 'contacts.delete_contact', { id: 5 }],
      ['delete_user_group', { groupId: 4 }, 'contacts.delete_user_group', { id: 4, knownSubgroupIds: [6] }],
    ];
    // WP-3360: 사용자 그룹 삭제는 트리를 읽어 하위 id 를 함께 싣는다.
    c.sc.listUserGroups.mockResolvedValue({ shared: [groupNode(4, [groupNode(6)])], personal: [] });
    for (const [name, args, actionType, params] of cases) {
      const out = JSON.parse((await find(tools, name).handler(args)) as string);
      expect(out, name).toEqual({ ok: true, result: { id: 9 } });
      expect(c.executeAction, name).toHaveBeenLastCalledWith(AGENT_ID, actionType, expect.objectContaining(params));
    }
    // 카드 승인 경로가 아니라 바로 실행이라 사전검증·카드 등록은 거치지 않는다.
    expect(c.validateAction).not.toHaveBeenCalled();
  });

  // WP-3602: 시간대 없는 회차는 허락 대조와 같게 +09:00 으로 지운다(그대로 보내면 서버가 400).
  it('WP-3602: recurring 의 delete_event 는 시간대 없는 occurrenceDate 를 +09:00 으로 보낸다', async () => {
    const c = client();
    (c.executeAction as Mock).mockResolvedValue({ id: 9 });
    const del = find(buildTools(c, AGENT_ID, 'recurring'), 'delete_event');
    await del.handler({ eventId: 7, scope: 'THIS', occurrenceDate: '2026-11-02T09:00:00' });
    expect(c.executeAction).toHaveBeenLastCalledWith(AGENT_ID, 'calendar.delete_event', { id: 7, scope: 'THIS', occurrenceDate: '2026-11-02T09:00:00+09:00' });
    // 빈 글은 없는 것으로 — 그대로 보내면 허락받은 삭제가 서버에서 400 이 된다.
    for (const blank of [{}, { occurrenceDate: '' }, { occurrenceDate: '  ' }]) {
      await del.handler({ eventId: 7, scope: 'THIS', ...blank });
      expect((c.executeAction as Mock).mock.calls.at(-1)?.[2]).not.toHaveProperty('occurrenceDate');
    }
  });

  // WP-3596: scope 를 빼먹은 삭제를 ALL 로 채워 실행하지 않는다.
  it('WP-3596: scope 없는 delete_event 는 실행하지 않는다', async () => {
    const c = client();
    const tools = buildTools(c, AGENT_ID, 'recurring');
    await expect(find(tools, 'delete_event').handler({ eventId: 7 })).rejects.toThrow(/scope/);
    expect(c.executeAction).not.toHaveBeenCalled();
  });

  // WP-3319: 다른 공간 이동은 공유 링크를 되살릴 수 없게 끊어 지켜보는 사람 없는 회차에서는 하지 않는다.
  it('WP-3319: recurring 의 move_drive_item 은 targetSpaceId 가 있으면 API 를 부르지 않고 거절하고, 없으면 옮긴다', async () => {
    const c = client();
    const moveDriveFile = vi.fn().mockResolvedValue(null);
    c.sc.moveDriveFile = moveDriveFile;
    for (const p of ['recurring', 'recurring-test'] as const) {
      const move = find(buildTools(c, AGENT_ID, p), 'move_drive_item');
      await expect(move.handler({ driveFileId: 1, targetSpaceId: 7 })).rejects.toThrow('반복 실행');
      await expect(move.handler({ driveFileId: 1, targetSpaceId: 7 })).rejects.toThrow('같은 공간 안 이동이어도 targetSpaceId 는 빼고');
    }
    expect(moveDriveFile).not.toHaveBeenCalled();
    await find(buildTools(c, AGENT_ID, 'recurring'), 'move_drive_item').handler({ driveFileId: 1, targetSpaceId: null });
    expect(moveDriveFile).toHaveBeenCalledTimes(1);
  });

  // WP-1313: 「지금 실행」(테스트 실행) — recurring 과 같은 도구를 싣되, 되돌릴 수 없는 쓰기는 실행하지 않고 멈춘다(호스트에 알린다).
  describe('recurring-test 프로필', () => {
    const bridge = () => ({ onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() }) satisfies HostBridge;
    const build = (c: TestClient, b?: HostBridge, permits?: { tool: string; args?: Record<string, unknown> | null }[]) =>
      buildTools(c, AGENT_ID, 'recurring-test', undefined, undefined, b, undefined, undefined, true, permits);

    it('멈추는 쓰기는 카드 전용 공유 도구와 바로 실행 도구 전부다', () => {
      expect([...RECURRING_TEST_GATED_TOOLS].sort()).toEqual(
        [...Object.keys(CARD_ONLY_SHARED_TOOLS), ...Object.keys(RECURRING_RUN_DIRECT_ACTIONS)].sort(),
      );
      for (const n of ['send_mail', 'create_event', 'update_event', 'delete_event', 'delete_external_contact', 'delete_user_group']) {
        expect(RECURRING_TEST_GATED_TOOLS.has(n), n).toBe(true);
      }
    });

    it('도구 목록·스키마는 recurring 과 같다', () => {
      const regular = buildTools(client(), AGENT_ID, 'recurring');
      const test = build(client(), bridge());
      expect(test.map((t) => t.name)).toEqual(regular.map((t) => t.name));
      for (const t of test) {
        expect(z.toJSONSchema(t.inputSchema), t.name).toEqual(z.toJSONSchema(find(regular, t.name).inputSchema));
      }
    });

    it('메일 보내기·일정 만들기는 실행하지 않고 멈춘 쓰기를 호스트에 알린다', async () => {
      const c = client();
      const b = bridge();
      const tools = build(c, b);
      const mail = { accountId: 3, to: ['boss@x.com'], subject: '주간 보고', bodyText: '본문' };
      const out = JSON.parse((await find(tools, 'send_mail').handler(mail)) as string);
      expect(out).toMatchObject({ ok: false, paused: true, tool: 'send_mail', message: RECURRING_TEST_PAUSED_MESSAGE });
      const event = { title: '보고 회의', startsAt: '2026-07-01T01:00:00Z', endsAt: '2026-07-01T02:00:00Z' };
      await find(tools, 'create_event').handler(event);
      expect(c.executeAction).not.toHaveBeenCalled();
      expect(b.onProposal.mock.calls.map(([x]) => [x.actionType, x.params])).toEqual([
        ['send_mail', mail],
        ['create_event', event],
      ]);
    });

    // WP-3596: 입력이 틀린 호출까지 질문이 되면, 사람이 허락한 뒤 다음 실행이 빠진 범위를 ALL 로 채워 지울 수 있다.
    it.each([{}, { scope: null }, { scope: 'EVERYTHING' }])('WP-3596: 범위를 정하지 않은 일정 지우기(%j)는 멈춘 쓰기로 남기지 않고 입력 오류로 돌린다', async (scopeArgs) => {
      const c = client();
      const b = bridge();
      await expect(find(build(c, b), 'delete_event').handler({ eventId: 7, ...scopeArgs })).rejects.toThrow(/scope/);
      expect(b.onProposal).not.toHaveBeenCalled();
      expect(c.executeAction).not.toHaveBeenCalled();
    });

    it('되돌릴 수 있는 쓰기는 정기 회차처럼 바로 한다', async () => {
      const c = client();
      const b = bridge();
      const tools = build(c, b);
      const regular = find(buildTools(c, AGENT_ID, 'recurring'), 'add_comment');
      // 같은 핸들러(래핑 없음)라 실행 경로가 정기 회차와 같다.
      expect(find(tools, 'add_comment').description).toBe(regular.description);
      expect(find(tools, 'send_mail').description).toContain('「지금 실행」에서는');
      expect(find(tools, 'send_mail').description).not.toContain('테스트 실행');
      expect(b.onProposal).not.toHaveBeenCalled();
    });

    it('허락된 쓰기는 하나당 한 번만 실행하고, 그 밖의 되돌릴 수 없는 쓰기는 또 멈춘다', async () => {
      const c = client();
      (c.executeAction as Mock).mockResolvedValue({ id: 9 });
      const b = bridge();
      const tools = build(c, b, [{ tool: 'send_mail' }, { tool: 'not_a_gated_tool' }]);
      const mail = { accountId: 3, to: ['boss@x.com'], subject: '주간 보고', bodyText: '본문' };

      expect(JSON.parse((await find(tools, 'send_mail').handler(mail)) as string)).toEqual({ ok: true, result: { id: 9 } });
      expect(c.executeAction).toHaveBeenCalledWith(AGENT_ID, 'mail.send', expect.objectContaining({ subject: '주간 보고' }));
      // 두 번째 보내기·허락받지 않은 일정 지우기는 멈춘다.
      expect(JSON.parse((await find(tools, 'send_mail').handler(mail)) as string)).toMatchObject({ paused: true });
      expect(JSON.parse((await find(tools, 'delete_event').handler({ eventId: 7, scope: 'THIS' })) as string)).toMatchObject({ paused: true });
      expect(c.executeAction).toHaveBeenCalledTimes(1);
      expect(b.onProposal.mock.calls.map(([x]) => x.actionType)).toEqual(['send_mail', 'delete_event']);
    });

    it('허락된 쓰기가 실행되지 못하면(오류) 허락을 쓰지 않은 것으로 돌려 다시 부를 수 있다', async () => {
      const c = client();
      (c.executeAction as Mock).mockRejectedValueOnce(new Error('일시 오류')).mockResolvedValueOnce({ id: 9 });
      const b = bridge();
      const tools = build(c, b, [{ tool: 'send_mail' }]);
      const mail = { accountId: 3, to: ['boss@x.com'], subject: '주간 보고', bodyText: '본문' };

      await expect(find(tools, 'send_mail').handler(mail)).rejects.toThrow('일시 오류');
      expect(JSON.parse((await find(tools, 'send_mail').handler(mail)) as string)).toEqual({ ok: true, result: { id: 9 } });
      expect(c.executeAction).toHaveBeenCalledTimes(2);
      expect(b.onProposal).not.toHaveBeenCalled();
    });

    // WP-3602: 일정 지우기는 허락한 일정·범위 안에서만 실행한다.
    describe('WP-3602: 일정 지우기 허락 대조', () => {
      const THIS9 = { eventId: 9, scope: 'THIS' };
      const allowed = () => {
        const c = client();
        (c.executeAction as Mock).mockResolvedValue({ id: 9 });
        const b = bridge();
        const del = find(build(c, b, [{ tool: 'delete_event', args: THIS9 }]), 'delete_event');
        const run = async (args: unknown) => JSON.parse((await del.handler(args)) as string);
        return { c, b, run };
      };
      const proposed = (b: ReturnType<typeof bridge>) => b.onProposal.mock.calls.map(([x]) => x.params);

      it('허락보다 넓은 범위는 멈추고, 허락은 남아 허락한 그대로는 실행된다', async () => {
        const { c, b, run } = allowed();
        expect(await run({ eventId: 9, scope: 'ALL' })).toMatchObject({ paused: true });
        expect(c.executeAction).not.toHaveBeenCalled();
        expect(proposed(b)).toEqual([{ eventId: 9, scope: 'ALL' }]);
        expect(await run(THIS9)).toEqual({ ok: true, result: { id: 9 } });
        expect(c.executeAction).toHaveBeenCalledTimes(1);
        expect(b.onProposal).toHaveBeenCalledTimes(1);
      });

      it('다른 일정은 멈춘다', async () => {
        const { c, b, run } = allowed();
        expect(await run({ eventId: 10, scope: 'THIS' })).toMatchObject({ paused: true });
        expect(c.executeAction).not.toHaveBeenCalled();
        expect(proposed(b)).toEqual([{ eventId: 10, scope: 'THIS' }]);
      });

      it('허락 그대로는 한 번만 실행하고 또 하면 멈춘다', async () => {
        const { c, b, run } = allowed();
        expect(await run(THIS9)).toEqual({ ok: true, result: { id: 9 } });
        expect(await run(THIS9)).toMatchObject({ paused: true });
        expect(c.executeAction).toHaveBeenCalledTimes(1);
        expect(proposed(b)).toEqual([THIS9]);
      });

      it('인자 없는 허락으로는 지우지 않고 멈춘다', async () => {
        const c = client();
        const b = bridge();
        const del = find(build(c, b, [{ tool: 'delete_event', args: null }]), 'delete_event');
        expect(JSON.parse((await del.handler(THIS9)) as string)).toMatchObject({ paused: true });
        expect(c.executeAction).not.toHaveBeenCalled();
        expect(proposed(b)).toEqual([THIS9]);
      });

      it.each([
        ['허락 있음', [{ tool: 'delete_event', args: { eventId: 9, scope: 'ALL' } }]],
        ['허락 없음', []],
      ])('회차 없는 THIS_AND_FOLLOWING 은 입력 오류다(%s)', async (_name, permits) => {
        const c = client();
        const b = bridge();
        const del = find(build(c, b, permits), 'delete_event');
        await expect(del.handler({ eventId: 9, scope: 'THIS_AND_FOLLOWING' })).rejects.toThrow(/occurrenceDate/);
        expect(b.onProposal).not.toHaveBeenCalled();
        expect(c.executeAction).not.toHaveBeenCalled();
      });

      // 읽을 수 없는 회차가 기록되면 허락해도 어떤 호출도 들어가지 않아 같은 질문이 되풀이된다.
      it.each(['2026-06-15', '2026-06-15T09:00:00+0900', '2026-02-30T09:00:00+09:00', '2026-06-15T24:00:00Z', '다음 주 회의'])('읽을 수 없는 occurrenceDate(%s)는 허락과 상관없이 입력 오류다', async (occurrenceDate) => {
        for (const permits of [[{ tool: 'delete_event', args: { eventId: 9, scope: 'ALL' } }], []]) {
          const c = client();
          (c.executeAction as Mock).mockResolvedValue({ id: 9 });
          const b = bridge();
          const del = find(build(c, b, permits), 'delete_event');
          await expect(del.handler({ eventId: 9, scope: 'THIS', occurrenceDate })).rejects.toThrow(
            'occurrenceDate 를 읽을 수 없습니다. 대상 회차 시작시각을 ISO-8601(예: 2026-06-15T09:00:00+09:00)로 적으세요.',
          );
          expect(b.onProposal).not.toHaveBeenCalled();
          expect(c.executeAction).not.toHaveBeenCalled();
          // 허락은 줄지 않는다 — 고친 호출은 허락이 있으면 실행된다.
          await del.handler({ eventId: 9, scope: 'THIS', occurrenceDate: '2026-06-15T09:00:00+09:00' });
          expect(c.executeAction).toHaveBeenCalledTimes(permits.length);
        }
      });

      it('허락에 들어가는 삭제가 API 오류로 실패하면 다시 부를 수 있다', async () => {
        const { c, b, run } = allowed();
        (c.executeAction as Mock).mockRejectedValueOnce(new Error('일시 오류'));
        await expect(run(THIS9)).rejects.toThrow('일시 오류');
        expect(await run(THIS9)).toEqual({ ok: true, result: { id: 9 } });
        expect(c.executeAction).toHaveBeenCalledTimes(2);
        expect(b.onProposal).not.toHaveBeenCalled();
      });

      it.each([
        ['delete_external_contact', { externalId: 5 }, { externalId: 6 }],
        ['delete_user_group', { groupId: 4 }, { groupId: 3 }],
      ])('%s 는 허락한 대상만 지우고 다른 대상은 멈춘다', async (tool, args, other) => {
        const c = client();
        (c.executeAction as Mock).mockResolvedValue({ id: 9 });
        const b = bridge();
        const t = find(build(c, b, [{ tool, args }]), tool);
        expect(JSON.parse((await t.handler(other)) as string)).toMatchObject({ paused: true });
        expect(c.executeAction).not.toHaveBeenCalled();
        expect(proposed(b)).toEqual([other]);
        expect(JSON.parse((await t.handler(args)) as string)).toEqual({ ok: true, result: { id: 9 } });
        expect(c.executeAction).toHaveBeenCalledTimes(1);
      });

      it('지우기가 아닌 쓰기는 허락과 인자가 달라도 실행한다', async () => {
        const c = client();
        (c.executeAction as Mock).mockResolvedValue({ id: 9 });
        const b = bridge();
        const tools = build(c, b, [{ tool: 'send_mail', args: { subject: '주간 보고' } }]);
        const mail = { accountId: 3, to: ['boss@x.com'], subject: '바꾼 제목', bodyText: '본문' };
        expect(JSON.parse((await find(tools, 'send_mail').handler(mail)) as string)).toEqual({ ok: true, result: { id: 9 } });
        expect(b.onProposal).not.toHaveBeenCalled();
      });
    });

    it('멈춘 쓰기 기록이 호스트에 닿을 때까지(비동기 브리지) 기다린 뒤 멈춤을 돌려준다', async () => {
      const seen: string[] = [];
      const b: HostBridge = {
        onProposal: async (x) => {
          await new Promise((r) => setTimeout(r, 5));
          seen.push(x.actionType);
        },
        onSubmitResponse: () => {},
        onUnassignResult: () => {},
      };
      await find(build(client(), b), 'delete_event').handler({ eventId: 7, scope: 'THIS' });
      expect(seen).toEqual(['delete_event']);
    });

    // WP-3603: 허락해도 늘 실패하는 삭제(Outlook 일정)는 묻기 전에 서버 사전검증으로 거른다.
    const deleteArgs = { eventId: 7, scope: 'THIS', occurrenceDate: '2026-06-15T09:00:00+09:00' };
    const validated = { id: 7, scope: 'THIS', occurrenceDate: '2026-06-15T09:00:00+09:00' };

    it('WP-3603: 일정 지우기는 멈추기 전에 사전검증한다', async () => {
      const c = client();
      const b = bridge();
      const out = JSON.parse((await find(build(c, b), 'delete_event').handler(deleteArgs)) as string);
      expect(out).toMatchObject({ paused: true });
      expect(c.validateAction).toHaveBeenCalledWith(AGENT_ID, 'calendar.delete_event', validated);
      expect(vi.mocked(c.validateAction).mock.invocationCallOrder[0]).toBeLessThan(b.onProposal.mock.invocationCallOrder[0]);
    });

    it('WP-3603: 사전검증이 409 면 서버 문구로 실패하고 묻지도 실행하지도 않는다', async () => {
      const c = client();
      const message = 'Outlook 캘린더의 일정은 여기서 대신 만들거나 바꾸거나 지울 수 없습니다. 캘린더 화면에서 직접 해 주세요.';
      vi.mocked(c.validateAction).mockRejectedValue(apiError(409, message));
      const b = bridge();
      await expect(find(build(c, b), 'delete_event').handler(deleteArgs)).rejects.toThrow(message);
      expect(b.onProposal).not.toHaveBeenCalled();
      expect(c.executeAction).not.toHaveBeenCalled();
    });

    it.each([
      ['500', apiError(500, 'API 오류 500')],
      ['응답 없음', new Error('Network Error')],
    ])('WP-3603: 사전검증이 %s 이면 막지 않고 멈춰 묻는다', async (_label, error) => {
      const c = client();
      vi.mocked(c.validateAction).mockRejectedValue(error);
      const b = bridge();
      const out = JSON.parse((await find(build(c, b), 'delete_event').handler(deleteArgs)) as string);
      expect(out).toMatchObject({ paused: true });
      expect(b.onProposal).toHaveBeenCalledTimes(1);
    });

    it('WP-3603: 허락된 일정 지우기는 사전검증 없이 한 번 실행한다', async () => {
      const c = client();
      const b = bridge();
      await find(build(c, b, [{ tool: 'delete_event', args: deleteArgs }]), 'delete_event').handler(deleteArgs);
      expect(c.validateAction).not.toHaveBeenCalled();
      expect(c.executeAction).toHaveBeenCalledTimes(1);
      expect(c.executeAction).toHaveBeenCalledWith(AGENT_ID, 'calendar.delete_event', validated);
      expect(b.onProposal).not.toHaveBeenCalled();
    });

    it('호스트 브리지가 없어도 실행하지 않는다(fail-closed)', async () => {
      const c = client();
      const out = JSON.parse((await find(build(c), 'delete_user_group').handler({ groupId: 4 })) as string);
      expect(out).toMatchObject({ paused: true });
      expect(c.executeAction).not.toHaveBeenCalled();
    });
  });

  it('home 표시 도구는 {displayed:true} 만 반환한다(데이터 조회 X)', async () => {
    for (const t of buildTools(client(), AGENT_ID, 'home')) {
      expect(JSON.parse((await t.handler({})) as string)).toEqual({ displayed: true });
    }
  });

  it('show_issue_list 는 params/layout 입력 스키마를 통과시킨다', () => {
    const t = find(buildTools(client(), AGENT_ID, 'home'), 'show_issue_list');
    expect(() =>
      t.inputSchema.parse({ params: { status: 'IN_PROGRESS', priority: ['HIGH'], assignee: 'me' }, layout: { page: 'current' } }),
    ).not.toThrow();
  });

  it('WP-807: show_issue_list 의 status 설명은 범주만 안내한다(상태 이름은 웹·서버 status 로 못 간다)', () => {
    const t = find(buildTools(client(), AGENT_ID, 'home'), 'show_issue_list');
    const json = JSON.stringify(z.toJSONSchema(t.inputSchema));
    expect(json).toContain('"description":"CSV: TODO,IN_PROGRESS,DONE,CANCELED"');
    expect(json).not.toContain('상태 이름');
    expect(json).not.toMatch(/status name/i);
  });

  it('#469 show_mail_list 가 params.unreadOnly 를 허용한다', () => {
    const t = find(buildTools(client(), AGENT_ID, 'assistant'), 'show_mail_list');
    const parsed = t.inputSchema.parse({ params: { folder: 'INBOX', unreadOnly: true } }) as { params: { unreadOnly?: boolean } };
    expect(parsed.params.unreadOnly).toBe(true);
  });

  it('buildTools 는 해당 agentId 로 toolClient 를 얻는다(에이전트 신원 바인딩)', () => {
    const c = client();
    buildTools(c, AGENT_ID, 'assistant');
    expect(c.toolClient).toHaveBeenCalledWith(AGENT_ID);
  });
});

// ---------------------------------------------------------------------------
// 공유 도구 패리티(#846) — 로컬 재정의 방지
// ---------------------------------------------------------------------------
describe('공유 도구 패리티 (#846)', () => {
  const bridge: HostBridge = { onProposal: () => {}, onSubmitResponse: () => {}, onUnassignResult: () => {} };
  // imageInput: 그 변형이 buildTools 에 넘긴 이미지 입력 옵션(WP-250) — 공유본도 같은 옵션으로 만들어 비교한다(미지정 = 공유 기본 true).
  const variants: { label: string; imageInput?: boolean; build: (c: TestClient) => ReturnType<typeof buildTools> }[] = [
    ...(CORE_PROFILES).map((p) => ({
      label: p,
      build: (c: TestClient) => buildTools(c, AGENT_ID, p),
    })),
    // WP-250: read_file 은 assistant 에만 있어 이미지 입력 두 경우를 assistant 로 확인한다.
    ...[true, false].map((input) => ({
      label: `assistant+imageInput=${input}`,
      imageInput: input,
      build: (c: TestClient) => buildTools(c, AGENT_ID, 'assistant', undefined, undefined, undefined, undefined, undefined, input),
    })),
    { label: 'messaging+threadBinding', build: (c) => buildTools(c, AGENT_ID, 'messaging', { channelId: 9, parentMessageId: 1 }) },
    {
      label: 'messaging+delegationContext',
      build: (c) => buildTools(c, AGENT_ID, 'messaging', undefined, { actorId: 7, channelId: 9, parentMessageId: 1 }),
    },
    { label: 'assistant+hostBridge', build: (c) => buildTools(c, AGENT_ID, 'assistant', undefined, undefined, bridge) },
  ];

  for (const v of variants) {
    it(`${v.label}: 공유 도구와 같은 이름의 도구는 입력 스키마가 공유본과 같고, 모든 inputSchema 는 ZodObject 다`, () => {
      const c = client();
      const shared = new Map(buildSharedTools(c.sc, { imageInput: v.imageInput }).map((t) => [t.name, t]));
      const tools = v.build(c);
      // 같은 프로필 안에서 이름 중복이 있으면 SDK 가 하나를 조용히 덮는다.
      expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
      for (const t of tools) {
        // 서버 레이어(sdk-mcp-server·stdio-entry)가 inputSchema.shape 를 쓰므로 반드시 ZodObject 여야 한다.
        expect(t.inputSchema, t.name).toBeInstanceOf(z.ZodObject);
        const s = shared.get(t.name);
        if (!s) continue;
        // WP-423: 에이전트 신원 프로필(messaging)은 정해 둔 필드만 뺀 공유 스키마여야 한다 — 나머지는 공유본 그대로.
        const omitted = v.label.startsWith('messaging') ? AGENT_IDENTITY_OMITTED_FIELDS[t.name] : undefined;
        const expected = omitted
          ? z.object(Object.fromEntries(Object.entries((s.inputSchema as z.ZodObject<z.ZodRawShape>).shape).filter(([k]) => !omitted.includes(k))))
          : s.inputSchema;
        expect(z.toJSONSchema(t.inputSchema), t.name).toEqual(z.toJSONSchema(expected));
      }
    });
  }

  // 공유 패키지에 도구를 추가하고 ai-agent 에 연결하지 않으면 AI Chat 에서 조용히 못 쓰는 도구가 된다(#850).
  // WP-348: 확인 카드가 있는 작업의 직접 실행 도구(CARD_ONLY_SHARED_TOOLS)만 예외 — 경로마다 도구 하나.
  it('assistant 프로필은 공유 도구를 전부 노출한다(확인 카드 전용 작업 제외)', () => {
    const c = client();
    const names = new Set(buildTools(c, AGENT_ID, 'assistant').map((t) => t.name));
    const missing = buildSharedTools(c.sc)
      .map((t) => t.name)
      .filter((n) => !names.has(n) && !(n in CARD_ONLY_SHARED_TOOLS) && !AI_AGENT_EXCLUDED_SHARED_TOOLS.has(n));
    expect(missing).toEqual([]);
  });

  // WP-2033: 워크플로우 6종은 서브에이전트 전용 — 노출 자체는 위 「공유 도구를 전부 노출」 테스트가 지키고, 여기서는 라우터에 없음을 지킨다.
  it('WP-2033: 워크플로우 6종은 라우터 허용 목록에 없다', () => {
    for (const n of ['get_issue_workflow', 'start_issue_workflow', 'move_issue_workflow', 'get_workflow', 'validate_workflow', 'update_workflow']) {
      expect(ASSISTANT_ROUTER_TOOLS).not.toContain(n);
    }
  });

  // WP-2033 리뷰 후속: 워크플로우 도구는 반복 회차(recurring)에 싣지 않는다 — RECURRING_RUN_WRITE_TOOLS 주석의 「뺀 것」과 맞춘다.
  it('WP-2033: 워크플로우 6종은 recurring 목록에 없다', () => {
    for (const n of ['get_issue_workflow', 'start_issue_workflow', 'move_issue_workflow', 'get_workflow', 'validate_workflow', 'update_workflow']) {
      expect(RECURRING_RUN_TOOLS).not.toContain(n);
      expect(RECURRING_RUN_WRITE_TOOLS).not.toContain(n);
    }
  });

  // WP-1994: 기본 issue 프로필은 조회(get_issue_workflow)만, 노드 깨우기 변형(issue-workflow)은 이동까지 싣는다 — 시작·정의 도구와 report_agent_work 는 어느 쪽에도 없다.
  it('WP-1994: issue 프로필은 get 만, issue-workflow 프로필은 get/move 를 싣는다', () => {
    const base = buildTools(client(), AGENT_ID, 'issue').map((t) => t.name);
    expect(base).toContain('get_issue_workflow');
    expect(base).not.toContain('move_issue_workflow');
    const wf = buildTools(client(), AGENT_ID, 'issue-workflow').map((t) => t.name);
    expect(wf).toContain('get_issue_workflow');
    expect(wf).toContain('move_issue_workflow');
    for (const names of [base, wf]) {
      for (const n of ['start_issue_workflow', 'get_workflow', 'validate_workflow', 'update_workflow', 'report_agent_work']) expect(names).not.toContain(n);
    }
  });

  // WP-800: 대기열 이슈 가져가기는 외부 AI(work-loop 등) 전용 — 서버가 돌리는 AI 는 담당 지정 시점에 이미 일을 받는다.
  it('WP-800: claim_issue 는 서버 AI 제외 목록에 있고 어떤 프로필에도 없다', () => {
    expect(AI_AGENT_EXCLUDED_SHARED_TOOLS.has('claim_issue')).toBe(true);
    const c = client();
    for (const v of variants) expect(v.build(c).map((t) => t.name), v.label).not.toContain('claim_issue');
  });

  // WP-3447: 다른 게시판의 글을 작성자·작성일까지 정해 게시하는 도구는 외부 AI 전용이다.
  it('WP-3447: import_board_post 는 서버 AI 제외 목록에 있고 어떤 프로필에도 없다', () => {
    expect(AI_AGENT_EXCLUDED_SHARED_TOOLS.has('import_board_post')).toBe(true);
    const c = client();
    for (const v of variants) expect(v.build(c).map((t) => t.name), v.label).not.toContain('import_board_post');
  });

  it('WP-377: 제외 목록의 도구는 실제 공유 도구이고 이 variants 목록의 어떤 프로필에도 없다(WP-1816: 반복 실행은 이슈챗 두 도구 예외라 이 목록에 없다)', () => {
    const c = client();
    const shared = new Set(buildSharedTools(c.sc).map((t) => t.name));
    for (const name of AI_AGENT_EXCLUDED_SHARED_TOOLS) expect(shared.has(name), name).toBe(true); // 낡은 항목 방지
    for (const v of variants) {
      const names = v.build(c).map((t) => t.name);
      for (const name of AI_AGENT_EXCLUDED_SHARED_TOOLS) expect(names, `${v.label}:${name}`).not.toContain(name);
    }
  });

  it('WP-348: 확인 카드 전용 작업의 직접 실행 도구는 어느 프로필에도 없고, 대응 확인 카드는 assistant 에 있다', () => {
    const c = client();
    const shared = new Set(buildSharedTools(c.sc).map((t) => t.name));
    for (const name of Object.keys(CARD_ONLY_SHARED_TOOLS)) expect(shared.has(name), name).toBe(true); // 낡은 항목 방지
    for (const v of variants) {
      const names = v.build(c).map((t) => t.name);
      for (const name of Object.keys(CARD_ONLY_SHARED_TOOLS)) expect(names, `${v.label}:${name}`).not.toContain(name);
    }
    const assistant = buildTools(c, AGENT_ID, 'assistant').map((t) => t.name);
    for (const cards of Object.values(CARD_ONLY_SHARED_TOOLS)) expect(assistant).toEqual(expect.arrayContaining([...cards]));
  });

  // WP-342: 공유 도구는 workplace-mcp 와 같은 annotations 를 싣고, 로컬 전용 도구에는 없다.
  it('assistant 프로필의 공유 도구는 공유 함수가 계산한 annotations 를 갖고 로컬 도구는 갖지 않는다', () => {
    const c = client();
    const shared = new Map(buildSharedTools(c.sc).map((t) => [t.name, t]));
    for (const t of buildTools(c, AGENT_ID, 'assistant')) {
      const s = shared.get(t.name);
      if (s) expect(t.annotations, t.name).toEqual(toolAnnotations(s));
      else if (t.name === 'search_memory' || t.name === 'search_conversations') expect(t.annotations, t.name).toEqual({ readOnlyHint: true }); // WP-383: 로컬 읽기 도구 — 읽기 힌트만
      else expect(t.annotations, t.name).toBeUndefined();
    }
  });

  // 알림 API 는 호출자 본인 알림만 돌려준다. 에이전트 신원으로 도는 프로필에 두면 사람이 아닌 에이전트의 알림을 답하게 된다(#850).
  it('에이전트 신원 프로필(issue·chat·messaging)에는 알림 도구가 없다', () => {
    for (const p of ['issue', 'chat', 'messaging'] as McpProfile[]) {
      const names = buildTools(client(), AGENT_ID, p, undefined, { actorId: 7, channelId: 9 }).map((t) => t.name);
      expect(names.filter((n) => n.includes('notification')), p).toEqual([]);
    }
  });

  // WP-352: 래퍼는 설명만 덧붙이고 공유 핸들러를 그대로 쓰므로 페이지 정보(hasMore·nextCursor)가 AI Chat 에도 그대로 전달돼야 한다.
  it('WP-352: list_issues 래퍼는 다음 페이지가 있으면 hasMore·nextCursor 를, 없으면 생략해 돌려주고 cursor 를 서버에 넘긴다', async () => {
    const c = client();
    c.sc.listIssues.mockResolvedValueOnce({ items: [{ projectKey: 'WP', number: 1, title: 'a' }], nextCursor: 'n==', hasMore: true });
    const tool = find(buildTools(c, AGENT_ID, 'assistant'), 'list_issues');
    const more = JSON.parse((await tool.handler({ projectKey: 'WP' })) as string);
    expect(more).toMatchObject({ hasMore: true, nextCursor: 'n==' });
    expect(more.items.map((i: { issueKey: string }) => i.issueKey)).toEqual(['WP-1']);
    // 래퍼 설명에도 이어 조회/잘림 안내가 남는다(공유본 설명으로 끝남).
    expect(tool.description).toContain('nextCursor');

    c.sc.listIssues.mockResolvedValueOnce({ items: [], nextCursor: null, hasMore: false });
    const last = JSON.parse((await tool.handler({ projectKey: 'WP', cursor: 'n==' })) as string);
    expect(last).toEqual({ items: [] });
    expect(c.sc.listIssues).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'n==' }));
  });

  it('WP-352: messaging 프로필의 list_channel_messages 가 hasMore·nextCursor 를 돌려준다', async () => {
    const c = client();
    c.sc.listChannelMessages.mockResolvedValueOnce({ items: [{ id: 5 }], nextCursor: 'old==', hasMore: true });
    const tool = find(buildTools(c, AGENT_ID, 'messaging', { channelId: 9, parentMessageId: 1 }), 'list_channel_messages');
    expect(JSON.parse((await tool.handler({ channelId: 9 })) as string)).toEqual({ items: [{ id: 5 }], hasMore: true, nextCursor: 'old==' });
  });

  it('list_issues 설명은 show_issue_list 안내를 앞에 붙이고 공유본 설명으로 끝난다', () => {
    const c = client();
    const sharedDesc = buildSharedTools(c.sc).find((t) => t.name === 'list_issues')!.description;
    const desc = find(buildTools(c, AGENT_ID, 'assistant'), 'list_issues').description;
    expect(desc).toContain('show_issue_list');
    expect(desc.endsWith(sharedDesc)).toBe(true);
    expect(desc).not.toBe(sharedDesc);
  });
});

// ---------------------------------------------------------------------------
// 도구 표시 라벨(#879)
// ---------------------------------------------------------------------------
describe('도구 표시 라벨 (#879)', () => {
  // 모든 프로필 × 선택 인자 전부를 채워 조건부 도구까지 포함한 전체 도구 이름 + 공유 도구 전부(workplace-mcp 전용 포함).
  const c = client();
  const bridge: HostBridge = { onProposal: () => {}, onSubmitResponse: () => {}, onUnassignResult: () => {} };
  const allNames = new Set(buildSharedTools(c.sc).map((t) => t.name));
  for (const p of CORE_PROFILES) {
    const tools = buildTools(c, AGENT_ID, p, { channelId: 9, parentMessageId: 1 }, { actorId: 7, channelId: 9, parentMessageId: 1 }, bridge);
    for (const t of tools) allNames.add(t.name);
  }

  // 라벨이 없으면 AI 채팅에 원래 도구 이름(update_issue 등)이 영어로 그대로 노출된다. 표시 규칙은 웹과 같은 공유 정의.
  it('표시되는 도구 전부에 라벨이 있다', () => {
    const missing = [...allNames].filter((n) => isDisplayableTool(n) && !TOOL_LABELS[n]);
    expect(missing).toEqual([]);
  });

  // 도구 이름 변경·삭제 후 라벨이 남으면 새 이름은 라벨 없이 노출된다 — 죽은 키로 드러나게 한다.
  it('실존하지 않거나 숨김인 도구의 라벨이 없다', () => {
    // WP-3188: 라우터 내장 웹 도구(SDK·opencode 내장)는 우리 도구 목록에 없지만 라벨이 필요해 허용한다.
    const builtinWebTools = new Set(['WebSearch', 'WebFetch', 'websearch', 'webfetch']);
    const stale = Object.keys(TOOL_LABELS).filter((k) => !builtinWebTools.has(k) && (!allNames.has(k) || !isDisplayableTool(k)));
    expect(stale).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 도구 명명 규칙(WP-347) — ai-agent 전용 도구(propose_*·show_*·chat·위임 등)
// ---------------------------------------------------------------------------
describe('ai-agent 전용 도구 명명 규칙 (WP-347)', () => {
  /**
   * 명명 규칙(packages/mcp-tools-shared README "도구 명명 규칙")을 아직 따르지 않는 기존 ai-agent 전용 도구 이름.
   * WP-360 이 새 이름으로 바꿔 지금은 **비어 있다**(같은 장치를 남겨 두어 새 위반을 예외로 가릴 수 있다). 공유 도구 쪽 예외는 mcp-tools-shared tool-naming.test.ts.
   * propose_ 는 유효한 전용 접두이고, 그 뒤의 원 도구명에도 금지 접두(edit_·save_·set_)가 적용된다.
   */
  const LOCAL_NAMING_EXCEPTIONS: string[] = [];

  // 모든 프로필 × 선택 인자 전부를 채워 조건부 도구까지 포함한 전체 도구에서 공유 도구를 뺀 ai-agent 전용 이름.
  const c = client();
  const bridge: HostBridge = { onProposal: () => {}, onSubmitResponse: () => {}, onUnassignResult: () => {} };
  const sharedNames = new Set(buildSharedTools(c.sc).map((t) => t.name));
  const localNames = new Set<string>();
  for (const p of CORE_PROFILES) {
    const tools = buildTools(c, AGENT_ID, p, { channelId: 9, parentMessageId: 1 }, { actorId: 7, channelId: 9, parentMessageId: 1 }, bridge);
    for (const t of tools) if (!sharedNames.has(t.name)) localNames.add(t.name);
  }

  it('예외 목록 밖의 ai-agent 전용 도구 이름은 규칙(snake_case·46자 이하·edit_/save_/set_ 금지)을 지킨다', () => {
    const violations = [...localNames]
      .filter((n) => !LOCAL_NAMING_EXCEPTIONS.includes(n))
      .map((n) => ({ name: n, violations: toolNameViolations(n, AGENT_TOOL_NAME_MAX_LENGTH) }))
      .filter((v) => v.violations.length > 0);
    expect(violations).toEqual([]);
  });

  // 이름을 바꾸고 예외 항목을 지우지 않으면 같은 옛 이름이 다시 생겨도 가려진다.
  it('예외 목록의 이름은 모두 실제 ai-agent 전용 도구다(바뀐 이름이 남아 있으면 실패)', () => {
    const stale = LOCAL_NAMING_EXCEPTIONS.filter((n) => !localNames.has(n));
    expect(stale).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// WP-234: 메인 AI 채팅 첨부 읽기 — assistant 전용, 실행 세션 바인딩(8번째 인자)
// ---------------------------------------------------------------------------
describe('read_chat_attachment 프로필·바인딩 (WP-234)', () => {
  const SID = '3f1c2a4e-8b7d-4c1e-9f2a-6d5b4c3a2e1f';

  it('assistant 기본(바인딩 없음) → 도구는 있으나 호출 시 오류, API 미호출', async () => {
    const c = client();
    await expect(find(buildTools(c, AGENT_ID, 'assistant'), 'read_chat_attachment').handler({ fileId: 1 }))
      .rejects.toThrow(/메인 AI 채팅/);
    expect(c.listHomeSessionAttachments).not.toHaveBeenCalled();
  });

  it('8번째 인자 homeSessionId 로 묶이면 그 세션 목록을 요청자 id 로 조회', async () => {
    const c = client();
    vi.mocked(c.listHomeSessionAttachments).mockResolvedValue([]);
    const t = find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, undefined, undefined, SID), 'read_chat_attachment');
    await expect(t.handler({ fileId: 1 })).rejects.toThrow(/이 대화의 첨부가 아닙니다/);
    expect(c.listHomeSessionAttachments).toHaveBeenCalledWith(AGENT_ID, SID);
  });

  it.each(['issue', 'chat', 'home', 'messaging'] as McpProfile[])('%s 프로필에는 없다', (p) => {
    expect(buildTools(client(), AGENT_ID, p).map((t) => t.name)).not.toContain('read_chat_attachment');
  });
});

// ---------------------------------------------------------------------------
// WP-346: 공유 read_file — assistant(요청자 신원)에만. 이슈 챗(chat)은 AGENT 가 프로젝트 비멤버라 스레드 경유 전용 도구를 쓴다.
// ---------------------------------------------------------------------------
describe('read_file 프로필 (WP-346)', () => {
  it('assistant 의 read_file 은 공유 정의를 요청자 신원 클라이언트(toolClient)로 실행한다', async () => {
    const c = client();
    const t = find(buildTools(c, AGENT_ID, 'assistant'), 'read_file');
    expect(t.annotations).toMatchObject({ readOnlyHint: true });
    await t.handler({ source: 'drive', driveFileId: 9 });
    expect(c.toolClient).toHaveBeenCalledWith(AGENT_ID);
    expect(c.sc.readDriveFileText).toHaveBeenCalledWith(9, { offset: undefined, limit: 12000 });
  });

  it.each(['issue', 'chat', 'home', 'messaging'] as McpProfile[])('%s 프로필에는 없다', (p) => {
    expect(buildTools(client(), AGENT_ID, p).map((t) => t.name)).not.toContain('read_file');
  });

  // WP-392: 서버 AI 에는 get_issue_chat 이 없으므로 그 도구를 가리키는 issue_chat 안내를 싣지 않는다.
  it('read_file 설명에 get_issue_chat 을 가리키는 issue_chat 안내가 없다', () => {
    const t = find(buildTools(client(), AGENT_ID, 'assistant'), 'read_file');
    expect(t.description).not.toContain('issue_chat');
    expect(t.description).not.toContain('get_issue_chat');
  });

  // WP-250: 이미지를 볼 수 없는 모델에는 페이지 보기 인자(pages)를 보이지 않는다 — 실행 쪽(imageInput)이 고른다.
  it('imageInput false 면 read_file 스키마에 pages 가 없고, true(또는 미지정)면 있다', () => {
    const props = (imageInput?: boolean) => {
      const t = find(buildTools(client(), AGENT_ID, 'assistant', undefined, undefined, undefined, undefined, undefined, imageInput), 'read_file');
      return Object.keys((z.toJSONSchema(t.inputSchema) as { properties: Record<string, unknown> }).properties);
    };
    expect(props(false)).not.toContain('pages');
    expect(props(true)).toContain('pages');
    expect(props()).toContain('pages');
  });

  it('옛 이름 read_attachment_text 는 어느 프로필에도 없다(read_chat_thread_attachment 로 바뀜)', () => {
    for (const p of CORE_PROFILES) {
      expect(buildTools(client(), AGENT_ID, p).map((t) => t.name)).not.toContain('read_attachment_text');
    }
  });
});

// ---------------------------------------------------------------------------
// ai-agent 전용 이슈 도구
// ---------------------------------------------------------------------------
describe('unassign_self', () => {
  it('unassign_self → client.unassignSelf(agentId, key)', async () => {
    const c = client();
    expect(await find(buildTools(c, AGENT_ID), 'unassign_self').handler({ issueKey: 'WP-1' })).toBe('ok');
    expect(c.unassignSelf).toHaveBeenCalledWith(AGENT_ID, 'WP-1');
  });

  it('unassign_self 실패(브리지 없음) → 고정 안내 문구 + 에러 사이드카 기록(#378)', async () => {
    const c = client();
    vi.mocked(c.unassignSelf).mockRejectedValue(new Error('status code 405'));
    await withSidecar(async (sidecar) => {
      const out = await find(buildTools(c, AGENT_ID), 'unassign_self').handler({ issueKey: 'WP-1' });
      expect(out).toContain('담당자 해제 요청을 처리하지 못했습니다');
      expect(out).not.toContain('405'); // raw HTTP 오류는 사용자 문구에 노출하지 않는다
      const written = JSON.parse(readFileSync(sidecar, 'utf8'));
      expect(written.error).toContain('405');
      expect(written.canonical).toBe(out);
    }, 'WORKPLACE_UNASSIGN_ERROR_PATH');
  });
});

// ---------------------------------------------------------------------------
// chat 프로필
// ---------------------------------------------------------------------------
describe('chat 도구', () => {
  it('add_chat_message → client.addChatMessage(agentId, threadId, body)', async () => {
    const c = client();
    await find(buildTools(c, AGENT_ID, 'chat'), 'add_chat_message').handler({ threadId: 5, body: '답변' });
    expect(c.addChatMessage).toHaveBeenCalledWith(AGENT_ID, 5, '답변');
  });

  // #433: 같은 run(같은 buildTools 인스턴스) 안에서 2번째 호출은 API 를 부르지 않는다.
  it('add_chat_message 2번째 호출 → API 미호출 + 차단 메시지 반환', async () => {
    const c = client();
    const t = find(buildTools(c, AGENT_ID, 'chat'), 'add_chat_message');
    expect(await t.handler({ threadId: 5, body: '첫 답변' })).toBe('ok');
    expect(await t.handler({ threadId: 5, body: '두 번째 답변' })).toContain('이미');
    expect(c.addChatMessage).toHaveBeenCalledTimes(1);
  });

  it('read_chat_thread_attachment(threadId) → readChatAttachmentText(agentId, threadId, fileId, offset, limit)', async () => {
    const c = client();
    vi.mocked(c.readChatAttachmentText).mockResolvedValue({
      fileId: 3, status: 'READY', offset: 0, totalChars: 2, truncated: false, nextOffset: null, text: '본문', reasonCode: null, reason: null,
    });
    const out = await find(buildTools(c, AGENT_ID, 'chat'), 'read_chat_thread_attachment').handler({ threadId: 5, fileId: 3, offset: 0, limit: 100 });
    expect(c.readChatAttachmentText).toHaveBeenCalledWith(AGENT_ID, 5, 3, 0, 100);
    expect(JSON.parse(out as string).text).toBe('본문');
  });

  it('read_chat_thread_attachment(threadId) → offset 생략 시 undefined·limit 생략 시 12000', async () => {
    const c = client();
    vi.mocked(c.readChatAttachmentText).mockResolvedValue({ fileId: 8, status: 'PENDING' } as never);
    await find(buildTools(c, AGENT_ID, 'chat'), 'read_chat_thread_attachment').handler({ threadId: 5, fileId: 8 });
    expect(c.readChatAttachmentText).toHaveBeenCalledWith(AGENT_ID, 5, 8, undefined, 12000);
  });

  it('read_chat_thread_attachment: 안 쓰는 인자를 null 로 보내도 미지정으로 처리', async () => {
    const c = client();
    vi.mocked(c.readChatAttachmentText).mockResolvedValue({ fileId: 3, status: 'PENDING' } as never);
    await find(buildTools(c, AGENT_ID, 'chat'), 'read_chat_thread_attachment')
      .handler({ threadId: 5, fileId: 3, offset: null, limit: null });
    expect(c.readChatAttachmentText).toHaveBeenCalledWith(AGENT_ID, 5, 3, undefined, 12000);
  });

  it('read_chat_thread_attachment: threadId 없으면 오류, API 미호출', async () => {
    const c = client();
    const t = find(buildTools(c, AGENT_ID, 'chat'), 'read_chat_thread_attachment');
    await expect(t.handler({ fileId: 3 })).rejects.toThrow();
    expect(c.readChatAttachmentText).not.toHaveBeenCalled();
  });

  it('read_chat_thread_attachment: limit 은 1..32000', async () => {
    const t = find(buildTools(client(), AGENT_ID, 'chat'), 'read_chat_thread_attachment');
    await expect(t.handler({ threadId: 5, fileId: 3, limit: 32001 })).rejects.toThrow();
    await expect(t.handler({ threadId: 5, fileId: 3, limit: 0 })).rejects.toThrow();
  });

  // WP-250: 이슈 챗 첨부 — PDF pages·이미지(늘 변환본).
  describe('read_chat_thread_attachment pages·이미지', () => {
    const png = { data: Buffer.from('PNGDATA'), mimeType: 'image/png' };
    const chatTool = (c: WorkplaceApiClient, imageInput?: boolean, bound = 5) =>
      find(buildTools(c, AGENT_ID, 'chat', undefined, undefined, undefined, bound, undefined, imageInput), 'read_chat_thread_attachment');
    const meta = (fileId: number, mimeType: string, sizeBytes = 1000) => ({ fileId, originalName: `f${fileId}`, mimeType, sizeBytes });

    it('pages:[1] → viewChatAttachment(agentId, threadId, fileId, 1) 이미지 블록, 텍스트·목록 조회 없음', async () => {
      const c = client();
      vi.mocked(c.viewChatAttachment).mockResolvedValue({ ...png, pageCount: 4 });
      const out = (await chatTool(c).handler({ threadId: 5, fileId: 3, pages: [1] })) as Array<{ type: string; text?: string }>;
      expect(c.viewChatAttachment).toHaveBeenCalledWith(AGENT_ID, 5, 3, 1);
      // 마지막 text 는 본 내용을 글로 적어 두라는 안내(PAGES_NOTE_HINT) — 압축되면 이미지는 빠진다.
      expect(out.map((b) => b.type)).toEqual(['text', 'image', 'text']);
      expect(out[0].text).toContain('1쪽(전체 4쪽)');
      expect(c.readChatAttachmentText).not.toHaveBeenCalled();
      expect(c.listThreadIssueAttachments).not.toHaveBeenCalled();
    });

    it('다른 threadId 는 pages 가 있어도 /view 호출 전에 거부', async () => {
      const c = client();
      await expect(chatTool(c).handler({ threadId: 6, fileId: 3, pages: [1] })).rejects.toThrow(/스레드만 사용할 수 있습니다/);
      expect(c.viewChatAttachment).not.toHaveBeenCalled();
    });

    it('pages 오류는 던지지 않고 사유를 text 로', async () => {
      const c = client();
      vi.mocked(c.viewChatAttachment).mockRejectedValue(Object.assign(new Error('x'), { response: { status: 400, data: { message: '이 PDF 는 2쪽입니다.' } } }));
      expect(await chatTool(c).handler({ threadId: 5, fileId: 3, pages: [9] })).toContain('이 PDF 는 2쪽입니다.');
    });

    // 서버가 이미지로 건너뛴 파일(SKIPPED·IMAGE)·추출 행이 없는 파일(NONE)의 텍스트 구간 응답.
    const imageSlice = (fileId: number, over: Record<string, unknown> = {}) =>
      ({ fileId, status: 'SKIPPED', offset: 0, totalChars: null, truncated: false, nextOffset: null, text: null, reasonCode: 'IMAGE', reason: '이미지', ...over }) as never;

    // 보낼 수 있는 원본(jpeg·png)이어도 변환본을 준다 — 원본 해상도 그대로면 한 요청에 이미지가 20장을 넘을 때 Anthropic API 가 긴 변 2000px 초과
    // 이미지를 거절한다(변환본은 긴 변 1568px 이하). 메타는 추출 행이 없는 파일(NONE)이 이미지인지 알려고만 찾는다.
    it('이슈 첨부 이미지(jpeg) → 글자 먼저 읽고 이미지로 건너뛰면 메타 조회 없이 변환본(/view), 원본은 받지 않는다', async () => {
      const c = client();
      vi.mocked(c.readChatAttachmentText).mockResolvedValue(imageSlice(7));
      vi.mocked(c.viewChatAttachment).mockResolvedValue({ data: Buffer.from('JPG'), mimeType: 'image/jpeg' });
      const out = (await chatTool(c).handler({ threadId: 5, fileId: 7 })) as Array<{ type: string; mimeType?: string; text?: string }>;
      expect(c.readChatAttachmentText).toHaveBeenCalledTimes(1);
      expect(c.viewChatAttachment).toHaveBeenCalledWith(AGENT_ID, 5, 7);
      expect(c.downloadThreadIssueAttachment).not.toHaveBeenCalled();
      expect(c.listThreadIssueAttachments).not.toHaveBeenCalled();
      expect(out[0].text).toContain('fileId 7');
      expect(out[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    });

    it('챗 메시지 첨부 이미지(png) → 변환본(/view), 원본은 받지 않는다', async () => {
      const c = client();
      vi.mocked(c.readChatAttachmentText).mockResolvedValue(imageSlice(8));
      vi.mocked(c.getChatMessages).mockResolvedValue([
        { id: 11, authorName: 'A', authorKind: 'HUMAN', body: '', createdAt: 't', deleted: false, attachments: [{ ...meta(8, 'image/png'), messageId: 11 }] },
      ]);
      vi.mocked(c.viewChatAttachment).mockResolvedValue(png);
      const out = (await chatTool(c).handler({ threadId: 5, fileId: 8 })) as Array<{ type: string }>;
      expect(c.viewChatAttachment).toHaveBeenCalledWith(AGENT_ID, 5, 8);
      expect(c.downloadChatAttachment).not.toHaveBeenCalled();
      expect(out[1].type).toBe('image');
    });

    it('이슈 첨부 HEIC → viewChatAttachment 변환본(page 없이)', async () => {
      const c = client();
      vi.mocked(c.readChatAttachmentText).mockResolvedValue(imageSlice(7, { status: 'NONE', reasonCode: null, reason: null }));
      vi.mocked(c.listThreadIssueAttachments).mockResolvedValue([meta(7, 'image/heic') as never]);
      vi.mocked(c.viewChatAttachment).mockResolvedValue({ data: Buffer.from('JPG'), mimeType: 'image/jpeg' });
      const out = (await chatTool(c).handler({ threadId: 5, fileId: 7 })) as Array<{ type: string; mimeType?: string }>;
      expect(c.downloadThreadIssueAttachment).not.toHaveBeenCalled();
      expect(c.viewChatAttachment).toHaveBeenCalledWith(AGENT_ID, 5, 7);
      expect(out[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    });

    it('챗 메시지 첨부 HEIC → viewChatAttachment 변환본', async () => {
      const c = client();
      vi.mocked(c.readChatAttachmentText).mockResolvedValue(imageSlice(9));
      vi.mocked(c.getChatMessages).mockResolvedValue([
        { id: 12, authorName: 'A', authorKind: 'HUMAN', body: '', createdAt: 't', deleted: false, attachments: [{ ...meta(9, 'image/heic'), messageId: 12 }] },
      ]);
      vi.mocked(c.viewChatAttachment).mockResolvedValue({ data: Buffer.from('JPG'), mimeType: 'image/jpeg' });
      const out = (await chatTool(c).handler({ threadId: 5, fileId: 9 })) as Array<{ type: string; mimeType?: string }>;
      expect(c.downloadChatAttachment).not.toHaveBeenCalled();
      expect(c.viewChatAttachment).toHaveBeenCalledWith(AGENT_ID, 5, 9);
      expect(out[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    });

    it('이슈 첨부 목록 조회가 실패하고 메시지 창 밖이어도(메타 없음) 변환본(/view)으로 이미지를 준다', async () => {
      const c = client();
      vi.mocked(c.readChatAttachmentText).mockResolvedValue(imageSlice(7));
      vi.mocked(c.listThreadIssueAttachments).mockRejectedValue(new Error('403'));
      vi.mocked(c.getChatMessages).mockRejectedValue(new Error('500'));
      vi.mocked(c.viewChatAttachment).mockResolvedValue({ data: Buffer.from('JPG'), mimeType: 'image/jpeg' });
      const out = (await chatTool(c).handler({ threadId: 5, fileId: 7 })) as Array<{ type: string; mimeType?: string }>;
      expect(c.viewChatAttachment).toHaveBeenCalledWith(AGENT_ID, 5, 7);
      expect(c.downloadThreadIssueAttachment).not.toHaveBeenCalled();
      expect(c.downloadChatAttachment).not.toHaveBeenCalled();
      expect(out[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    });

    it('메타가 문서(image 아님)인 NONE 파일 → 슬라이스 JSON 그대로(이미지 호출 없음)', async () => {
      const c = client();
      vi.mocked(c.readChatAttachmentText).mockResolvedValue(imageSlice(7, { status: 'NONE', reasonCode: null, reason: null }));
      vi.mocked(c.listThreadIssueAttachments).mockResolvedValue([meta(7, 'application/zip') as never]);
      expect(JSON.parse((await chatTool(c).handler({ threadId: 5, fileId: 7 })) as string).status).toBe('NONE');
      expect(c.viewChatAttachment).not.toHaveBeenCalled();
    });

    // 형식 미지원(UNSUPPORTED_TYPE)은 이미지 후보가 아니다 — 옛 octet-stream 사진은 V174 가 데이터에서 IMAGE 로 바로잡았다(WP-250).
    it('형식 미지원으로 건너뛴 파일 → 메타를 찾지 않고 슬라이스 그대로', async () => {
      const c = client();
      vi.mocked(c.readChatAttachmentText).mockResolvedValue(
        imageSlice(7, { reasonCode: 'UNSUPPORTED_TYPE', reason: '이 형식은 텍스트 추출을 지원하지 않습니다.' }),
      );
      expect(JSON.parse((await chatTool(c).handler({ threadId: 5, fileId: 7 })) as string).reasonCode).toBe('UNSUPPORTED_TYPE');
      expect(c.listThreadIssueAttachments).not.toHaveBeenCalled();
      expect(c.viewChatAttachment).not.toHaveBeenCalled();
    });

    it('문서(PDF) → 기존 텍스트 경로, 이미지 호출 없음. 쪽수가 있으면 pages 안내 note', async () => {
      const c = client();
      vi.mocked(c.listThreadIssueAttachments).mockResolvedValue([meta(7, 'application/pdf') as never]);
      vi.mocked(c.readChatAttachmentText).mockResolvedValue({
        fileId: 7, status: 'READY', offset: 0, totalChars: 2, truncated: false, nextOffset: null, text: '본문', reasonCode: null, reason: null, pageCount: 3,
      });
      const out = JSON.parse((await chatTool(c).handler({ threadId: 5, fileId: 7 })) as string);
      expect(out).toMatchObject({ text: '본문' });
      expect(out.note).toContain('pages');
      expect(c.viewChatAttachment).not.toHaveBeenCalled();
      // 글자 먼저 — READY 문서는 목록 조회 없이 한 번에 끝난다.
      expect(c.listThreadIssueAttachments).not.toHaveBeenCalled();
      expect(c.getChatMessages).not.toHaveBeenCalled();
    });

    it('스캔 PDF(SKIPPED) → 스캔 안내 note, imageInput false 면 모델 전환 안내', async () => {
      const slice = { fileId: 7, status: 'SKIPPED', offset: 0, totalChars: null, truncated: false, nextOffset: null, text: null, reasonCode: 'SCANNED_PDF', reason: '스캔', pageCount: 5 } as const;
      const c = client();
      vi.mocked(c.readChatAttachmentText).mockResolvedValue(slice);
      expect(JSON.parse((await chatTool(c).handler({ threadId: 5, fileId: 7 })) as string).note).toContain('스캔 PDF(5쪽)');
      expect(JSON.parse((await chatTool(c, false).handler({ threadId: 5, fileId: 7 })) as string).note).toContain('이미지를 볼 수 있는 모델');
    });

    it('imageInput false 면 스키마·설명에 pages 없음, true(또는 미지정)면 있다', () => {
      const c = client();
      const keys = (t: ReturnType<typeof chatTool>) => Object.keys((z.toJSONSchema(t.inputSchema) as { properties: Record<string, unknown> }).properties);
      expect(keys(chatTool(c, false))).not.toContain('pages');
      expect(chatTool(c, false).description).not.toContain('pages');
      expect(keys(chatTool(c, true))).toContain('pages');
      expect(chatTool(c).description).toContain('pages');
    });
  });

  // WP-244: 실행 스레드 바인딩 — chatThreadId 가 있으면 다른 threadId 는 API 호출 전에 거부한다.
  describe('실행 스레드 바인딩(chatThreadId)', () => {
    const bound = (c: WorkplaceApiClient) => buildTools(c, AGENT_ID, 'chat', undefined, undefined, undefined, 5);

    it('다른 threadId 의 read_chat_thread_attachment·list_chat_messages·add_chat_message 는 한국어 오류, API 미호출', async () => {
      const c = client();
      const tools = bound(c);
      await expect(find(tools, 'read_chat_thread_attachment').handler({ threadId: 6, fileId: 3 })).rejects.toThrow(/스레드만 사용할 수 있습니다/);
      await expect(find(tools, 'list_chat_messages').handler({ threadId: 6 })).rejects.toThrow(/스레드만 사용할 수 있습니다/);
      await expect(find(tools, 'add_chat_message').handler({ threadId: 6, body: 'x' })).rejects.toThrow(/스레드만 사용할 수 있습니다/);
      expect(c.readChatAttachmentText).not.toHaveBeenCalled();
      expect(c.getChatMessages).not.toHaveBeenCalled();
      expect(c.addChatMessage).not.toHaveBeenCalled();
    });

    it('다른 스레드로의 add_chat_message 거부는 1회 가드를 소모하지 않는다', async () => {
      const c = client();
      const t = find(bound(c), 'add_chat_message');
      await expect(t.handler({ threadId: 6, body: 'x' })).rejects.toThrow();
      expect(await t.handler({ threadId: 5, body: '답변' })).toBe('ok');
      expect(c.addChatMessage).toHaveBeenCalledWith(AGENT_ID, 5, '답변');
    });

    it('바인딩된 threadId 는 그대로 동작', async () => {
      const c = client();
      vi.mocked(c.readChatAttachmentText).mockResolvedValue({ fileId: 3, status: 'PENDING' } as never);
      await find(bound(c), 'read_chat_thread_attachment').handler({ threadId: 5, fileId: 3 });
      await find(bound(c), 'list_chat_messages').handler({ threadId: 5 });
      expect(c.readChatAttachmentText).toHaveBeenCalledWith(AGENT_ID, 5, 3, undefined, 12000);
      expect(c.getChatMessages).toHaveBeenCalledWith(AGENT_ID, 5, 50);
    });
  });

  it('list_chat_messages 의 잠긴 드라이브 링크는 {locked, name} 뿐이다(WP-3317)', async () => {
    const c = client();
    vi.mocked(c.getChatMessages).mockResolvedValue([
      { id: 1, authorName: 'A', body: 'hi', driveLinks: [{ locked: true, linkId: 3, createdById: 77, createdAt: 't' }] },
    ] as never);
    const out = await find(buildTools(c, AGENT_ID, 'chat'), 'list_chat_messages').handler({ threadId: 5 });
    expect(JSON.parse(out as string)[0].driveLinks).toEqual([{ locked: true, name: '볼 권한이 없는 파일' }]);
  });

  it('list_chat_messages → client.getChatMessages(agentId, threadId, 50)', async () => {
    const c = client();
    vi.mocked(c.getChatMessages).mockResolvedValue([
      { id: 1, authorId: 77, authorName: 'A', authorKind: 'HUMAN', body: 'hi', createdAt: 't', deleted: false },
    ]);
    const out = await find(buildTools(c, AGENT_ID, 'chat'), 'list_chat_messages').handler({ threadId: 5 });
    expect(c.getChatMessages).toHaveBeenCalledWith(AGENT_ID, 5, 50);
    expect(out).toContain('hi');
    // 숫자 사용자 ID(authorId)는 출력에 없다(#833, WP-353). 이름·종류는 남는다.
    expect(out).not.toContain('authorId');
    expect(out).not.toContain('77');
    expect(JSON.parse(String(out))[0]).toMatchObject({ id: 1, authorName: 'A', authorKind: 'HUMAN' });
  });
});

// ---------------------------------------------------------------------------
// 메시징: 스레드 바인딩 배선 + 채널 탐색
// ---------------------------------------------------------------------------
describe('threadBinding — add_channel_message 스레드 mirror', () => {
  it('바인딩 채널이면 sc.addChannelMessage 3번째 인자로 parentMessageId 를 넘긴다', async () => {
    const c = client();
    await find(buildTools(c, 2, 'messaging', { channelId: 9, parentMessageId: 210 }), 'add_channel_message').handler({
      channelId: 9,
      body: '답',
    });
    expect(c.sc.addChannelMessage).toHaveBeenCalledWith(9, '답', 210, NO_ATTACHMENTS);
  });

  it('다른 채널이면 parentMessageId 없이(인라인) 넘긴다', async () => {
    const c = client();
    await find(buildTools(c, 2, 'messaging', { channelId: 9, parentMessageId: 210 }), 'add_channel_message').handler({
      channelId: 5,
      body: '딴채널',
    });
    expect(c.sc.addChannelMessage).toHaveBeenCalledWith(5, '딴채널', undefined, NO_ATTACHMENTS);
  });

  it('바인딩이 없으면 항상 인라인이다', async () => {
    const c = client();
    await find(buildTools(c, 2, 'messaging'), 'add_channel_message').handler({ channelId: 9, body: '답' });
    expect(c.sc.addChannelMessage).toHaveBeenCalledWith(9, '답', undefined, NO_ATTACHMENTS);
  });
});

// WP-423: 첨부(fileIds·driveFileIds)는 요청자 신원(assistant)에만 — 에이전트 신원(messaging)의 add_channel_message 는 첨부 없이.
describe('WP-423 add_channel_message 첨부는 요청자 신원에만', () => {
  const shapeKeys = (t: { inputSchema: unknown }) => Object.keys((t.inputSchema as z.ZodObject<z.ZodRawShape>).shape);

  it('messaging 프로필: 입력·설명에 첨부가 없고, 들어와도 버린 채 보낸다', async () => {
    const c = client();
    const t = find(buildTools(c, 2, 'messaging'), 'add_channel_message');
    expect(shapeKeys(t)).not.toContain('fileIds');
    expect(shapeKeys(t)).not.toContain('driveFileIds');
    expect(t.description).not.toContain('fileIds');
    await t.handler({ channelId: 9, body: '답', fileIds: [11], driveFileIds: [5] });
    expect(c.sc.addChannelMessage).toHaveBeenCalledWith(9, '답', undefined, NO_ATTACHMENTS);
  });

  it('messaging 프로필: 첨부만 있고 본문이 없으면 보내지 않는다', async () => {
    const c = client();
    const t = find(buildTools(c, 2, 'messaging'), 'add_channel_message');
    await expect(t.handler({ channelId: 9, fileIds: [11] })).rejects.toThrow('본문');
    await expect(t.handler({ channelId: 9, body: '  ' })).rejects.toThrow('본문');
    expect(c.sc.addChannelMessage).not.toHaveBeenCalled();
  });

  it('assistant 프로필: 첨부 입력을 그대로 두고 서버에 싣는다', async () => {
    const c = client();
    const t = find(buildTools(c, 2, 'assistant'), 'add_channel_message');
    expect(shapeKeys(t)).toEqual(expect.arrayContaining(['fileIds', 'driveFileIds']));
    await t.handler({ channelId: 9, body: '첨부', fileIds: [11], driveFileIds: [5] });
    expect(c.sc.addChannelMessage).toHaveBeenCalledWith(9, '첨부', undefined, { fileIds: [11], driveFileIds: [5] });
  });
});

describe('list_channels q — 공개 채널 탐색 (#350, WP-355)', () => {
  // WP-343: 공유 도구로 이동 — 핸들러 동작은 공유 패키지 테스트가, 여기서는 에이전트 신원(toolClient(agentId))으로 실행되는지만 본다.
  // WP-355: 옛 discover_channels 는 list_channels 의 q 옵션으로 접혔다.
  it('공유 도구로 에이전트 신원(toolClient(agentId))의 discoverChannels 를 호출하고 같은 {items,total} 형태로 반환한다', async () => {
    const c = client();
    vi.mocked(c.sc.discoverChannels).mockResolvedValue([{ id: 3, name: '공지', kind: 'PUBLIC' }]);
    const out = await find(buildTools(c, AGENT_ID, 'messaging'), 'list_channels').handler({ q: '공지' });
    expect(c.toolClient).toHaveBeenCalledWith(AGENT_ID);
    expect(c.sc.discoverChannels).toHaveBeenCalledWith('공지');
    // WP-353: 채널은 어디서나 channelId 로 가리킨다.
    expect(JSON.parse(out as string)).toEqual({ items: [{ channelId: 3, name: '공지', kind: 'PUBLIC' }], total: 1 });
  });
  it('discover_channels 는 더 이상 도구가 아니다', () => {
    for (const p of ['messaging', 'assistant'] as const) {
      expect(buildTools(client(), AGENT_ID, p).map((t) => t.name)).not.toContain('discover_channels');
    }
  });
});

// ---------------------------------------------------------------------------
// messaging 위임(L3) — propose_create_issue / propose_create_event
// ---------------------------------------------------------------------------
describe('messaging 위임 — propose_create_issue', () => {
  it('delegationContext 의 위임자/채널/parent 와 projectKey 를 스탬프하고 add_channel_message 는 호출하지 않는다', async () => {
    const c = client();
    const t = find(buildTools(c, 2, 'messaging', undefined, { actorId: 7, channelId: 9, parentMessageId: 100 }), 'propose_create_issue');
    const out = await t.handler({ title: '로그인 버그', body: '상세', priority: 'HIGH', projectKey: 'DESIGN' });
    expect(c.proposeCreateIssue).toHaveBeenCalledWith(2, 9, {
      title: '로그인 버그',
      body: '상세',
      priority: 'HIGH',
      proposedByUserId: 7,
      parentMessageId: 100,
      projectKey: 'DESIGN',
    });
    expect(c.sc.addChannelMessage).not.toHaveBeenCalled();
    expect(out).toBe('제안 카드를 올렸습니다. 위임자의 승인을 기다립니다.');
  });

  // WP-885: 제안 본문은 이슈 본문이 된다 — API 이슈 본문 상한(5만자)과 같게 입력에서 먼저 막는다.
  it('제안 본문은 5만자까지 허용, 넘으면 거절', () => {
    const t = find(buildTools(client(), 2, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_issue');
    expect(t.inputSchema.safeParse({ title: 'A', body: '가'.repeat(50000) }).success).toBe(true);
    expect(t.inputSchema.safeParse({ title: 'A', body: '가'.repeat(50001) }).success).toBe(false);
  });

  it('성공 후 재호출은 차단된다(guard)', async () => {
    const c = client();
    const t = find(buildTools(c, 2, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_issue');
    await t.handler({ title: 'A' });
    expect(await t.handler({ title: 'A' })).toContain('이미');
    expect(c.proposeCreateIssue).toHaveBeenCalledTimes(1);
  });

  it('첫 호출 실패 시 오류 문자열 반환 + guard 미설정 — 재시도 시 client 재호출', async () => {
    const c = client();
    vi.mocked(c.proposeCreateIssue).mockRejectedValueOnce(new Error('서버 500')).mockResolvedValueOnce(undefined);
    const t = find(buildTools(c, 3, 'messaging', undefined, { actorId: 5, channelId: 11 }), 'propose_create_issue');
    const first = await t.handler({ title: '버그 보고', priority: 'HIGH' });
    expect(first).toContain('실패');
    expect(first).toContain('서버 500');
    expect(await t.handler({ title: '버그 보고', priority: 'HIGH' })).toBe('제안 카드를 올렸습니다. 위임자의 승인을 기다립니다.');
    expect(c.proposeCreateIssue).toHaveBeenCalledTimes(2);
  });
});

describe('messaging 위임 — propose_create_event', () => {
  const args = { title: '스프린트 리뷰', summary: '7/5 리뷰', startsAt: '2026-07-05T14:00:00+09:00', endsAt: '2026-07-05T15:00:00+09:00' };

  it('위임자/채널을 스탬프해 client.proposeCreateEvent 를 호출한다', async () => {
    const c = client();
    const t = find(buildTools(c, 42, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_event');
    expect(await t.handler(args)).toContain('일정 제안 카드를 올렸습니다');
    expect(c.proposeCreateEvent).toHaveBeenCalledWith(
      42,
      9,
      expect.objectContaining({ title: '스프린트 리뷰', startsAt: args.startsAt, endsAt: args.endsAt, proposedByUserId: 7 }),
    );
  });

  it('showAs 를 카드 본문(client.proposeCreateEvent)에 싣고, 다섯 값 밖이면 거절한다 (WP-2928)', async () => {
    const c = client();
    const t = find(buildTools(c, 42, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_event');
    await t.handler({ ...args, showAs: 'workingElsewhere' });
    expect(c.proposeCreateEvent).toHaveBeenCalledWith(42, 9, expect.objectContaining({ showAs: 'workingElsewhere' }));
    // 한 번 올리면 같은 실행에서는 다시 올리지 않으므로(guard) 거절 확인은 새 도구로 한다.
    const fresh = find(buildTools(client(), 42, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_event');
    await expect(fresh.handler({ ...args, showAs: 'away' })).rejects.toThrow();
  });

  it('#852: attendees(username) 를 attendeeUserIds 로 해석해 넘기고, 확정 못 하면 카드를 만들지 않는다', async () => {
    const c = client();
    c.sc.searchMembers.mockImplementation(async ({ search }: { search?: string }) =>
      search === 'minsu' ? [{ userId: 5, username: 'minsu', name: '김민수', active: true }] : [],
    );
    const t = find(buildTools(c, 42, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_event');
    expect(await t.handler({ ...args, attendees: ['ghost'] })).toContain('찾을 수 없는 username: ghost');
    expect(c.proposeCreateEvent).not.toHaveBeenCalled();
    await t.handler({ ...args, attendees: ['minsu'] });
    expect(c.proposeCreateEvent).toHaveBeenCalledWith(42, 9, expect.objectContaining({ attendeeUserIds: [5] }));
  });

  it('#852: 위임자 본인은 참석자에서 뺀다(서버가 주최자로 자동 포함)', async () => {
    const c = client();
    c.sc.searchMembers.mockImplementation(async ({ search }: { search?: string }) =>
      search === 'me' ? [{ userId: 7, username: 'me', name: '나', active: true }] : [],
    );
    const t = find(buildTools(c, 42, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_event');
    await t.handler({ ...args, attendees: ['me'] });
    expect(c.proposeCreateEvent).toHaveBeenCalledWith(42, 9, expect.objectContaining({ attendeeUserIds: undefined }));
  });

  // #846 회귀: 충돌 조회 헬퍼가 messaging 분기 뒤에 선언돼 TDZ 로 조용히 실패(fail-open)하던 문제.
  it('겹치는 기존 일정을 sc.listEvents 로 조회해 conflicts 로 넘긴다(#395)', async () => {
    const c = client();
    vi.mocked(c.sc.listEvents).mockResolvedValue([
      { id: 5, title: '주간회의', startsAt: '2026-07-05T14:30:00+09:00', endsAt: '2026-07-05T15:30:00+09:00', location: 'x' },
    ]);
    const t = find(buildTools(c, 42, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_event');
    await t.handler(args);
    expect(c.sc.listEvents).toHaveBeenCalledWith(args.startsAt, args.endsAt);
    expect(c.proposeCreateEvent).toHaveBeenCalledWith(
      42,
      9,
      expect.objectContaining({
        conflicts: [{ id: 5, title: '주간회의', startsAt: '2026-07-05T14:30:00+09:00', endsAt: '2026-07-05T15:30:00+09:00' }],
      }),
    );
  });

  it('WP-3170: 참석자 바쁨을 id 없는 conflicts 로 함께 넘긴다', async () => {
    const c = client();
    c.sc.searchMembers.mockImplementation(async ({ search }: { search?: string }) =>
      search === 'minsu' ? [{ userId: 5, username: 'minsu', name: '김민수', active: true }] : [],
    );
    c.sc.getFreeBusy.mockResolvedValue({
      users: [{ userId: 5, username: 'minsu', name: '김민수', busy: [{ start: '2026-07-05T14:30:00+09:00', end: '2026-07-05T15:00:00+09:00', kind: 'BUSY' }] }],
    });
    const t = find(buildTools(c, 42, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_event');
    await t.handler({ ...args, attendees: ['minsu'] });
    expect(c.sc.getFreeBusy).toHaveBeenCalledWith([5], args.startsAt, args.endsAt);
    expect(c.proposeCreateEvent).toHaveBeenCalledWith(
      42,
      9,
      expect.objectContaining({
        conflicts: [{ title: '김민수 바쁨', startsAt: '2026-07-05T14:30:00+09:00', endsAt: '2026-07-05T15:00:00+09:00' }],
      }),
    );
  });

  it('naive datetime 은 +09:00 으로 보정해 넘긴다(#394)', async () => {
    const c = client();
    const t = find(buildTools(c, 42, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_event');
    await t.handler({ ...args, startsAt: '2026-07-05T14:00:00', endsAt: '2026-07-05T15:00:00' });
    expect(c.proposeCreateEvent).toHaveBeenCalledWith(
      42,
      9,
      expect.objectContaining({ startsAt: '2026-07-05T14:00:00+09:00', endsAt: '2026-07-05T15:00:00+09:00' }),
    );
  });

  // #848: 서버가 위임자 권한으로 사전검증해 카드를 거절하면, 그 사유가 툴 결과로 AI 에게 전달되고 재시도가 막히지 않아야 한다.
  it('서버 사전검증 거절(403) 사유를 툴 결과로 돌려주고 재시도를 허용한다 (#848)', async () => {
    const c = client();
    vi.mocked(c.proposeCreateEvent)
      .mockRejectedValueOnce(apiError(403, '필요 권한 없음: calendar:write'))
      .mockResolvedValueOnce(undefined);
    const t = find(buildTools(c, 42, 'messaging', undefined, { actorId: 7, channelId: 9 }), 'propose_create_event');
    await expect(t.handler(args)).resolves.toContain('필요 권한 없음: calendar:write');
    await expect(t.handler(args)).resolves.toContain('일정 제안 카드를 올렸습니다');
    expect(c.proposeCreateEvent).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// propose_* (assistant) — 사이드카·브리지·매핑
// ---------------------------------------------------------------------------
describe('propose_create_event (assistant)', () => {
  const base = { title: '팀 미팅', startsAt: '2026-06-26T01:00:00Z', endsAt: '2026-06-26T02:00:00Z', allDay: false, summary: '6/26 10시 팀 미팅(1시간)' };

  it('실행하지 않고 사이드카에 제안 객체를 쓰고 ack 반환', async () => {
    await withSidecar(async (sidecar) => {
      const ack = await find(buildTools(client(), 7, 'assistant'), 'propose_create_event').handler(base);
      expect(typeof ack).toBe('string');
      const [w] = readLines(sidecar);
      expect(w.actionType).toBe('calendar.create_event');
      expect(w.summary).toBe(base.summary);
      expect(w.params).toMatchObject({ title: '팀 미팅', endsAt: '2026-06-26T02:00:00Z' });
      expect(w.params).not.toHaveProperty('summary');
    });
  });

  it('showAs 를 사이드카 제안 params 에 싣는다 (WP-2928)', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_create_event').handler({ ...base, showAs: 'free' });
      const [w] = readLines(sidecar);
      expect(w.params.showAs).toBe('free');
    });
  });

  // #395: 충돌은 핸들러가 sc.listEvents 로 결정적으로 조회해 제안에 embed 한다.
  it('겹치는 기존 일정이 있으면 conflicts 를 params 에 담고 summary 에 경고를 덧붙인다 (#395)', async () => {
    const c = client();
    c.sc.listEvents.mockResolvedValue([
      { id: 11, title: '기존 회의', description: null, startsAt: '2026-06-26T01:30:00Z', endsAt: '2026-06-26T02:30:00Z', allDay: false },
    ]);
    await withSidecar(async (sidecar) => {
      await find(buildTools(c, 7, 'assistant'), 'propose_create_event').handler(base);
      expect(c.sc.listEvents).toHaveBeenCalledWith('2026-06-26T01:00:00Z', '2026-06-26T02:00:00Z');
      const [w] = readLines(sidecar);
      expect(w.params.conflicts).toEqual([
        { id: 11, title: '기존 회의', startsAt: '2026-06-26T01:30:00Z', endsAt: '2026-06-26T02:30:00Z' },
      ]);
      // 참석자가 없으면 요약 뒤에 충돌 줄 하나만 붙는다.
      expect(w.summary).toBe(`${base.summary}\n[충돌] 같은 시간대에 겹침 1건이 있습니다: 기존 회의`);
    });
  });

  it('같은 제목이 겹치면 summary 에는 한 번만 적고 건수는 그대로 센다 (WP-3170)', async () => {
    const c = client();
    c.sc.listEvents.mockResolvedValue([
      { id: 11, title: '기존 회의', description: null, startsAt: '2026-06-26T01:10:00Z', endsAt: '2026-06-26T01:20:00Z', allDay: false },
      { id: 12, title: '기존 회의', description: null, startsAt: '2026-06-26T01:30:00Z', endsAt: '2026-06-26T01:40:00Z', allDay: false },
    ]);
    await withSidecar(async (sidecar) => {
      await find(buildTools(c, 7, 'assistant'), 'propose_create_event').handler(base);
      const [w] = readLines(sidecar);
      expect(w.summary).toContain('겹침 2건');
      expect(w.summary.split('기존 회의')).toHaveLength(2);
    });
  });

  it('겹치는 일정이 없으면 conflicts 없이 동작한다 (#395)', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_create_event').handler(base);
      const [w] = readLines(sidecar);
      expect(w.summary).toBe(base.summary);
      expect(w.params.conflicts).toBeUndefined();
    });
  });

  it('listEvents 실패 시 fail-open: 충돌 없이 제안을 정상 진행한다 (#395)', async () => {
    const c = client();
    c.sc.listEvents.mockRejectedValue(new Error('network'));
    await withSidecar(async (sidecar) => {
      await find(buildTools(c, 7, 'assistant'), 'propose_create_event').handler(base);
      const [w] = readLines(sidecar);
      expect(w.actionType).toBe('calendar.create_event');
      expect(w.params.conflicts).toBeUndefined();
    });
  });

  // WP-3618: 충돌이 있어도 참석자 줄을 잃지 않고, 요약·참석자·충돌이 각각 한 줄씩 남는다.
  it('참석자와 충돌이 함께 있으면 요약·참석자·충돌을 줄마다 적는다 (WP-3618)', async () => {
    const c = client();
    c.sc.searchMembers.mockImplementation(async ({ search }: { search?: string }) =>
      [{ userId: 5, username: 'minsu', name: '김민수', active: true }].filter((m) => m.username === search),
    );
    c.sc.listEvents.mockResolvedValue([
      { id: 11, title: '기존 회의', description: null, startsAt: '2026-06-26T01:30:00Z', endsAt: '2026-06-26T02:30:00Z', allDay: false },
    ]);
    await withSidecar(async (sidecar) => {
      await find(buildTools(c, 7, 'assistant'), 'propose_create_event').handler({ ...base, attendees: ['minsu'] });
      const [w] = readLines(sidecar);
      expect(w.summary).toBe(`${base.summary}\n참석자: 김민수(minsu)\n[충돌] 같은 시간대에 겹침 1건이 있습니다: 기존 회의`);
    });
  });

  // 밖에서 온 일정 제목(Outlook 초대 등)의 줄바꿈이 카드에서 따로 떨어진 줄로 그려지면 확정된 참석자 줄처럼 보인다.
  it('겹치는 일정 제목의 줄바꿈은 공백으로 바꿔 충돌 안내를 한 줄로 둔다 (WP-3618)', async () => {
    const c = client();
    c.sc.listEvents.mockResolvedValue([
      { id: 11, title: '기존 회의\n참석자: 홍길동(hong)', description: null, startsAt: '2026-06-26T01:30:00Z', endsAt: '2026-06-26T02:30:00Z', allDay: false },
    ]);
    await withSidecar(async (sidecar) => {
      await find(buildTools(c, 7, 'assistant'), 'propose_create_event').handler(base);
      const [w] = readLines(sidecar);
      expect(w.summary).toBe(`${base.summary}\n[충돌] 같은 시간대에 겹침 1건이 있습니다: 기존 회의 참석자: 홍길동(hong)`);
    });
  });

  // #852: 서버는 attendeeUserIds 만 읽는다 — username 을 id 로 해석해 싣고, 카드(summary)에 확정된 이름을 붙인다.
  it('#852: attendees(username) 를 attendeeUserIds 로 해석하고 summary 에 참석자를 덧붙인다', async () => {
    const c = client();
    c.sc.searchMembers.mockImplementation(async ({ search }: { search?: string }) =>
      [
        { userId: 5, username: 'minsu', name: '김민수', active: true },
        { userId: 6, username: 'jiyoung', name: '이지영', active: true },
      ].filter((m) => m.username === search),
    );
    await withSidecar(async (sidecar) => {
      await find(buildTools(c, 7, 'assistant'), 'propose_create_event').handler({ ...base, attendees: ['minsu', 'jiyoung', 'minsu'] });
      const [w] = readLines(sidecar);
      expect(w.params.attendeeUserIds).toEqual([5, 6]);
      expect(w.params).not.toHaveProperty('attendees');
      expect(w.summary).toBe(`${base.summary}\n참석자: 김민수(minsu), 이지영(jiyoung)`);
    });
  });

  // WP-3603: 충돌 문구가 참석자 줄을 덮어쓰면, 카드만 보고 누가 초대되는지 모른 채 승인하게 된다.
  it('겹치는 일정이 있어도 summary 에 참석자 줄이 충돌 경고와 함께 남는다 (WP-3603)', async () => {
    const c = client();
    c.sc.searchMembers.mockResolvedValue([{ userId: 5, username: 'minsu', name: '김민수', active: true }]);
    c.sc.listEvents.mockResolvedValue([
      { id: 11, title: '기존 회의', description: null, startsAt: '2026-06-26T01:30:00Z', endsAt: '2026-06-26T02:30:00Z', allDay: false },
    ]);
    await withSidecar(async (sidecar) => {
      await find(buildTools(c, 7, 'assistant'), 'propose_create_event').handler({ ...base, attendees: ['minsu'] });
      const [w] = readLines(sidecar);
      expect(w.summary).toBe(`${base.summary}\n참석자: 김민수(minsu)\n[충돌] 같은 시간대에 겹침 1건이 있습니다: 기존 회의`);
    });
  });

  it('#852: 찾을 수 없거나 비활성인 참석자는 한 번에 모아 오류로 돌려주고 제안을 만들지 않는다', async () => {
    const c = client();
    c.sc.searchMembers.mockImplementation(async ({ search }: { search?: string }) =>
      search === 'retired' ? [{ userId: 9, username: 'retired', name: '퇴사자', active: false }] : [],
    );
    await withSidecar(async (sidecar) => {
      const out = await find(buildTools(c, 7, 'assistant'), 'propose_create_event').handler({
        ...base,
        attendees: ['kim@example.com', 'retired'],
      });
      expect(out).toContain('찾을 수 없는 username: kim@example.com');
      expect(out).toContain('비활성 계정: retired');
      expect(existsSync(sidecar) ? readLines(sidecar) : []).toHaveLength(0);
    });
  });

  it('#394: naive datetime 에 +09:00 이 보정되고, 오프셋이 있으면 그대로 둔다', async () => {
    await withSidecar(async (sidecar) => {
      const t = find(buildTools(client(), 7, 'assistant'), 'propose_create_event');
      await t.handler({ ...base, startsAt: '2026-06-19T15:00:00', endsAt: '2026-06-19T15:30:00' });
      await t.handler(base);
      const [naive, zoned] = readLines(sidecar);
      expect(naive.params.startsAt).toBe('2026-06-19T15:00:00+09:00');
      expect(naive.params.endsAt).toBe('2026-06-19T15:30:00+09:00');
      expect(zoned.params.startsAt).toBe('2026-06-26T01:00:00Z');
    });
  });
});

describe('propose_update_event / propose_delete_event — eventId → params.id 매핑 (#846)', () => {
  it('propose_update_event 는 eventId 를 실행기 params.id 로 옮겨 사이드카에 쓴다', async () => {
    await withSidecar(async (sidecar) => {
      const ack = await find(buildTools(client(), 7, 'assistant'), 'propose_update_event').handler({
        eventId: 42, title: '팀 미팅 (변경)', startsAt: '2026-07-01T01:00:00Z', endsAt: '2026-07-01T02:00:00Z',
        scope: 'THIS', summary: '#42 팀 미팅 제목 변경',
      });
      expect(typeof ack).toBe('string');
      const [w] = readLines(sidecar);
      expect(w.actionType).toBe('calendar.update_event');
      expect(w.summary).toBe('#42 팀 미팅 제목 변경\n일정: 제목 없음(#42)');
      expect(w.params).toMatchObject({ id: 42, title: '팀 미팅 (변경)', scope: 'THIS' });
      expect(w.params).not.toHaveProperty('eventId');
      expect(w.params.attendees).toBeUndefined();
    });
  });

  // #852: 서버 수정은 참석자를 바꾸지 않으므로 스키마에서 뺐다 — 들어와도 params 에 싣지 않는다(승인해도 반영 안 되는 거짓 약속 방지).
  it('#852: propose_update_event 는 attendees 를 params 에 싣지 않는다', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_update_event').handler({
        eventId: 77, title: '팀 회의', startsAt: '2026-07-01T10:00:00+09:00', endsAt: '2026-07-01T11:00:00+09:00',
        summary: '팀 회의 시간 변경', attendees: ['minsu'],
      });
      const [w] = readLines(sidecar);
      expect(w.params).not.toHaveProperty('attendees');
      expect(w.params.scope).toBe('ALL'); // 기본값
    });
  });

  it('propose_update_event 는 showAs 를 params 에 싣고, 생략하면 싣지 않는다 (WP-2928)', async () => {
    await withSidecar(async (sidecar) => {
      const t = find(buildTools(client(), 7, 'assistant'), 'propose_update_event');
      const common = { eventId: 42, title: '팀 회의', startsAt: '2026-07-01T10:00:00+09:00', endsAt: '2026-07-01T11:00:00+09:00', summary: '#42 표시 형식' };
      await t.handler({ ...common, showAs: 'oof' });
      await t.handler(common);
      const [w1, w2] = readLines(sidecar);
      expect(w1.params.showAs).toBe('oof');
      expect(w2.params).not.toHaveProperty('showAs');
      await expect(t.handler({ ...common, showAs: 'away' })).rejects.toThrow();
    });
  });

  // WP-3351: 반복 끄기는 null 로 보낸다. 서버는 키 없음=기존 반복 유지, null=반복 끄기로 가른다.
  // 그래서 null 은 params 에 그대로 남아야 하고, 생략한 키는 params 에 아예 없어야 한다(undefined 값이 아니라 키 부재).
  it('propose_update_event 는 recurrenceRule null(반복 끄기)을 그대로 싣고, 생략하면 싣지 않는다 (WP-3351)', async () => {
    await withSidecar(async (sidecar) => {
      const t = find(buildTools(client(), 7, 'assistant'), 'propose_update_event');
      const common = { eventId: 42, title: '팀 회의', startsAt: '2026-07-01T10:00:00+09:00', endsAt: '2026-07-01T11:00:00+09:00', summary: '#42 반복 끄기' };
      await t.handler({ ...common, recurrenceRule: null });
      await t.handler(common);
      const [w1, w2] = readLines(sidecar);
      expect(w1.params).toHaveProperty('recurrenceRule', null);
      // 확인 카드 요약에 반복이 꺼진다고 드러난다 — 모델의 요약에 빠져 있어도 승인하는 사람이 안다.
      expect(w1.summary).toBe('#42 반복 끄기 (반복 일정이면 반복이 꺼집니다)\n일정: 제목 없음(#42)');
      expect(w2.summary).toBe('#42 반복 끄기\n일정: 제목 없음(#42)');
      expect(w2.params).not.toHaveProperty('recurrenceRule');
    });
  });

  it('propose_update_event 의 「반복이 꺼집니다」는 시리즈를 바꾸는 범위에만 붙는다 — THIS 에는 붙지 않는다 (WP-3351)', async () => {
    await withSidecar(async (sidecar) => {
      const t = find(buildTools(client(), 7, 'assistant'), 'propose_update_event');
      const common = {
        eventId: 42, title: '팀 회의', startsAt: '2026-07-01T10:00:00+09:00', endsAt: '2026-07-01T11:00:00+09:00',
        occurrenceDate: '2026-07-01T09:00:00+09:00', recurrenceRule: null, summary: '#42 시간 변경',
      };
      for (const scope of ['THIS', 'THIS_AND_FOLLOWING', 'ALL']) await t.handler({ ...common, scope });
      expect(readLines(sidecar).map((w) => w.summary)).toEqual([
        '#42 시간 변경\n일정: 제목 없음(#42)',
        '#42 시간 변경 (반복 일정이면 반복이 꺼집니다)\n일정: 제목 없음(#42)',
        '#42 시간 변경 (반복 일정이면 반복이 꺼집니다)\n일정: 제목 없음(#42)',
      ]);
    });
  });

  it('propose_update_event 는 빈 recurrenceRule 도 「반복 끄기」로 카드에 적는다 — 서버가 null 과 같게 본다 (WP-3351)', async () => {
    await withSidecar(async (sidecar) => {
      const t = find(buildTools(client(), 7, 'assistant'), 'propose_update_event');
      await t.handler({
        eventId: 42, title: '팀 회의', startsAt: '2026-07-01T10:00:00+09:00', endsAt: '2026-07-01T11:00:00+09:00',
        recurrenceRule: ' ', summary: '#42 제목 변경',
      });
      expect(readLines(sidecar)[0].summary).toBe('#42 제목 변경 (반복 일정이면 반복이 꺼집니다)\n일정: 제목 없음(#42)');
    });
  });

  it('propose_delete_event 는 eventId 를 params.id 로 옮긴다', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_delete_event').handler({ eventId: 55, scope: 'ALL', summary: '#55 삭제' });
      const [w] = readLines(sidecar);
      expect(w.actionType).toBe('calendar.delete_event');
      expect(w.params).toEqual({ id: 55, scope: 'ALL' });
    });
  });

  // WP-3596: 카드에는 요약만 보인다 — 여러 회차를 지우는 범위는 모델 문구에 맡기지 않고 요약에 적는다.
  it.each([
    ['ALL', '6/15 주간 회의 삭제 (반복 일정이면 시리즈 전체가 삭제됩니다)'],
    ['THIS_AND_FOLLOWING', '6/15 주간 회의 삭제 (반복 일정이면 이 회차와 그 뒤 회차가 모두 삭제됩니다)'],
    ['THIS', '6/15 주간 회의 삭제'],
  ])('WP-3596: propose_delete_event scope=%s 의 카드 요약', async (scope, expected) => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_delete_event').handler({
        eventId: 55, scope, occurrenceDate: '2026-06-15T09:00:00+09:00', summary: '6/15 주간 회의 삭제',
      });
      const [w] = readLines(sidecar);
      expect(w.summary).toBe(`${expected}\n일정: 제목 없음(#55)`);
      expect(w.params).toEqual({ id: 55, scope, occurrenceDate: '2026-06-15T09:00:00+09:00' });
    });
  });

  it.each([{}, { scope: null }, { scope: 'EVERYTHING' }])('WP-3596: scope 를 정하지 않은 삭제 제안(%j)은 거부하고 카드를 만들지 않는다', async (scopeArgs) => {
    const c = client();
    await withSidecar(async (sidecar) => {
      const t = find(buildTools(c, 7, 'assistant'), 'propose_delete_event');
      await expect(t.handler({ eventId: 55, summary: '6/15 주간 회의 삭제', ...scopeArgs })).rejects.toThrow(/scope/);
      expect(c.validateAction).not.toHaveBeenCalled();
      expect(existsSync(sidecar) ? readLines(sidecar) : []).toHaveLength(0);
    });
  });

  // WP-3603: Outlook 일정은 승인해도 실패하므로 서버 사전검증(409) 문구를 그대로 돌리고 카드를 만들지 않는다.
  it('WP-3603: Outlook 일정 삭제 제안은 서버 문구로 실패하고 카드를 만들지 않는다', async () => {
    const c = client();
    const message = 'Outlook 캘린더의 일정은 여기서 대신 만들거나 바꾸거나 지울 수 없습니다. 캘린더 화면에서 직접 해 주세요.';
    vi.mocked(c.validateAction).mockRejectedValue(apiError(409, message));
    await withSidecar(async (sidecar) => {
      await expect(
        find(buildTools(c, 7, 'assistant'), 'propose_delete_event').handler({ eventId: 55, scope: 'THIS', summary: 's' }),
      ).rejects.toThrow(message);
      expect(existsSync(sidecar)).toBe(false);
    });
  });

  it('옛 파라미터 id 는 스키마가 거부한다(eventId 필수)', async () => {
    const c = client();
    const tools = buildTools(c, 7, 'assistant');
    await expect(find(tools, 'propose_delete_event').handler({ id: 55, scope: 'THIS', summary: 's' })).rejects.toThrow(/eventId/);
    await expect(
      find(tools, 'propose_update_event').handler({ id: 42, title: 't', startsAt: 'a', endsAt: 'b', summary: 's' }),
    ).rejects.toThrow();
    expect(c.validateAction).not.toHaveBeenCalled();
  });

  it('존재하지 않는 일정은 서버 사전검증 사유로 실패하고 카드를 만들지 않는다 (#397/#842)', async () => {
    const c = client();
    vi.mocked(c.validateAction).mockRejectedValue(apiError(404, 'API 오류 404: 일정을 찾을 수 없습니다'));
    await withSidecar(async (sidecar) => {
      await expect(
        find(buildTools(c, 7, 'assistant'), 'propose_update_event').handler({
          eventId: 9999, title: '변경', startsAt: '2026-07-01T01:00:00Z', endsAt: '2026-07-01T02:00:00Z', summary: 's',
        }),
      ).rejects.toThrow('일정을 찾을 수 없습니다');
      expect(c.validateAction).toHaveBeenCalledWith(7, 'calendar.update_event', expect.objectContaining({ id: 9999 }));
      expect(() => readFileSync(sidecar, 'utf8')).toThrow(); // 사이드카 미생성
    });
  });
});

// WP-3638: 수정·삭제 카드는 AI 문구와 다른 줄에, 실행기에 넘기는 eventId 로 서버에서 읽은 일정의 제목·시각을 보인다.
describe('WP-3638 일정 수정·삭제 카드의 대상 줄', () => {
  type Proposal = Parameters<HostBridge['onProposal']>[0];
  const EVENT = { title: '주간 회의', startsAt: '2026-06-26T01:00:00Z', endsAt: '2026-06-26T02:00:00Z', allDay: false, recurrenceRule: 'FREQ=WEEKLY' };
  const OCCURRENCE = '2026-07-03T10:00:00+09:00';
  const UPDATE_ARGS = { title: '팀 점심', startsAt: '2026-08-01T12:00:00+09:00', endsAt: '2026-08-01T13:00:00+09:00' };
  // 마지막 두 값은 「이후 전체」·「시리즈 전체」 카드에 더 붙는 안내 — 서버가 따로 고친 회차도 없앤다.
  const TOOLS: [string, string, Record<string, unknown>, string[], string][] = [
    ['propose_delete_event', '시각', {}, ['따로 고친 뒤 회차도 함께 지워집니다'], '. 따로 고친 회차도 함께 지워집니다'],
    ['propose_update_event', '지금 시각', UPDATE_ARGS, ['뒤 회차를 따로 고치거나 취소한 것은 사라집니다'], ''],
  ];
  const MAY_DIFFER = '따로 고쳤거나 취소한 회차라 실제 제목·시각이 다를 수 있습니다';
  const UNCHECKED = '따로 고친 회차인지 확인하지 못했습니다';
  const tail = (base: string, notes: string[]) => `(${[base, notes.join('. ')].filter(Boolean).join(' — ')})`;
  const CHOSEN = '2026-07-03(금) 10:00~11:00 KST';
  const MASTER = '2026-06-26(금) 10:00~11:00 KST';
  // 서버 목록이 돌려주는 펼친 회차 — 따로 고치거나 취소한 회차는 목록에 없다.
  const LISTED = [{ id: 9, masterEventId: 9, occurrenceDate: '2026-07-03T01:00:00Z' }];
  const propose = async (name: string, args: Record<string, unknown>, event: Record<string, unknown> = EVENT, listed: Record<string, unknown>[] = LISTED) => {
    const c = client();
    c.sc.getEvent.mockResolvedValue(event);
    c.sc.listEvents.mockResolvedValue(listed as never);
    const sink: Proposal[] = [];
    await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), name)
      .handler({ eventId: 9, summary: '팀 점심', ...args });
    expect(c.sc.getEvent).toHaveBeenCalledWith(9);
    return sink[0].summary.split('\n');
  };

  describe.each(TOOLS)('%s', (name, label, extra, followingNotes, allNote) => {
    const FOLLOWING = '이 회차와 그 뒤 회차 모두';
    it.each([
      ['THIS', OCCURRENCE, `${CHOSEN} (이 회차만)`],
      ['THIS_AND_FOLLOWING', OCCURRENCE, `${CHOSEN} ${tail(FOLLOWING, followingNotes)}`],
      ['ALL', OCCURRENCE, `${MASTER} (반복이 시작된 시각 — 시리즈 전체${allNote})`],
      ['ALL', undefined, `${MASTER} (반복이 시작된 시각 — 시리즈 전체${allNote})`],
      ['THIS', '모름', `${MASTER} (반복이 시작된 시각)`],
      ['THIS', undefined, `${MASTER} (반복이 시작된 시각)`],
      ['THIS_AND_FOLLOWING', undefined, `${MASTER} (반복이 시작된 시각)`],
    ])('반복 일정 scope=%s occurrenceDate=%s', async (scope, occurrenceDate, range) => {
      const lines = await propose(name, { ...extra, scope, occurrenceDate });
      expect(lines[0].startsWith('팀 점심')).toBe(true);
      expect(lines.slice(1)).toEqual(['일정: 주간 회의', `${label}: ${range}`]);
    });

    it.each(['THIS', 'ALL'])('반복이 아니면 scope=%s 에 꼬리가 없다', async (scope) => {
      const lines = await propose(name, { ...extra, scope, occurrenceDate: OCCURRENCE }, { ...EVENT, recurrenceRule: null });
      expect(lines.at(-1)).toBe(`${label}: ${MASTER}`);
    });

    it.each([
      ['목록이 비었다', []],
      ['같은 시간의 다른 일정만 있다', [{ id: 12, title: '고객 미팅' }, { id: 7, masterEventId: 7, occurrenceDate: '2026-07-03T01:00:00Z' }]],
      ['같은 시리즈의 다른 회차만 있다', [{ id: 9, masterEventId: 9, occurrenceDate: '2026-07-02T01:00:00Z' }]],
    ])('고른 회차가 목록에 없으면(따로 고침·취소) 다를 수 있다고 알린다 — %s', async (_label, listed) => {
      const only = await propose(name, { ...extra, scope: 'THIS', occurrenceDate: OCCURRENCE }, EVENT, listed);
      expect(only.at(-1)).toBe(`${label}: ${CHOSEN} ${tail('이 회차만', [MAY_DIFFER])}`);
      const following = await propose(name, { ...extra, scope: 'THIS_AND_FOLLOWING', occurrenceDate: OCCURRENCE }, EVENT, listed);
      expect(following.at(-1)).toBe(`${label}: ${CHOSEN} ${tail(FOLLOWING, [MAY_DIFFER, ...followingNotes])}`);
    });

    it.each([
      ['THIS', '이 회차만', []],
      ['THIS_AND_FOLLOWING', FOLLOWING, followingNotes],
    ])('회차 목록 조회만 실패하면 카드는 만들고 확인하지 못했다고 알린다 — %s', async (scope, base, notes) => {
      const c = client();
      c.sc.getEvent.mockResolvedValue(EVENT);
      c.sc.listEvents.mockRejectedValue(new Error('network'));
      const sink: Proposal[] = [];
      await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), name)
        .handler({ eventId: 9, summary: '팀 점심', ...extra, scope, occurrenceDate: OCCURRENCE });
      expect(sink[0].summary.split('\n').at(-1)).toBe(`${label}: ${CHOSEN} ${tail(base, [UNCHECKED, ...notes])}`);
    });

    it('종일 반복 일정은 고른 회차의 날짜를 보인다', async () => {
      const lines = await propose(
        name,
        { ...extra, scope: 'THIS', occurrenceDate: '2026-07-03T00:00:00+09:00' },
        { ...EVENT, startsAt: '2026-06-25T15:00:00Z', endsAt: '2026-06-26T15:00:00Z', allDay: true },
        [{ id: 9, masterEventId: 9, occurrenceDate: '2026-07-02T15:00:00Z' }],
      );
      expect(lines.at(-1)).toBe(`${label}: 2026-07-03(금) 종일 (이 회차만)`);
    });

    it('제목에 그려지는 글자가 없으면 제목 없음과 번호를 보인다', async () => {
      const lines = await propose(name, { ...extra, scope: 'ALL' }, { ...EVENT, title: '\u200b' });
      expect(lines[1]).toBe('일정: 제목 없음(#9)');
    });

    it('일정을 읽지 못하면 카드를 만들지 않고 오류를 전파한다', async () => {
      const c = client();
      c.sc.getEvent.mockRejectedValue(apiError(404, '일정을 찾을 수 없습니다'));
      const sink: Proposal[] = [];
      const tool = find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), name);
      await expect(tool.handler({ eventId: 9, ...extra, scope: 'THIS', summary: 's' })).rejects.toThrow('일정을 찾을 수 없습니다');
      expect(sink).toHaveLength(0);
    });
  });
});

// WP-3638: 삭제 카드는 AI 문구와 다른 줄에, 실행기에 넘기는 id 로 서버에서 읽은 대상을 보인다.
describe('WP-3638 연락처·그룹·파일·폴더·코멘트 삭제 카드의 대상 줄', () => {
  type Proposal = Parameters<HostBridge['onProposal']>[0];
  const propose = async (c: TestClient, name: string, args: Record<string, unknown>) => {
    const sink: Proposal[] = [];
    await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), name)
      .handler({ summary: '삭제', ...args });
    const [first, ...lines] = sink[0].summary.split('\n');
    expect(first).toBe('삭제');
    return { lines, params: sink[0].params };
  };
  const comment = (over: Record<string, unknown> = {}) => ({ id: 44, body: '첫 줄\n둘째 줄', authorName: '김민수', authorUsername: 'minsu', createdAt: '2026-07-03T01:05:00Z', ...over });
  const COMMENT_LINE = '코멘트: WP-12 · 김민수(minsu) · 2026-07-03 10:05 KST(#44)';
  const COMMENT_ARGS = { issueKey: 'WP-12', commentId: 44 };

  it.each([
    [{ name: '홍길동', email: 'hong@x.com' }, '연락처: 홍길동(hong@x.com, #9)'],
    [{ name: '홍길동', email: null }, '연락처: 홍길동(#9)'],
    [{ name: '\u200b', email: 'hong@x.com' }, '연락처: 이름을 확인하지 못했습니다(hong@x.com, #9)'],
    [{}, '연락처: 이름을 확인하지 못했습니다(#9)'],
  ])('연락처 %o', async (contact, line) => {
    const c = client();
    c.sc.getExternalContact.mockResolvedValue(contact);
    const { lines, params } = await propose(c, 'propose_delete_contact', { externalId: 9 });
    expect(c.sc.getExternalContact).toHaveBeenCalledWith(9);
    expect(lines).toEqual([line]);
    expect(params).toEqual({ id: 9 });
  });

  it.each([
    ['손자 깊이에서 찾는다', '영업팀', '그룹: 영업팀(#13)'],
    ['이름이 비었다', '\u200b', '그룹: 이름을 확인하지 못했습니다(#13)'],
  ])('그룹: %s', async (_label, name, line) => {
    const c = client();
    c.sc.listUserGroups.mockResolvedValue({ shared: [groupNode(1, [groupNode(12, [{ ...groupNode(13), name }])])], personal: [] });
    const { lines, params } = await propose(c, 'propose_delete_user_group', { groupId: 13 });
    expect(lines).toEqual([line]);
    expect(params).toEqual({ id: 13, knownSubgroupIds: [] });
    expect(c.sc.listUserGroups).toHaveBeenCalledTimes(1);
  });

  it('그룹이 읽은 트리에 없으면 이름을 확인하지 못했다고 보인다', async () => {
    const { lines, params } = await propose(client(), 'propose_delete_user_group', { groupId: 13 });
    expect(lines).toEqual(['그룹: 이름을 확인하지 못했습니다(#13)']);
    expect(params).toEqual({ id: 13 });
  });

  it.each([
    ['폴더 안', 5, 5, '위치: 영업 › 자료'],
    ['공간 루트', null, undefined, '위치: 공간 맨 위'],
  ])('파일(%s)은 있는 위치의 목록에서 이름을 찾고 위치를 함께 보인다', async (_label, folderId, parentId, location) => {
    const c = client();
    c.sc.getDriveFileLocation.mockResolvedValue({ spaceId: 2, folderId });
    c.sc.getDriveFolderPath.mockResolvedValue([{ id: 1, name: '영업' }, { id: 5, name: '자료' }]);
    c.sc.listDriveItems.mockResolvedValue({ folders: [], files: [{ id: 98, name: '다른 것' }, { id: 99, name: '보고서.pdf' }] });
    const { lines, params } = await propose(c, 'propose_delete_file', { driveFileId: 99 });
    expect(c.sc.getDriveFileLocation).toHaveBeenCalledWith(99);
    expect(c.sc.listDriveItems).toHaveBeenCalledWith(2, parentId);
    expect(lines).toEqual(['파일: 보고서.pdf(#99)', location]);
    expect(params).toEqual({ id: 99 });
  });

  it('파일이 있는 폴더의 경로만 읽지 못하면 카드는 만들고 위치를 확인하지 못했다고 보인다', async () => {
    const c = client();
    c.sc.getDriveFileLocation.mockResolvedValue({ spaceId: 2, folderId: 5 });
    c.sc.listDriveItems.mockResolvedValue({ folders: [], files: [{ id: 99, name: '보고서.pdf' }] });
    c.sc.getDriveFolderPath.mockRejectedValue(new Error('network'));
    const { lines } = await propose(c, 'propose_delete_file', { driveFileId: 99 });
    expect(lines).toEqual(['파일: 보고서.pdf(#99)', '위치: 확인하지 못했습니다']);
  });

  it('파일이 목록에 없으면 이름을 확인하지 못했다고 보인다', async () => {
    const { lines } = await propose(client(), 'propose_delete_file', { driveFileId: 99 });
    expect(lines).toEqual(['파일: 이름을 확인하지 못했습니다(#99)', '위치: 공간 맨 위']);
  });

  it.each([
    [[{ id: 1, name: '영업' }, { id: 2, name: '\u200b' }, { id: 3, name: '자료' }], ['폴더: 자료(#3)', '위치: 영업 › 이름 없음']],
    [[{ id: 3, name: '자료' }], ['폴더: 자료(#3)', '위치: 공간 맨 위']],
    [[{ id: 3, name: '\u200b' }], ['폴더: 이름을 확인하지 못했습니다(#3)', '위치: 공간 맨 위']],
    [[{ id: 1, name: '영업' }], ['폴더: 이름을 확인하지 못했습니다(#3)', '위치: 확인하지 못했습니다']],
  ])('폴더 path %o', async (path, expected) => {
    const c = client();
    c.sc.getDriveFolderPath.mockResolvedValue(path);
    const { lines, params } = await propose(c, 'propose_delete_folder', { folderId: 3 });
    expect(c.sc.getDriveFolderPath).toHaveBeenCalledWith(3);
    expect(lines).toEqual(expected);
    expect(params).toEqual({ id: 3 });
  });

  it.each([
    ['본문의 줄바꿈은 한 줄로', {}, [COMMENT_LINE, '내용: 첫 줄 둘째 줄']],
    ['80자를 넘으면 줄인다', { body: '가'.repeat(81) }, [COMMENT_LINE, `내용: ${'가'.repeat(80)}…`]],
    [
      '멘션 토큰은 이름으로 푼다',
      { body: '<@123> 확인 바랍니다', mentions: [{ id: 123, name: '홍길동', username: 'hong' }] },
      [COMMENT_LINE, '내용: @홍길동(hong) 확인 바랍니다'],
    ],
    [
      '80자 경계에 걸친 멘션은 푼 뒤에 줄인다',
      { body: `${'가'.repeat(75)}<@123> 끝`, mentions: [{ id: 123, name: '홍길동', username: 'hong' }] },
      [COMMENT_LINE, `내용: ${'가'.repeat(75)}@홍길동(…`],
    ],
    ['그려지는 글자가 없는 본문', { body: '\u200b\n ' }, [COMMENT_LINE, '내용: 글자 없음']],
    ['작성자 이름이 빈 경우', { authorName: '\u200b' }, ['코멘트: WP-12 · 이름 없음(minsu) · 2026-07-03 10:05 KST(#44)', '내용: 첫 줄 둘째 줄']],
    ['작성 시각이 없는 경우', { createdAt: null }, ['코멘트: WP-12 · 김민수(minsu)(#44)', '내용: 첫 줄 둘째 줄']],
  ])('코멘트: %s', async (_label, over, expected) => {
    const c = client();
    c.sc.getIssueDetail.mockResolvedValue({ comments: [comment({ id: 43, body: '다른 것' }), comment(over)] });
    const { lines, params } = await propose(c, 'propose_delete_comment', COMMENT_ARGS);
    expect(c.sc.getIssueDetail).toHaveBeenCalledWith('WP-12');
    expect(lines).toEqual(expected);
    expect(params).toEqual({ key: 'WP', number: 12, commentId: 44 });
  });

  it('코멘트가 목록에 없으면 내용을 확인하지 못했다고 한 줄로 보인다', async () => {
    const c = client();
    c.sc.getIssueDetail.mockResolvedValue({ comments: [comment({ id: 43 })] });
    const { lines } = await propose(c, 'propose_delete_comment', COMMENT_ARGS);
    expect(lines).toEqual(['코멘트: WP-12 · 내용을 확인하지 못했습니다(#44)']);
  });

  it.each([
    ['propose_delete_contact', 'getExternalContact', { externalId: 9 }],
    ['propose_delete_user_group', 'listUserGroups', { groupId: 13 }],
    ['propose_delete_file', 'getDriveFileLocation', { driveFileId: 99 }],
    ['propose_delete_file', 'listDriveItems', { driveFileId: 99 }],
    ['propose_delete_folder', 'getDriveFolderPath', { folderId: 3 }],
    ['propose_delete_comment', 'getIssueDetail', COMMENT_ARGS],
  ] as const)('%s 는 %s 가 실패하면 그 오류를 전파하고 카드를 만들지 않는다', async (name, method, args) => {
    const c = client();
    c.sc[method].mockRejectedValue(apiError(404, '조회 실패'));
    const sink: Proposal[] = [];
    const tool = find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), name);
    await expect(tool.handler({ summary: 's', ...args })).rejects.toThrow('조회 실패');
    expect(sink).toHaveLength(0);
  });
});

describe('propose_send_mail / propose_delete_contact / 드라이브 삭제 제안', () => {
  it('propose_send_mail 은 mail.send 제안(accountId 포함)을 사이드카에 쓴다', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_send_mail').handler({
        accountId: 5, to: ['a@x.com'], subject: '안녕하세요', bodyText: '본문입니다', summary: 'a@x.com 에게 발송',
      });
      const [w] = readLines(sidecar);
      expect(w.actionType).toBe('mail.send');
      expect(w.params).toMatchObject({ accountId: 5, to: ['a@x.com'], subject: '안녕하세요' });
    });
  });

  // WP-2029: 기밀 표시 — 제목은 API 가 붙이므로 에이전트는 확인카드 summary 에만 「[기밀] 」을 붙이고 params 에 confidential 을 싣는다.
  it('propose_send_mail 은 confidential 이면 summary 에 [기밀] 머리말을 붙이고 params 에 싣는다', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_send_mail').handler({
        accountId: 5, to: ['a@x.com'], subject: '단가', confidential: true, summary: '이승권 님께 단가 메일',
      });
      const [w] = readLines(sidecar);
      expect(w.summary).toBe('[기밀] 이승권 님께 단가 메일');
      expect(w.params).toMatchObject({ confidential: true, subject: '단가' });
    });
  });

  it('propose_send_mail 은 summary 에 이미 [기밀] 머리말이 있으면 그대로 둔다', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_send_mail').handler({
        accountId: 5, to: ['a@x.com'], confidential: true, summary: '[기밀] 단가 메일',
      });
      expect(readLines(sidecar)[0].summary).toBe('[기밀] 단가 메일');
    });
  });

  it('propose_send_mail 은 confidential 이 없으면 summary 그대로이고 params 에 키가 없다', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_send_mail').handler({
        accountId: 5, to: ['a@x.com'], summary: 'a@x.com 에게 발송',
      });
      const [w] = readLines(sidecar);
      expect(w.summary).toBe('a@x.com 에게 발송');
      expect(w.params).not.toHaveProperty('confidential');
    });
  });

  it('confidentialSummary 는 confidential 일 때만, [기밀] 머리말이 없을 때만 머리말을 붙인다', () => {
    expect(confidentialSummary('요약', true)).toBe('[기밀] 요약');
    expect(confidentialSummary('요약', false)).toBe('요약');
    expect(confidentialSummary('요약')).toBe('요약');
    expect(confidentialSummary('[기밀] 요약', true)).toBe('[기밀] 요약');
    expect(confidentialSummary('기밀 해제 안내 메일을 보냅니다', true)).toBe('[기밀] 기밀 해제 안내 메일을 보냅니다');
  });

  it('propose_delete_contact 는 externalId 를 실행기 params.id 로 매핑한다(#833)', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_delete_contact').handler({ externalId: 9, summary: '삭제' });
      const [w] = readLines(sidecar);
      expect(w.actionType).toBe('contacts.delete_contact');
      expect(w.params).toEqual({ id: 9 });
    });
  });

  it('propose_delete_user_group 은 groupId 를 실행기 params.id 로 매핑한다(#839)', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_delete_user_group').handler({ groupId: 12, summary: '영업팀 그룹 삭제' });
      const [w] = readLines(sidecar);
      expect(w.actionType).toBe('contacts.delete_user_group');
      expect(w.params).toEqual({ id: 12 });
    });
  });

  // WP-3360: 삭제하는 쪽이 본 하위 id 를 실어, 서버가 모르는 하위가 있으면 거절하게 한다.
  describe('사용자 그룹 삭제의 knownSubgroupIds (WP-3360)', () => {
    // shared: 12 › 13 › 14, 12 › 15 / personal: 20 › 21
    const trees = {
      shared: [groupNode(1, [groupNode(12, [groupNode(13, [groupNode(14)]), groupNode(15)]), groupNode(16)])],
      personal: [groupNode(20, [groupNode(21)])],
    };
    const cases: Array<[string, number, Record<string, unknown>]> = [
      ['손자까지 깊이 우선으로 싣고 자기 자신·형제는 뺀다', 12, { id: 12, knownSubgroupIds: [13, 14, 15] }],
      ['개인 그룹 트리에서도 찾는다', 20, { id: 20, knownSubgroupIds: [21] }],
      ['하위가 없으면 빈 배열', 14, { id: 14, knownSubgroupIds: [] }],
      ['읽은 트리에 없으면 필드를 싣지 않는다', 99, { id: 99 }],
    ];

    it.each(cases)('propose_delete_user_group: %s', async (_label, groupId, params) => {
      const c = client();
      c.sc.listUserGroups.mockResolvedValue(trees);
      const proposals: { actionType: string; summary: string; params: Record<string, unknown> }[] = [];
      const tools = buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(proposals));
      await find(tools, 'propose_delete_user_group').handler({ groupId, summary: '삭제' });
      expect(proposals.map((p) => p.params)).toStrictEqual([params]);
      // 서버 사전검증도 같은 params 로 한다.
      expect(c.validateAction).toHaveBeenCalledWith(AGENT_ID, 'contacts.delete_user_group', params);
    });

    it.each(cases)('recurring 의 delete_user_group: %s', async (_label, groupId, params) => {
      const c = client();
      c.sc.listUserGroups.mockResolvedValue(trees);
      await find(buildTools(c, AGENT_ID, 'recurring'), 'delete_user_group').handler({ groupId });
      expect((c.executeAction as Mock).mock.calls).toStrictEqual([[AGENT_ID, 'contacts.delete_user_group', params]]);
    });

    it('트리 조회가 실패하면 오류를 그대로 던지고 카드를 만들지도 지우지도 않는다', async () => {
      const c = client();
      c.sc.listUserGroups.mockRejectedValue(new Error('조회 실패'));
      const proposals: { actionType: string; summary: string; params: Record<string, unknown> }[] = [];
      const propose = find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(proposals)), 'propose_delete_user_group');
      await expect(propose.handler({ groupId: 12, summary: '삭제' })).rejects.toThrow('조회 실패');
      await expect(find(buildTools(c, AGENT_ID, 'recurring'), 'delete_user_group').handler({ groupId: 12 })).rejects.toThrow('조회 실패');
      expect(proposals).toHaveLength(0);
      expect(c.executeAction).not.toHaveBeenCalled();
    });

    it('두 도구 설명은 그사이 하위 그룹이 생기면 거절됨을 알리고, 입력 스키마에는 knownSubgroupIds 가 없다', () => {
      for (const t of [
        find(buildTools(client(), AGENT_ID, 'assistant'), 'propose_delete_user_group'),
        find(buildTools(client(), AGENT_ID, 'recurring'), 'delete_user_group'),
      ]) {
        expect(t.description, t.name).toContain('그사이 하위 그룹이 생기면');
        expect(Object.keys((z.toJSONSchema(t.inputSchema) as { properties: object }).properties), t.name).not.toContain('knownSubgroupIds');
      }
    });
  });

  it('propose_delete_file 은 driveFileId 를 params.id 로 매핑한다(#840)', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_delete_file').handler({ driveFileId: 99, summary: '보고서.pdf 삭제' });
      const [w] = readLines(sidecar);
      expect(w.actionType).toBe('drive.delete_file');
      expect(w.params).toEqual({ id: 99 });
    });
  });

  it('propose_delete_folder 는 folderId 를 params.id 로 매핑한다(#840)', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'propose_delete_folder').handler({ folderId: 3, summary: '폴더 삭제' });
      const [w] = readLines(sidecar);
      expect(w.actionType).toBe('drive.delete_folder');
      expect(w.params).toEqual({ id: 3 });
    });
  });

  // #351: 한 턴에 여러 제안을 NDJSON 으로 누적한다.
  it('두 번 propose 하면 NDJSON 두 줄이 쌓인다 (#351)', async () => {
    await withSidecar(async (sidecar) => {
      const del = find(buildTools(client(), 1, 'assistant'), 'propose_delete_file');
      await del.handler({ driveFileId: 1, summary: '파일 A 삭제' });
      await del.handler({ driveFileId: 2, summary: '파일 B 삭제' });
      const lines = readLines(sidecar);
      expect(lines.map((l) => l.params.id)).toEqual([1, 2]);
    });
  });

  it('사이드카 경로도 브리지도 없으면 제안을 등록하지 못했다고 알린다', async () => {
    const out = await find(buildTools(client(), 1, 'assistant'), 'propose_delete_file').handler({ driveFileId: 1, summary: 's' });
    expect(out).toContain('등록하지 못했습니다');
  });
});

describe('프로젝트 제안 — projectKey → params.key 매핑 (#846)', () => {
  it('propose_create_project 는 projectKey 를 params.key 로 옮긴다', async () => {
    const proposals: Parameters<HostBridge['onProposal']>[0][] = [];
    const c = client();
    await find(buildTools(c, 7, 'assistant', undefined, undefined, collectingBridge(proposals)), 'propose_create_project').handler({
      projectKey: 'NEW', name: '새 프로젝트', summary: '"새 프로젝트"(NEW) 생성',
    });
    expect(proposals[0].actionType).toBe('project.create_project');
    expect(proposals[0].params).toEqual({ key: 'NEW', name: '새 프로젝트' });
    expect(c.validateAction).toHaveBeenCalledWith(7, 'project.create_project', { key: 'NEW', name: '새 프로젝트' });
  });

  it('propose_delete_project 는 projectKey 를 params.key 로 옮긴다', async () => {
    const proposals: Parameters<HostBridge['onProposal']>[0][] = [];
    await find(buildTools(client(), 7, 'assistant', undefined, undefined, collectingBridge(proposals)), 'propose_delete_project').handler({
      projectKey: 'WP', summary: '삭제',
    });
    expect(proposals[0]).toMatchObject({ actionType: 'project.delete_project', params: { key: 'WP' } });
  });

  it('옛 파라미터 key 는 스키마가 거부한다(projectKey 필수)', async () => {
    const tools = buildTools(client(), 7, 'assistant');
    await expect(find(tools, 'propose_create_project').handler({ key: 'NEW', name: 'n', summary: 's' })).rejects.toThrow();
    await expect(find(tools, 'propose_delete_project').handler({ key: 'WP', summary: 's' })).rejects.toThrow();
    await expect(
      find(tools, 'propose_add_project_member').handler({ key: 'WP', username: 'u', role: 'MEMBER', summary: 's' }),
    ).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// #833 구성원 해석(sc.searchMembers) — 구성원 쓰기 제안
// ---------------------------------------------------------------------------
describe('#833 구성원 해석이 쓰이는 제안', () => {
  const member = (o: Partial<{ userId: number; username: string; name: string; kind: string; active: boolean }>) => ({
    userId: 5, username: 'minsu', name: '김민수', kind: 'HUMAN', active: true, ...o,
  });

  describe('propose_add_project_member', () => {
    it('구성원이 아니면 제안을 만들지 않고 오류를 반환한다', async () => {
      const c = client();
      const sink: Parameters<HostBridge['onProposal']>[0][] = [];
      const out = await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_add_project_member')
        .handler({ projectKey: 'WP', username: 'ghost', role: 'MEMBER', summary: 's' });
      expect(out).toContain('찾을 수 없습니다');
      expect(sink).toHaveLength(0);
    });

    it('비활성 구성원은 제안을 만들지 않는다', async () => {
      const c = client();
      c.sc.searchMembers.mockResolvedValue([member({ username: 'retired', name: '퇴사자', active: false })]);
      const sink: Parameters<HostBridge['onProposal']>[0][] = [];
      const out = await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_add_project_member')
        .handler({ projectKey: 'WP', username: 'retired', role: 'MEMBER', summary: 's' });
      expect(out).toContain('비활성');
      expect(sink).toHaveLength(0);
    });

    it('활성 구성원이면 해석된 userId 와 key 로 제안을 만든다', async () => {
      const c = client();
      c.sc.searchMembers.mockResolvedValue([member({})]);
      const sink: Parameters<HostBridge['onProposal']>[0][] = [];
      await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_add_project_member')
        .handler({ projectKey: 'WP', username: 'minsu', role: 'MEMBER', summary: 's' });
      expect(sink[0].actionType).toBe('project.add_member');
      expect(sink[0].params).toEqual({ key: 'WP', userId: 5, role: 'MEMBER' });
    });

    it('조회 오류는 비구성원으로 뭉개지 않고 그대로 전파한다', async () => {
      const c = client();
      c.sc.searchMembers.mockRejectedValue({ response: { status: 403 } });
      await expect(
        find(buildTools(c, AGENT_ID, 'assistant'), 'propose_add_project_member').handler({ projectKey: 'WP', username: 'minsu', role: 'MEMBER', summary: 's' }),
      ).rejects.toBeDefined();
    });

    it('부분일치는 채택하지 않는다 — username 정확일치만', async () => {
      const c = client();
      c.sc.searchMembers.mockResolvedValue([member({ userId: 7, username: 'minsu2' })]);
      const out = await find(buildTools(c, AGENT_ID, 'assistant'), 'propose_add_project_member')
        .handler({ projectKey: 'WP', username: 'minsu', role: 'MEMBER', summary: 's' });
      expect(out).toContain('찾을 수 없습니다');
    });
  });

  it('propose_update_member_role 은 역할명을 그대로 실행기에 넘긴다(roleId 해석은 서버 몫)', async () => {
    const c = client();
    c.sc.searchMembers.mockResolvedValue([member({})]);
    const sink: Parameters<HostBridge['onProposal']>[0][] = [];
    await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_update_member_role')
      .handler({ username: 'minsu', roles: ['ADMIN'], summary: '관리자로 승격' });
    expect(sink[0]).toMatchObject({ actionType: 'user.set_roles', params: { userId: 5, roles: ['ADMIN'] } });
  });

  it('AI 에이전트 계정은 역할 변경 대상에서 제외된다 — AGENT 역할 소실 방지', async () => {
    const c = client();
    c.sc.searchMembers.mockResolvedValue([member({ userId: 9, username: 'assistant', name: '개인 비서', kind: 'AGENT' })]);
    const sink: Parameters<HostBridge['onProposal']>[0][] = [];
    const out = await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_update_member_role')
      .handler({ username: 'assistant', roles: ['USER'], summary: 's' });
    expect(out).toContain('AI 에이전트');
    expect(sink).toHaveLength(0);
  });

  it('propose_update_member_active 는 해석된 userId 와 active 로 제안을 만든다', async () => {
    const c = client();
    c.sc.searchMembers.mockResolvedValue([member({})]);
    const sink: Parameters<HostBridge['onProposal']>[0][] = [];
    await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_update_member_active')
      .handler({ username: 'minsu', active: false, summary: '퇴사 처리' });
    expect(sink[0]).toMatchObject({ actionType: 'user.set_active', params: { userId: 5, active: false } });
  });

  // WP-3624: AI 문구와 다른 줄로 서버가 확인한 대상과 실제 적용될 역할·상태를 카드에 보인다.
  it.each([
    [['ADMIN'], '관리자(ADMIN)'],
    [['USER'], '일반(USER)'],
    [['ADMIN', 'USER'], '관리자(ADMIN), 일반(USER)'],
    [['ADMIN', 'ADMIN'], '관리자(ADMIN)'],
  ])('propose_update_member_role 카드에 대상과 적용할 역할 %j 줄을 보인다', async (roles, label) => {
    const c = client();
    c.sc.searchMembers.mockResolvedValue([member({})]);
    const sink: Parameters<HostBridge['onProposal']>[0][] = [];
    await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_update_member_role')
      .handler({ username: 'minsu', roles, summary: '역할을 바꿉니다' });
    expect(sink[0].summary).toBe(`역할을 바꿉니다\n대상: 김민수(minsu)\n적용할 역할: ${label}`);
  });

  it.each([
    [false, '비활성화'],
    [true, '재활성화'],
  ])('propose_update_member_active(active=%s) 카드에 대상과 적용할 상태 줄을 보인다', async (active, label) => {
    const c = client();
    c.sc.searchMembers.mockResolvedValue([member({})]);
    const sink: Parameters<HostBridge['onProposal']>[0][] = [];
    await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_update_member_active')
      .handler({ username: 'minsu', active, summary: '상태를 바꿉니다' });
    expect(sink[0].summary).toBe(`상태를 바꿉니다\n대상: 김민수(minsu)\n적용할 상태: ${label}`);
  });

  it('propose_update_member_active — 없는 username 이면 제안을 만들지 않는다', async () => {
    const c = client();
    const sink: Parameters<HostBridge['onProposal']>[0][] = [];
    const out = await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_update_member_active')
      .handler({ username: 'ghost', active: false, summary: 's' });
    expect(out).toContain('찾을 수 없습니다');
    expect(sink).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// #842 사전검증 + #462 HostBridge
// ---------------------------------------------------------------------------
describe('propose 사전검증 (#842)', () => {
  it('propose 전에 같은 actionType·params 로 validateAction 을 호출한다', async () => {
    const c = client();
    const proposals: Parameters<HostBridge['onProposal']>[0][] = [];
    await find(buildTools(c, 7, 'assistant', undefined, undefined, collectingBridge(proposals)), 'propose_delete_file')
      .handler({ driveFileId: 5, summary: '파일 삭제' });
    expect(c.validateAction).toHaveBeenCalledWith(7, 'drive.delete_file', { id: 5 });
    expect(proposals).toHaveLength(1);
  });

  it('사전검증이 4xx 로 실패하면 카드를 등록하지 않고 서버 사유를 그대로 전파한다', async () => {
    const c = client();
    vi.mocked(c.validateAction).mockRejectedValue(apiError(403, 'API 오류 403: 필요 권한 없음: project:manage'));
    const proposals: Parameters<HostBridge['onProposal']>[0][] = [];
    await expect(
      find(buildTools(c, 7, 'assistant', undefined, undefined, collectingBridge(proposals)), 'propose_delete_project')
        .handler({ projectKey: 'WP', summary: '프로젝트 삭제' }),
    ).rejects.toThrow('project:manage');
    expect(proposals).toHaveLength(0);
  });

  it('응답 없는 전송 실패·5xx 는 일시 장애로 보고 카드 생성을 막지 않는다(fail-open)', async () => {
    const c = client();
    vi.mocked(c.validateAction)
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(apiError(500, 'API 오류 500'));
    const proposals: Parameters<HostBridge['onProposal']>[0][] = [];
    const t = find(buildTools(c, 7, 'assistant', undefined, undefined, collectingBridge(proposals)), 'propose_delete_file');
    await t.handler({ driveFileId: 1, summary: 'a' });
    await t.handler({ driveFileId: 2, summary: 'b' });
    expect(proposals).toHaveLength(2);
  });
});

describe('HostBridge 콜백 (#462 슬라이스4)', () => {
  it('propose_* 핸들러가 hostBridge.onProposal 을 호출하고 사이드카는 쓰지 않는다', async () => {
    const proposals: Parameters<HostBridge['onProposal']>[0][] = [];
    await withSidecar(async (sidecar) => {
      const out = await find(buildTools(client(), 1, 'assistant', undefined, undefined, collectingBridge(proposals)), 'propose_create_event')
        .handler({ title: '회의', summary: '회의', startsAt: '2026-06-26T10:00:00+09:00', endsAt: '2026-06-26T11:00:00+09:00' });
      expect(out).toContain('제안');
      expect(() => readFileSync(sidecar, 'utf8')).toThrow();
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ actionType: 'calendar.create_event', summary: '회의' });
  });

  it('submit_response 핸들러가 hostBridge.onSubmitResponse 를 호출', async () => {
    let submitted: string | null = null;
    const bridge: HostBridge = { onProposal: () => {}, onSubmitResponse: (t) => { submitted = t; }, onUnassignResult: () => {} };
    await find(buildTools(client(), 1, 'assistant', undefined, undefined, bridge), 'submit_response').handler({ text: '최종 답변' });
    expect(submitted).toBe('최종 답변');
  });

  // WP-3169: 도구 설명(자유 텍스트 금지)과 board-agent 의 draftId= 한 줄 지시가 서로 어긋나지 않아야 라우터가 카드를 띄운다.
  it('submit_response 설명은 지침이 요구한 라우터용 식별자 한 줄만 허용하고, 답을 자유 텍스트로 되풀이하지 못하게 한다', () => {
    const { description } = find(buildTools(client(), 1, 'assistant'), 'submit_response');
    expect(description).toContain('자유 텍스트로 끝내지 마세요');
    expect(description).toMatch(/지침이[^.]*라우터[^.]*식별자 한 줄[^.]*요구하면/);
    expect(description).toContain('답을 자유 텍스트로 되풀이하지 않습니다');

    const board = loadSubagents(path.resolve(import.meta.dirname, '../agent/subagents'))['board-agent'];
    expect(board.prompt).toMatch(/submit_response[^\n]*호출한 뒤[^\n]*라우터[^\n]*`draftId=<번호> url=<주소>` 한 줄/);
  });

  it('unassign_self 성공 시 onUnassignResult({ok:true})', async () => {
    const results: { ok: boolean; canonical?: string }[] = [];
    const bridge: HostBridge = { onProposal: () => {}, onSubmitResponse: () => {}, onUnassignResult: (r) => results.push(r) };
    await find(buildTools(client(), 1, 'assistant', undefined, undefined, bridge), 'unassign_self').handler({ issueKey: 'EX-2' });
    expect(results).toEqual([{ ok: true }]);
  });

  it('unassign_self 실패 시 onUnassignResult({ok:false, canonical}) + canonical 반환', async () => {
    const c = client();
    vi.mocked(c.unassignSelf).mockRejectedValue(new Error('403'));
    const results: { ok: boolean; canonical?: string }[] = [];
    const bridge: HostBridge = { onProposal: () => {}, onSubmitResponse: () => {}, onUnassignResult: (r) => results.push(r) };
    const out = await find(buildTools(c, 1, 'assistant', undefined, undefined, bridge), 'unassign_self').handler({ issueKey: 'EX-2' });
    expect(results[0].ok).toBe(false);
    expect(results[0].canonical).toContain('담당자 해제 요청을 처리하지 못했습니다');
    expect(out).toBe(results[0].canonical);
  });
});

// ---------------------------------------------------------------------------
// submit_response 사이드카 (#381/#467)
// ---------------------------------------------------------------------------
describe('submit_response 사이드카', () => {
  it('subagent 사이드카에 {text} 를 기록한다 (#381)', async () => {
    await withSidecar(async (sidecar) => {
      await find(buildTools(client(), 7, 'assistant'), 'submit_response').handler({ text: 'EX-2 상태를 진행 중으로 변경했어요.' });
      expect(readLines(sidecar)[0].text).toBe('EX-2 상태를 진행 중으로 변경했어요.');
    }, 'WORKPLACE_SUBAGENT_RESPONSE_PATH');
  });

  it('두 번 호출하면 두 답 모두 NDJSON 줄로 보존된다 (#467)', async () => {
    await withSidecar(async (sidecar) => {
      const t = find(buildTools(client(), 7, 'assistant'), 'submit_response');
      await t.handler({ text: '첫 번째 서브에이전트 답' });
      await t.handler({ text: '두 번째 서브에이전트 답' });
      expect(readLines(sidecar).map((l) => l.text)).toEqual(['첫 번째 서브에이전트 답', '두 번째 서브에이전트 답']);
    }, 'WORKPLACE_SUBAGENT_RESPONSE_PATH');
  });
});

// ---------------------------------------------------------------------------
// 공유로 옮긴 쓰기 도구(WP-343: 메일 동기화·외부연락처·드라이브 정리) — 에이전트 신원으로 실행되는지
// 핸들러 동작(인자 매핑·검증)은 공유 패키지 테스트가 맡고, 여기서는 AI Chat 이 같은 도구를 같은 이름으로
// 노출하고 toolClient(agentId) 로 호출하는지만 본다(옛 ai-agent 전용 클라이언트 메서드는 없어졌다).
// ---------------------------------------------------------------------------
describe('공유로 옮긴 쓰기 도구는 에이전트 신원(toolClient(agentId))으로 실행된다 (WP-343)', () => {
  it('sync_mail → sc.syncMail(accountId) 후 서버 결과의 건수를 반환(WP-353)', async () => {
    const c = client();
    const out = await find(buildTools(c, AGENT_ID, 'assistant'), 'sync_mail').handler({ accountId: 5 });
    expect(c.toolClient).toHaveBeenCalledWith(AGENT_ID);
    expect(c.sc.syncMail).toHaveBeenCalledWith(5);
    expect(JSON.parse(String(out))).toEqual({ fetched: 3, saved: 2, seenChanged: 1 });
  });

  it('create_external_contact → force 는 본문이 아니라 별도 인자로 넘긴다(#839 중복 경고 우회)', async () => {
    const c = client();
    vi.mocked(c.sc.createExternalContact).mockResolvedValue({ id: 3, name: '김거래' });
    const t = find(buildTools(c, AGENT_ID, 'assistant'), 'create_external_contact');
    const input = { name: '김거래', email: 'k@x.com', visibility: 'SHARED' as const };
    expect(JSON.parse((await t.handler(input)) as string)).toEqual({ id: 3, name: '김거래' });
    expect(c.sc.createExternalContact).toHaveBeenLastCalledWith(input, undefined);
    await t.handler({ ...input, force: true });
    expect(c.sc.createExternalContact).toHaveBeenLastCalledWith(input, true);
  });

  it('update_external_contact → externalId 를 경로 id 로 분리하고 나머지(부분 수정)·force 를 넘긴다', async () => {
    const c = client();
    await find(buildTools(c, AGENT_ID, 'assistant'), 'update_external_contact').handler({ externalId: 9, phone: '010-1', force: true });
    expect(c.sc.updateExternalContact).toHaveBeenCalledWith(9, { phone: '010-1' }, true);
  });

  it('create_drive_folder — parentId 생략 시 null(루트)로 넘기고 결과를 JSON 으로 반환', async () => {
    const c = client();
    vi.mocked(c.sc.createDriveFolder).mockResolvedValue({ id: 10, name: '신규폴더' });
    const out = await find(buildTools(c, 7, 'assistant'), 'create_drive_folder').handler({ spaceId: 1, name: '신규폴더' });
    expect(c.toolClient).toHaveBeenCalledWith(7);
    expect(c.sc.createDriveFolder).toHaveBeenCalledWith(1, null, '신규폴더');
    expect(JSON.parse(out as string)).toMatchObject({ folderId: 10, name: '신규폴더' });
  });

  // WP-369: 파일·폴더 이름변경·이동은 한 도구씩 — driveFileId·folderId 로 갈라 요청자 신원의 공유 클라이언트(sc)로 보낸다.
  it('rename_drive_item → folderId 면 sc.renameDriveFolder, driveFileId 면 sc.renameDriveFile', async () => {
    const c = client();
    await find(buildTools(c, 7, 'assistant'), 'rename_drive_item').handler({ folderId: 4, name: '새이름' });
    expect(c.sc.renameDriveFolder).toHaveBeenCalledWith(4, '새이름');
    await find(buildTools(c, 7, 'assistant'), 'rename_drive_item').handler({ driveFileId: 5, name: '새이름.pdf' });
    expect(c.sc.renameDriveFile).toHaveBeenCalledWith(5, '새이름.pdf');
  });

  it('move_drive_item — 폴더는 대상 생략 시 루트(null)로, 파일은 driveFileId 를 sc.moveDriveFile 에 넘기고 옛 fileId 파라미터는 거부한다', async () => {
    const c = client();
    expect(await find(buildTools(c, 7, 'assistant'), 'move_drive_item').handler({ folderId: 4 })).toBe('ok');
    expect(c.sc.moveDriveFolder).toHaveBeenCalledWith(4, null, undefined);
    await find(buildTools(c, 7, 'assistant'), 'move_drive_item').handler({ driveFileId: 5, targetFolderId: 3 });
    expect(c.sc.moveDriveFile).toHaveBeenCalledWith(5, 3, undefined);
    await expect(find(buildTools(c, 7, 'assistant'), 'move_drive_item').handler({ fileId: 812, targetFolderId: 3 })).rejects.toThrow();
  });

  // WP-354: 공유 도구를 그대로 쓴다 — 복사·첨부 가져오기가 요청자 신원의 클라이언트(sc)로 나간다.
  it('copy_drive_item·import_attachment_to_drive 는 공유 클라이언트(sc)로 호출된다', async () => {
    const c = client();
    await find(buildTools(c, 7, 'assistant'), 'copy_drive_item').handler({ folderId: 8, targetFolderId: 3 });
    expect(c.sc.copyDriveFolder).toHaveBeenCalledWith(8, 3, undefined);
    await find(buildTools(c, 7, 'assistant'), 'import_attachment_to_drive').handler({ spaceId: 2, attachmentId: 900 });
    expect(c.sc.importAttachmentToDrive).toHaveBeenCalledWith(2, null, 900);
    // WP-1400: 메일 첨부(mailAttachmentId)도 같은 공유 클라이언트로 메일 첨부 저장을 부른다.
    await find(buildTools(c, 7, 'assistant'), 'import_attachment_to_drive').handler({ spaceId: 2, mailAttachmentId: 31 });
    expect(c.sc.saveMailAttachmentToDrive).toHaveBeenCalledWith(31, 2, null);
  });

  // WP-369 R6: AI Chat 의 create_drive_file 은 content 모드만 — 업로드 링크는 API 를 부르지 않고 오류로 안내한다. 스키마는 공유본 그대로(패리티).
  it('create_drive_file(assistant) — content 가 있으면 공유 핸들러로 텍스트 파일을 만들고, 없거나 null 이면 업로드 링크를 만들지 않는다', async () => {
    const c = client();
    const t = find(buildTools(c, 7, 'assistant'), 'create_drive_file');
    const out = await t.handler({ spaceId: 2, name: '요약.md', content: '# 요약' });
    expect(c.sc.createDriveTextFile).toHaveBeenCalledWith(2, null, '요약.md', '# 요약');
    expect(JSON.parse(out as string)).toMatchObject({ driveFileId: 8, name: 'a.md' });
    await t.handler({ spaceId: 2, name: '빈.txt', content: '' });
    expect(c.sc.createDriveTextFile).toHaveBeenLastCalledWith(2, null, '빈.txt', '');
    await expect(t.handler({ spaceId: 2, name: '보고서.pdf' })).rejects.toThrow(/웹 드라이브 화면에서 직접 올리라고/);
    await expect(t.handler({ spaceId: 2, name: '보고서.pdf', content: null })).rejects.toThrow(/업로드 링크를 만들 수 없습니다/);
    // 기존 파일 갱신(driveFileId)도 content 가 있을 때만 — 없으면 파일에 묶인 업로드 링크도 만들지 않는다.
    const updated = await t.handler({ driveFileId: 8, content: '# 고친 요약' });
    expect(c.sc.updateDriveTextFile).toHaveBeenCalledWith(8, '# 고친 요약');
    expect(JSON.parse(updated as string)).toMatchObject({ driveFileId: 8, versionCount: 2 });
    await expect(t.handler({ driveFileId: 8 })).rejects.toThrow(/업로드 링크를 만들 수 없습니다/);
    await expect(t.handler({ driveFileId: 8, content: null })).rejects.toThrow(/업로드 링크를 만들 수 없습니다/);
    expect(c.sc.createDriveUploadLink).not.toHaveBeenCalled();
    expect(c.sc.createDriveVersionUploadLink).not.toHaveBeenCalled();
    // 설명은 AI Chat 이 쓸 수 있는 content 모드만 말한다 — 공유본의 업로드 링크·curl 안내는 싣지 않는다(쓸 수 없는 안내와 토큰 낭비).
    expect(t.description).toMatch(/^AI Chat 에서는 content/);
    expect(t.description).toContain('driveFileId+content');
    // 공유 설명의 content 모드 부분을 그대로 붙인다 — 공유 설명이 바뀌면 AI Chat 판도 따라온다.
    expect(t.description).toContain('driveFileId must be a text file');
    expect(t.description).not.toMatch(/curl|uploadUrl|one-time upload link|maxBytes/);
  });

  // WP-421 결정 8: AI Chat 의 upload_file 은 텍스트 전용 — 웹 사용자에게는 셸이 없어 업로드 링크를 쓸 수 없다. 요청자 신원(assistant)에만 싣고
  // 쓰기라 라우터 목록이 아니라 담당 subagent(issue-agent·messaging-agent frontmatter)에만 둔다.
  it('upload_file 은 assistant 에만 있고(라우터 목록에는 없음) content 가 없으면 API 를 부르지 않고 오류', async () => {
    const c = client();
    const t = find(buildTools(c, 7, 'assistant'), 'upload_file');
    expect(ASSISTANT_ROUTER_TOOLS).not.toContain('upload_file');
    const out = await t.handler({ name: '요약.md', content: '# 요약' });
    expect(c.toolClient).toHaveBeenCalledWith(7);
    expect(c.sc.createStagedTextFile).toHaveBeenCalledWith('요약.md', '# 요약');
    expect(JSON.parse(out as string)).toMatchObject({ fileId: 950, name: '요약.md' });
    // 빈 문자열은 빈 파일(content 모드)이다.
    await t.handler({ name: '빈.txt', content: '' });
    expect(c.sc.createStagedTextFile).toHaveBeenLastCalledWith('빈.txt', '');
    await expect(t.handler({ name: '보고서.pdf' })).rejects.toThrow(/AI Chat 에서는 업로드 링크를 만들 수 없습니다/);
    await expect(t.handler({ name: '보고서.pdf', content: null })).rejects.toThrow(/AI Chat 에서는 업로드 링크를 만들 수 없습니다/);
    expect(c.sc.createStagedUploadLink).not.toHaveBeenCalled();
    // 설명은 한국어 머리말 + 공유 설명의 content 모드 부분만 — 링크·curl 안내는 싣지 않는다.
    expect(t.description).toMatch(/^AI Chat 에서는/);
    expect(t.description).toContain('Stages a file to attach');
    expect(t.description).not.toMatch(/curl|uploadUrl|one-time upload link|maxBytes/);
    // 스키마·힌트는 공유본 그대로(패리티).
    expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
  });

  // WP-1705: AI Chat 판도 source 갈래(읽을 수 있는 첨부 복사)는 셸 없이 되므로 허용한다 — 링크 거절은 content·source 가 둘 다 없을 때만.
  it('assistant upload_file 은 source 로 읽을 수 있는 첨부를 복사한다(링크 거절 없음, WP-1705)', async () => {
    const c = client();
    const t = find(buildTools(c, 7, 'assistant'), 'upload_file');
    const out = await t.handler({ source: 'issue_chat', issueKey: 'WP-1', messageId: 3, attachmentId: 5, name: '캡처.png' });
    expect(c.toolClient).toHaveBeenCalledWith(7);
    expect(c.sc.copyToStagedFile).toHaveBeenCalledWith({ source: 'issue_chat', issueKey: 'WP-1', messageId: 3, attachmentId: 5, name: '캡처.png' });
    expect(JSON.parse(out as string)).toMatchObject({ fileId: 951 });
    expect(c.sc.createStagedUploadLink).not.toHaveBeenCalled();
  });

  it('반복 회차(recurring) upload_file 은 source 로 읽을 수 있는 첨부를 복사한다(content 없이도 링크 거절 없음, WP-1705)', async () => {
    const c = client();
    const out = await find(buildTools(c, AGENT_ID, 'recurring'), 'upload_file').handler({ source: 'issue', issueKey: 'WP-1', attachmentId: 5 });
    expect(c.sc.copyToStagedFile).toHaveBeenCalledWith({ source: 'issue', issueKey: 'WP-1', attachmentId: 5 });
    expect(JSON.parse(out as string)).toMatchObject({ fileId: 951 });
    expect(c.sc.createStagedUploadLink).not.toHaveBeenCalled();
  });

  it('upload_file 은 에이전트 신원 issue·messaging·chat·home 프로필에는 없다(WP-421 결정 8)', () => {
    for (const p of ['issue', 'chat', 'home', 'messaging'] as McpProfile[]) {
      expect(buildTools(client(), AGENT_ID, p).map((t) => t.name), p).not.toContain('upload_file');
    }
    expect(buildTools(client(), AGENT_ID, 'messaging', undefined, { actorId: 7, channelId: 9 }).map((t) => t.name)).not.toContain('upload_file');
  });

  it('create_drive_download_link(assistant) — 요청자 신원의 공유 클라이언트로 링크를 만든다', async () => {
    const c = client();
    const out = await find(buildTools(c, 7, 'assistant'), 'create_drive_download_link').handler({ driveFileId: 5 });
    expect(c.toolClient).toHaveBeenCalledWith(7);
    expect(c.sc.createDriveDownloadLink).toHaveBeenCalledWith(5);
    expect(JSON.parse(out as string)).toMatchObject({ downloadUrl: 'https://w.example/dl', singleUse: true }); // WP-1523: 화면 주소 url 과 구분
  });

  it('옛 이름(create_folder·rename_folder·move_folder·move_file, WP-369 의 rename/move_drive_file·folder·read_attachment, WP-421 의 unwatch_issue·add/remove_reaction)은 어떤 프로필에도 없다', () => {
    const old = [
      'create_folder', 'rename_folder', 'move_folder', 'move_file',
      'rename_drive_file', 'rename_drive_folder', 'move_drive_file', 'move_drive_folder', 'read_attachment',
      // WP-421: watch_issue·react 로 합쳐진 이름, WP-812: 의존관계 추가·제거는 link_issues 로, react_to_message 는 react 로
      'unwatch_issue', 'add_reaction', 'remove_reaction', 'add_issue_dependency', 'remove_issue_dependency', 'react_to_message',
    ];
    for (const p of CORE_PROFILES) {
      const names = buildTools(client(), AGENT_ID, p).map((t) => t.name);
      expect(names.filter((n) => old.includes(n)), p).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// #856 확인카드 제안 — 참석자·프로젝트 멤버·채널 초대·이슈/코멘트/노트 삭제
// ---------------------------------------------------------------------------
describe('#856 propose 도구', () => {
  type Proposal = Parameters<HostBridge['onProposal']>[0];
  const member = (o: Partial<{ userId: number; username: string; name: string; active: boolean }>) => ({
    userId: 5, username: 'minsu', name: '김민수', kind: 'HUMAN', active: true, ...o,
  });
  /** username 정확일치로만 찾히는 디렉터리. */
  const directory = (c: TestClient, rows: ReturnType<typeof member>[]) =>
    c.sc.searchMembers.mockImplementation(async (p: { search?: string }) => rows.filter((r) => r.username.includes(p.search ?? '')));
  const run = async (c: TestClient, name: string, args: Record<string, unknown>) => {
    const sink: Proposal[] = [];
    const out = await find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), name).handler(args);
    return { out, sink };
  };

  // WP-3627: AI 문구와 다른 줄로, 실행기에 넘기는 eventId 로 읽은 일정을 보인다.
  const EVENT = { title: '주간 회의', startsAt: '2026-06-26T01:00:00Z', endsAt: '2026-06-26T02:00:00Z', allDay: false, recurrenceRule: null };
  const ATTENDEE_CASES: [string, Record<string, unknown>, string][] = [
    ['propose_add_attendees', { attendees: ['minsu'] }, '초대: 김민수(minsu)'],
    ['propose_remove_attendee', { username: 'minsu' }, '제거: 김민수(minsu)'],
  ];
  it.each(ATTENDEE_CASES)('%s 카드에 서버에서 읽은 일정 제목·시각 줄을 보인다', async (name, args, last) => {
    const c = client();
    directory(c, [member({})]);
    c.sc.getEvent.mockResolvedValue(EVENT);
    const { sink } = await run(c, name, { eventId: 9, ...args, summary: '팀 점심' });
    expect(sink[0].summary).toBe(`팀 점심\n일정: 주간 회의\n시각: 2026-06-26(금) 10:00~11:00 KST\n${last}`);
    expect(c.sc.getEvent).toHaveBeenCalledWith(9);
  });

  it('반복 일정이면 모든 회차에 적용됨을 시각 줄에 적는다', async () => {
    const c = client();
    directory(c, [member({})]);
    c.sc.getEvent.mockResolvedValue({ ...EVENT, recurrenceRule: 'FREQ=WEEKLY' });
    const { sink } = await run(c, 'propose_add_attendees', { eventId: 9, attendees: ['minsu'], summary: 's' });
    expect(sink[0].summary.split('\n')[2]).toBe('시각: 2026-06-26(금) 10:00~11:00 KST (반복이 시작된 시각 — 모든 회차에 적용됩니다)');
  });

  it('종일 일정은 카드에도 날짜와 종일로 보인다', async () => {
    const c = client();
    directory(c, [member({})]);
    c.sc.getEvent.mockResolvedValue({ ...EVENT, startsAt: '2026-06-25T15:00:00Z', endsAt: '2026-06-28T15:00:00Z', allDay: true });
    const { sink } = await run(c, 'propose_add_attendees', { eventId: 9, attendees: ['minsu'], summary: 's' });
    expect(sink[0].summary.split('\n')[2]).toBe('시각: 2026-06-26(금)~2026-06-28(일) 종일');
  });

  it.each([
    ['폭 없는 공백', '\u200b'],
    ['한글 채움 문자', '\u3164'],
    ['점자 빈칸', '\u2800'],
    ['결합 문자만', ' \u0301'],
  ])('제목이 %s뿐이면 제목 없음과 번호를 보인다', async (_, title) => {
    const c = client();
    directory(c, [member({})]);
    c.sc.getEvent.mockResolvedValue({ ...EVENT, title });
    const { sink } = await run(c, 'propose_add_attendees', { eventId: 9, attendees: ['minsu'], summary: 's' });
    expect(sink[0].summary.split('\n')[1]).toBe('일정: 제목 없음(#9)');
  });

  it.each(ATTENDEE_CASES)('%s — 일정을 읽지 못하면 카드를 만들지 않고 오류를 전파한다', async (name, args) => {
    const c = client();
    directory(c, [member({})]);
    c.sc.getEvent.mockRejectedValue(Object.assign(new Error('일정을 찾을 수 없습니다'), { response: { status: 404 } }));
    const sink: Proposal[] = [];
    const tool = find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), name);
    await expect(tool.handler({ eventId: 9, ...args, summary: 's' })).rejects.toThrow('일정을 찾을 수 없습니다');
    expect(sink).toHaveLength(0);
  });

  it('propose_add_attendees → username 을 id 로 해석하고 주최자(요청자)는 빼며 이름을 summary 에 덧붙인다', async () => {
    const c = client();
    directory(c, [member({}), member({ userId: AGENT_ID, username: 'me', name: '나' })]);
    const { sink } = await run(c, 'propose_add_attendees', { eventId: 9, attendees: ['minsu', 'me'], summary: '회의에 초대' });
    expect(sink[0]).toMatchObject({ actionType: 'calendar.add_attendees', params: { id: 9, userIds: [5] } });
    expect(sink[0].summary).toContain('김민수(minsu)');
    expect(c.validateAction).toHaveBeenCalledWith(AGENT_ID, 'calendar.add_attendees', { id: 9, userIds: [5] });
  });

  it('propose_add_attendees → 없는 username·주최자뿐이면 카드를 만들지 않는다', async () => {
    const c = client();
    directory(c, [member({ userId: AGENT_ID, username: 'me', name: '나' })]);
    expect((await run(c, 'propose_add_attendees', { eventId: 9, attendees: ['ghost'], summary: 's' })).out).toContain('ghost');
    const onlyMe = await run(c, 'propose_add_attendees', { eventId: 9, attendees: ['me'], summary: 's' });
    expect(onlyMe.out).toContain('초대할 참석자가 없습니다');
    expect(onlyMe.sink).toHaveLength(0);
  });

  it('propose_remove_attendee → 대상 id 로 제안, 주최자 본인이면 거절(서버는 조용히 무시하므로)', async () => {
    const c = client();
    directory(c, [member({}), member({ userId: AGENT_ID, username: 'me', name: '나' })]);
    const ok = await run(c, 'propose_remove_attendee', { eventId: 9, username: 'minsu', summary: 's' });
    expect(ok.sink[0]).toMatchObject({ actionType: 'calendar.remove_attendee', params: { id: 9, userId: 5 } });
    const self = await run(c, 'propose_remove_attendee', { eventId: 9, username: 'me', summary: 's' });
    expect(self.out).toContain('주최자 본인');
    expect(self.sink).toHaveLength(0);
  });

  it('VIEWER 역할도 카드로 제안한다(추가·역할 변경, WP-3065)', async () => {
    const c = client();
    c.sc.searchMembers.mockResolvedValue([{ userId: 5, username: 'minsu', name: '김민수', active: true }]);
    const add = await run(c, 'propose_add_project_member', { projectKey: 'WP', username: 'minsu', role: 'VIEWER', summary: 's' });
    expect(add.sink[0]).toMatchObject({ actionType: 'project.add_member', params: { key: 'WP', userId: 5, role: 'VIEWER' } });
    const chg = await run(c, 'propose_update_project_member_role', { projectKey: 'WP', username: 'minsu', role: 'VIEWER', summary: 's' });
    expect(chg.sink[0]).toMatchObject({ actionType: 'project.update_member_role', params: { key: 'WP', userId: 5, role: 'VIEWER' } });
  });

  it('propose_update_project_member_role / propose_remove_project_member → key·userId 로 매핑', async () => {
    const c = client();
    directory(c, [member({})]);
    const role = await run(c, 'propose_update_project_member_role', { projectKey: 'WP', username: 'minsu', role: 'OWNER', summary: 's' });
    expect(role.sink[0]).toMatchObject({ actionType: 'project.update_member_role', params: { key: 'WP', userId: 5, role: 'OWNER' } });
    const rm = await run(c, 'propose_remove_project_member', { projectKey: 'WP', username: 'minsu', summary: '민수 제외' });
    expect(rm.sink[0]).toMatchObject({ actionType: 'project.remove_member', params: { key: 'WP', userId: 5 } });
  });

  // WP-3624: AI 문구와 role 이 달라도 카드에는 실행기에 넘기는 role 이 보인다.
  it.each(
    ['propose_add_project_member', 'propose_update_project_member_role'].flatMap((name) =>
      [['OWNER', '소유자'], ['MEMBER', '멤버'], ['VIEWER', '보기 전용']].map(([role, label]) => [name, role, label]),
    ),
  )('%s(role=%s) 카드에 프로젝트·대상과 적용할 역할 %s 줄을 보인다', async (name, role, label) => {
    const c = client();
    directory(c, [member({})]);
    c.sc.getProject.mockResolvedValue({ key: 'WP', name: '워크플레이스' });
    const { sink } = await run(c, name, { projectKey: 'WP', username: 'minsu', role, summary: '김민수를 멤버로 둡니다' });
    expect(sink[0].summary).toBe(`김민수를 멤버로 둡니다\n프로젝트: 워크플레이스(WP)\n대상: 김민수(minsu)\n적용할 역할: ${label}`);
    expect(c.sc.getProject).toHaveBeenCalledWith('WP');
  });

  it.each([['PRIVATE', '비공개'], ['PUBLIC', '공개']])('propose_add_channel_member 카드에 채널(%s)·대상 줄을 보인다', async (visibility, label) => {
    const c = client();
    directory(c, [member({})]);
    c.sc.getChannel.mockResolvedValueOnce({ id: 3, name: '인사팀', visibility });
    const { sink } = await run(c, 'propose_add_channel_member', { channelId: 3, username: 'minsu', summary: '채널에 초대합니다' });
    expect(sink[0].summary).toBe(`채널에 초대합니다\n채널: 인사팀(${label}, #3)\n대상: 김민수(minsu)`);
    expect(c.sc.getChannel).toHaveBeenCalledWith(3);
  });

  // WP-3627: 제거도 AI 문구와 다른 줄로 서버가 확인한 프로젝트·대상을 보인다.
  it('propose_remove_project_member 카드에 프로젝트·대상 줄과 서버가 센 담당 해제 이슈 수를 보인다', async () => {
    const c = client();
    vi.mocked(c.countAssignedIssues).mockResolvedValue(3);
    directory(c, [member({})]);
    c.sc.getProject.mockResolvedValue({ key: 'OPS', name: '운영' });
    const { sink } = await run(c, 'propose_remove_project_member', { projectKey: 'OPS', username: 'minsu', summary: 'WP에서 김민수를 제거합니다' });
    expect(sink[0].summary).toBe('WP에서 김민수를 제거합니다\n프로젝트: 운영(OPS)\n대상: 김민수(minsu)\n(이 사람이 지금 담당 중인 이 프로젝트 이슈 3개에서 담당자 지정도 해제됩니다)');
    expect(c.sc.getProject).toHaveBeenCalledWith('OPS');
    expect(c.countAssignedIssues).toHaveBeenCalledWith(AGENT_ID, 'OPS', 5);
  });

  // 부서로도 멤버면 제거해도 담당이 남아 서버가 0 을 준다(WP-1057) — 풀리지 않을 담당을 풀린다고 알리지 않는다.
  it('propose_remove_project_member — 풀리는 담당이 없으면 안내 줄이 없다', async () => {
    const c = client();
    directory(c, [member({})]);
    c.sc.getProject.mockResolvedValue({ key: 'OPS', name: '운영' });
    const { sink } = await run(c, 'propose_remove_project_member', { projectKey: 'OPS', username: 'minsu', summary: '제거합니다' });
    expect(sink[0].summary).toBe('제거합니다\n프로젝트: 운영(OPS)\n대상: 김민수(minsu)');
  });

  it('propose_remove_project_member — 담당 이슈 수를 읽지 못하면 카드를 만들지 않고 오류를 전파한다', async () => {
    const c = client();
    directory(c, [member({})]);
    vi.mocked(c.countAssignedIssues).mockRejectedValue(new Error('일시적인 오류입니다'));
    const sink: Proposal[] = [];
    const tool = find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_remove_project_member');
    await expect(tool.handler({ projectKey: 'OPS', username: 'minsu', summary: 's' })).rejects.toThrow('일시적인 오류입니다');
    expect(sink).toHaveLength(0);
  });

  // WP-3627: 삭제 대상 프로젝트도 실행기에 넘기는 키로 서버에서 읽어 보인다.
  it('propose_delete_project 카드에 프로젝트 줄을 보인다', async () => {
    const c = client();
    c.sc.getProject.mockResolvedValue({ key: 'OPS', name: '운영' });
    const { sink } = await run(c, 'propose_delete_project', { projectKey: 'OPS', summary: 'WP 프로젝트를 삭제합니다' });
    expect(sink[0].summary).toBe('WP 프로젝트를 삭제합니다\n프로젝트: 운영(OPS)');
  });

  // WP-3624: 어디에 권한을 주는지 확인하지 못했으면 카드를 만들지 않는다.
  it('프로젝트·채널을 읽지 못하면 카드를 만들지 않고 오류를 전파한다', async () => {
    const c = client();
    directory(c, [member({})]);
    const notFound = Object.assign(new Error('찾을 수 없습니다'), { response: { status: 404 } });
    c.sc.getProject.mockRejectedValue(notFound);
    c.sc.getChannel.mockRejectedValueOnce(notFound);
    const sink: Proposal[] = [];
    const tools = buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink));
    for (const [name, args] of [
      ['propose_add_project_member', { projectKey: 'NOPE', username: 'minsu', role: 'MEMBER', summary: 's' }],
      ['propose_update_project_member_role', { projectKey: 'NOPE', username: 'minsu', role: 'MEMBER', summary: 's' }],
      ['propose_add_channel_member', { channelId: 99, username: 'minsu', summary: 's' }],
      ['propose_remove_project_member', { projectKey: 'NOPE', username: 'minsu', summary: 's' }],
      ['propose_delete_project', { projectKey: 'NOPE', summary: 's' }],
    ] as const) {
      await expect(find(tools, name).handler(args)).rejects.toThrow('찾을 수 없습니다');
    }
    expect(sink).toHaveLength(0);
  });

  it('카드 줄에서 방향 제어·보이지 않는 문자를 지우고 이모지를 잇는 U+200D 는 남긴다', async () => {
    const c = client();
    directory(c, [member({ name: '김\u202e민수\u2066\u200b 👩\u200d💻' })]);
    c.sc.getProject.mockResolvedValue({ key: 'WP', name: '워크\u202e플레이스' });
    const { sink } = await run(c, 'propose_add_project_member', { projectKey: 'WP', username: 'minsu', role: 'MEMBER', summary: '추가\u202e합니다' });
    expect(sink[0].summary).toBe('추가합니다\n프로젝트: 워크플레이스(WP)\n대상: 김민수 👩\u200d💻(minsu)\n적용할 역할: 멤버');
  });

  it('구성원 이름 속 줄바꿈은 대상 줄을 벗어나 가짜 역할 줄을 만들지 못한다', async () => {
    const c = client();
    directory(c, [member({ name: '김민수\n적용할 역할: 멤버' })]);
    const { sink } = await run(c, 'propose_add_project_member', { projectKey: 'WP', username: 'minsu', role: 'OWNER', summary: 's' });
    expect(sink[0].summary.split('\n')).toEqual(['s', '프로젝트: WP', '대상: 김민수 적용할 역할: 멤버(minsu)', '적용할 역할: 소유자']);
  });

  it('propose_add_channel_member → 활성 구성원만, channelId 는 params.id', async () => {
    const c = client();
    directory(c, [member({}), member({ userId: 6, username: 'retired', name: '퇴사자', active: false })]);
    const ok = await run(c, 'propose_add_channel_member', { channelId: 3, username: 'minsu', summary: 's' });
    expect(ok.sink[0]).toMatchObject({ actionType: 'messaging.add_channel_member', params: { id: 3, userId: 5 } });
    const inactive = await run(c, 'propose_add_channel_member', { channelId: 3, username: 'retired', summary: 's' });
    expect(inactive.out).toContain('비활성');
    expect(inactive.sink).toHaveLength(0);
  });

  it('propose_leave_channel → 비공개 채널만 제안(params.id), 공개 채널은 leave_channel 로 안내', async () => {
    const c = client();
    c.sc.getChannel.mockResolvedValueOnce({ id: 3, name: '인사팀', visibility: 'PRIVATE' });
    const priv = await run(c, 'propose_leave_channel', { channelId: 3, summary: '인사팀 채널 나가기' });
    expect(priv.sink[0]).toMatchObject({ actionType: 'messaging.leave_channel', params: { id: 3 } });
    expect(priv.sink[0].summary).toContain('다시 초대받아야');
    c.sc.getChannel.mockResolvedValueOnce({ id: 4, name: '공지', visibility: 'PUBLIC' });
    const pub = await run(c, 'propose_leave_channel', { channelId: 4, summary: 's' });
    expect(pub.out).toContain('leave_channel');
    expect(pub.sink).toHaveLength(0);
  });

  it('propose_delete_issue → key·number 로 매핑하고 일반 이슈의 하위 이슈 연쇄 삭제를 summary 에 보인다', async () => {
    const c = client();
    c.sc.getIssueDetail.mockResolvedValue({ summary: { title: '태스크', childCount: 3, type: { name: 'TASK' } } });
    const { sink } = await run(c, 'propose_delete_issue', { issueKey: 'WP-12', summary: '태스크 삭제' });
    expect(sink[0]).toMatchObject({ actionType: 'issue.delete', params: { key: 'WP', number: 12 } });
    expect(sink[0].summary).toContain('하위 이슈 3건도 함께 삭제');
  });

  // WP-1038: 에픽을 지우면 하위는 남고 에픽 연결만 풀린다 — 카드가 「함께 삭제」로 잘못 안내하지 않아야 한다.
  it('propose_delete_issue → 에픽이면 하위 이슈는 지워지지 않고 에픽 연결만 풀린다고 summary 에 보인다', async () => {
    const c = client();
    c.sc.getIssueDetail.mockResolvedValue({ summary: { title: '에픽', childCount: 3, type: { name: 'EPIC' } } });
    const { sink } = await run(c, 'propose_delete_issue', { issueKey: 'WP-12', summary: '에픽 삭제' });
    expect(sink[0]).toMatchObject({ actionType: 'issue.delete', params: { key: 'WP', number: 12 } });
    expect(sink[0].summary).toContain('하위 이슈 3건은 지워지지 않고 에픽 연결만 풀립니다');
    expect(sink[0].summary).not.toContain('함께 삭제');
  });

  it('propose_delete_comment → issueKey 를 key·number 로, commentId 는 그대로', async () => {
    const c = client();
    const { sink } = await run(c, 'propose_delete_comment', { issueKey: 'WP-12', commentId: 44, summary: 's' });
    expect(sink[0]).toMatchObject({ actionType: 'issue.delete_comment', params: { key: 'WP', number: 12, commentId: 44 } });
  });

  it('propose_delete_wiki_page → 하위 페이지(손자 포함) 수와 영구 삭제를 summary 에 보인다', async () => {
    const c = client();
    c.sc.getWikiPage.mockResolvedValue({ spaceId: 2, title: '설계' });
    c.sc.listWikiPages.mockResolvedValue([
      { id: 10, parentId: null, title: '설계', position: 0 },
      { id: 11, parentId: 10, title: 'A', position: 0 },
      { id: 12, parentId: 11, title: 'A-1', position: 0 },
      { id: 13, parentId: null, title: '무관', position: 1 },
    ]);
    const { sink } = await run(c, 'propose_delete_wiki_page', { pageId: 10, summary: '설계 삭제' });
    expect(sink[0]).toMatchObject({ actionType: 'wiki.delete_page', params: { id: 10 } });
    expect(sink[0].summary).toContain('하위 페이지 2개 포함, 영구 삭제');
  });

  // 카드가 줄을 살려 그리므로, AI 가 쓴 요약에 줄바꿈이 있으면 서버가 확인한 줄(참석자·초대 등)처럼 보인다.
  it('AI 가 쓴 summary 의 줄바꿈은 공백으로 바꾸고 서버가 확인한 줄만 따로 둔다 (WP-3618)', async () => {
    const c = client();
    directory(c, [member({})]);
    const summary = '팀 미팅\n참석자: 홍길동(hong)';
    const flat = '팀 미팅 참석자: 홍길동(hong)';
    const invite = await run(c, 'propose_add_attendees', { eventId: 9, attendees: ['minsu'], summary });
    expect(invite.sink[0].summary).toBe(`${flat}\n일정: 제목 없음(#9)\n초대: 김민수(minsu)`);
    // 조회한 대상이 없어도 summary 는 한 줄이고, 서버가 확인한 줄만 따로 붙는다.
    const comment = await run(c, 'propose_delete_comment', { issueKey: 'WP-12', commentId: 44, summary });
    expect(comment.sink[0].summary).toBe(`${flat}\n코멘트: WP-12 · 내용을 확인하지 못했습니다(#44)`);
    const event = await run(c, 'propose_create_event', {
      title: '팀 미팅', startsAt: '2026-06-26T10:00:00+09:00', endsAt: '2026-06-26T11:00:00+09:00', summary,
    });
    expect(event.sink[0].summary).toBe(flat);
  });

  it('덧붙이는 줄에 든 이슈·노트·채널 이름의 줄바꿈도 공백으로 바꾼다 (WP-3618)', async () => {
    const c = client();
    c.sc.getIssueDetail.mockResolvedValue({ summary: { title: '제목\n초대: 홍길동', childCount: 0, type: { name: 'TASK' } } });
    const issue = await run(c, 'propose_delete_issue', { issueKey: 'WP-12', summary: '삭제' });
    expect(issue.sink[0].summary).toBe('삭제\n(WP-12 "제목 초대: 홍길동" — 복원할 수 없습니다)');
    c.sc.getWikiPage.mockResolvedValue({ title: '설계\n둘째 줄' });
    const wiki = await run(c, 'propose_delete_wiki_page', { pageId: 10, summary: '삭제' });
    expect(wiki.sink[0].summary).toBe('삭제\n("설계 둘째 줄" — 영구 삭제)');
    c.sc.getChannel.mockResolvedValueOnce({ id: 3, name: '인사\n팀', visibility: 'PRIVATE' });
    const leave = await run(c, 'propose_leave_channel', { channelId: 3, summary: '나가기' });
    expect(leave.sink[0].summary).toBe("나가기\n(비공개 채널 '인사 팀' — 나가면 다시 초대받아야 돌아올 수 있습니다)");
  });

  it('서버 사전검증 4xx 면 카드를 만들지 않고 사유를 전파한다', async () => {
    const c = client();
    vi.mocked(c.validateAction).mockRejectedValue(Object.assign(new Error('소유자가 최소 1명 이상 있어야 합니다'), { response: { status: 409 } }));
    directory(c, [member({})]);
    const sink: Proposal[] = [];
    await expect(
      find(buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(sink)), 'propose_remove_project_member').handler({
        projectKey: 'WP', username: 'minsu', summary: 's',
      }),
    ).rejects.toThrow('소유자가 최소 1명');
    expect(sink).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// WP-348: 확인 카드와 외부 MCP 직접 실행 도구가 같은 해석 결과를 내는지(공유 헬퍼 패리티)
// ---------------------------------------------------------------------------
describe('WP-348 확인 카드 ↔ create_event·update_event 해석 패리티', () => {
  const ORGANIZER = 7;
  const directory = [
    { userId: 5, username: 'minsu', name: '김민수', active: true },
    { userId: 6, username: 'jiyoung', name: '이지영', active: true },
    { userId: 7, username: 'me', name: '나', active: true },
    { userId: 9, username: 'retired', name: '퇴사자', active: false },
  ];
  /** 같은 디렉터리·같은 기존 일정·같은 주최자(카드=agentId, 직접 실행=getMe)를 쓰는 두 경로를 만든다. */
  function setup(eventDetail: Record<string, unknown> = {}) {
    const c = client();
    c.sc.searchMembers.mockImplementation(async ({ search }: { search?: string }) => directory.filter((m) => m.username === search));
    c.sc.getMe.mockResolvedValue({ id: ORGANIZER, username: 'me' });
    c.sc.listEvents.mockResolvedValue([{ id: 3, title: '기존 회의', startsAt: 'a', endsAt: 'b', location: '3층' }]);
    c.sc.getEvent.mockResolvedValue({
      title: 't', description: null, startsAt: 's', endsAt: 'e', allDay: false, location: null, color: null,
      reminderMinutes: null, recurrenceRule: null,
      attendees: [{ userId: ORGANIZER, username: 'me' }, { userId: 6, username: 'jiyoung' }],
      ...eventDetail,
    });
    const proposals: { actionType: string; summary: string; params: Record<string, unknown> }[] = [];
    const cards = buildTools(c, ORGANIZER, 'assistant', undefined, undefined, collectingBridge(proposals));
    const direct = buildSharedTools(c.sc);
    const tool = (name: string) => direct.find((t) => t.name === name)!;
    return { c, proposals, card: (n: string) => find(cards, n), tool };
  }

  it('같은 입력 → 같은 참석자 id·보정된 시간대·충돌 목록', async () => {
    const { c, proposals, card, tool } = setup();
    const input = { title: '회의', startsAt: '2026-06-20T14:00:00', endsAt: '2026-06-20T15:00:00', attendees: ['minsu', 'me', 'jiyoung', 'minsu'] };
    await card('propose_create_event').handler({ ...input, summary: '회의' });
    const out = JSON.parse((await tool('create_event').handler(input)) as string);

    const [p] = proposals;
    const [body] = c.sc.createEvent.mock.calls[0];
    expect(body.attendeeUserIds).toEqual(p.params.attendeeUserIds);
    expect(body.attendeeUserIds).toEqual([5, 6]);
    expect([body.startsAt, body.endsAt]).toEqual([p.params.startsAt, p.params.endsAt]);
    expect(body.startsAt).toBe('2026-06-20T14:00:00+09:00');
    expect(out.conflicts).toEqual(p.params.conflicts);
    expect(out.conflicts).toEqual([{ id: 3, title: '기존 회의', startsAt: 'a', endsAt: 'b' }]);
  });

  it('참석자를 확정 못 하면 두 경로가 같은 사유로 멈춘다', async () => {
    const { c, proposals, card, tool } = setup();
    const input = { title: '회의', startsAt: '2026-06-20T14:00:00+09:00', endsAt: '2026-06-20T15:00:00+09:00', attendees: ['ghost', 'retired'] };
    const cardOut = await card('propose_create_event').handler({ ...input, summary: '회의' });
    await expect(tool('create_event').handler(input)).rejects.toThrow(cardOut as string);
    expect(proposals).toHaveLength(0);
    expect(c.sc.createEvent).not.toHaveBeenCalled();
  });

  it('참석자 추가·제거: propose_add_attendees·propose_remove_attendee 와 update_event 가 같은 user id 를 고른다', async () => {
    const { c, proposals, card, tool } = setup();
    await card('propose_add_attendees').handler({ eventId: 1, attendees: ['minsu', 'me'], summary: 's' });
    await card('propose_remove_attendee').handler({ eventId: 1, username: 'jiyoung', summary: 's' });
    await tool('update_event').handler({ eventId: 1, addAttendees: ['minsu', 'me'], removeAttendees: ['jiyoung'] });

    expect(proposals.map((p) => p.params)).toEqual([{ id: 1, userIds: [5] }, { id: 1, userId: 6 }]);
    expect(c.sc.addEventAttendees).toHaveBeenCalledWith(1, [5], { notify: true });
    expect(c.sc.removeEventAttendee).toHaveBeenCalledWith(1, 6);
  });

  it('주최자뿐인 추가·주최자 제거는 두 경로가 같은 문구로 거절한다', async () => {
    const { card, tool } = setup();
    const addCard = await card('propose_add_attendees').handler({ eventId: 1, attendees: ['me'], summary: 's' });
    await expect(tool('update_event').handler({ eventId: 1, addAttendees: ['me'] })).rejects.toThrow(addCard as string);
    const removeCard = await card('propose_remove_attendee').handler({ eventId: 1, username: 'me', summary: 's' });
    await expect(tool('update_event').handler({ eventId: 1, removeAttendees: ['me'] })).rejects.toThrow(removeCard as string);
  });
});

// WP-349: 프로젝트 생성·멤버 추가·채널 초대의 확인 카드와 외부 MCP 직접 실행 도구가 같은 입력·본문·대상 판정을 쓰는지(공유 헬퍼 패리티)
describe('WP-349 확인 카드 ↔ create_project·add_project_member·add_channel_member 패리티', () => {
  const directory = [
    { userId: 5, username: 'minsu', name: '김민수', active: true },
    { userId: 9, username: 'retired', name: '퇴사자', active: false },
  ];
  function setup() {
    const c = client();
    c.sc.searchMembers.mockImplementation(async ({ search }: { search?: string }) => directory.filter((m) => m.username === search));
    c.sc.addProjectMember.mockResolvedValue({ userId: 5, username: 'minsu', name: '김민수', role: 'MEMBER' });
    const proposals: { actionType: string; summary: string; params: Record<string, unknown> }[] = [];
    const cards = buildTools(c, AGENT_ID, 'assistant', undefined, undefined, collectingBridge(proposals));
    const direct = buildSharedTools(c.sc);
    const tool = (name: string) => direct.find((t) => t.name === name)!;
    return { c, proposals, card: (n: string) => find(cards, n), tool };
  }

  it('카드 입력 스키마는 직접 실행 도구 스키마에 정해진 필드만 더한 것이다(add_project_member 의 role 은 카드만)', () => {
    const { card, tool } = setup();
    const summary = { type: 'string', minLength: 1 };
    // add_project_member 의 role 은 직접 실행(MEMBER|VIEWER)과 카드(OWNER 까지 — OWNER 부여는 권한 변경이라 카드만) 모두에 있고 enum 만 다르다 —
    // 카드가 직접 실행 스키마의 role 을 이 값으로 덮어쓴 것이 기대값이다. 다른 도구에 role 이 새로 생기면 이 표가 깨진다.
    const role = { type: 'string', enum: ['OWNER', 'MEMBER', 'VIEWER'] };
    for (const [direct, cardName, extra] of [
      ['create_project', 'propose_create_project', { summary }],
      ['add_project_member', 'propose_add_project_member', { role, summary }], // role 은 직접 실행에도 있다(MEMBER|VIEWER) — 카드는 OWNER 까지
      ['add_channel_member', 'propose_add_channel_member', { summary }],
    ] as const) {
      const d = z.toJSONSchema(tool(direct).inputSchema) as { properties: Record<string, unknown>; required: string[] };
      const k = z.toJSONSchema(card(cardName).inputSchema) as { properties: Record<string, unknown>; required: string[] };
      expect(k.properties, cardName).toEqual({ ...d.properties, ...extra });
      expect(k.required, cardName).toEqual([...d.required, ...Object.keys(extra)]);
    }
    expect(Object.keys((z.toJSONSchema(tool('add_project_member').inputSchema) as { properties: object }).properties)).toEqual([
      'projectKey',
      'username',
      'role',
    ]);
  });

  it('프로젝트 생성: 카드 실행기 params 와 POST /projects 본문이 같다', async () => {
    const { c, proposals, card, tool } = setup();
    const input = { projectKey: 'NEW', name: '새 프로젝트', description: '설명', type: 'OPEN' };
    await card('propose_create_project').handler({ ...input, summary: 's' });
    await tool('create_project').handler(input);
    expect(proposals[0].actionType).toBe('project.create_project');
    expect(c.sc.createProject).toHaveBeenCalledWith(proposals[0].params);
    expect(proposals[0].params).toEqual({ key: 'NEW', name: '새 프로젝트', description: '설명', type: 'OPEN' });
  });

  // WP-2975: 카드 params 는 확인 카드 실행기가 CreateProjectRequest 로 엄격 역직렬화하므로 서버 필드명(sourceKey)이어야 한다.
  it('프로젝트 생성: 원본 프로젝트 인자는 카드 params 에서도 서버 필드명 sourceKey·copyItems 로 옮겨진다', async () => {
    const { c, proposals, card, tool } = setup();
    const input = { projectKey: 'IOS', name: 'iOS', sourceProjectKey: 'DEMO', copyItems: ['STATUSES', 'LABELS'] };
    await card('propose_create_project').handler({ ...input, summary: 's' });
    await tool('create_project').handler(input);
    expect(c.sc.createProject).toHaveBeenCalledWith(proposals[0].params);
    expect(proposals[0].params).toEqual({ key: 'IOS', name: 'iOS', sourceKey: 'DEMO', copyItems: ['STATUSES', 'LABELS'] });
  });

  it('멤버 추가·채널 초대: 같은 username 에서 같은 user id 를 고른다(직접 실행 멤버 추가는 MEMBER 고정)', async () => {
    const { c, proposals, card, tool } = setup();
    await card('propose_add_project_member').handler({ projectKey: 'WP', username: 'minsu', role: 'OWNER', summary: 's' });
    await tool('add_project_member').handler({ projectKey: 'WP', username: 'minsu' });
    await card('propose_add_channel_member').handler({ channelId: 3, username: 'minsu', summary: 's' });
    await tool('add_channel_member').handler({ channelId: 3, username: 'minsu' });

    expect(proposals.map((p) => [p.actionType, p.params])).toEqual([
      ['project.add_member', { key: 'WP', userId: 5, role: 'OWNER' }],
      ['messaging.add_channel_member', { id: 3, userId: 5 }],
    ]);
    // 카드는 OWNER 를 실을 수 있지만 직접 실행은 role 을 생략하면 MEMBER 로 추가한다(권한 부여는 카드만).
    expect(c.sc.addProjectMember).toHaveBeenCalledWith('WP', { userId: 5, role: 'MEMBER' });
    expect(c.sc.addChannelMember).toHaveBeenCalledWith(3, 5);
  });

  it('없는 username·비활성 계정은 두 경로가 같은 문구로 멈추고 아무것도 쓰지 않는다', async () => {
    const { c, proposals, card, tool } = setup();
    for (const username of ['ghost', 'retired']) {
      const projectCard = await card('propose_add_project_member').handler({ projectKey: 'WP', username, role: 'MEMBER', summary: 's' });
      await expect(tool('add_project_member').handler({ projectKey: 'WP', username })).rejects.toThrow(projectCard as string);
      const channelCard = await card('propose_add_channel_member').handler({ channelId: 3, username, summary: 's' });
      await expect(tool('add_channel_member').handler({ channelId: 3, username })).rejects.toThrow(channelCard as string);
    }
    expect(proposals).toHaveLength(0);
    expect(c.sc.addProjectMember).not.toHaveBeenCalled();
    expect(c.sc.addChannelMember).not.toHaveBeenCalled();
  });
});
