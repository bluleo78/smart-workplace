package com.workplace.project;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doReturn;

import com.workplace.chat.dto.CreateChatMessageRequest;
import com.workplace.chat.dto.UpdateChatMessageRequest;
import com.workplace.chat.exception.ChatThreadNotMemberException;
import com.workplace.chat.outbound.ChatDomainEvents.ChatMessageCreatedEvent;
import com.workplace.chat.repository.ChatThreadMemberRepository;
import com.workplace.chat.service.ChatFixtures;
import com.workplace.chat.service.ChatMembershipService;
import com.workplace.chat.service.ChatMessageAttachmentService;
import com.workplace.chat.service.ChatMessageService;
import com.workplace.chat.service.ChatThreadService;
import com.workplace.file.api.StagedFileClaimer;
import com.workplace.file.storage.FileStore;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateCommentRequest;
import com.workplace.issue.dto.UpdateCommentRequest;
import com.workplace.issue.dto.UpdateIssueRequest;
import com.workplace.issue.outbound.ImplicitChatAgents;
import com.workplace.issue.outbound.ImplicitChatAgents.ImplicitChatAgent;
import com.workplace.issue.outbound.IssueHumanReplyPosted;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueCommentReactionService;
import com.workplace.issue.service.IssueCommentService;
import com.workplace.issue.service.IssueService;
import com.workplace.issue.service.IssueTypeService;
import com.workplace.issue.service.OpenScenario;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.repository.ProjectIssueSequenceRepository;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3067 「보기 전용 멤버 댓글」 설정 통합 테스트. 켠 프로젝트에서 보기 전용(VIEWER) 멤버가 댓글·반응·이슈 챗 글을 쓰고 자기 글을 고칠 수 있지만, 남의
 * 글·이슈 본문·첨부·챗 멤버 관리는 계속 막혀야 한다. 기본(끔)에서는 모두 403(회귀 고정). 팀 프로젝트에 VIEWER 멤버 행을 넣어 시드하고, 켜기는 jOOQ 로
 * 칸을 직접 바꾼다.
 */
@RecordApplicationEvents
@Transactional
class ProjectViewerCommentTest extends IntegrationTestBase {

  @Autowired IssueCommentService commentService;
  @Autowired IssueService issueService;
  @Autowired IssueTypeService issueTypeService;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectIssueSequenceRepository sequenceRepository;
  @Autowired ProjectMemberRepository memberRepository;
  @Autowired IssueCommentReactionService reactionService;
  @Autowired ChatFixtures fx;
  @Autowired ChatMessageService chatMessageService;
  @Autowired ChatThreadService chatThreadService;
  @Autowired ChatMessageAttachmentService chatAttachmentService;
  @Autowired ChatMembershipService chatMembershipService;
  @Autowired ChatThreadMemberRepository chatMemberRepo;
  @Autowired FileStore fileStore;
  @Autowired ApplicationEvents events;
  // 공통 spy(IntegrationTestBase) — 암묵 응답 AI 가 정해지는 장면을 만들 때 쓴다.
  @Autowired ImplicitChatAgents implicitAgents;
  @Autowired DSLContext dsl;

  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  /** 팀 프로젝트 시나리오 — stranger 를 VIEWER 멤버로 만들어 돌려준다(viewerId = s.strangerId()). */
  private OpenScenario.Result teamScenario() {
    var s = OpenScenario.createTeam(dsl, issueTypeService, issueRepository, sequenceRepository, 1L);
    memberRepository.insert(s.project().id(), s.strangerId(), "VIEWER");
    return s;
  }

  private void setViewerComment(long projectId, boolean value) {
    dsl.update(PROJECT)
        .set(PROJECT.VIEWER_COMMENT, value)
        .where(PROJECT.ID.eq(projectId))
        .execute();
  }

  @Test
  void enabled_viewer_can_comment() {
    var s = teamScenario();
    setViewerComment(s.project().id(), true);

    var resp =
        commentService.create(s.strangerId(), s.issueId(), new CreateCommentRequest("보기 전용 의견"));

    assertThat(resp.body()).isEqualTo("보기 전용 의견");
  }

  @Test
  void enabled_viewer_can_edit_and_delete_own_comment() {
    var s = teamScenario();
    setViewerComment(s.project().id(), true);
    var c = commentService.create(s.strangerId(), s.issueId(), new CreateCommentRequest("처음"));

    var edited =
        commentService.update(s.strangerId(), s.issueId(), c.id(), new UpdateCommentRequest("수정"));
    assertThat(edited.body()).isEqualTo("수정");
    commentService.delete(s.strangerId(), s.issueId(), c.id());
  }

  @Test
  void enabled_viewer_cannot_edit_or_delete_others_comment() {
    var s = teamScenario();
    setViewerComment(s.project().id(), true);
    var c = commentService.create(s.memberId(), s.issueId(), new CreateCommentRequest("처리 중"));

    assertThatThrownBy(
            () ->
                commentService.update(
                    s.strangerId(), s.issueId(), c.id(), new UpdateCommentRequest("가로채기")))
        .isInstanceOf(ProjectAccessDeniedException.class);
    assertThatThrownBy(() -> commentService.delete(s.strangerId(), s.issueId(), c.id()))
        .isInstanceOf(ProjectAccessDeniedException.class);
  }

  @Test
  void disabled_viewer_cannot_comment() {
    var s = teamScenario();

    assertThatThrownBy(
            () ->
                commentService.create(s.strangerId(), s.issueId(), new CreateCommentRequest("스팸")))
        .isInstanceOf(ProjectAccessDeniedException.class)
        .hasMessage("이 이슈에 댓글을 달 권한이 없습니다");
  }

  @Test
  void enabled_viewer_can_react() {
    var s = teamScenario();
    setViewerComment(s.project().id(), true);
    var c = commentService.create(s.memberId(), s.issueId(), new CreateCommentRequest("처리 중"));

    reactionService.add(s.strangerId(), s.issueId(), c.id(), "👍");
    reactionService.remove(s.strangerId(), s.issueId(), c.id(), "👍");
  }

  @Test
  void disabled_viewer_cannot_react() {
    var s = teamScenario();
    var c = commentService.create(s.memberId(), s.issueId(), new CreateCommentRequest("처리 중"));

    assertThatThrownBy(() -> reactionService.add(s.strangerId(), s.issueId(), c.id(), "👍"))
        .isInstanceOf(ProjectAccessDeniedException.class);
  }

  /** 챗: 켜면 글쓰기·자기 글 고치기·지우기가 되고, 쓰는 순간 대화에 참여한다(멤버와 같은 규칙). 멤버 관리·첨부는 계속 막힌다. */
  @Test
  void enabled_viewer_can_post_issue_chat() throws Exception {
    ChatFixtures.Setup s = fx.setup();
    memberRepository.insert(s.projectId(), s.outsiderId(), "VIEWER");
    setViewerComment(s.projectId(), true);
    long threadId =
        chatThreadService.getOrCreate(s.reporterId(), s.projectKey(), s.issueNumber()).threadId();
    assertThat(
            chatThreadService
                .getOrCreate(s.outsiderId(), s.projectKey(), s.issueNumber())
                .canPost())
        .isTrue();

    var msg =
        chatMessageService.create(s.outsiderId(), threadId, new CreateChatMessageRequest("의견"));
    assertThat(chatMemberRepo.isMember(threadId, s.outsiderId())).isTrue();
    var edited =
        chatMessageService.update(s.outsiderId(), msg.id(), new UpdateChatMessageRequest("고침"));
    assertThat(edited.body()).isEqualTo("고침");
    chatMessageService.delete(s.outsiderId(), msg.id());

    // 첨부 선업로드·멤버 추가는 여전히 막힌다.
    var file = new MockMultipartFile("files", "a.txt", "text/plain", "x".getBytes());
    assertThatThrownBy(() -> chatAttachmentService.upload(s.outsiderId(), threadId, List.of(file)))
        .isInstanceOf(ChatThreadNotMemberException.class);
    assertThatThrownBy(() -> chatMembershipService.add(s.outsiderId(), threadId, s.assigneeId()))
        .isInstanceOf(ChatThreadNotMemberException.class);
  }

  /** 켠 프로젝트의 보기 전용 멤버가 AI 를 멘션해도 AI 가 스레드에 들어오지 않고, 깨우는 신호(이벤트 플래그·사람 답 이벤트)도 나가지 않는다. 글은 저장된다. */
  @Test
  void enabled_viewer_chat_mention_does_not_wake_ai() {
    ChatFixtures.AgentSetup a = fx.setupWithAgent();
    var s = a.base();
    memberRepository.insert(s.projectId(), s.outsiderId(), "VIEWER");
    setViewerComment(s.projectId(), true);
    long threadId =
        chatThreadService.getOrCreate(s.reporterId(), s.projectKey(), s.issueNumber()).threadId();

    var msg =
        chatMessageService.create(
            s.outsiderId(), threadId, new CreateChatMessageRequest("<@" + a.agentId() + "> 해줘"));

    assertThat(msg.id()).isNotNull();
    assertThat(chatMemberRepo.isMember(threadId, a.agentId())).isFalse();
    var created = events.stream(ChatMessageCreatedEvent.class).toList();
    assertThat(created).hasSize(1);
    assertThat(created.get(0).actorCanWriteContent()).isFalse();
    assertThat(created.get(0).implicitAgentId()).isNull();
    assertThat(events.stream(IssueHumanReplyPosted.class)).isEmpty();
  }

  /** 회귀: 쓰기 권한자(멤버)의 같은 글은 지금처럼 AI 를 스레드에 넣고 깨우는 신호를 낸다. */
  @Test
  void writer_chat_mention_still_wakes_ai() {
    ChatFixtures.AgentSetup a = fx.setupWithAgent();
    var s = a.base();
    long threadId =
        chatThreadService.getOrCreate(s.reporterId(), s.projectKey(), s.issueNumber()).threadId();

    chatMessageService.create(
        s.reporterId(), threadId, new CreateChatMessageRequest("<@" + a.agentId() + "> 해줘"));

    assertThat(chatMemberRepo.isMember(threadId, a.agentId())).isTrue();
    var created = events.stream(ChatMessageCreatedEvent.class).toList();
    assertThat(created).hasSize(1);
    assertThat(created.get(0).actorCanWriteContent()).isTrue();
    assertThat(events.stream(IssueHumanReplyPosted.class).count()).isEqualTo(1L);
  }

  /** 암묵 응답 AI 가 정해지는 이슈에서 쓰기 권한자의 멘션 없는 글은 AI 가 해석되고, 보기 전용 멤버의 같은 글은 해석되지 않는다(대비 고정). */
  @Test
  void implicit_agent_resolves_for_writer_but_not_for_viewer() {
    ChatFixtures.AgentSetup a = fx.setupWithAgent();
    var s = a.base();
    memberRepository.insert(s.projectId(), s.outsiderId(), "VIEWER");
    setViewerComment(s.projectId(), true);
    long threadId =
        chatThreadService.getOrCreate(s.reporterId(), s.projectKey(), s.issueNumber()).threadId();
    doReturn(
            java.util.Optional.of(
                new ImplicitChatAgent(a.agentId(), "ai", ImplicitChatAgents.Mode.ALWAYS)))
        .when(implicitAgents)
        .resolve(anyLong(), anyLong());

    chatMessageService.create(s.reporterId(), threadId, new CreateChatMessageRequest("이어서 해줘"));
    chatMessageService.create(s.outsiderId(), threadId, new CreateChatMessageRequest("나도 부탁"));

    var created = events.stream(ChatMessageCreatedEvent.class).toList();
    assertThat(created).hasSize(2);
    assertThat(created.get(0).implicitAgentId()).isEqualTo(a.agentId());
    assertThat(created.get(1).implicitAgentId()).isNull();
    assertThat(created.get(1).actorCanWriteContent()).isFalse();
  }

  /** 회귀: 프로젝트 비멤버지만 스레드 멤버인 AI 글쓴이가 다른 AI 를 멘션하면 지금처럼 그 AI 를 스레드에 넣는다. */
  @Test
  void agent_author_mention_still_adds_agent_to_thread() {
    ChatFixtures.AgentSetup a = fx.setupWithAgent();
    var s = a.base();
    long threadId =
        chatThreadService.getOrCreate(s.reporterId(), s.projectKey(), s.issueNumber()).threadId();
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    long outsiderAi =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "ai_out_" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "ai_out")
            .set(USER.EMAIL, "ai_out_" + suffix + "@example.com")
            .set(USER.KIND, "AGENT")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    chatMemberRepo.insertIgnoreConflict(threadId, List.of(outsiderAi));
    assertThat(chatMemberRepo.isMember(threadId, a.agentId())).isFalse();

    chatMessageService.create(
        outsiderAi, threadId, new CreateChatMessageRequest("<@" + a.agentId() + "> 봐줘"));

    assertThat(chatMemberRepo.isMember(threadId, a.agentId())).isTrue();
  }

  /** 켜 있어도 첨부(선업로드 파일·드라이브 링크)가 든 챗 글은 막힌다. */
  @Test
  void enabled_viewer_cannot_post_chat_with_attachment() {
    ChatFixtures.Setup s = fx.setup();
    memberRepository.insert(s.projectId(), s.outsiderId(), "VIEWER");
    setViewerComment(s.projectId(), true);
    long threadId =
        chatThreadService.getOrCreate(s.reporterId(), s.projectKey(), s.issueNumber()).threadId();

    assertThatThrownBy(
            () ->
                chatMessageService.create(
                    s.outsiderId(),
                    threadId,
                    new CreateChatMessageRequest("첨부", List.of(1L), List.of())))
        .isInstanceOf(ChatThreadNotMemberException.class);
    assertThatThrownBy(
            () ->
                chatMessageService.create(
                    s.outsiderId(),
                    threadId,
                    new CreateChatMessageRequest("링크", List.of(), List.of(1L))))
        .isInstanceOf(ChatThreadNotMemberException.class);
  }

  @Test
  void disabled_viewer_cannot_post_issue_chat() {
    ChatFixtures.Setup s = fx.setup();
    memberRepository.insert(s.projectId(), s.outsiderId(), "VIEWER");
    long threadId =
        chatThreadService.getOrCreate(s.reporterId(), s.projectKey(), s.issueNumber()).threadId();

    assertThat(
            chatThreadService
                .getOrCreate(s.outsiderId(), s.projectKey(), s.issueNumber())
                .canPost())
        .isFalse();
    assertThatThrownBy(
            () ->
                chatMessageService.create(
                    s.outsiderId(), threadId, new CreateChatMessageRequest("x")))
        .isInstanceOf(ChatThreadNotMemberException.class);
    assertThatThrownBy(() -> chatMessageService.notifyTyping(s.outsiderId(), threadId))
        .isInstanceOf(ChatThreadNotMemberException.class);
  }

  @Test
  void enabled_viewer_still_cannot_edit_issue() {
    var s = teamScenario();
    setViewerComment(s.project().id(), true);
    var titleReq =
        new UpdateIssueRequest(
            "제목수정", null, null, null, null, false, null, false, null, false, null, null, null);

    assertThatThrownBy(
            () -> issueService.update(s.strangerId(), s.projectKey(), s.issueNumber(), titleReq))
        .isInstanceOf(ProjectAccessDeniedException.class);
  }

  @Test
  void enabled_viewer_still_cannot_attach_to_comment() {
    var s = teamScenario();
    setViewerComment(s.project().id(), true);
    long doc = seedStaged(s.strangerId());

    assertThatThrownBy(
            () ->
                commentService.create(
                    s.strangerId(), s.issueId(), new CreateCommentRequest("[f](file:" + doc + ")")))
        .isInstanceOf(ProjectAccessDeniedException.class)
        .hasMessageContaining("file:" + doc);
  }

  @Test
  void detail_flag_follows_setting() {
    var s = teamScenario();

    assertThat(detailFlag(s)).isFalse();
    setViewerComment(s.project().id(), true);
    assertThat(detailFlag(s)).isTrue();
    setViewerComment(s.project().id(), false);
    assertThat(detailFlag(s)).isFalse();
  }

  private boolean detailFlag(OpenScenario.Result s) {
    return issueService.get(s.strangerId(), s.projectKey(), s.issueNumber()).viewerCanComment();
  }

  /** 이미지가 아닌 스테이징 파일 한 건 — 댓글 자리표시 첨부 검증용. */
  private long seedStaged(long uploader) {
    String path = "tenant-1/staged/" + UUID.randomUUID();
    fileStore.storeBytes(path, "x".getBytes());
    return dsl.insertInto(FILE)
        .set(FILE.ORIGINAL_NAME, "s.txt")
        .set(FILE.STORED_NAME, path)
        .set(FILE.STORAGE_PATH, path)
        .set(FILE.MIME_TYPE, "text/plain")
        .set(FILE.SIZE_BYTES, 1L)
        .set(FILE.CATEGORY, StagedFileClaimer.CATEGORY_ATTACHMENT)
        .set(FILE.UPLOADED_BY, uploader)
        .set(FILE.EXPIRES_AT, OffsetDateTime.now().plusHours(24))
        .returning(FILE.ID)
        .fetchOne()
        .getId();
  }
}
