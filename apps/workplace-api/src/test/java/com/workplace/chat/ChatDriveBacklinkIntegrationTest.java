package com.workplace.chat;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;

import com.workplace.chat.dto.CreateChatMessageRequest;
import com.workplace.chat.service.ChatFixtures;
import com.workplace.chat.service.ChatMessageService;
import com.workplace.chat.service.ChatThreadService;
import com.workplace.drive.dto.BacklinkResponse;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveLinkService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.drive.service.DriveSpaceTransfers;
import com.workplace.global.outbound.AiAgentEventClient;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.ExternalClientMockedTestBase;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * #358 Task7: 채팅 메시지에 드라이브 파일 링크 후, 파일 백링크에 CHAT_MESSAGE 소스가 노출되는지 검증.
 *
 * <p>비-Tx 통합 테스트 — 서비스가 자체 트랜잭션을 커밋해야 backlinks 조회 가능. fixture 데이터는 @AfterEach 에서 정리.
 */
class ChatDriveBacklinkIntegrationTest extends ExternalClientMockedTestBase {

  @Autowired ChatMessageService chatMessageService;
  @Autowired ChatThreadService threadService;
  @Autowired ChatFixtures fx;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFileService driveFileService;
  @Autowired DriveLinkService driveLinkService;
  @Autowired DriveSpaceTransfers transfers;
  @Autowired DSLContext dsl;

  // SSE / ai-agent 외부 호출 차단
  @Autowired SseRegistry sseRegistry;
  @Autowired AiAgentEventClient aiAgentEventClient;

  /** 드라이브 RLS 는 TenantContext 가 필요하다. */
  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  /** ThreadLocal 누수 방지. */
  @AfterEach
  void cleanup() {
    // drive_file_ref — CHAT_MESSAGE 백링크 정리
    dsl.execute("DELETE FROM drive_file_ref WHERE source_type = 'CHAT_MESSAGE'");
    // 채팅 첨부 정리
    dsl.execute(
        "DELETE FROM chat_message_attachment cma USING file f"
            + " WHERE cma.file_id = f.id AND f.category = 'ATTACHMENT'");
    dsl.execute("DELETE FROM file WHERE category = 'ATTACHMENT'");
    // 드라이브 파일/공간 정리.
    // FK 순서: drive_file_version → drive_file → file → drive_space.
    dsl.execute(
        "DELETE FROM drive_file_version WHERE drive_file_id IN ("
            + " SELECT df.id FROM drive_file df"
            + " JOIN drive_space ds ON ds.id = df.space_id"
            + " WHERE ds.name LIKE 'test-backlink-%')");
    // drive_file 삭제 후 file 삭제 (file_uploaded_by FK 해제)
    dsl.execute(
        "WITH file_ids AS ("
            + "  SELECT df.file_id FROM drive_file df"
            + "  JOIN drive_space ds ON ds.id = df.space_id"
            + "  WHERE ds.name LIKE 'test-backlink-%'"
            + "), del_df AS ("
            + "  DELETE FROM drive_file WHERE space_id IN ("
            + "    SELECT id FROM drive_space WHERE name LIKE 'test-backlink-%'"
            + "  )"
            + ")"
            + " DELETE FROM file WHERE id IN (SELECT file_id FROM file_ids)");
    dsl.execute("DELETE FROM drive_space WHERE name LIKE 'test-backlink-%'");
    // audit_log 는 user 를 참조하는 FK 가 있으므로 user 삭제 전에 먼저 정리.
    dsl.execute("DELETE FROM audit_log WHERE resource = 'drive'");
    // 나머지 (project/issue/user) 는 ChatFixtures 가 처리
    fx.cleanupAll();
    TenantContext.clear();
  }

  @Test
  void 채팅에_링크한_드라이브_파일의_백링크에_이슈채팅이_노출된다() throws Exception {
    // given: 채팅 픽스처 — 프로젝트/이슈/사용자 생성.
    ChatFixtures.Setup s = fx.setup();
    long callerId = s.reporterId();

    // 드라이브 스페이스 생성 (reporter 가 OWNER → ≥VIEWER 자동 충족).
    var space = spaceService.createTeamSpace(callerId, "test-backlink-" + s.projectKey());

    // 드라이브 파일 업로드.
    MockMultipartFile mf =
        new MockMultipartFile("file", "doc.txt", "text/plain", "hello".getBytes());
    var driveFile = driveFileService.upload(callerId, space.id(), null, mf);
    long driveFileId = driveFile.id();

    // 채팅 스레드 생성 (이슈 컨텍스트).
    var thread = threadService.getOrCreate(callerId, s.projectKey(), s.issueNumber());
    long threadId = thread.threadId();

    // when: driveFileIds 동봉 메시지 전송 → drive_file_ref(CHAT_MESSAGE) 생성.
    chatMessageService.create(
        callerId,
        threadId,
        new CreateChatMessageRequest("파일 공유합니다", List.of(), List.of(driveFileId)));

    // then: 파일 백링크 조회 → CHAT_MESSAGE 소스가 포함되어야 한다.
    List<BacklinkResponse> backlinks = driveLinkService.backlinks(callerId, driveFileId);

    assertThat(backlinks).isNotEmpty();

    BacklinkResponse chatBacklink =
        backlinks.stream()
            .filter(b -> "CHAT_MESSAGE".equals(b.sourceType()))
            .findFirst()
            .orElseThrow(() -> new AssertionError("CHAT_MESSAGE 백링크가 없습니다"));

    // accessible=true 이므로 backlinks() 가 이미 필터링 — 존재 자체가 accessible=true 증명.
    // deepLink 는 "/projects/{KEY}/issues/{NUMBER}" 형식이어야 한다.
    assertThat(chatBacklink.deepLink())
        .isEqualTo("/projects/" + s.projectKey() + "/issues/" + s.issueNumber());
  }

  /** WP-1421: 이슈 챗도 볼 수 없는 파일 id 를 없는 파일 id 와 같은 404 로 돌려 파일 id 존재를 숨긴다. */
  @Test
  void 볼_수_없는_드라이브_파일은_없는_파일과_같은_404로_거부된다() throws Exception {
    ChatFixtures.Setup s = fx.setup();
    // 담당자의 팀 스페이스 파일 — 보고자는 스페이스 비멤버.
    var space = spaceService.createTeamSpace(s.assigneeId(), "test-backlink-" + s.projectKey());
    MockMultipartFile mf =
        new MockMultipartFile("file", "doc.txt", "text/plain", "hello".getBytes());
    long hiddenId = driveFileService.upload(s.assigneeId(), space.id(), null, mf).id();
    long missingId = hiddenId + 100_000L;
    long threadId =
        threadService.getOrCreate(s.reporterId(), s.projectKey(), s.issueNumber()).threadId();

    Throwable hidden =
        catchThrowable(
            () ->
                chatMessageService.create(
                    s.reporterId(),
                    threadId,
                    new CreateChatMessageRequest("x", List.of(), List.of(hiddenId))));
    Throwable absent =
        catchThrowable(
            () ->
                chatMessageService.create(
                    s.reporterId(),
                    threadId,
                    new CreateChatMessageRequest("x", List.of(), List.of(missingId))));

    assertThat(hidden).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(absent).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(hidden.getMessage()).isEqualTo(absent.getMessage());
  }

  /** WP-102: 스레드를 다시 열 때 recentMessages 에도 드라이브 링크가 실려야 다시 연 화면에서 링크가 사라지지 않는다. */
  @Test
  void 스레드를_다시_열면_최근_메시지에_드라이브_링크가_하이드레이트된다() throws Exception {
    // given: 드라이브 파일을 링크한 메시지를 보낸 스레드.
    ChatFixtures.Setup s = fx.setup();
    long callerId = s.reporterId();
    var space = spaceService.createTeamSpace(callerId, "test-backlink-" + s.projectKey());
    MockMultipartFile mf =
        new MockMultipartFile("file", "doc.txt", "text/plain", "hello".getBytes());
    long driveFileId = driveFileService.upload(callerId, space.id(), null, mf).id();
    long threadId = threadService.getOrCreate(callerId, s.projectKey(), s.issueNumber()).threadId();
    var sent =
        chatMessageService.create(
            callerId,
            threadId,
            new CreateChatMessageRequest("공유", List.of(), List.of(driveFileId)));

    // when: 스레드를 다시 연다.
    var reopened = threadService.getOrCreate(callerId, s.projectKey(), s.issueNumber());

    // then: 최근 메시지의 그 메시지에 드라이브 링크가 실려 있다.
    var recent =
        reopened.recentMessages().stream()
            .filter(m -> sent.id().equals(m.id()))
            .findFirst()
            .orElseThrow();
    assertThat(recent.driveLinks()).hasSize(1);
    assertThat(recent.driveLinks().get(0).driveFileId()).isEqualTo(driveFileId);
  }

  /** WP-3317: 이슈 챗의 링크도 옮긴 뒤 지금 공간을 볼 수 없는 사람에게 잠긴다(목록·스레드 최근 메시지·방송). */
  @Test
  void 옮긴_파일의_챗_링크는_대상_공간_밖_사람에게_잠긴다() throws Exception {
    ChatFixtures.Setup s = fx.setup();
    long owner = s.reporterId();
    long outsider = s.assigneeId();
    var source = spaceService.createTeamSpace(owner, "test-backlink-" + s.projectKey());
    var target = spaceService.createTeamSpace(owner, "test-backlink-t-" + s.projectKey());
    MockMultipartFile mf =
        new MockMultipartFile("file", "doc.txt", "text/plain", "hello".getBytes());
    long df = driveFileService.upload(owner, source.id(), null, mf).id();
    long threadId = threadService.getOrCreate(owner, s.projectKey(), s.issueNumber()).threadId();
    var sent =
        chatMessageService.create(
            owner, threadId, new CreateChatMessageRequest("공유", List.of(), List.of(df)));

    assertThat(transfers.moveFile(owner, df, target.id(), null)).isPresent();

    var recent =
        threadService.getOrCreate(outsider, s.projectKey(), s.issueNumber()).recentMessages();
    var listed = chatMessageService.list(outsider, threadId, null, null, false, null).items();
    for (var messages : List.of(recent, listed)) {
      var link =
          messages.stream()
              .filter(m -> sent.id().equals(m.id()))
              .findFirst()
              .orElseThrow()
              .driveLinks()
              .get(0);
      assertThat(link.locked()).isTrue();
      assertThat(link.name()).isNull();
      assertThat(link.driveFileId()).isNull();
    }
    assertThatThrownBy(() -> chatMessageService.driveLinkContent(outsider, threadId, sent.id(), df))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThatThrownBy(() -> chatMessageService.driveLinkFileId(outsider, threadId, sent.id(), df))
        .isInstanceOf(DriveFileNotFoundException.class);
    var open = chatMessageService.list(owner, threadId, null, null, false, null).items();
    assertThat(open.get(open.size() - 1).driveLinks().get(0).name()).isEqualTo("doc.txt");
    // 방송 payload 는 작성자가 볼 수 있어도 어긋난 링크를 잠근다.
    TenantContext.set(1L);
    var broadcast =
        callInTenant(1L, () -> driveLinkService.listLinksForBroadcast("CHAT_MESSAGE", sent.id()));
    assertThat(broadcast).singleElement().satisfies(l -> assertThat(l.locked()).isTrue());
  }
}
