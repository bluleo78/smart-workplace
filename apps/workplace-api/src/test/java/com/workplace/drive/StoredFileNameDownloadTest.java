package com.workplace.drive;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.CHANNEL;
import static com.workplace.jooq.Tables.CHAT_MESSAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.HOME_SESSION;
import static com.workplace.jooq.Tables.ISSUE_ATTACHMENT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.chat.dto.CreateChatMessageRequest;
import com.workplace.chat.service.ChatFixtures;
import com.workplace.chat.service.ChatMessageAttachmentService;
import com.workplace.chat.service.ChatMessageService;
import com.workplace.chat.service.ChatThreadService;
import com.workplace.drive.dto.CreateShareLinkRequest;
import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveShareLinkService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.home.service.HomeAttachmentService;
import com.workplace.home.service.HomeQueryOrigin;
import com.workplace.home.service.HomeSessionService;
import com.workplace.issue.service.IssueAttachmentService;
import com.workplace.messaging.dto.CreateMessageRequest;
import com.workplace.messaging.repository.ChannelRepository;
import com.workplace.messaging.service.ChannelService;
import com.workplace.messaging.service.MessageAttachmentStorage;
import com.workplace.messaging.service.MessageService;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiSpaceService;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.ObjectMapper;

/**
 * V437(WP-3465): 이름 정리 규칙 전에 저장된 파일이, 마이그레이션 뒤에는 내려받는 길마다 정리한 이름으로 나가는지 HTTP 로 확인한다.
 *
 * <p>마이그레이션은 별도(소유자) 연결로 돌아 커밋된 행만 보므로 @Transactional 을 쓰지 않고 @AfterEach 에서 지운다.
 */
class StoredFileNameDownloadTest extends ExternalClientMockedTestBase {

  /** 규칙 전에 저장됐을 이름 — U+202E 가 확장자를 뒤집어 보이게 한다. */
  private static final String DIRTY = "invoice\u202Efdp.exe";

  private static final String CLEAN = "invoice_fdp.exe";

  private static final byte[] BYTES = "body".getBytes(StandardCharsets.UTF_8);

  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper objectMapper;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ChatFixtures chatFixtures;
  @Autowired IssueAttachmentService issueAttachmentService;
  @Autowired ChatThreadService chatThreadService;
  @Autowired ChatMessageService chatMessageService;
  @Autowired ChatMessageAttachmentService chatAttachmentService;
  @Autowired ChannelRepository channelRepository;
  @Autowired ChannelService channelService;
  @Autowired MessageService messageService;
  @Autowired MessageAttachmentStorage messageAttachmentStorage;
  @Autowired HomeSessionService homeSessionService;
  @Autowired HomeAttachmentService homeAttachmentService;
  @Autowired WikiSpaceService wikiSpaceService;
  @Autowired WikiPageService wikiPageService;
  @Autowired DriveSpaceService driveSpaceService;
  @Autowired DriveFileService driveFileService;
  @Autowired DriveShareLinkService shareLinkService;

  private long userId;
  private final List<Long> driveSpaceIds = new ArrayList<>();

  /** 이슈·챗 시드가 만든 업로더 — 그 파일은 fixture 사용자를 지우기 전에 지워야 한다. */
  private final List<Long> uploaderIds = new ArrayList<>();

  @BeforeEach
  void seed() {
    userId =
        callInTenant(
            1L,
            () -> {
              long id = withMembership(TestFixtures.createHuman(baseDsl));
              grantUserRole(id);
              return id;
            });
    uploaderIds.add(userId);
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.OWNER_ID.eq(userId)).execute();
          baseDsl.deleteFrom(CHANNEL).where(CHANNEL.CREATED_BY.eq(userId)).execute();
          baseDsl.deleteFrom(HOME_SESSION).where(HOME_SESSION.USER_ID.eq(userId)).execute();
          baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.in(driveSpaceIds)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(uploaderIds)).execute();
          var files =
              baseDsl
                  .select(FILE.ID)
                  .from(FILE)
                  .where(FILE.UPLOADED_BY.in(uploaderIds))
                  .fetch(FILE.ID);
          baseDsl.deleteFrom(ISSUE_ATTACHMENT).where(ISSUE_ATTACHMENT.FILE_ID.in(files)).execute();
          baseDsl
              .deleteFrom(CHAT_MESSAGE_ATTACHMENT)
              .where(CHAT_MESSAGE_ATTACHMENT.FILE_ID.in(files))
              .execute();
          baseDsl.deleteFrom(FILE).where(FILE.ID.in(files)).execute();
        });
    chatFixtures.cleanupAll();
    cleanupInTenant(1L, () -> baseDsl.deleteFrom(USER).where(USER.ID.eq(userId)).execute());
    driveSpaceIds.clear();
    uploaderIds.clear();
  }

  @Test
  void 이슈_첨부() throws Exception {
    ChatFixtures.Setup s = projectSetup();
    long fileId =
        callInTenant(
            1L,
            () ->
                issueAttachmentService
                    .upload(s.reporterId(), s.projectKey(), s.issueNumber(), List.of(part("files")))
                    .get(0)
                    .fileId());

    assertCleanedByMigration(
        fileId,
        () ->
            as(
                s.reporterId(),
                get(
                    "/api/v1/projects/{key}/issues/{n}/attachments/{fileId}/content",
                    s.projectKey(),
                    s.issueNumber(),
                    fileId)));
  }

  @Test
  void 메시지_첨부() throws Exception {
    long channelId =
        callInTenant(
            1L,
            () -> {
              long id = channelRepository.insertPublic("wp3465-" + UUID.randomUUID(), userId);
              channelService.join(userId, id);
              return id;
            });
    long fileId =
        callInTenant(
            1L,
            () -> unchecked(() -> messageAttachmentStorage.storeTemporary(part("files"), userId)));
    long messageId =
        callInTenant(
            1L,
            () ->
                messageService
                    .create(
                        userId, channelId, new CreateMessageRequest(null, null, List.of(fileId)))
                    .id());

    assertCleanedByMigration(
        fileId,
        () ->
            as(
                userId,
                get(
                    "/api/v1/messaging/channels/{c}/messages/{m}/attachments/{f}/content",
                    channelId,
                    messageId,
                    fileId)));
  }

  @Test
  void 이슈_챗_첨부() throws Exception {
    ChatFixtures.Setup s = projectSetup();
    long threadId =
        callInTenant(
            1L,
            () ->
                chatThreadService
                    .getOrCreate(s.reporterId(), s.projectKey(), s.issueNumber())
                    .threadId());
    long fileId =
        callInTenant(
            1L,
            () ->
                unchecked(
                    () ->
                        chatAttachmentService
                            .upload(s.reporterId(), threadId, List.of(part("files")))
                            .get(0)
                            .fileId()));
    long messageId =
        callInTenant(
            1L,
            () ->
                chatMessageService
                    .create(
                        s.reporterId(),
                        threadId,
                        new CreateChatMessageRequest("본문", List.of(fileId), List.of()))
                    .id());

    assertCleanedByMigration(
        fileId,
        () ->
            as(
                s.reporterId(),
                get(
                    "/api/v1/chat/threads/{t}/messages/{m}/attachments/{f}/content",
                    threadId,
                    messageId,
                    fileId)));
  }

  @Test
  void 홈_챗_첨부() throws Exception {
    UUID sessionId = callInTenant(1L, () -> homeSessionService.create(userId).id());
    long fileId =
        callInTenant(
            1L, () -> homeAttachmentService.upload(userId, List.of(part("files"))).get(0).fileId());
    callInTenant(
        1L,
        () ->
            homeAttachmentService.appendUserMessage(
                userId, sessionId, "첨부", List.of(fileId), HomeQueryOrigin.TYPED));

    assertCleanedByMigration(
        fileId,
        () ->
            as(
                userId,
                get("/api/v1/home/sessions/{sid}/attachments/{f}/content", sessionId, fileId)));
  }

  @Test
  void 노트_첨부() throws Exception {
    long pageId =
        callInTenant(
            1L,
            () -> {
              long spaceId = wikiSpaceService.createTeamSpace(userId, "이름정리_" + userId).id();
              return wikiPageService
                  .create(userId, spaceId, new CreatePageRequest(null, "첨부"))
                  .id();
            });
    String uploaded =
        mockMvc
            .perform(
                multipart("/api/v1/wiki/pages/{id}/attachments", pageId)
                    .file(part("file"))
                    .header(HttpHeaders.AUTHORIZATION, bearer(userId)))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    long fileId = objectMapper.readTree(uploaded).get("fileId").asLong();

    assertCleanedByMigration(
        fileId,
        () -> as(userId, get("/api/v1/wiki/pages/{id}/attachments/{f}/content", pageId, fileId)));
  }

  @Test
  void 드라이브_지금_버전() throws Exception {
    long driveFileId = driveUpload();

    assertCleanedByMigration(
        dirtyDriveName(driveFileId),
        () -> as(userId, get("/api/v1/drive/files/{id}/download", driveFileId)));
  }

  @Test
  void 드라이브_공개_공유_링크() throws Exception {
    long driveFileId = driveUpload();
    String token =
        callInTenant(
            1L,
            () ->
                shareLinkService
                    .create(userId, driveFileId, new CreateShareLinkRequest("EXTERNAL", null, null))
                    .token());

    // 공개 링크는 인증 없이 받는다.
    assertCleanedByMigration(
        dirtyDriveName(driveFileId),
        () -> get("/api/v1/public/drive/share/{token}/download", token));
  }

  /** 정리 전에는 저장된 이름 그대로(테스트가 원인을 짚는지), 마이그레이션 뒤에는 정리한 이름으로 내려받힌다. */
  private void assertCleanedByMigration(
      long fileId, Supplier<MockHttpServletRequestBuilder> request) throws Exception {
    cleanupInTenant(
        1L,
        () ->
            assertThat(
                    baseDsl
                        .update(FILE)
                        .set(FILE.ORIGINAL_NAME, DIRTY)
                        .where(FILE.ID.eq(fileId))
                        .execute())
                .isEqualTo(1));
    assertThat(downloadName(request.get())).isEqualTo(DIRTY);

    StoredFileNameSanitizeMigrationTest.runMigration();

    assertThat(downloadName(request.get())).isEqualTo(CLEAN);
  }

  /** drive_file.name 도 정리 전 이름으로 바꾸고 그 저장 파일 id 를 돌려준다. */
  private long dirtyDriveName(long driveFileId) {
    return callInTenant(
        1L,
        () -> {
          assertThat(
                  baseDsl
                      .update(DRIVE_FILE)
                      .set(DRIVE_FILE.NAME, DIRTY)
                      .where(DRIVE_FILE.ID.eq(driveFileId))
                      .execute())
              .isEqualTo(1);
          return baseDsl
              .select(DRIVE_FILE.FILE_ID)
              .from(DRIVE_FILE)
              .where(DRIVE_FILE.ID.eq(driveFileId))
              .fetchSingle(DRIVE_FILE.FILE_ID);
        });
  }

  /** 팀 공간에 파일 하나를 올리고 drive_file id 를 돌려준다. */
  private long driveUpload() {
    return callInTenant(
        1L,
        () -> {
          long spaceId = driveSpaceService.createTeamSpace(userId, "이름정리_" + userId).id();
          driveSpaceIds.add(spaceId);
          return unchecked(() -> driveFileService.upload(userId, spaceId, null, part("file")).id());
        });
  }

  /** 프로젝트·이슈 시드 — reporter 에게 이슈 API 권한(USER 역할)을 준다. */
  private ChatFixtures.Setup projectSetup() {
    ChatFixtures.Setup s = chatFixtures.setup();
    cleanupInTenant(1L, () -> grantUserRole(s.reporterId()));
    uploaderIds.add(s.reporterId());
    return s;
  }

  /** 검사 예외를 던지는 업로드를 트랜잭션 람다 안에서 부른다. */
  private static <T> T unchecked(Callable<T> body) {
    try {
      return body.call();
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  private static MockMultipartFile part(String field) {
    return new MockMultipartFile(field, "report.txt", "text/plain", BYTES);
  }

  private MockHttpServletRequestBuilder as(long uid, MockHttpServletRequestBuilder request) {
    return request.header(HttpHeaders.AUTHORIZATION, bearer(uid));
  }

  private String bearer(long uid) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(uid, "u" + uid, 1L);
  }

  private String downloadName(MockHttpServletRequestBuilder request) throws Exception {
    String disposition =
        mockMvc
            .perform(request)
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getHeader(HttpHeaders.CONTENT_DISPOSITION);
    return ContentDisposition.parse(disposition).getFilename();
  }
}
