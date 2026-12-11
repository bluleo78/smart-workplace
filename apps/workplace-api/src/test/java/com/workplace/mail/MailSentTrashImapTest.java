package com.workplace.mail;

import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.icegreen.greenmail.configuration.GreenMailConfiguration;
import com.icegreen.greenmail.imap.ImapHostManager;
import com.icegreen.greenmail.junit5.GreenMailExtension;
import com.icegreen.greenmail.store.MailFolder;
import com.icegreen.greenmail.user.GreenMailUser;
import com.workplace.global.security.EncryptionService;
import com.workplace.mail.dto.EmailMessageSummary;
import com.workplace.mail.dto.MailMoveRequest;
import com.workplace.mail.dto.MailMoveRequest.Kind;
import com.workplace.mail.dto.MailMoveResponse;
import com.workplace.mail.dto.OutgoingMail;
import com.workplace.mail.exception.EmailFolderNotFoundException;
import com.workplace.mail.exception.MailValidationException;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.service.MailJobRun;
import com.workplace.mail.service.MailMessageService;
import com.workplace.mail.service.MailSentSyncGuard;
import com.workplace.mail.service.MailSyncProgress;
import com.workplace.mail.service.MailSyncService;
import com.workplace.mail.service.folder.MailFolderService;
import com.workplace.mail.service.move.MailMoveService;
import com.workplace.support.TestFixtures;
import jakarta.mail.Flags;
import jakarta.mail.Folder;
import jakarta.mail.Message;
import jakarta.mail.MessagingException;
import jakarta.mail.Session;
import jakarta.mail.Store;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Properties;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 보낸편지함 메일 휴지통 이동·되살리기(WP-2625) IMAP 통합 테스트 — 앱이 보낸 기록(로컬 SENT 행)과 서버 보낸편지함 행을 삭제(휴지통 이동)하면 서버 사본이
 * 서버 휴지통으로 가고 앱 기록은 지워지는지, 보관·받은편지함 이동은 여전히 400 인지, 휴지통의 보낸 메일을 되살리면 보낸편지함으로 돌아가는지 본다. 서버 사본을 아직
 * 동기화하지 않은 앱 기록을 지우면 서버 보낸편지함을 한 번 동기화해 사본을 찾는지, 그 동기화가 실패하면 기록을 지우지 않는지도 본다.
 */
@Transactional
class MailSentTrashImapTest extends MailSyncTestSupport {

  @RegisterExtension
  static GreenMailExtension greenMail =
      new MailTestGreenMail()
          .withConfiguration(
              GreenMailConfiguration.aConfig().withUser("box@test.local", "box@test.local", "pw"));

  @Autowired DSLContext dsl;
  @Autowired MailSyncService syncService;
  @Autowired MailFolderService folderService;
  @Autowired MailMessageService messageService;
  @Autowired MailMoveService moveService;
  @Autowired EmailAccountRepository accountRepo;
  @Autowired EmailFolderRepository folderRepo;
  @Autowired EmailMessageRepository messageRepo;
  @Autowired EncryptionService encryption;
  @Autowired MailSyncProgress syncProgress;
  @Autowired MailSentSyncGuard sentGuard;
  @Autowired com.workplace.mail.service.ImapConnector imapConnector;
  @Autowired com.workplace.mail.service.ImapMailFetcher imapFetcher;
  @Autowired com.workplace.mail.outbound.MailChangeNotifier notifier;

  /** ai-agent 실호출 차단. */
  @Autowired AiAgentMailClient mailClient;

  /** [user, account] — 서버 Trash·Archive 를 만들고 계정을 넣는다(동기화는 각 테스트가 서버 사본을 넣은 뒤). */
  private long[] setup() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    long accountId = MailTestSupport.insertAccount(accountRepo, encryption, user, false);
    var mgr = greenMail.getManagers().getImapHostManager();
    mgr.createMailbox(boxUser(), "Trash");
    mgr.createMailbox(boxUser(), "Archive");
    return new long[] {user, accountId};
  }

  /** 동기화하고 휴지통을 한 번 가져온 상태(UIDVALIDITY 기록)로 둔다. */
  private void syncAll(long[] s) {
    syncService.sync(s[0], s[1]);
    folderService.syncFolder(s[0], s[1], folderRepo.findTrash(s[1]).orElseThrow().id(), false);
    // 목킹된 본문 보충은 동기화 가드를 끝내지 않는다 — 남은 가드가 삭제의 보낸편지함 동기화를 막지 않게 정리한다(WP-2625)
    syncProgress.discardForTest(s[1]);
  }

  private static MailMoveRequest req(Kind kind, long... ids) {
    List<Long> list = new ArrayList<>();
    for (long id : ids) {
      list.add(id);
    }
    return new MailMoveRequest(list, new MailMoveRequest.Target(kind, null));
  }

  @Test
  void appSent_withServerCopy_trash_movesCopyToServerTrash_andDeletesAppRow() throws Exception {
    long[] s = setup();
    long app = insertAppSent(s[1], "app-1@genia.example", "앱 보낸 메일");
    appendSent("<app-1@genia.example>", "앱 보낸 메일");
    syncAll(s);
    assertThat(sentSubjects(s[1])).containsExactly("앱 보낸 메일");

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.messageId()).isEqualTo(app);
              assertThat(x.ok()).isTrue();
            });
    assertThat(serverSubjects("Sent")).isEmpty();
    assertThat(serverSubjects("Trash")).containsExactly("앱 보낸 메일");
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(
            messageService.list(s[0], s[1], "TRASH", null, false, null, false, 50).stream()
                .map(EmailMessageSummary::subject))
        .containsExactly("앱 보낸 메일");
    // 다시 동기화해도 보낸편지함에 되살아나지 않는다
    syncService.sync(s[0], s[1]);
    assertThat(sentSubjects(s[1])).isEmpty();
  }

  @Test
  void appSent_withSeveralServerCopies_trash_movesAllCopiesToServerTrash() throws Exception {
    // WP-2625 3회차 지적 1: 같은 Message-ID 사본이 여럿(앱의 APPEND + 서버 자동 저장)이면 모두 휴지통으로 — 하나만 옮기면 앱 기록이 가리던
    // 나머지가
    // 보낸편지함에 나타난다
    long[] s = setup();
    long app = insertAppSent(s[1], "app-40@genia.example", "사본 둘인 메일");
    appendSent("<app-40@genia.example>", "사본 둘인 메일");
    appendSent("<app-40@genia.example>", "사본 둘인 메일");
    syncAll(s);

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results()).singleElement().satisfies(x -> assertThat(x.ok()).isTrue());
    assertThat(serverSubjects("Sent")).isEmpty();
    assertThat(serverSubjects("Trash")).containsExactly("사본 둘인 메일", "사본 둘인 메일");
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(sentSubjects(s[1])).isEmpty();
  }

  @Test
  void appSent_withoutServerCopy_trash_deletesAppRowOnly() throws Exception {
    // 서버에 보낸편지함이 없는 계정 — 동기화할 곳이 없어 서버 일 없이 앱 기록만 지운다
    long[] s = setup();
    long app = insertAppSent(s[1], "app-2@genia.example", "사본 없는 메일");
    syncAll(s);

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.messageId()).isEqualTo(app);
              assertThat(x.ok()).isTrue();
            });
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(serverSubjects("Trash")).isEmpty();
  }

  @Test
  void appSent_copyAppendedButNotSynced_trash_syncsSentThenMovesCopyToServerTrash()
      throws Exception {
    long[] s = setup();
    serverSent();
    syncAll(s); // 서버 보낸편지함 행(server_sent)이 생긴 상태
    // 앱이 보낸 직후 — 서버 Sent 에 APPEND 됐지만 아직 동기화하지 않아 DB 에는 앱 기록만 있다
    long app = insertAppSent(s[1], "app-6@genia.example", "막 보낸 메일");
    appendSent("<app-6@genia.example>", "막 보낸 메일");
    assertThat(messageRepo.findServerSentCopies(s[1], app)).isEmpty();

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.messageId()).isEqualTo(app);
              assertThat(x.ok()).isTrue();
            });
    assertThat(serverSubjects("Sent")).isEmpty();
    assertThat(serverSubjects("Trash")).containsExactly("막 보낸 메일");
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    // 다시 동기화해도 보낸편지함에 되살아나지 않는다
    syncService.sync(s[0], s[1]);
    assertThat(sentSubjects(s[1])).isEmpty();
  }

  @Test
  void appSent_serverSentHasNoCopy_trash_syncsThenDeletesAppRowOnly() throws Exception {
    long[] s = setup();
    appendSent("<ext-7@webmail.example>", "다른 보낸 메일");
    syncAll(s);
    // 보낸 직후 유예(10분)를 지난 기록 — 유예 안이면 「보낸 직후」로 돌려준다(3회차 지적 4)
    long app =
        insertAppSent(s[1], "app-7@genia.example", "서버에 없는 메일", Instant.now().minusSeconds(3600));

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results().get(0).ok()).isTrue();
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(serverSubjects("Trash")).isEmpty();
    assertThat(serverSubjects("Sent")).containsExactly("다른 보낸 메일");
  }

  @Test
  void imapOrphan_justSent_returnsCopyPending_keepsRecord() throws Exception {
    // WP-2625 3회차 지적 4: Gmail·Exchange IMAP 처럼 서버가 보낸편지함 사본을 늦게 저장하면 보낸 직후에는 사본이 없다 — 이때 기록을 지우면 다음
    // 동기화에 사본이 돌아오므로 Graph 와 같이 유예 안에서는 지우지 않는다
    long[] s = setup();
    appendSent("<ext-42@webmail.example>", "다른 보낸 메일");
    syncAll(s);
    long app = insertAppSent(s[1], "app-42@genia.example", "막 보낸 메일(사본 늦음)");

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.ok()).isFalse();
              assertThat(x.error()).isEqualTo(MailMoveService.SENT_COPY_PENDING);
            });
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
  }

  @Test
  void appSent_olderThanSentSyncWindow_withoutMessageId_deletesRecord() throws Exception {
    // WP-2625 4회차 지적 1: 창 밖 고아에 Message-ID 가 없어도 요청이 500 으로 깨지지 않는다 — 서버 사본과 Message-ID 로 이을 수 없으니
    // 되살아날
    // 사본도 없어 기록을 지운다
    long[] s = setup();
    appendSent("<ext-50@webmail.example>", "창 안의 다른 메일");
    syncAll(s);
    long app =
        insertAppSent(
            s[1],
            "app-50@genia.example",
            "Message-ID 없는 오래된 메일",
            Instant.now().minus(30, java.time.temporal.ChronoUnit.DAYS));
    dsl.update(EMAIL_MESSAGE)
        .setNull(EMAIL_MESSAGE.MESSAGE_ID)
        .where(EMAIL_MESSAGE.ID.eq(app))
        .execute();

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results()).singleElement().satisfies(x -> assertThat(x.ok()).isTrue());
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
  }

  @Test
  void findServerSentMessageIds_manyIds_searchedInChunks() throws Exception {
    // WP-2625 4회차 지적 2: 창 밖 대량 삭제 때 Message-ID 전부를 OR 한 SEARCH 하나는 서버 명령 길이 한도에 걸린다 — 나눠 찾아도 결과는 같다
    long[] s = setup();
    appendSent("<bulk-777@genia.example>", "대량 중 서버에 있는 메일");
    syncAll(s);
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    List<String> ids = new ArrayList<>();
    for (int i = 0; i < 120; i++) { // 묶음(50건) 셋에 걸치게, 서버에 있는 것은 마지막 묶음
      ids.add("bulk-" + i + "-padding-to-make-the-search-command-long@genia.example");
    }
    ids.add("bulk-777@genia.example");

    var found =
        imapFetcher.findServerSentMessageIds(
            s[0], s[1], account, new java.util.LinkedHashSet<>(ids));

    assertThat(found)
        .hasValueSatisfying(set -> assertThat(set).containsExactly("bulk-777@genia.example"));
  }

  @Test
  void appSent_withoutSentAt_judgedByCreatedAt() throws Exception {
    // WP-2625 3회차 /code-review 4: 보낸 시각이 없는 앱 기록은 만든 시각으로 판단한다 — 늘 창 밖으로 보지 않고, 막 만든 기록이면 보낸 직후 유예로
    // 지우지 않는다
    long[] s = setup();
    appendSent("<ext-47@webmail.example>", "다른 보낸 메일");
    syncAll(s);
    long app = insertAppSent(s[1], "app-47@genia.example", "보낸 시각 없는 메일");
    dsl.update(EMAIL_MESSAGE)
        .setNull(EMAIL_MESSAGE.SENT_AT)
        .where(EMAIL_MESSAGE.ID.eq(app))
        .execute();

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.ok()).isFalse();
              assertThat(x.error()).isEqualTo(MailMoveService.SENT_COPY_PENDING);
            });
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
  }

  @Test
  void appSent_olderThanSentSyncWindow_copyOnServer_unchecked_keepsRecord() throws Exception {
    // WP-2625 3회차 지적 3: 보낸편지함 동기화 창(synced_since) 밖의 앱 기록은 DB 에서 사본을 못 찾아도, 서버에 같은 Message-ID 사본이
    // 있으면 지우지
    // 않는다 — 기록만 지우면 「이전 메일 더 가져오기」로 사본이 다시 보인다
    long[] s = setup();
    appendSent("<ext-41@webmail.example>", "창 안의 다른 메일");
    Date old = Date.from(Instant.now().minus(30, java.time.temporal.ChronoUnit.DAYS));
    serverSent()
        .appendMessage(
            message("<app-41@genia.example>", "오래전에 보낸 메일"), new Flags(Flags.Flag.SEEN), old);
    syncAll(s); // 창(7일) 밖 사본은 받지 않는다
    long app = insertAppSent(s[1], "app-41@genia.example", "오래전에 보낸 메일", old.toInstant());

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.ok()).isFalse();
              assertThat(x.error()).contains("이전 메일을 더 가져온 뒤 다시 지워 주세요");
            });
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
  }

  @Test
  void appSent_olderThanSentSyncWindow_noCopyOnServer_deletesRecord() throws Exception {
    // WP-2625 3회차 /code-review 1: 창 밖이어도 서버 보낸편지함에 같은 Message-ID 가 없으면(Message-ID 로 한 번 찾아 확인) 지운다
    // — 늘 막으면 서버가
    // 이전 메일이 더 없다고 한 뒤에는 영영 못 지운다
    long[] s = setup();
    appendSent("<ext-44@webmail.example>", "창 안의 다른 메일");
    syncAll(s);
    long app =
        insertAppSent(
            s[1],
            "app-44@genia.example",
            "서버에 사본이 없는 오래된 메일",
            Instant.now().minus(30, java.time.temporal.ChronoUnit.DAYS));

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results()).singleElement().satisfies(x -> assertThat(x.ok()).isTrue());
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(serverSubjects("Sent")).containsExactly("창 안의 다른 메일");
  }

  @Test
  void serverRowVanishedDuringPreSync_reportedOk_andOrphanDeleted() throws Exception {
    // WP-2625: 삭제 전 동기화가 같은 요청의 서버 보낸편지함 행을 지워도(다른 클라이언트가 먼저 지운 경우) 404 가 아니라 이미 지워진 것으로 본다
    long[] s = setup();
    appendSent("<ext-9@webmail.example>", "먼저 지워질 메일");
    syncAll(s);
    long server = sentRowId(s[1], "먼저 지워질 메일", true);
    long app =
        insertAppSent(s[1], "app-9@genia.example", "사본 없는 앱 기록", Instant.now().minusSeconds(3600));
    serverSent().deleteAllMessages(); // 서버에서 먼저 지워짐 — 요청 중 동기화가 로컬 행을 지운다

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, server, app));

    assertThat(r.results()).hasSize(2).allSatisfy(x -> assertThat(x.ok()).isTrue());
    assertThat(r.results().get(0).messageId()).isEqualTo(server);
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(server))).isFalse();
    assertThat(serverSubjects("Trash")).isEmpty();
  }

  @Test
  void appSent_sentSyncFails_keepsAppRow_reportsFailure() throws Exception {
    long[] s = setup();
    serverSent();
    syncAll(s);
    long app = insertAppSent(s[1], "app-8@genia.example", "확인 못 할 메일");
    appendSent("<app-8@genia.example>", "확인 못 할 메일");
    // 서버 로그인이 실패하게 — 보낸편지함 동기화가 실패한다
    MailTestSupport.setStoredPassword(dsl, s[1], encryption.encrypt("wrong"));

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.messageId()).isEqualTo(app);
              assertThat(x.ok()).isFalse();
              assertThat(x.error()).contains("서버 보낸편지함을 확인하지 못했습니다");
            });
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
    assertThat(serverSubjects("Sent")).containsExactly("확인 못 할 메일");
    assertThat(serverSubjects("Trash")).isEmpty();
  }

  @Test
  void appSent_noServerSentRowYet_copyOnServer_trash_syncsSentThenMovesCopyToServerTrash()
      throws Exception {
    // 서버 보낸편지함 행(server_sent)이 DB 에 아직 없는 계정 — 첫 동기화 때 서버에 Sent 가 없었다. 그 뒤 Sent 가 생기고 앱이 사본을 APPEND
    // 했다.
    long[] s = setup();
    syncAll(s);
    serverSent();
    long app = insertAppSent(s[1], "app-9@genia.example", "행 없이 보낸 메일");
    appendSent("<app-9@genia.example>", "행 없이 보낸 메일");
    assertThat(
            dsl.fetchExists(
                EMAIL_FOLDER,
                EMAIL_FOLDER.ACCOUNT_ID.eq(s[1]).and(EMAIL_FOLDER.SERVER_SENT.isTrue())))
        .isFalse();

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.messageId()).isEqualTo(app);
              assertThat(x.ok()).isTrue();
            });
    assertThat(serverSubjects("Sent")).isEmpty();
    assertThat(serverSubjects("Trash")).containsExactly("행 없이 보낸 메일");
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    // 삭제가 잡은 동기화 가드는 풀렸다
    assertThat(syncProgress.snapshot(s[1]).running()).isFalse();
    // 다시 동기화해도 보낸편지함에 되살아나지 않는다
    syncService.sync(s[0], s[1]);
    assertThat(sentSubjects(s[1])).isEmpty();
  }

  /** 보낸편지함 동기화 가드(SENT_SYNC)를 쥔 채 fn 을 돈다 — 쥔 쪽이 정기 동기화의 보낸편지함 단계·다른 삭제인 상황(WP-2625 2회차). */
  private <T> T whileSentGuardHeld(long accountId, java.util.concurrent.Callable<T> fn)
      throws Exception {
    MailJobRun run = sentGuard.tryAcquire(accountId).orElseThrow();
    try {
      return fn.call();
    } finally {
      sentGuard.release(run);
    }
  }

  @Test
  void fetchOlderSent_waits_whileSentGuardHeld() throws Exception {
    // WP-2625 3회차 지적 6: 보낸편지함 「이전 메일 더 가져오기」도 보낸편지함 동기화 가드를 잡는다 — 삭제의 사전 동기화·정기 보낸편지함 단계와 같은 폴더를
    // 동시에 만지지 않고 running=true 로 돌려 화면이 잠시 뒤 다시 묻게 한다
    long[] s = setup();
    appendSent("<ext-43@webmail.example>", "보낸 메일");
    syncAll(s);

    var held = whileSentGuardHeld(s[1], () -> folderService.fetchOlder(s[0], s[1], "SENT"));

    assertThat(held.running()).isTrue();
    // 가드가 풀리면 가져온다(가드는 fetchOlder 가 잡았다가 푼다)
    var free = folderService.fetchOlder(s[0], s[1], "SENT");
    assertThat(free.running()).isFalse();
    assertThat(sentGuard.tryAcquire(s[1])).isPresent();
  }

  @Test
  void manualSync_runs_whileDeleteHoldsSentGuard() throws Exception {
    long[] s = setup();
    serverSent();
    syncAll(s);
    appendTo("INBOX", "<in-20@webmail.example>", "삭제 중 받은 메일");
    // 삭제가 보낸편지함 가드를 쥐고 있어도 받은편지함 동기화(SYNC 가드)는 막히지 않는다
    var result = whileSentGuardHeld(s[1], () -> syncService.sync(s[0], s[1]));

    assertThat(result.saved()).isNotZero();
  }

  @Test
  void regularSync_skipsSentStep_whenSentGuardHeld() throws Exception {
    long[] s = setup();
    serverSent();
    syncAll(s);
    appendSent("<ext-21@webmail.example>", "가드 중 들어온 보낸 메일");

    whileSentGuardHeld(s[1], () -> syncService.sync(s[0], s[1]));
    assertThat(sentSubjects(s[1])).isEmpty();

    // 가드를 풀고 다시 동기화하면 보낸편지함 단계가 돌아 메일이 들어온다
    syncProgress.discardForTest(s[1]);
    syncService.sync(s[0], s[1]);
    assertThat(sentSubjects(s[1])).containsExactly("가드 중 들어온 보낸 메일");
  }

  @Test
  void delete_proceeds_whileRegularSyncInListPhase() throws Exception {
    long[] s = setup();
    serverSent();
    syncAll(s);
    long app = insertAppSent(s[1], "app-10@genia.example", "동기화 중 지울 메일");
    appendSent("<app-10@genia.example>", "동기화 중 지울 메일");
    // 받은편지함 동기화가 계정 SYNC 가드를 쥐고 목록을 받는 중(LIST)이다 — 보낸편지함 가드와 독립이라 삭제는 진행된다
    MailJobRun run = syncProgress.tryStart(s[1]).orElseThrow();
    MailMoveResponse r;
    try {
      r = moveService.move(s[0], s[1], req(Kind.TRASH, app));
      // 삭제가 남의 가드를 풀지 않았다
      assertThat(syncProgress.snapshot(s[1]).running()).isTrue();
    } finally {
      syncProgress.finish(run);
    }

    assertThat(r.results()).singleElement().satisfies(x -> assertThat(x.ok()).isTrue());
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(serverSubjects("Trash")).containsExactly("동기화 중 지울 메일");
    // 삭제가 잡은 보낸편지함 가드는 풀렸다
    assertThat(sentGuard.tryAcquire(s[1])).isPresent();
  }

  @Test
  void delete_unchecked_whenSentGuardHeldThroughRetries() throws Exception {
    long[] s = setup();
    serverSent();
    syncAll(s);
    long app = insertAppSent(s[1], "app-12@genia.example", "가드 막힌 메일");
    appendSent("<app-12@genia.example>", "가드 막힌 메일");
    // 보낸편지함 동기화가 계속 가드를 쥐고 있다 — 재시도(5회·1초)를 다 써도 못 잡으면 확인 못 함
    MailMoveResponse r =
        whileSentGuardHeld(s[1], () -> moveService.move(s[0], s[1], req(Kind.TRASH, app)));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.messageId()).isEqualTo(app);
              assertThat(x.ok()).isFalse();
              assertThat(x.error()).contains("서버 보낸편지함을 확인하지 못했습니다");
            });
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
    assertThat(serverSubjects("Trash")).isEmpty();
  }

  @Test
  void serverRowOnly_delete_doesNotWaitForSentGuard() throws Exception {
    // WP-2625 3회차 /code-review 5: 서버 보낸편지함 행만 지울 때는 보낸편지함 가드를 한 번만 시도한다 — 다른 동기화가 쥐고 있으면 재시도(약 4초)로
    // 기다리지
    // 않고 동기화 없이 옮긴다(고아·앱 기록이 없어 사본 확인이 필요 없다)
    long[] s = setup();
    appendSent("<ext-48@webmail.example>", "서버 행만 지울 메일");
    syncAll(s);
    long server = sentRowId(s[1], "서버 행만 지울 메일", true);

    long started = System.nanoTime();
    MailMoveResponse r =
        whileSentGuardHeld(s[1], () -> moveService.move(s[0], s[1], req(Kind.TRASH, server)));
    long elapsedMs = (System.nanoTime() - started) / 1_000_000;

    assertThat(r.results()).singleElement().satisfies(x -> assertThat(x.ok()).isTrue());
    assertThat(serverSubjects("Trash")).containsExactly("서버 행만 지울 메일");
    assertThat(elapsedMs).isLessThan(2_500);
  }

  @Test
  void sentGuard_released_afterSyncFailure() throws Exception {
    long[] s = setup();
    serverSent();
    syncAll(s);
    MailTestSupport.setStoredPassword(dsl, s[1], encryption.encrypt("wrong"));
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();

    assertThat(syncService.syncServerSentOnce(s[0], s[1], account)).isFalse();

    // 동기화가 예외로 끝나도 가드는 풀렸다
    assertThat(sentGuard.tryAcquire(s[1])).isPresent();
  }

  @Test
  void userFolderMail_trash_stillMovesToServerTrash_aloneOrWithSentMail() throws Exception {
    // 회귀: 보통 사용자 메일함 메일의 삭제는 보낸 메일 분기와 상관없이 그대로 서버 휴지통으로 간다
    long[] s = setup();
    greenMail.getManagers().getImapHostManager().createMailbox(boxUser(), "Projects");
    appendTo("Projects", "<p-1@webmail.example>", "프로젝트 메일 1");
    appendTo("Projects", "<p-2@webmail.example>", "프로젝트 메일 2");
    appendSent("<ext-11@webmail.example>", "함께 지울 보낸 메일");
    syncAll(s);
    long projects =
        dsl.select(EMAIL_FOLDER.ID)
            .from(EMAIL_FOLDER)
            .where(EMAIL_FOLDER.ACCOUNT_ID.eq(s[1]))
            .and(EMAIL_FOLDER.NAME.eq("Projects"))
            .fetchSingle(EMAIL_FOLDER.ID);
    folderService.syncFolder(s[0], s[1], projects, false);
    long p1 = rowIdIn(projects, "프로젝트 메일 1");
    long p2 = rowIdIn(projects, "프로젝트 메일 2");
    long sent = sentRowId(s[1], "함께 지울 보낸 메일", true);

    assertThat(moveService.move(s[0], s[1], req(Kind.TRASH, p1)).results().get(0).ok()).isTrue();
    MailMoveResponse mixed = moveService.move(s[0], s[1], req(Kind.TRASH, p2, sent));

    assertThat(mixed.results()).hasSize(2).allSatisfy(x -> assertThat(x.ok()).isTrue());
    assertThat(serverSubjects("Projects")).isEmpty();
    assertThat(serverSubjects("Sent")).isEmpty();
    assertThat(serverSubjects("Trash"))
        .containsExactlyInAnyOrder("프로젝트 메일 1", "프로젝트 메일 2", "함께 지울 보낸 메일");
    long trash = folderRepo.findTrash(s[1]).orElseThrow().id();
    for (long id : new long[] {p1, p2}) {
      var row = dsl.selectFrom(EMAIL_MESSAGE).where(EMAIL_MESSAGE.ID.eq(id)).fetchSingle();
      assertThat(row.get(EMAIL_MESSAGE.FOLDER_ID)).isEqualTo(trash);
      assertThat(row.get(EMAIL_MESSAGE.ORIGINAL_FOLDER_ID)).isEqualTo(projects);
    }
  }

  @Test
  void serverSentRow_trash_movesToServerTrash_remembersSentFolder() throws Exception {
    long[] s = setup();
    appendSent("<ext-1@webmail.example>", "외부 발송 메일");
    syncAll(s);
    long id = sentRowId(s[1], "외부 발송 메일", true);
    long sentFolderId =
        dsl.select(EMAIL_FOLDER.ID)
            .from(EMAIL_FOLDER)
            .where(EMAIL_FOLDER.ACCOUNT_ID.eq(s[1]))
            .and(EMAIL_FOLDER.SERVER_SENT.isTrue())
            .fetchSingle(EMAIL_FOLDER.ID);

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, id));

    assertThat(r.results().get(0).ok()).isTrue();
    assertThat(serverSubjects("Sent")).isEmpty();
    assertThat(serverSubjects("Trash")).containsExactly("외부 발송 메일");
    var row = dsl.selectFrom(EMAIL_MESSAGE).where(EMAIL_MESSAGE.ID.eq(id)).fetchSingle();
    assertThat(row.get(EMAIL_MESSAGE.FOLDER_ID))
        .isEqualTo(folderRepo.findTrash(s[1]).orElseThrow().id());
    assertThat(row.get(EMAIL_MESSAGE.ORIGINAL_FOLDER_ID)).isEqualTo(sentFolderId);
  }

  @Test
  void appSentAndItsCopy_inSameRequest_movesOnce_bothOk() throws Exception {
    long[] s = setup();
    long app = insertAppSent(s[1], "app-3@genia.example", "함께 지울 메일");
    appendSent("<app-3@genia.example>", "함께 지울 메일");
    syncAll(s);
    long copy = sentRowId(s[1], "함께 지울 메일", true);

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app, copy));

    assertThat(r.results()).hasSize(2).allSatisfy(x -> assertThat(x.ok()).isTrue());
    assertThat(serverSubjects("Trash")).containsExactly("함께 지울 메일");
    assertThat(serverSubjects("Sent")).isEmpty();
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
  }

  @Test
  void deletePreSync_listSaysMissingButStatusFinds_doesNotRetire_unchecked() throws Exception {
    // WP-2625 4회차 지적 4·/code-review 3: 지난 이름으로 열지 못하고 LIST(exists 포함)에서도 안 보여도, 그 이름에 STATUS 를 보내
    // 서버가 「없음」(NO)
    // 으로 답하지 않으면 보낸편지함 행을 지우지 않는다 — LIST 일시 누락으로 이슈 연결·AI 판정이 사라지지 않게. 이때는 「확인 못 함」
    long[] s = setup();
    syncAll(s);
    // 목록 갱신이 보통 메일함(role)으로 잡지 않게 동기화 뒤에 만든다
    greenMail.getManagers().getImapHostManager().createMailbox(boxUser(), "Custom Sent");
    greenMail
        .getManagers()
        .getImapHostManager()
        .getFolder(boxUser(), "Custom Sent")
        .appendMessage(message("<ext-51@webmail.example>", "지켜야 할 보낸 메일"), new Flags(), new Date());
    folderRepo.ensureServerSentFolder(s[1], "Custom Sent"); // 지난번에 찾은 보낸편지함(이름 후보에 없는 이름)
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    assertThat(syncService.syncServerSentOnce(s[0], s[1], account)).isTrue();
    assertThat(sentSubjects(s[1])).containsExactly("지켜야 할 보낸 메일");
    // 이번에는 그 폴더를 열 때와 LIST(exists)에서 「없음」이 난다(서버 일시 오류) — 폴더 자체는 그대로 있다
    org.mockito.Mockito.doAnswer(
            inv -> {
              Store real = (Store) inv.callRealMethod();
              Store store = org.mockito.Mockito.spy(real);
              org.mockito.Mockito.doAnswer(
                      g -> {
                        Folder f = real.getFolder((String) g.getArgument(0));
                        if (!"Custom Sent".equals(g.getArgument(0))) {
                          return f;
                        }
                        Folder broken = org.mockito.Mockito.spy(f);
                        org.mockito.Mockito.doThrow(new jakarta.mail.FolderNotFoundException())
                            .when(broken)
                            .open(org.mockito.ArgumentMatchers.anyInt());
                        org.mockito.Mockito.doReturn(false).when(broken).exists();
                        return broken;
                      })
                  .when(store)
                  .getFolder(org.mockito.ArgumentMatchers.anyString());
              return store;
            })
        .when(imapConnector)
        .connect(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any());

    boolean checked = syncService.syncServerSentOnce(s[0], s[1], account);

    assertThat(checked).isFalse();
    assertThat(
            dsl.fetchExists(
                EMAIL_FOLDER,
                EMAIL_FOLDER.ACCOUNT_ID.eq(s[1]).and(EMAIL_FOLDER.SERVER_SENT.isTrue())))
        .isTrue();
    assertThat(sentSubjects(s[1])).containsExactly("지켜야 할 보낸 메일");
  }

  /**
   * 5회차 지적 1 시험 준비 — 지난번에 찾은 보낸편지함("Custom Sent")이 이번에는 열 때·LIST 에서 「없음」이고, 그 이름에 보낸 STATUS 에 서버가
   * {@code statusNo} 줄(예: {@code A9 NO [UNAVAILABLE] ...})로 답하게 만든 뒤 삭제의 사전 동기화를 돌려 결과(확인했는지)를
   * 돌려준다.
   */
  private boolean preSyncWithStatusNo(long[] s, String statusNo) throws Exception {
    return preSyncWithStatusNo(s, statusNo, false);
  }

  /**
   * 위와 같되 그 이름의 LIST(exists()) 결과를 {@code listFinds} 로 — 리뷰 후속(#2582): 글로만 「없음」일 때 LIST 로 한 번 더
   * 확인하는지 보려고.
   */
  private boolean preSyncWithStatusNo(long[] s, String statusNo, boolean listFinds)
      throws Exception {
    syncAll(s);
    greenMail.getManagers().getImapHostManager().createMailbox(boxUser(), "Custom Sent");
    greenMail
        .getManagers()
        .getImapHostManager()
        .getFolder(boxUser(), "Custom Sent")
        .appendMessage(
            message("<ext-55@webmail.example>", "STATUS 거절 때 지킬 메일"), new Flags(), new Date());
    folderRepo.ensureServerSentFolder(s[1], "Custom Sent");
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    assertThat(syncService.syncServerSentOnce(s[0], s[1], account)).isTrue();
    assertThat(sentSubjects(s[1])).containsExactly("STATUS 거절 때 지킬 메일");
    org.mockito.Mockito.doAnswer(
            inv -> {
              Store real = (Store) inv.callRealMethod();
              Store store = org.mockito.Mockito.spy(real);
              org.mockito.Mockito.doAnswer(
                      g -> {
                        Folder f = real.getFolder((String) g.getArgument(0));
                        if (!"Custom Sent".equals(g.getArgument(0))) {
                          return f;
                        }
                        org.eclipse.angus.mail.imap.IMAPFolder broken =
                            (org.eclipse.angus.mail.imap.IMAPFolder) org.mockito.Mockito.spy(f);
                        org.mockito.Mockito.doThrow(new jakarta.mail.FolderNotFoundException())
                            .when(broken)
                            .open(org.mockito.ArgumentMatchers.anyInt());
                        org.mockito.Mockito.doReturn(listFinds).when(broken).exists();
                        org.mockito.Mockito.doThrow(
                                new MessagingException(
                                    statusNo,
                                    new org.eclipse.angus.mail.iap.CommandFailedException(
                                        new org.eclipse.angus.mail.iap.Response(statusNo))))
                            .when(broken)
                            .doCommand(org.mockito.ArgumentMatchers.any());
                        return broken;
                      })
                  .when(store)
                  .getFolder(org.mockito.ArgumentMatchers.anyString());
              return store;
            })
        .when(imapConnector)
        .connect(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any());
    return syncService.syncServerSentOnce(s[0], s[1], account);
  }

  @Test
  void deletePreSync_statusNoUnavailable_doesNotRetire_unchecked() throws Exception {
    // WP-2625 5회차 지적 1: STATUS 가 잠깐 거절(NO [UNAVAILABLE])이면 폴더가 없다는 뜻이 아니다 — 보낸편지함 행을 지우지 않고 「확인 못
    // 함」
    long[] s = setup();

    boolean checked = preSyncWithStatusNo(s, "A9 NO [UNAVAILABLE] Mailbox is busy, try later");

    assertThat(checked).isFalse();
    assertThat(sentSubjects(s[1])).containsExactly("STATUS 거절 때 지킬 메일");
  }

  @Test
  void deletePreSync_statusNoWithoutReason_doesNotRetire_unchecked() throws Exception {
    // WP-2625 5회차 지적 1: 이유 없는 NO 도 「없음」으로 보지 않는다
    long[] s = setup();

    boolean checked = preSyncWithStatusNo(s, "A9 NO");

    assertThat(checked).isFalse();
    assertThat(sentSubjects(s[1])).containsExactly("STATUS 거절 때 지킬 메일");
  }

  @Test
  void deletePreSync_statusNoNonexistentCode_retires() throws Exception {
    // WP-2625 5회차 지적 1: 응답 코드 [NONEXISTENT] 면 정말 없는 것이라 정리한다
    long[] s = setup();

    boolean checked = preSyncWithStatusNo(s, "A9 NO [NONEXISTENT] Unknown mailbox");

    assertThat(checked).isTrue();
    assertThat(sentSubjects(s[1])).isEmpty();
  }

  @Test
  void deletePreSync_statusNoMailboxDoesNotExistText_retires() throws Exception {
    // WP-2625 5회차 지적 1: 응답 코드가 없어도 글이 메일함 없음을 뜻하면(대소문자 무시) 정리한다
    long[] s = setup();

    boolean checked = preSyncWithStatusNo(s, "A9 NO Mailbox doesn't exist: Custom Sent");

    assertThat(checked).isTrue();
    assertThat(sentSubjects(s[1])).isEmpty();
  }

  @Test
  void deletePreSync_statusNoMissingText_butListFindsFolder_doesNotRetire() throws Exception {
    // 리뷰 후속(#2582): 응답 코드 없이 글로만 「없음」이면 LIST 로 다시 확인한다 — LIST 가 폴더를 찾으면 정리하지 않는다
    long[] s = setup();

    preSyncWithStatusNo(s, "A9 NO Mailbox doesn't exist: Custom Sent", true);

    assertThat(sentSubjects(s[1])).containsExactly("STATUS 거절 때 지킬 메일");
  }

  @Test
  void deletePreSync_renamedSentFolder_statusNo_retires() throws Exception {
    // WP-2625 4회차 /code-review 3: 지난 이름의 보낸편지함이 이름이 바뀌어(다른 이름 후보에도 없음) 정말 없으면 STATUS 가 NO 로 답해 정리한다
    long[] s = setup();
    syncAll(s);
    var imap = greenMail.getManagers().getImapHostManager();
    imap.createMailbox(boxUser(), "Custom Sent");
    imap.getFolder(boxUser(), "Custom Sent")
        .appendMessage(
            message("<ext-52@webmail.example>", "이름 바뀔 폴더의 메일"), new Flags(), new Date());
    folderRepo.ensureServerSentFolder(s[1], "Custom Sent");
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    assertThat(syncService.syncServerSentOnce(s[0], s[1], account)).isTrue();
    assertThat(sentSubjects(s[1])).containsExactly("이름 바뀔 폴더의 메일");
    imap.renameMailbox(boxUser(), "Custom Sent", "Old Custom");

    assertThat(syncService.syncServerSentOnce(s[0], s[1], account)).isTrue();

    assertThat(
            dsl.fetchExists(
                EMAIL_FOLDER,
                EMAIL_FOLDER.ACCOUNT_ID.eq(s[1]).and(EMAIL_FOLDER.SERVER_SENT.isTrue())))
        .isFalse();
    assertThat(sentSubjects(s[1])).isEmpty();
  }

  @Test
  void retiringVanishedSentFolder_notifiesMailChanged() throws Exception {
    // WP-2625 3회차 /code-review 6: 삭제의 사전 동기화가 사라진 보낸편지함 메일을 정리하면 화면 목록이 바뀌었다고 알린다
    long[] s = setup();
    appendSent("<ext-49@webmail.example>", "정리될 보낸 메일");
    syncAll(s);
    greenMail.getManagers().getImapHostManager().deleteMailbox(boxUser(), "Sent");
    var account = accountRepo.findByIdAndUser(s[0], s[1]).orElseThrow();
    org.mockito.Mockito.clearInvocations(notifier);

    assertThat(syncService.syncServerSentOnce(s[0], s[1], account)).isTrue();

    assertThat(sentSubjects(s[1])).isEmpty();
    org.mockito.Mockito.verify(notifier)
        .mailChanged(
            org.mockito.ArgumentMatchers.eq(s[0]),
            org.mockito.ArgumentMatchers.eq(s[1]),
            org.mockito.ArgumentMatchers.isNull(),
            org.mockito.ArgumentMatchers.isNull());
  }

  @Test
  void fetchOlderSent_sentFolderMissing_noMore_not502() throws Exception {
    // WP-2625 3회차 /code-review 2: 정기 동기화가 사라진 보낸편지함 표시를 끄지 않으니, 그 폴더의 「이전 메일 더 가져오기」는 502 를 되풀이하지
    // 않고
    // 「더 없음」으로 끝난다
    long[] s = setup();
    appendSent("<ext-45@webmail.example>", "사라질 폴더의 메일");
    syncAll(s);
    greenMail.getManagers().getImapHostManager().deleteMailbox(boxUser(), "Sent");

    var r = folderService.fetchOlder(s[0], s[1], "SENT");

    assertThat(r.running()).isFalse();
    assertThat(r.hasMore()).isFalse();
  }

  @Test
  void regularSync_sentFolderMissing_keepsServerSentRowsReachable() throws Exception {
    // WP-2625 3회차 지적 2: 정기 동기화는 보낸편지함이 LIST 에서 한 번 안 보였다고 server_sent 를 끄지 않는다 — 끄면 그 메일이
    // 보낸편지함·검색에서
    // 사라지고 옮기기도 400 으로 막힌다
    long[] s = setup();
    appendSent("<ext-32@webmail.example>", "남아 있어야 할 보낸 메일");
    syncAll(s);
    greenMail.getManagers().getImapHostManager().deleteMailbox(boxUser(), "Sent");

    syncService.sync(s[0], s[1]);

    assertThat(
            dsl.fetchExists(
                EMAIL_FOLDER,
                EMAIL_FOLDER.ACCOUNT_ID.eq(s[1]).and(EMAIL_FOLDER.SERVER_SENT.isTrue())))
        .isTrue();
    assertThat(sentSubjects(s[1])).containsExactly("남아 있어야 할 보낸 메일");
  }

  @Test
  void vanishedSentFolder_deletePreSync_retiresFolder_thenAppRecordDeletable() throws Exception {
    // WP-2625 2회차 지적 4·3회차 지적 2: 알던 보낸편지함이 서버에서 사라졌으면 삭제의 사전 동기화(strict)가 표시를 끄고 그 폴더의 메일 행을
    // 정리한다 — 죽은 사본을 옮기려다 매번 실패하지 않고, 표시만 꺼 닿을 수 없는 행도 남기지 않는다
    long[] s = setup();
    long app = insertAppSent(s[1], "app-30@genia.example", "사라진 폴더의 메일");
    appendSent("<app-30@genia.example>", "사라진 폴더의 메일");
    syncAll(s);
    long deadCopy = sentRowId(s[1], "사라진 폴더의 메일", true);
    greenMail.getManagers().getImapHostManager().deleteMailbox(boxUser(), "Sent");
    syncService.sync(s[0], s[1]); // 정기 동기화는 아무것도 바꾸지 않는다
    syncProgress.discardForTest(s[1]);

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results()).singleElement().satisfies(x -> assertThat(x.ok()).isTrue());
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(deadCopy))).isFalse();
    assertThat(
            dsl.fetchExists(
                EMAIL_FOLDER,
                EMAIL_FOLDER.ACCOUNT_ID.eq(s[1]).and(EMAIL_FOLDER.SERVER_SENT.isTrue())))
        .isFalse();
  }

  @Test
  void sentFolderNamedReservedSENT_deleteReturnsUnchecked() throws Exception {
    // WP-2625 2회차 지적 7: 서버 보낸편지함 이름이 앱 예약 이름 SENT 와 같으면 확인할 수 없다 — 삭제는 「확인 못 함」으로 실패하고 앱 기록은 남는다
    long[] s = setup();
    greenMail.getManagers().getImapHostManager().createMailbox(boxUser(), "SENT");
    long app = insertAppSent(s[1], "app-31@genia.example", "예약 이름 폴더의 메일");

    assertThat(syncService.sync(s[0], s[1])).isNotNull(); // 정기 동기화는 예외 없이 끝난다
    syncProgress.discardForTest(s[1]);
    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, app));

    assertThat(r.results())
        .singleElement()
        .satisfies(
            x -> {
              assertThat(x.ok()).isFalse();
              assertThat(x.error()).contains("서버 보낸편지함을 확인하지 못했습니다");
            });
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
  }

  @Test
  void sent_archiveOrInbox_still400() throws Exception {
    long[] s = setup();
    long app = insertAppSent(s[1], "app-4@genia.example", "옮기지 못할 메일");
    appendSent("<ext-4@webmail.example>", "외부 보낸 메일");
    syncAll(s);
    long server = sentRowId(s[1], "외부 보낸 메일", true);

    for (long id : new long[] {app, server}) {
      for (Kind kind : new Kind[] {Kind.ARCHIVE, Kind.INBOX}) {
        assertThatThrownBy(() -> moveService.move(s[0], s[1], req(kind, id)))
            .isInstanceOf(MailValidationException.class)
            .hasMessageContaining("보낸 메일은 옮길 수 없습니다");
      }
    }
    assertThat(serverSubjects("Sent")).containsExactly("외부 보낸 메일");
    assertThat(serverSubjects("Archive")).isEmpty();
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
  }

  @Test
  void unknownFolderTarget_withSentMail_returns404() throws Exception {
    // WP-2625: 없는 메일함으로 보낸 메일을 옮기면 「보낸 메일은 옮길 수 없습니다」(400) 가 아니라 404
    long[] s = setup();
    long app = insertAppSent(s[1], "app-13@genia.example", "없는 폴더로 보낼 메일");
    syncAll(s);
    MailMoveRequest req =
        new MailMoveRequest(List.of(app), new MailMoveRequest.Target(Kind.FOLDER, 999_999_999L));

    assertThatThrownBy(() -> moveService.move(s[0], s[1], req))
        .isInstanceOf(EmailFolderNotFoundException.class);
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
  }

  @Test
  void deletingServerSentRow_alsoRemovesAppRecord() throws Exception {
    // WP-2625: 서버 보낸편지함 행만 지워도 같은 Message-ID 의 앱 발송 기록이 보낸편지함에 남지 않는다
    long[] s = setup();
    long app = insertAppSent(s[1], "app-14@genia.example", "서버 행만 지울 메일");
    appendSent("<app-14@genia.example>", "서버 행만 지울 메일");
    syncAll(s);
    long copy = sentRowId(s[1], "서버 행만 지울 메일", true);

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, copy));

    assertThat(r.results()).singleElement().satisfies(x -> assertThat(x.ok()).isTrue());
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(sentSubjects(s[1])).isEmpty();
    assertThat(serverSubjects("Trash")).containsExactly("서버 행만 지울 메일");
  }

  @Test
  void deletingOneOfSeveralServerCopies_keepsAppRecord() throws Exception {
    // WP-2625 3회차 /code-review 3: 서버 사본 하나만 지우면 앱 기록은 남긴다 — 지우면 앱 기록이 가리던 다른 사본이 보낸편지함에 나타난다
    long[] s = setup();
    long app = insertAppSent(s[1], "app-46@genia.example", "사본 둘 중 하나만 지울 메일");
    appendSent("<app-46@genia.example>", "사본 둘 중 하나만 지울 메일");
    appendSent("<app-46@genia.example>", "사본 둘 중 하나만 지울 메일");
    syncAll(s);
    List<Long> copies =
        dsl.select(EMAIL_MESSAGE.ID)
            .from(EMAIL_MESSAGE)
            .join(EMAIL_FOLDER)
            .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
            .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(s[1]))
            .and(EMAIL_FOLDER.SERVER_SENT.isTrue())
            .orderBy(EMAIL_MESSAGE.ID)
            .fetch(EMAIL_MESSAGE.ID);
    assertThat(copies).hasSize(2);

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, copies.get(0)));

    assertThat(r.results()).singleElement().satisfies(x -> assertThat(x.ok()).isTrue());
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isTrue();
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(copies.get(1)))).isTrue();
    assertThat(serverSubjects("Sent")).containsExactly("사본 둘 중 하나만 지울 메일");
  }

  @Test
  void serverRowAndItsAppRecord_together_movedOnce() throws Exception {
    long[] s = setup();
    long app = insertAppSent(s[1], "app-15@genia.example", "함께 지울 둘");
    appendSent("<app-15@genia.example>", "함께 지울 둘");
    syncAll(s);
    long copy = sentRowId(s[1], "함께 지울 둘", true);

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.TRASH, copy, app));

    assertThat(r.results()).hasSize(2).allSatisfy(x -> assertThat(x.ok()).isTrue());
    assertThat(serverSubjects("Trash")).containsExactly("함께 지울 둘");
    assertThat(dsl.fetchExists(EMAIL_MESSAGE, EMAIL_MESSAGE.ID.eq(app))).isFalse();
    assertThat(sentSubjects(s[1])).isEmpty();
  }

  @Test
  void trashedSentMail_restore_returnsToSentFolder() throws Exception {
    long[] s = setup();
    appendSent("<ext-5@webmail.example>", "되살릴 보낸 메일");
    syncAll(s);
    long id = sentRowId(s[1], "되살릴 보낸 메일", true);
    assertThat(moveService.move(s[0], s[1], req(Kind.TRASH, id)).results().get(0).ok()).isTrue();

    MailMoveResponse r = moveService.move(s[0], s[1], req(Kind.RESTORE, id));

    assertThat(r.results().get(0).ok()).isTrue();
    assertThat(serverSubjects("Sent")).containsExactly("되살릴 보낸 메일");
    assertThat(serverSubjects("Trash")).isEmpty();
    assertThat(serverSubjects("INBOX")).isEmpty();
    assertThat(sentSubjects(s[1])).containsExactly("되살릴 보낸 메일");
    assertThat(messageRepo.listByAccount(s[1], null, 50)).isEmpty();
  }

  // ===== 헬퍼 =====

  private List<String> sentSubjects(long accountId) {
    return messageRepo.listByAccount(accountId, "SENT", null, 50).stream()
        .map(EmailMessageSummary::subject)
        .toList();
  }

  /** 제목으로 찾은 메일 id — serverSent 가 true 면 서버 보낸편지함 행, false 면 앱 기록(로컬 SENT) 행. */
  private long sentRowId(long accountId, String subject, boolean serverSent) {
    return dsl.select(EMAIL_MESSAGE.ID)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .join(EMAIL_FOLDER)
        .on(EMAIL_FOLDER.ID.eq(EMAIL_MESSAGE.FOLDER_ID))
        .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))
        .and(EMAIL_CONTENT.SUBJECT.eq(subject))
        .and(EMAIL_FOLDER.SERVER_SENT.eq(serverSent))
        .fetchSingle(EMAIL_MESSAGE.ID);
  }

  private static GreenMailUser boxUser() {
    return greenMail.getUserManager().getUser("box@test.local");
  }

  /** GreenMail 사용자 box@test.local 의 서버 「Sent」 폴더(없으면 만든다). */
  private MailFolder serverSent() {
    ImapHostManager imap = greenMail.getManagers().getImapHostManager();
    MailFolder existing = imap.getFolder(boxUser(), "Sent");
    try {
      return existing != null ? existing : imap.createMailbox(boxUser(), "Sent");
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  /** 메일함 행 id 와 제목으로 찾은 메일 id. */
  private long rowIdIn(long folderId, String subject) {
    return dsl.select(EMAIL_MESSAGE.ID)
        .from(EMAIL_MESSAGE)
        .join(EMAIL_CONTENT)
        .on(EMAIL_CONTENT.ID.eq(EMAIL_MESSAGE.CONTENT_ID))
        .where(EMAIL_MESSAGE.FOLDER_ID.eq(folderId))
        .and(EMAIL_CONTENT.SUBJECT.eq(subject))
        .fetchSingle(EMAIL_MESSAGE.ID);
  }

  /** 서버 보낸편지함에 메일을 넣는다(외부 클라이언트 발송 또는 앱의 APPEND 사본). */
  private void appendSent(String messageId, String subject) throws Exception {
    serverSent().appendMessage(message(messageId, subject), new Flags(Flags.Flag.SEEN), new Date());
  }

  /** 서버의 다른 메일함에 메일을 넣는다(이미 있는 메일함). */
  private void appendTo(String folder, String messageId, String subject) throws Exception {
    greenMail
        .getManagers()
        .getImapHostManager()
        .getFolder(boxUser(), folder)
        .appendMessage(message(messageId, subject), new Flags(), new Date());
  }

  /** 주어진 Message-ID·제목의 메일. */
  private static MimeMessage message(String messageId, String subject) throws Exception {
    MimeMessage msg =
        new MimeMessage(Session.getInstance(new Properties())) {
          @Override
          protected void updateMessageID() throws MessagingException {
            if (getHeader("Message-ID") == null) {
              super.updateMessageID();
            }
          }
        };
    msg.setFrom(new InternetAddress("box@test.local"));
    msg.setRecipient(Message.RecipientType.TO, new InternetAddress("friend@example.com"));
    msg.setSubject(subject);
    msg.setText("보낸 본문", "utf-8");
    msg.setHeader("Message-ID", messageId);
    msg.saveChanges();
    return msg;
  }

  /** 앱이 보낸 기록(로컬 SENT 행) — 지금 보낸 것으로. Message-ID 는 꺾쇠 없이 저장된다. */
  private long insertAppSent(long accountId, String messageId, String subject) {
    return insertAppSent(accountId, messageId, subject, Instant.now());
  }

  /** 앱이 보낸 기록(로컬 SENT 행) — 보낸 시각 sentAt. Message-ID 는 꺾쇠 없이 저장된다. */
  private long insertAppSent(long accountId, String messageId, String subject, Instant sentAt) {
    long folderId = folderRepo.ensureFolder(accountId, "SENT").id();
    return messageRepo.insertSent(
        accountId,
        folderId,
        new OutgoingMail(
            messageId,
            messageId,
            "box@test.local",
            "나",
            List.of("friend@example.com"),
            List.of(),
            List.of(),
            subject,
            "본문",
            null,
            null,
            null,
            "본문",
            sentAt,
            List.of(),
            List.of()));
  }

  private static List<String> serverSubjects(String folder) throws Exception {
    List<String> out = new ArrayList<>();
    Properties props = new Properties();
    props.put("mail.store.protocol", "imap");
    Store store = Session.getInstance(props).getStore("imap");
    store.connect("127.0.0.1", MailTestPorts.IMAP, "box@test.local", "pw");
    try {
      Folder f = store.getFolder(folder);
      if (!f.exists()) {
        return out;
      }
      f.open(Folder.READ_ONLY);
      for (Message m : f.getMessages()) {
        out.add(m.getSubject());
      }
      f.close(false);
    } finally {
      store.close();
    }
    return out;
  }
}
