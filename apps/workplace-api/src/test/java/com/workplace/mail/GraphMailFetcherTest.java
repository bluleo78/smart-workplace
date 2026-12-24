package com.workplace.mail;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.when;

import com.workplace.global.security.EncryptionService;
import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.dto.MailSecurity;
import com.workplace.mail.dto.MailSyncResult;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.service.GraphMailFetcher;
import com.workplace.mail.service.GraphTokenService;
import com.workplace.mail.service.graph.GraphDeltaPage;
import com.workplace.mail.service.graph.GraphMessage;
import com.workplace.mail.service.graph.GraphMessage.EmailAddress;
import com.workplace.mail.service.graph.GraphMessage.Recipient;
import com.workplace.mail.service.graph.GraphMessageMapper;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.io.IOException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * GraphMailFetcher 통합 테스트.
 *
 * <p>실제 AAD / Graph HTTP 호출 없이 {@link GraphApiClient}와 {@link GraphTokenService}를 @MockitoBean 으로
 * 스텁한다. 두 페이지(page1: nextLink + 메시지 G1·G2, page2: deltaLink + @removed G1) 시나리오로 delta 루프·제거·커서 보관을
 * 검증한다.
 */
@Transactional
class GraphMailFetcherTest extends ExternalClientMockedTestBase {

  @Autowired DSLContext dsl;

  @Autowired GraphMailFetcher graphMailFetcher;
  @Autowired EmailFolderRepository folderRepo;
  @Autowired EmailMessageRepository messageRepo;
  @Autowired EncryptionService encryption;

  /** 실제 Graph API 호출 차단 — delta page DTO 를 직접 반환하도록 스텁. */
  @Autowired GraphApiClient graphApiClient;

  /** 실제 AAD 토큰 갱신 차단 — "FAKE_TOKEN" 반환. */
  @Autowired GraphTokenService graphTokenService;

  /** JSON 역직렬화 연기(@JsonProperty 애노테이션 검증). 별도 @Test 로 분리해 fragile 매핑을 커버한다. */
  @Autowired ObjectMapper objectMapper;

  /**
   * M365_GRAPH 계정을 test DB 에 직접 삽입하고 accountId 를 반환한다.
   *
   * <p>V90 에서 IMAP 컬럼이 nullable 로 완화됐으므로 OAuth 계정은 IMAP 관련 값 없이 삽입한다.
   */
  private long seedGraphAccount(long userId) {
    return dsl.insertInto(EMAIL_ACCOUNT)
        .set(EMAIL_ACCOUNT.USER_ID, userId)
        .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, "graph-" + userId + "@example.com")
        .set(EMAIL_ACCOUNT.DISPLAY_NAME, "Graph 테스트 계정")
        .set(EMAIL_ACCOUNT.PROVIDER, "M365_GRAPH")
        .set(EMAIL_ACCOUNT.OAUTH_REFRESH_TOKEN, encryption.encrypt("RT"))
        .set(EMAIL_ACCOUNT.OAUTH_TOKEN_EXPIRES_AT, OffsetDateTime.now().plusHours(1))
        .set(EMAIL_ACCOUNT.OAUTH_ACCESS_TOKEN, encryption.encrypt("FAKE_TOKEN"))
        .set(EMAIL_ACCOUNT.AI_ENABLED, false)
        .returning(EMAIL_ACCOUNT.ID)
        .fetchOne()
        .getId();
  }

  /** accountId 에 해당하는 EmailAccountResponse DTO(provider=M365_GRAPH). */
  private EmailAccountResponse accountOf(long accountId) {
    return new EmailAccountResponse(
        accountId,
        "graph@example.com",
        "Graph 계정",
        null,
        null,
        MailSecurity.NONE,
        null,
        null,
        null,
        MailSecurity.NONE,
        null,
        null,
        Instant.now(),
        Instant.now(),
        false,
        null,
        MailProvider.M365_GRAPH,
        "WORK");
  }

  /** 헬퍼: 신규(삭제 아님) GraphMessage 생성 — 기본 보낸사람·안읽음. */
  private GraphMessage message(String id, String subject) {
    return message(id, subject, "sender@example.com", false);
  }

  /** 헬퍼: 보낸사람·읽음 여부를 지정한 GraphMessage. isRead 가 null 이면 delta 응답에 isRead 가 빠진 항목을 흉내 낸다(WP-148). */
  private GraphMessage message(String id, String subject, String fromAddress, Boolean isRead) {
    Recipient from = new Recipient(new EmailAddress(fromAddress, "보낸사람"));
    return new GraphMessage(
        id,
        subject,
        from,
        List.of(new Recipient(new EmailAddress("to@example.com", "받는사람"))),
        List.of(),
        "2024-01-01T10:00:00Z",
        "2024-01-01T09:55:00Z",
        isRead,
        false,
        "<msg-" + id + "@example.com>",
        "conv-" + id,
        null /* @removed 없음 */);
  }

  /** 헬퍼: 메시지 행의 (seen, content_id, from_address, content.subject) 스냅샷 — 읽음 외 필드 불변 단언용. */
  private org.jooq.Record4<Boolean, Long, String, String> snapshot(long messageId) {
    return dsl.select(
            EMAIL_MESSAGE.SEEN,
            EMAIL_MESSAGE.CONTENT_ID,
            EMAIL_MESSAGE.FROM_ADDRESS,
            EMAIL_CONTENT.SUBJECT)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .fetchOne();
  }

  /** 헬퍼: @removed 마커가 있는 GraphMessage(항목 삭제 지시). */
  private GraphMessage removedMessage(String id) {
    return new GraphMessage(
        id,
        null,
        null,
        null,
        null,
        null,
        null,
        false,
        false,
        null,
        null,
        java.util.Map.of("reason", "deleted") /* @removed 마커 */);
  }

  /**
   * delta 동기화의 핵심 시나리오: G1·G2 신규 삽입 → @removed G1 → G2 만 남고 deltaLink 가 보관된다.
   *
   * <p>page1: nextLink=NEXT_URL, 메시지 G1·G2<br>
   * page2: deltaLink=DELTA_LINK_VAL, @removed G1
   */
  @Test
  void fetchNewMessages_appliesDeltaAndRemovals() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);

    // GraphTokenService 스텁 — getAccessToken 항상 "FAKE_TOKEN" 반환
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");

    // GraphApiClient 스텁 — page1: nextLink=NEXT_URL, 메시지 G1·G2
    GraphDeltaPage page1 =
        new GraphDeltaPage(List.of(message("G1", "제목1"), message("G2", "제목2")), "NEXT_URL", null);
    // page2: deltaLink=DELTA_LINK_VAL, @removed G1
    GraphDeltaPage page2 =
        new GraphDeltaPage(List.of(removedMessage("G1")), null, "DELTA_LINK_VAL");

    // 초기 delta URL(상수 형태)로 호출 시 page1 반환
    when(graphApiClient.get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class)))
        .thenReturn(page1);
    // nextLink URL 로 호출 시 page2 반환
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("NEXT_URL"), eq(GraphDeltaPage.class)))
        .thenReturn(page2);
    // WP-950: 이어지는 서버 보낸편지함 delta 는 빈 페이지 — 받은편지함 결과만 본다
    when(graphApiClient.get(
            eq("FAKE_TOKEN"),
            org.mockito.ArgumentMatchers.startsWith("/me/mailFolders/sentitems/"),
            eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(), null, "SENT_DELTA"));

    MailSyncResult r = graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));

    // G2 는 존재, G1 은 삭제됨
    assertThat(messageRepo.findByProviderId(accountId, inboxId(accountId), "G2")).isPresent();
    assertThat(messageRepo.findByProviderId(accountId, inboxId(accountId), "G1")).isEmpty();
    // WP-959: @removed 로 지운 건수를 변경으로 센다(웹 목록 갱신 알림 근거)
    assertThat(r.removed()).isEqualTo(1);

    // deltaLink 가 폴더에 보관됨
    var folder = folderRepo.ensureFolder(accountId, "INBOX");
    assertThat(folderRepo.getDeltaLink(folder.id())).contains("DELTA_LINK_VAL");

    // G2 행은 imap_uid = null(Graph 계정은 IMAP UID 없음) 확인
    var g2Row = messageRepo.findByProviderId(accountId, inboxId(accountId), "G2").orElseThrow();
    assertThat(
            dsl.select(EMAIL_MESSAGE.IMAP_UID)
                .from(EMAIL_MESSAGE)
                .where(EMAIL_MESSAGE.ID.eq(g2Row))
                .fetchOne(EMAIL_MESSAGE.IMAP_UID))
        .isNull();

    // 결과: 페이지1·2 처리(fetched=3: G1,G2,@removedG1), saved=2(G1 insert→G2 insert, G1 deleted)
    // fetched 는 구현별로 다를 수 있어 최소 저장 건수만 단언
    assertThat(r.saved()).isEqualTo(2);
  }

  /**
   * delta 커서가 있을 때 초기 URL 이 아닌 저장된 deltaLink 로 페이징을 시작한다.
   *
   * <p>두 번째 동기화(savedDelta="SAVED_DELTA")는 deltaLink 를 시작점으로 사용해야 한다.
   */
  @Test
  void fetchNewMessages_resumesDeltaLinkOnSecondSync() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);

    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");

    // 미리 폴더를 생성하고 deltaLink 를 심어 둔다
    var folder = folderRepo.ensureFolder(accountId, "INBOX");
    folderRepo.setDeltaLink(folder.id(), "SAVED_DELTA");

    // SAVED_DELTA URL 로 호출 시 신규 메시지 G3 + 새 deltaLink 반환
    GraphDeltaPage resumePage =
        new GraphDeltaPage(List.of(message("G3", "제목3")), null, "NEW_DELTA");
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("SAVED_DELTA"), eq(GraphDeltaPage.class)))
        .thenReturn(resumePage);

    graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));

    // G3 삽입 확인
    assertThat(messageRepo.findByProviderId(accountId, inboxId(accountId), "G3")).isPresent();

    // deltaLink 가 NEW_DELTA 로 갱신됨
    var updatedFolder = folderRepo.ensureFolder(accountId, "INBOX");
    assertThat(folderRepo.getDeltaLink(updatedFolder.id())).contains("NEW_DELTA");
  }

  /**
   * {@link GraphDeltaPage}의 {@code @odata.nextLink} / {@code @odata.deltaLink} Jackson 매핑 검증.
   *
   * <p>@JsonProperty 애노테이션 오탈자는 MockitoBean 스텁에서는 발견 안 됨 — JSON 역직렬화 단계를 직접 실행한다.
   */
  @Test
  void graphDeltaPage_parsesOdataAnnotations() throws Exception {
    String json =
        """
        {
          "@odata.nextLink": "https://graph.microsoft.com/next",
          "@odata.deltaLink": null,
          "value": [
            {
              "id": "MSG1",
              "subject": "안녕",
              "from": { "emailAddress": { "address": "a@b.com", "name": "에이" } },
              "toRecipients": [],
              "ccRecipients": [],
              "receivedDateTime": "2024-01-01T10:00:00Z",
              "sentDateTime": "2024-01-01T09:55:00Z",
              "isRead": false,
              "hasAttachments": true,
              "internetMessageId": "<mid@example.com>",
              "conversationId": "conv1"
            }
          ]
        }
        """;

    GraphDeltaPage page = objectMapper.readValue(json, GraphDeltaPage.class);

    assertThat(page.nextLink()).isEqualTo("https://graph.microsoft.com/next");
    assertThat(page.deltaLink()).isNull();
    assertThat(page.value()).hasSize(1);
    GraphMessage m = page.value().get(0);
    assertThat(m.id()).isEqualTo("MSG1");
    assertThat(m.subject()).isEqualTo("안녕");
    assertThat(m.from().emailAddress().address()).isEqualTo("a@b.com");
    assertThat(m.hasAttachments()).isTrue();
    assertThat(m.removed()).isNull(); // @removed 없으면 null
  }

  /** WP-2030: Graph 응답 모양의 JSON 으로 확장 속성이 읽히고(id 가 "Integer 0x36" 꼴이어도) 값만으로 기밀이 판정된다. */
  @Test
  void graphMessage_parsesExtendedPropertyAndJudgesConfidential() throws Exception {
    String confidentialJson =
        """
        {"id":"AAMk1","subject":"[기밀] 단가","singleValueExtendedProperties":[{"id":"Integer 0x36","value":"3"}]}
        """;
    String zeroJson =
        """
        {"id":"AAMk2","singleValueExtendedProperties":[{"id":"Integer 0x36","value":"0"}]}
        """;
    String noneJson = "{\"id\":\"AAMk3\"}";

    assertThat(
            GraphMessageMapper.isConfidential(
                objectMapper.readValue(confidentialJson, GraphMessage.class)))
        .isTrue();
    assertThat(
            GraphMessageMapper.isConfidential(objectMapper.readValue(zeroJson, GraphMessage.class)))
        .isFalse();
    assertThat(
            GraphMessageMapper.isConfidential(objectMapper.readValue(noneJson, GraphMessage.class)))
        .isFalse();
  }

  /** WP-2030: delta 가 $expand 를 400 으로 거절하면 그 부분을 뺀 URL 로 한 번 다시 시도해 동기화를 이어간다. */
  @Test
  void fetchNewMessages_retriesWithoutExpandWhenDeltaRejectsIt() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");

    // expand 가 든 요청은 400, 뺀 요청은 정상 페이지
    when(graphApiClient.get(
            eq("FAKE_TOKEN"),
            org.mockito.ArgumentMatchers.contains("$expand=singleValueExtendedProperties"),
            eq(GraphDeltaPage.class)))
        .thenThrow(new com.workplace.mail.exception.GraphHttpException(400));
    when(graphApiClient.get(
            eq("FAKE_TOKEN"),
            org.mockito.ArgumentMatchers.argThat(
                (String u) ->
                    u != null && u.contains("inbox/messages/delta") && !u.contains("$expand")),
            eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(message("R1", "재시도")), null, "RETRY_DELTA"));
    when(graphApiClient.get(
            eq("FAKE_TOKEN"),
            org.mockito.ArgumentMatchers.startsWith("/me/mailFolders/sentitems/"),
            eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(), null, "SENT_DELTA"));

    graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));

    assertThat(messageRepo.findByProviderId(accountId, inboxId(accountId), "R1")).isPresent();
    var folder = folderRepo.ensureFolder(accountId, "INBOX");
    assertThat(folderRepo.getDeltaLink(folder.id())).contains("RETRY_DELTA");
  }

  /** WP-2030: 기밀 확장 속성 $expand 빼기 — 서버가 준 nextLink 의 %24expand 꼴과 첫 파라미터 위치도 빼고, 없으면 그대로 둔다. */
  @Test
  void stripSensitivityExpand_handlesEncodedAndPositions() {
    String exp = "expand=singleValueExtendedProperties($filter=id%20eq%20'Integer%200x0036')";
    assertThat(GraphMailFetcher.stripSensitivityExpand("/a?$select=x&$" + exp + "&$top=5"))
        .isEqualTo("/a?$select=x&$top=5");
    assertThat(GraphMailFetcher.stripSensitivityExpand("https://g/a?%24select=x&%24" + exp))
        .isEqualTo("https://g/a?%24select=x");
    assertThat(GraphMailFetcher.stripSensitivityExpand("/a?$" + exp + "&$top=5"))
        .isEqualTo("/a?$top=5");
    assertThat(GraphMailFetcher.stripSensitivityExpand("/a?$select=x")).isEqualTo("/a?$select=x");
  }

  /**
   * {@link GraphMessage}의 {@code @removed} 마커 Jackson 매핑 검증.
   *
   * <p>Graph delta 에서 삭제된 항목은 {@code "@removed":{"reason":"deleted"}} 를 포함한다.
   */
  @Test
  void graphMessage_parsesRemovedAnnotation() throws Exception {
    String json =
        """
        {
          "id": "DELETED1",
          "@removed": { "reason": "deleted" }
        }
        """;

    GraphMessage m = objectMapper.readValue(json, GraphMessage.class);

    assertThat(m.id()).isEqualTo("DELETED1");
    assertThat(m.removed()).isNotNull();
  }

  /**
   * WP-148: 이미 있는 메시지가 delta 로 다시 오면 seen 만 서버 isRead 로 갱신한다 — 제목·보낸사람·content 는 그대로이고, 새 메일로 세지
   * 않는다(saved=0). 서버에서 안읽음으로 되돌리면 로컬도 되돌린다(서버 기준).
   */
  @Test
  void fetchNewMessages_existingMessage_updatesSeenOnly() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");

    // 1차: 신규 G1(안읽음) → deltaLink D1
    when(graphApiClient.get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(message("G1", "원래 제목")), null, "D1"));
    // 2차(D1): 같은 G1 이 제목·보낸사람이 다르고 isRead=true 로 옴 → seen 만 반영돼야 함
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("D1"), eq(GraphDeltaPage.class)))
        .thenReturn(
            new GraphDeltaPage(
                List.of(message("G1", "바뀐 제목", "other@example.com", true)), null, "D2"));
    // 3차(D2): 서버에서 다시 안읽음으로 되돌림
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("D2"), eq(GraphDeltaPage.class)))
        .thenReturn(
            new GraphDeltaPage(
                List.of(message("G1", "바뀐 제목", "other@example.com", false)), null, "D3"));

    MailSyncResult first =
        graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    long g1 = messageRepo.findByProviderId(accountId, inboxId(accountId), "G1").orElseThrow();
    var before = snapshot(g1);
    assertThat(first.saved()).isEqualTo(1);
    assertThat(before.value1()).isFalse();

    MailSyncResult second =
        graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    var afterRead = snapshot(g1);
    assertThat(second.saved()).isZero();
    assertThat(second.seenChanged()).isEqualTo(1);
    assertThat(afterRead.value1()).isTrue();
    // 읽음 외 필드는 1차 적재 값 그대로
    assertThat(afterRead.value2()).isEqualTo(before.value2());
    assertThat(afterRead.value3()).isEqualTo("sender@example.com");
    assertThat(afterRead.value4()).isEqualTo("원래 제목");

    MailSyncResult third =
        graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    assertThat(third.saved()).isZero();
    assertThat(third.seenChanged()).isEqualTo(1);
    assertThat(snapshot(g1).value1()).isFalse();
  }

  /** WP-148: 값이 같으면(서버도 안읽음) UPDATE 0건 — 읽음 변화로 세지 않아 불필요한 SSE 를 만들지 않는다. */
  @Test
  void fetchNewMessages_sameSeen_countsNothing() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");
    when(graphApiClient.get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(message("G1", "제목")), null, "D1"));
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("D1"), eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(message("G1", "제목")), null, "D2"));

    graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    MailSyncResult second =
        graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));

    assertThat(second.saved()).isZero();
    assertThat(second.seenChanged()).isZero();
  }

  /** WP-148: delta 항목에 isRead 가 없으면(null) 기존 행의 읽음 상태를 건드리지 않는다 — 누락을 안읽음으로 오인하지 않기 위함. */
  @Test
  void fetchNewMessages_missingIsRead_leavesSeenUntouched() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");
    when(graphApiClient.get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class)))
        .thenReturn(
            new GraphDeltaPage(
                List.of(message("G1", "제목", "sender@example.com", true)), null, "D1"));
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("D1"), eq(GraphDeltaPage.class)))
        .thenReturn(
            new GraphDeltaPage(
                List.of(message("G1", "제목", "sender@example.com", null)), null, "D2"));

    graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    MailSyncResult second =
        graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));

    long g1 = messageRepo.findByProviderId(accountId, inboxId(accountId), "G1").orElseThrow();
    assertThat(second.seenChanged()).isZero();
    assertThat(snapshot(g1).value1()).isTrue();
  }

  /** WP-148: isRead 는 JSON 에 있으면 그 값, 없으면 null 로 역직렬화된다(누락 감지의 전제). */
  @Test
  void graphMessage_parsesIsReadPresentAndMissing() throws Exception {
    GraphMessage read =
        objectMapper.readValue("{\"id\":\"R1\",\"isRead\":true}", GraphMessage.class);
    GraphMessage missing = objectMapper.readValue("{\"id\":\"R2\"}", GraphMessage.class);

    assertThat(read.isRead()).isTrue();
    assertThat(missing.isRead()).isNull();
  }

  /** WP-148: 로컬 열람의 서버 반영 대기(pending) 중에는 delta 의 isRead=false 가 seen 을 되돌리지 못하고, 대기가 풀리면 반영된다. */
  @Test
  void fetchNewMessages_pendingPush_notOverwrittenUntilCleared() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");
    when(graphApiClient.get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(message("G1", "제목")), null, "D1"));
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("D1"), eq(GraphDeltaPage.class)))
        .thenReturn(
            new GraphDeltaPage(
                List.of(message("G1", "제목", "sender@example.com", false)), null, "D2"));
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("D2"), eq(GraphDeltaPage.class)))
        .thenReturn(
            new GraphDeltaPage(
                List.of(message("G1", "제목", "sender@example.com", false)), null, "D3"));

    graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    long g1 = messageRepo.findByProviderId(accountId, inboxId(accountId), "G1").orElseThrow();
    messageRepo.markSeen(g1); // 로컬 열람 — seen=true + 서버 반영 대기

    MailSyncResult pending =
        graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    assertThat(pending.seenChanged()).isZero();
    assertThat(snapshot(g1).value1()).isTrue();

    messageRepo.clearSeenPushPendingIn(List.of(g1), true); // 서버 반영 완료
    MailSyncResult released =
        graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    assertThat(released.seenChanged()).isEqualTo(1);
    assertThat(snapshot(g1).value1()).isFalse();
  }

  /** 계정 INBOX 폴더 id(WP-960 — findByProviderId 는 폴더 단위). */
  private long inboxId(long accountId) {
    return folderRepo.ensureFolder(accountId, "INBOX").id();
  }

  /**
   * WP-950: 받은편지함 뒤 서버 보낸편지함(sentitems)도 delta 로 동기화한다. 외부 클라이언트(Outlook)에서 보낸 메일은 보낸편지함 목록에 보이고,
   * 앱이 보낸 메일의 Exchange 사본(같은 internetMessageId — Graph 는 꺾쇠를 둔다)은 앱 행 하나로만 보인다. 「새 메일」 수(saved)에는
   * 섞지 않고 sentSaved 로 따로 센다.
   */
  @Test
  void fetchNewMessages_syncsSentItems_andHidesCopyOfAppSentMail() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");

    // 앱이 보낸 기록(로컬 SENT 행) — Message-ID 는 꺾쇠 없이 저장된다.
    long sentFolder = folderRepo.ensureFolder(accountId, "SENT").id();
    long appRow = messageRepo.insertSent(accountId, sentFolder, outgoing("msg-S1@example.com"));

    // 받은편지함: 새 메일 1건 / 보낸편지함: 앱 발송본의 사본 S1 + 외부 클라이언트 발송 S2
    when(graphApiClient.get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(message("I1", "받은 메일")), null, "INBOX_DELTA"));
    // 첫 보낸편지함 delta 는 최근 7일 필터가 붙은 URL(몇 년 치를 한 번에 받지 않는다)
    when(graphApiClient.get(
            eq("FAKE_TOKEN"),
            org.mockito.ArgumentMatchers.matches(
                "^/me/mailFolders/sentitems/messages/delta\\?\\$select=.*&\\$filter=receivedDateTime%20ge%20.*"),
            eq(GraphDeltaPage.class)))
        .thenReturn(
            new GraphDeltaPage(
                List.of(
                    message("S1", "앱에서 보낸 메일", "graph@example.com", true),
                    message("S2", "Outlook 에서 보낸 메일", "graph@example.com", true)),
                null,
                "SENT_DELTA"));

    MailSyncResult r = graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));

    assertThat(r.saved()).isEqualTo(1);
    assertThat(r.sentSaved()).isEqualTo(2);
    // 보낸편지함 목록 = 앱 행 + 외부 발송본(사본 S1 은 가림)
    var sent = messageRepo.listByAccount(accountId, "SENT", null, 50);
    assertThat(sent)
        .extracting(m -> m.id())
        .containsExactlyInAnyOrder(
            appRow,
            messageRepo.findByProviderId(accountId, sentItemsId(accountId), "S2").orElseThrow());
    // 받은편지함에는 보낸 메일이 섞이지 않는다
    assertThat(messageRepo.listByAccount(accountId, null, 50))
        .extracting(m -> m.subject())
        .containsExactly("받은 메일");
    // 보낸편지함 커서는 자기 폴더 행에 따로 보관된다
    var sentItems = folderRepo.ensureServerSentFolder(accountId, "sentitems").orElseThrow();
    assertThat(folderRepo.getDeltaLink(sentItems.id())).contains("SENT_DELTA");
  }

  /**
   * WP-950: 보낸편지함 동기화가 실패해도 받은편지함 결과는 그대로 돌려준다(best-effort). 저장된 보낸편지함 커서는 지워 다음 동기화가 첫 범위부터 다시
   * 시작한다 — 만료된 deltaLink(410)로 영영 멈추지 않게.
   */
  @Test
  void fetchNewMessages_sentItemsFailure_keepsInboxResult_andResetsSentCursor() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");
    var sentItems = folderRepo.ensureServerSentFolder(accountId, "sentitems").orElseThrow();
    folderRepo.setDeltaLink(sentItems.id(), "EXPIRED_SENT_DELTA");
    when(graphApiClient.get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(message("I1", "받은 메일")), null, "INBOX_DELTA"));
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("EXPIRED_SENT_DELTA"), eq(GraphDeltaPage.class)))
        .thenThrow(new IllegalStateException("Graph 410 syncStateNotFound"));

    MailSyncResult r = graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));

    assertThat(r.saved()).isEqualTo(1);
    assertThat(r.sentSaved()).isZero();
    assertThat(messageRepo.findByProviderId(accountId, inboxId(accountId), "I1")).isPresent();
    assertThat(folderRepo.getDeltaLink(sentItems.id())).isEmpty();
  }

  /** WP-3441: 네트워크 오류·중단·일시 오류 응답은 커서 탓이 아니므로 보낸편지함 커서를 그대로 둔다 — 지우면 그사이 서버에서 지운 메일이 앱에 남는다. */
  @Test
  void fetchNewMessages_sentItemsTransientFailure_keepsSentCursor() {
    assertThat(sentCursorAfter(new MailSyncException("네트워크 오류", new IOException("timeout"))))
        .contains("SENT_CURSOR");
    assertThat(sentCursorAfter(new MailSyncException("중단됨", new InterruptedException())))
        .contains("SENT_CURSOR");
    assertThat(sentCursorAfter(new GraphHttpException(429))).contains("SENT_CURSOR");
    assertThat(sentCursorAfter(new GraphHttpException(503))).contains("SENT_CURSOR");
  }

  /** WP-3441: 다시 해도 같은 오류 응답(400)이면 지금처럼 커서를 지워 다음 동기화가 첫 범위부터 다시 시작한다. */
  @Test
  void fetchNewMessages_sentItemsPermanentFailure_resetsSentCursor() {
    assertThat(sentCursorAfter(new GraphHttpException(400))).isEmpty();
  }

  /** 새 계정의 보낸편지함 delta 가 failure 로 실패한 뒤 남은 커서. */
  private Optional<String> sentCursorAfter(RuntimeException failure) {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");
    var sentItems = folderRepo.ensureServerSentFolder(accountId, "sentitems").orElseThrow();
    folderRepo.setDeltaLink(sentItems.id(), "SENT_CURSOR");
    doReturn(new GraphDeltaPage(List.of(), null, "INBOX_DELTA"))
        .when(graphApiClient)
        .get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class));
    doThrow(failure)
        .when(graphApiClient)
        .get(eq("FAKE_TOKEN"), eq("SENT_CURSOR"), eq(GraphDeltaPage.class));

    graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));

    return folderRepo.getDeltaLink(sentItems.id());
  }

  /** WP-2030: 확장 속성 목록을 실은 delta 항목 — 기밀 판정 재료(PidTagSensitivity). */
  private GraphMessage messageWithProps(String id, List<GraphMessage.ExtendedProperty> props) {
    GraphMessage base = message(id, "제목 " + id);
    return new GraphMessage(
        base.id(),
        base.subject(),
        base.from(),
        base.toRecipients(),
        base.ccRecipients(),
        base.receivedDateTime(),
        base.sentDateTime(),
        base.isRead(),
        base.hasAttachments(),
        base.internetMessageId(),
        base.conversationId(),
        null,
        null,
        props);
  }

  /** 행의 공유 content 기밀 표시. */
  private boolean confidentialOf(long accountId, String providerId) {
    long mid =
        messageRepo.findByProviderId(accountId, inboxId(accountId), providerId).orElseThrow();
    return Boolean.TRUE.equals(
        dsl.select(EMAIL_CONTENT.CONFIDENTIAL)
            .from(EMAIL_MESSAGE)
            .join(EMAIL_CONTENT)
            .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
            .where(EMAIL_MESSAGE.ID.eq(mid))
            .fetchOne(EMAIL_CONTENT.CONFIDENTIAL));
  }

  /**
   * WP-2030: 요청 URL 에 확장 속성 $expand 가 실리고, Sensitivity=3(Confidential) 만 기밀로 저장된다. 속성 없음·값 2 는 기밀
   * 아님. id 는 보지 않는다($filter 가 이미 좁힘).
   */
  @Test
  void fetchNewMessages_extendedPropertySensitivity_marksConfidential() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");
    var conf = new GraphMessage.ExtendedProperty("Integer 0x0036", "3");
    var personal = new GraphMessage.ExtendedProperty("Integer 0x0036", "2");
    var otherId = new GraphMessage.ExtendedProperty("Integer 0x36", "3");
    when(graphApiClient.get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class)))
        .thenReturn(
            new GraphDeltaPage(
                List.of(
                    messageWithProps("C1", List.of(conf)),
                    messageWithProps("C2", List.of(personal)),
                    messageWithProps("C3", List.of(otherId)),
                    messageWithProps("C4", null)),
                null,
                "D1"));

    graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));

    org.mockito.Mockito.verify(graphApiClient, org.mockito.Mockito.atLeastOnce())
        .get(
            eq("FAKE_TOKEN"),
            org.mockito.ArgumentMatchers.contains(
                "$expand=singleValueExtendedProperties($filter=id%20eq%20'Integer%200x0036')"),
            eq(GraphDeltaPage.class));
    assertThat(confidentialOf(accountId, "C1")).isTrue();
    assertThat(confidentialOf(accountId, "C2")).isFalse();
    assertThat(confidentialOf(accountId, "C3")).isTrue();
    assertThat(confidentialOf(accountId, "C4")).isFalse();
  }

  /** WP-2030: 이미 저장된(기밀 아님) 메일이 이후 delta 에서 기밀로 오면 기존 행의 content 도 올린다. */
  @Test
  void fetchNewMessages_existingMessageLaterConfidential_raisesContent() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = seedGraphAccount(userId);
    when(graphTokenService.getAccessToken(userId, accountId)).thenReturn("FAKE_TOKEN");
    when(graphApiClient.get(eq("FAKE_TOKEN"), any(String.class), eq(GraphDeltaPage.class)))
        .thenReturn(new GraphDeltaPage(List.of(message("E1", "제목")), null, "D1"));
    when(graphApiClient.get(eq("FAKE_TOKEN"), eq("D1"), eq(GraphDeltaPage.class)))
        .thenReturn(
            new GraphDeltaPage(
                List.of(
                    messageWithProps(
                        "E1", List.of(new GraphMessage.ExtendedProperty("Integer 0x0036", "3")))),
                null,
                "D2"));

    graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    assertThat(confidentialOf(accountId, "E1")).isFalse();
    var second = graphMailFetcher.fetchNewMessages(userId, accountId, accountOf(accountId));
    assertThat(confidentialOf(accountId, "E1")).isTrue();
    // 리뷰 후속: 기밀로 올린 것은 상태 변화로 세어 목록 갱신 이벤트(SSE) 근거가 된다
    assertThat(second.seenChanged()).isEqualTo(1);
    assertThat(second.changed()).isTrue();
  }

  /** 계정의 서버 보낸편지함(sentitems) 폴더 id(WP-950 — findByProviderId 는 폴더 단위). */
  private long sentItemsId(long accountId) {
    return folderRepo.ensureServerSentFolder(accountId, "sentitems").orElseThrow().id();
  }

  /** 앱 발송 기록용 OutgoingMail(WP-950 테스트). */
  private static com.workplace.mail.dto.OutgoingMail outgoing(String messageId) {
    return new com.workplace.mail.dto.OutgoingMail(
        messageId,
        messageId,
        "graph@example.com",
        "나",
        List.of("rcpt@example.com"),
        List.of(),
        List.of(),
        "앱에서 보낸 메일",
        "본문",
        null,
        null,
        null,
        "본문",
        Instant.now(),
        List.of(),
        List.of());
  }
}
