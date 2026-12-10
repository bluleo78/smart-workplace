package com.workplace.mail;

import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.mail.dto.MailMoveRequest;
import com.workplace.mail.dto.MailMoveRequest.Kind;
import com.workplace.mail.dto.MailMoveResponse;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.service.GraphMailFetcher;
import com.workplace.mail.service.GraphTokenService;
import com.workplace.mail.service.MailSentSyncGuard;
import com.workplace.mail.service.MailSyncService;
import com.workplace.mail.service.folder.MailFolderService;
import com.workplace.mail.service.folder.MailFolderSyncGuard;
import com.workplace.mail.service.graph.GraphDeltaPage;
import com.workplace.mail.service.graph.GraphMessage;
import com.workplace.mail.service.move.MailMoveService;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.annotation.Transactional;

/**
 * Graph 계정의 보낸편지함 메일 삭제(WP-2625) — Graph 는 보낸 직후 Sent Items 사본이 늦게 보이므로, 서버 보낸편지함 동기화가 성공했어도 사본이 없는
 * 최근(10분 안) 앱 발송 기록은 지우지 않고 재시도하게 하고, 오래된 기록만 앱 기록만 지운다. 보낸편지함 동기화는 목으로 성공시킨다(Graph 호출 자체는 이 테스트의
 * 관심이 아니다).
 */
@Transactional
class MailSentTrashGraphTest extends ExternalClientMockedTestBase {

  @Autowired DSLContext dsl;
  @Autowired MailMoveService moveService;
  @Autowired EmailFolderRepository folderRepo;
  @Autowired MailFolderService folderService;
  @Autowired MailFolderSyncGuard folderSyncGuard;

  /**
   * 보낸편지함 가드 확인 실패 주입용(WP-2625 4회차 — 이 클래스는 이미 MailSyncService 목으로 컨텍스트가 따로라 spy 를 더해도 컨텍스트가 늘지
   * 않는다).
   */
  @MockitoSpyBean MailSentSyncGuard sentSyncGuard;

  @Autowired EmailAccountRepository accountRepo;
  @Autowired GraphMailFetcher graphFetcher;
  @Autowired GraphApiClient graphApiClient;
  @Autowired GraphTokenService tokenService;

  /** 보낸편지함 동기화는 성공하지만 사본은 안 들어온 상태를 만든다. */
  @MockitoBean MailSyncService syncService;

  /** [user, account] — 보낸편지함 동기화가 성공하도록 스텁한다. */
  private long[] setup() {
    long user = TestFixtures.createHuman(dsl);
    long accountId = MailTestSupport.seedGraphAccount(dsl, user);
    when(syncService.syncServerSentOnce(anyLong(), anyLong(), any(), anyBoolean()))
        .thenReturn(true);
    return new long[] {user, accountId};
  }

  /** 보낸 시각이 sentAt 인 앱 발송 기록(로컬 SENT 행, Message-ID 없음 → 서버 사본 없음). */
  private long insertAppSent(long accountId, OffsetDateTime sentAt) {
    long folderId = folderRepo.ensureFolder(accountId, EmailFolderRepository.LOCAL_SENT).id();
    return dsl.insertInto(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.ACCOUNT_ID, accountId)
        .set(EMAIL_MESSAGE.FOLDER_ID, folderId)
        .set(EMAIL_MESSAGE.MESSAGE_ID, "graph-app-" + sentAt.toEpochSecond() + "@genia.example")
        .set(EMAIL_MESSAGE.THREAD_ID, "sent:" + sentAt.toEpochSecond())
        .set(EMAIL_MESSAGE.SENT_AT, sentAt)
        .set(EMAIL_MESSAGE.RECEIVED_AT, sentAt)
        .set(EMAIL_MESSAGE.SEEN, true)
        .returning(EMAIL_MESSAGE.ID)
        .fetchOne()
        .getId();
  }

  private MailMoveResponse trash(long[] s, long id) {
    return moveService.move(
        s[0], s[1], new MailMoveRequest(List.of(id), new MailMoveRequest.Target(Kind.TRASH, null)));
  }

  @Test
  void graphOrphan_recent_returnsRetryableFailure() {
    long[] s = setup();
    long app = insertAppSent(s[1], OffsetDateTime.now());

    MailMoveResponse r = trash(s, app);

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.messageId()).isEqualTo(app);
              assertThat(x.ok()).isFalse();
              assertThat(x.error()).isEqualTo("보낸 직후라 메일 서버에 사본이 아직 없습니다. 잠시 뒤 다시 지워 주세요");
            });
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
  }

  @Test
  void replanFailsForOneMail_afterPreSync_otherMailsStillProcessed() {
    // WP-2625 3회차 지적 5: 사전 동기화 뒤 다시 계획할 때 한 메일이 검증에 걸려도(그 사이 다른 클라이언트가 휴지통으로 옮김) 요청 전체가 실패하지 않고 그
    // 메일만 실패로 돌린다 — 나머지(오래된 사본 없는 앱 기록)는 그대로 지운다
    long[] s = setup();
    long inbox = MailTestSupport.seedUnseenGraphMessage(dsl, s[1], "graph-inbox-50");
    long app = insertAppSent(s[1], OffsetDateTime.now().minusMinutes(11));
    long trash =
        dsl.insertInto(EMAIL_FOLDER)
            .set(EMAIL_FOLDER.ACCOUNT_ID, s[1])
            .set(EMAIL_FOLDER.NAME, "graph-trash-folder")
            .set(EMAIL_FOLDER.ROLE, "TRASH")
            .returning(EMAIL_FOLDER.ID)
            .fetchOne()
            .getId();
    when(syncService.syncServerSentOnce(anyLong(), anyLong(), any(), anyBoolean()))
        .thenAnswer(
            inv -> {
              // 동기화하는 사이 받은편지함 메일이 다른 곳에서 휴지통으로 옮겨졌다
              dsl.update(EMAIL_MESSAGE)
                  .set(EMAIL_MESSAGE.FOLDER_ID, trash)
                  .where(EMAIL_MESSAGE.ID.eq(inbox))
                  .execute();
              return true;
            });

    MailMoveResponse r =
        moveService.move(
            s[0],
            s[1],
            new MailMoveRequest(List.of(inbox, app), new MailMoveRequest.Target(Kind.TRASH, null)));

    assertThat(r.results()).hasSize(2);
    assertThat(r.results().get(0))
        .satisfies(
            x -> {
              assertThat(x.messageId()).isEqualTo(inbox);
              assertThat(x.ok()).isFalse();
              assertThat(x.error()).contains("이미 휴지통에 있는 메일입니다");
            });
    assertThat(r.results().get(1))
        .satisfies(
            x -> {
              assertThat(x.messageId()).isEqualTo(app);
              assertThat(x.ok()).isTrue();
            });
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
  }

  @Test
  void graphFindServerSentMessageIds_batchesIdsIntoOrFilters() {
    // WP-2625 4회차 지적 3: Message-ID 마다 Graph GET 을 차례로 부르지 않고 OR 필터로 묶어(15건씩) 부른다 — 대량 삭제 때 느리고 429
    // 한 번에 전부 실패하지 않게
    long[] s = setup();
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    when(tokenService.getAccessToken(anyLong(), anyLong())).thenReturn("AT");
    when(graphApiClient.get(eq("AT"), anyString(), any()))
        .thenAnswer(
            inv -> {
              String url = inv.getArgument(1);
              boolean hit = url.contains("g-3%40genia.example");
              return new GraphDeltaPage(
                  hit ? List.of(withInternetMessageId("<g-3@genia.example>")) : List.of(),
                  null,
                  null);
            });
    Set<String> ids = new LinkedHashSet<>();
    for (int i = 0; i < 20; i++) {
      ids.add("g-" + i + "@genia.example");
    }

    var found = graphFetcher.findServerSentMessageIds(s[0], s[1], account, ids);

    assertThat(found)
        .hasValueSatisfying(set -> assertThat(set).containsExactly("g-3@genia.example"));
    verify(graphApiClient, times(2)).get(eq("AT"), anyString(), any());
  }

  /** internetMessageId 하나만 든 Graph 메시지(Message-ID 찾기 응답용). */
  private static GraphMessage withInternetMessageId(String internetMessageId) {
    return new GraphMessage(
        "x", null, null, null, null, null, null, null, false, internetMessageId, null, null, null);
  }

  @Test
  void graphFindServerSentMessageIds_matchesIgnoringCaseAndSpaces() {
    // WP-2625 4회차 /code-review 1: Graph 가 돌려준 internetMessageId 가 대소문자·앞뒤 공백만 달라도 같은 메일로 본다 — 아니면
    // 사본이 있는데
    // 없다고 보고 앱 기록을 지운다. 결과는 요청한 값 그대로 돌려준다(호출자가 DB 값으로 맞춘다)
    long[] s = setup();
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    when(tokenService.getAccessToken(anyLong(), anyLong())).thenReturn("AT");
    when(graphApiClient.get(eq("AT"), anyString(), any()))
        .thenReturn(
            new GraphDeltaPage(
                List.of(withInternetMessageId(" <g-case@genia.example> ")), null, null));

    var found =
        graphFetcher.findServerSentMessageIds(s[0], s[1], account, Set.of("G-Case@Genia.example"));

    assertThat(found)
        .hasValueSatisfying(set -> assertThat(set).containsExactly("G-Case@Genia.example"));
  }

  @Test
  void graphFindServerSentMessageIds_followsNextLink() {
    // WP-2625 4회차 /code-review 2: 첫 쪽만 읽지 않고 @odata.nextLink 를 끝까지 따라간다 — 뒤 쪽에 든 사본을 없다고 보지 않게
    long[] s = setup();
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    when(tokenService.getAccessToken(anyLong(), anyLong())).thenReturn("AT");
    String next = "https://graph.microsoft.com/v1.0/next-page";
    when(graphApiClient.get(eq("AT"), anyString(), any()))
        .thenAnswer(
            inv ->
                next.equals(inv.getArgument(1))
                    ? new GraphDeltaPage(
                        List.of(withInternetMessageId("<g-next@genia.example>")), null, null)
                    : new GraphDeltaPage(List.of(), next, null));

    var found =
        graphFetcher.findServerSentMessageIds(s[0], s[1], account, Set.of("g-next@genia.example"));

    assertThat(found)
        .hasValueSatisfying(set -> assertThat(set).containsExactly("g-next@genia.example"));
  }

  @Test
  void graphFindServerSentMessageIds_nullPage_unknown() {
    // WP-2625 4회차 /code-review 2: 응답 쪽이나 value 가 비어 오면(null) 「없음」이 아니라 「확인 못 함」(empty)
    long[] s = setup();
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    when(tokenService.getAccessToken(anyLong(), anyLong())).thenReturn("AT");
    when(graphApiClient.get(eq("AT"), anyString(), any())).thenReturn(null);

    var found =
        graphFetcher.findServerSentMessageIds(s[0], s[1], account, Set.of("g-null@genia.example"));

    assertThat(found).isEmpty();
  }

  @Test
  void fetchOlderSent_sentGuardCheckFails_runningTrue() {
    // WP-2625 4회차 /code-review 5: 보낸편지함 가드 확인 자체가 실패해도(DB 오류 등) 「이전 메일 더 가져오기」가 500 으로 깨지지 않고 가드
    // 바쁨과 같이
    // running=true 로 돌린다. 먼저 잡은 메일함 가드는 푼다
    long[] s = setup();
    long sentFolder =
        dsl.insertInto(EMAIL_FOLDER)
            .set(EMAIL_FOLDER.ACCOUNT_ID, s[1])
            .set(EMAIL_FOLDER.NAME, "sentitems")
            .set(EMAIL_FOLDER.SERVER_SENT, true)
            .set(EMAIL_FOLDER.SYNCED_SINCE, OffsetDateTime.now().minusDays(7))
            .returning(EMAIL_FOLDER.ID)
            .fetchOne()
            .getId();
    org.mockito.Mockito.doThrow(new IllegalStateException("가드 확인 실패"))
        .when(sentSyncGuard)
        .tryAcquire(anyLong());

    var r = folderService.fetchOlder(s[0], s[1], "SENT");

    assertThat(r.running()).isTrue();
    assertThat(folderSyncGuard.tryStart(s[1], sentFolder)).isTrue();
    folderSyncGuard.finish(s[1], sentFolder);
  }

  @Test
  void graphOrphan_olderThanGrace_deletesRecord() {
    long[] s = setup();
    long app = insertAppSent(s[1], OffsetDateTime.now().minusMinutes(11));

    MailMoveResponse r = trash(s, app);

    assertThat(r.results()).singleElement().satisfies(x -> assertThat(x.ok()).isTrue());
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
  }

  /** 5회차 지적 2 시험 준비 — 서버 보낸편지함 폴더 행에 낡은 커서(deltaLink)를 넣고 그 폴더 id 를 돌려준다. */
  private long seedStaleSentCursor(long accountId) {
    long folderId = folderRepo.ensureServerSentFolder(accountId, "sentitems").orElseThrow().id();
    folderRepo.setDeltaLink(folderId, "https://graph.microsoft.com/v1.0/stale-delta");
    return folderId;
  }

  /** 만료된 커서 응답 대표 경우 — 410, 상태 400 에 만료 오류 코드(판정 단위는 GraphHttpExceptionTest 가 코드별로 본다). */
  static Stream<GraphHttpException> expiredCursorErrors() {
    return Stream.of(new GraphHttpException(410), new GraphHttpException(400, "SyncStateInvalid"));
  }

  @ParameterizedTest
  @MethodSource("expiredCursorErrors")
  void strictSentSync_expiredDeltaLink_resetsCursorAndRefetchesFromBoundary(
      GraphHttpException expired) {
    // WP-2625 5회차 지적 2·/code-review 3: 삭제의 사전 동기화(strict)도 만료된 커서(410·400 SyncStateInvalid 등)면 커서를
    // 비우고 경계부터
    // 한 번 다시 받는다 — 아니면 커서가 낡은 계정은 앱 발송 기록 삭제가 계속 「확인하지 못했습니다」로 실패한다
    long[] s = setup();
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    long folderId = seedStaleSentCursor(s[1]);
    when(tokenService.getAccessToken(anyLong(), anyLong())).thenReturn("AT");
    when(graphApiClient.get(eq("AT"), anyString(), any()))
        .thenAnswer(
            inv -> {
              String url = inv.getArgument(1);
              if (url.contains("stale-delta")) {
                throw expired;
              }
              return new GraphDeltaPage(
                  List.of(), null, "https://graph.microsoft.com/v1.0/new-delta");
            });

    graphFetcher.syncServerSent(s[0], s[1], account);

    assertThat(folderRepo.getDeltaLink(folderId))
        .contains("https://graph.microsoft.com/v1.0/new-delta");
    verify(graphApiClient)
        .get(eq("AT"), org.mockito.ArgumentMatchers.contains("receivedDateTime%20ge%20"), any());
  }

  @Test
  void strictSentSync_expiredDeltaLink_refetchAlsoFails_unchecked() {
    // WP-2625 5회차 지적 2: 경계부터 다시 받기도 실패하면 「확인 못 함」(예외)이다
    long[] s = setup();
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    seedStaleSentCursor(s[1]);
    when(tokenService.getAccessToken(anyLong(), anyLong())).thenReturn("AT");
    when(graphApiClient.get(eq("AT"), anyString(), any()))
        .thenAnswer(
            inv -> {
              String url = inv.getArgument(1);
              throw new GraphHttpException(url.contains("stale-delta") ? 410 : 503);
            });

    org.assertj.core.api.Assertions.assertThatThrownBy(
            () -> graphFetcher.syncServerSent(s[0], s[1], account))
        .isInstanceOf(MailSyncException.class);
  }

  @Test
  void strictSentSync_otherError_keepsCursor_unchecked() {
    // WP-2625 5회차 지적 2: 만료가 아닌 오류(503)는 커서를 그대로 두고 「확인 못 함」이다(일시 오류마다 처음부터 받지 않게)
    long[] s = setup();
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    long folderId = seedStaleSentCursor(s[1]);
    when(tokenService.getAccessToken(anyLong(), anyLong())).thenReturn("AT");
    when(graphApiClient.get(eq("AT"), anyString(), any())).thenThrow(new GraphHttpException(503));

    org.assertj.core.api.Assertions.assertThatThrownBy(
            () -> graphFetcher.syncServerSent(s[0], s[1], account))
        .isInstanceOf(MailSyncException.class);
    assertThat(folderRepo.getDeltaLink(folderId))
        .contains("https://graph.microsoft.com/v1.0/stale-delta");
  }
}
