package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.mail.service.MailAnalysisFixtures;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 메일 할 일 추출 표시·백필 후보·하루 사용량 저장소(WP-2393) 통합 테스트 — 테스트별 트랜잭션 롤백으로 격리한다. */
@Transactional
class MailTodoBackfillRepositoryTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired EmailMessageRepository messageRepo;
  @Autowired MailTodoBackfillUsageRepository usageRepo;

  /** 폴더를 만든다(보낸 메일 여부는 serverSent). */
  private long folder(long accountId, String name, boolean serverSent) {
    return dsl.insertInto(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.TENANT_ID, 1L)
        .set(EMAIL_FOLDER.ACCOUNT_ID, accountId)
        .set(EMAIL_FOLDER.NAME, name)
        .set(EMAIL_FOLDER.SERVER_SENT, serverSent)
        .returning(EMAIL_FOLDER.ID)
        .fetchOne()
        .getId();
  }

  private long msgIn(Box box, long folderId) {
    long content = MailAnalysisFixtures.content(dsl, contentRepo, "본문", "스니펫");
    return MailAnalysisFixtures.envelope(
        dsl, box.accountId(), folderId, content, "a@x.com", box.address(), null);
  }

  private void setMessageId(long id, String messageId) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.MESSAGE_ID, messageId)
        .where(EMAIL_MESSAGE.ID.eq(id))
        .execute();
  }

  private void receivedAt(long id, OffsetDateTime at) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.RECEIVED_AT, at)
        .where(EMAIL_MESSAGE.ID.eq(id))
        .execute();
  }

  @Test
  void markTodoExtracted_onlyOnce() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long id = msgIn(box, box.folderId());

    assertThat(messageRepo.markTodoExtracted(id)).isTrue();
    assertThat(messageRepo.markTodoExtracted(id)).isFalse();
  }

  /** WP-2393 리뷰 후속 — 키셋 쪽은 앞 쪽 마지막 후보 뒤(더 오래된 쪽)부터 이어 가고, 받은 시각이 같으면 id 내림차순으로 빠짐없이 넘어간다. */
  @Test
  void listTodoBackfillCandidates_pagesAfterCursorWithTies() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    OffsetDateTime now = OffsetDateTime.now();
    OffsetDateTime tie = now.minusDays(1);
    long newest = msgIn(box, box.folderId());
    MailAnalysisFixtures.markSeen(dsl, newest);
    receivedAt(newest, now.minusHours(1));
    long tieA = msgIn(box, box.folderId());
    long tieB = msgIn(box, box.folderId()); // tieA 보다 id 가 크다 — 같은 시각이면 먼저 나온다
    long oldest = msgIn(box, box.folderId());
    for (long id : List.of(tieA, tieB)) {
      MailAnalysisFixtures.markSeen(dsl, id);
      receivedAt(id, tie);
    }
    MailAnalysisFixtures.markSeen(dsl, oldest);
    receivedAt(oldest, now.minusDays(3));
    OffsetDateTime since = now.minusDays(14);

    List<EmailMessageRepository.TodoBackfillCandidate> first =
        messageRepo.listTodoBackfillCandidates(box.userId(), since, null, 2);
    List<EmailMessageRepository.TodoBackfillCandidate> second =
        messageRepo.listTodoBackfillCandidates(box.userId(), since, first.get(1), 2);

    assertThat(first)
        .extracting(EmailMessageRepository.TodoBackfillCandidate::id)
        .containsExactly(newest, tieB);
    assertThat(second)
        .extracting(EmailMessageRepository.TodoBackfillCandidate::id)
        .containsExactly(tieA, oldest);
  }

  @Test
  void listTodoBackfillIds_filters() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long sentFolder = folder(box.accountId(), EmailFolderRepository.LOCAL_SENT, false);
    long serverSentFolder = folder(box.accountId(), "Sent Items", true);
    long trash = folder(box.accountId(), "Trash", false);
    OffsetDateTime now = OffsetDateTime.now();

    long inboxSeen = msgIn(box, box.folderId());
    MailAnalysisFixtures.markSeen(dsl, inboxSeen); // 읽은 메일도 후보
    receivedAt(inboxSeen, now.minusDays(1));
    long sent = msgIn(box, sentFolder);
    receivedAt(sent, now.minusHours(1)); // 가장 최신
    long serverSent = msgIn(box, serverSentFolder);
    receivedAt(serverSent, now.minusDays(2));

    long old = msgIn(box, box.folderId());
    receivedAt(old, now.minusDays(15));
    long done = msgIn(box, box.folderId());
    messageRepo.markTodoExtracted(done);
    long notFetched = msgIn(box, box.folderId());
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.FETCHED_AT, (OffsetDateTime) null)
        .where(EMAIL_MESSAGE.ID.eq(notFetched))
        .execute();
    long inTrash = msgIn(box, trash);
    // ④ 가 곧 뽑을 메일(안 읽음·미분석·최근 2일 INBOX)은 백필 후보가 아니다 — 경쟁해 호출을 한 번 더 쓰지 않게
    long awaitingFourth = msgIn(box, box.folderId());
    receivedAt(awaitingFourth, now.minusHours(3));
    // 안 읽었어도 2일을 넘겼거나 이미 ④ 를 탄 메일은 후보다
    long unseenOld = msgIn(box, box.folderId());
    receivedAt(unseenOld, now.minusDays(3));
    long unseenAnalyzed = msgIn(box, box.folderId());
    receivedAt(unseenAnalyzed, now.minusHours(4));
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.AI_ANALYZED_AT, now.minusHours(2))
        .where(EMAIL_MESSAGE.ID.eq(unseenAnalyzed))
        .execute();

    // WP-2393 표시가 생기기 전(WP-2391) ④ 가 이미 할 일을 뽑은 메일 — 제안 행이 있으면 후보가 아니다
    long suggested = msgIn(box, box.folderId());
    MailAnalysisFixtures.markSeen(dsl, suggested);
    dsl.insertInto(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.USER_ID, box.userId())
        .set(MAIL_TODO_SUGGESTION.EMAIL_MESSAGE_ID, suggested)
        .set(MAIL_TODO_SUGGESTION.THREAD_KEY, "t-" + suggested)
        .set(MAIL_TODO_SUGGESTION.KIND, "MY_TASK")
        .set(MAIL_TODO_SUGGESTION.TITLE, "이미 뽑은 할 일")
        .execute();

    Box aiOff = MailAnalysisFixtures.mailbox(dsl, false);
    long aiOffMsg = msgIn(aiOff, aiOff.folderId());

    List<Long> ids = messageRepo.listTodoBackfillIds(box.userId(), now.minusDays(14), 10);

    assertThat(ids).containsExactly(sent, unseenAnalyzed, inboxSeen, serverSent, unseenOld);
    assertThat(ids)
        .doesNotContain(old, done, notFetched, inTrash, aiOffMsg, awaitingFourth, suggested);
    assertThat(messageRepo.listTodoBackfillIds(box.userId(), now.minusDays(14), 2))
        .containsExactly(sent, unseenAnalyzed);
    assertThat(messageRepo.listTodoBackfillIds(aiOff.userId(), now.minusDays(14), 10)).isEmpty();
    LocalDate today = LocalDate.now();
    assertThat(messageRepo.listTodoBackfillUserIds(now.minusDays(14), today, 100))
        .contains(box.userId());
    assertThat(messageRepo.listTodoBackfillUserIds(now.minusDays(14), today, 100))
        .doesNotContain(aiOff.userId());
    // since 이후 후보가 없으면 사용자도 없다
    assertThat(messageRepo.listTodoBackfillUserIds(now.plusDays(1), today, 100))
        .doesNotContain(box.userId());
    // WP-2393 오늘 호출 수가 하루 상한에 닿은 사용자는 후보가 남아 있어도 뺀다 — 다른 날 사용량·상한 미달은 영향 없다
    usageRepo.increment(box.userId(), today);
    assertThat(messageRepo.listTodoBackfillUserIds(now.minusDays(14), today, 1))
        .doesNotContain(box.userId());
    assertThat(messageRepo.listTodoBackfillUserIds(now.minusDays(14), today, 2))
        .contains(box.userId());
    assertThat(messageRepo.listTodoBackfillUserIds(now.minusDays(14), today.plusDays(1), 1))
        .contains(box.userId());
  }

  /** WP-2393 실패 수는 상한 전엔 세기만 하고, 상한에 닿으면 추출 표시까지 찍는다. 이미 표시된 메일은 건드리지 않는다. */
  @Test
  void recordTodoExtractFailure_marksAtMax() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long id = msgIn(box, box.folderId());

    assertThat(messageRepo.recordTodoExtractFailure(id, 3)).isFalse();
    assertThat(messageRepo.recordTodoExtractFailure(id, 3)).isFalse();
    assertThat(messageRepo.recordTodoExtractFailure(id, 3)).isTrue();
    assertThat(messageRepo.recordTodoExtractFailure(id, 3)).isFalse(); // 이미 표시됨
    assertThat(
            dsl.select(EMAIL_MESSAGE.TODO_EXTRACT_FAILURES)
                .from(EMAIL_MESSAGE)
                .where(EMAIL_MESSAGE.ID.eq(id))
                .fetchOne(EMAIL_MESSAGE.TODO_EXTRACT_FAILURES))
        .isEqualTo((short) 3);
  }

  @Test
  void isServerCopyOfAppSent_detectsSameMessageId() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long sentFolder = folder(box.accountId(), EmailFolderRepository.LOCAL_SENT, false);
    long serverSentFolder = folder(box.accountId(), "Sent Items", true);
    long appSent = msgIn(box, sentFolder);
    setMessageId(appSent, "<same-1@corp>");
    long copy = msgIn(box, serverSentFolder);
    setMessageId(copy, "same-1@corp"); // 꺾쇠만 다른 같은 Message-ID
    long external = msgIn(box, serverSentFolder);
    setMessageId(external, "<other@corp>");
    long inbox = msgIn(box, box.folderId());
    setMessageId(inbox, "<same-1@corp>");

    assertThat(messageRepo.isServerCopyOfAppSent(copy)).isTrue();
    assertThat(messageRepo.isServerCopyOfAppSent(external)).isFalse();
    assertThat(messageRepo.isServerCopyOfAppSent(appSent)).isFalse(); // 앱 발송 기록 자체는 사본이 아니다
    assertThat(messageRepo.isServerCopyOfAppSent(inbox)).isFalse();
  }

  @Test
  void analysisContext_sentAndMessageIdHeader() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long sentFolder = folder(box.accountId(), EmailFolderRepository.LOCAL_SENT, false);
    long serverSentFolder = folder(box.accountId(), "Sent Items", true);
    long appSent = msgIn(box, sentFolder);
    long copy = msgIn(box, serverSentFolder);
    long inbox = msgIn(box, box.folderId());
    setMessageId(inbox, "<hdr-1@corp>");

    assertThat(messageRepo.findAnalysisContextByIdAndUser(box.userId(), appSent).get().sent())
        .isTrue();
    assertThat(messageRepo.findAnalysisContextByIdAndUser(box.userId(), copy).get().sent())
        .isTrue();
    var ctx = messageRepo.findAnalysisContextByIdAndUser(box.userId(), inbox).get();
    assertThat(ctx.sent()).isFalse();
    assertThat(ctx.messageIdHeader()).isEqualTo("<hdr-1@corp>");
  }

  @Test
  void usage_incrementAndRead() {
    long userId = MailAnalysisFixtures.mailbox(dsl, true).userId();
    LocalDate day = LocalDate.of(2026, 12, 5);

    assertThat(usageRepo.callsOn(userId, day)).isZero();
    usageRepo.increment(userId, day);
    assertThat(usageRepo.callsOn(userId, day)).isEqualTo(1);
    usageRepo.increment(userId, day);
    assertThat(usageRepo.callsOn(userId, day)).isEqualTo(2);
    assertThat(usageRepo.callsOn(userId, day.plusDays(1))).isZero();
  }

  @Test
  void usage_tenantIsolated() {
    long userId = MailAnalysisFixtures.mailbox(dsl, true).userId();
    LocalDate day = LocalDate.of(2026, 12, 5);
    usageRepo.increment(userId, day);
    long other = TestFixtures.createTenant(dsl, "ACTIVE");

    useTenant(other);

    assertThat(usageRepo.callsOn(userId, day)).isZero();
  }
}
