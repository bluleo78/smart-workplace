package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.dto.CreateProjectStatusRequest;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.issue.service.ProjectStatusDeletionService;
import com.workplace.issue.service.ProjectStatusService;
import com.workplace.mail.dto.MailTodoExtracted;
import com.workplace.mail.repository.MailTodoSuggestionRepository.BodyState;
import com.workplace.mail.repository.MailTodoSuggestionRepository.LikelyDone;
import com.workplace.mail.repository.MailTodoSuggestionRepository.SuggestionRow;
import com.workplace.mail.repository.MailTodoSuggestionRepository.TaskCandidate;
import com.workplace.mail.repository.MailTodoSuggestionRepository.ThreadMessage;
import com.workplace.mail.service.MailAnalysisFixtures;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.mail.service.PersonalContextFixtures;
import com.workplace.mail.service.PersonalContextFixtures.IssueSeed;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 내가 할 일 「완료된 듯」(WP-2395) 저장소 통합 테스트 — 후보·스레드 다음 메일·표시 기록·목록·건수. */
@Transactional
class MailTodoTaskWatchRepositoryTest extends IntegrationTestBase {

  private static final OffsetDateTime T0 = OffsetDateTime.parse("2026-12-01T00:00:00Z");

  /** 조회 시각 — 본문 미적재 메일의 대기 기간을 재는 기준. */
  private static final OffsetDateTime NOW = T0.plusDays(1);

  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired MailTodoSuggestionRepository repo;
  @Autowired IssueHistoryRepository historyRepository;
  @Autowired ProjectStatusService statusService;
  @Autowired ProjectStatusDeletionService statusDeletionService;

  /** 원본 메일 + 그 제안(이슈로 담음). */
  private record Seed(Box box, long sourceId, String thread, long suggestionId, IssueSeed issue) {}

  private long mail(Box box, long folderId, String thread, int hour, String from) {
    return PersonalContextFixtures.threadMail(
        dsl, contentRepo, box, folderId, thread, T0.plusHours(hour), from, "본문 " + hour);
  }

  private Seed seed(String kind) {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    String thread = "th-" + System.nanoTime();
    long source = mail(box, box.folderId(), thread, 0, "a@x.com");
    repo.insertExtracted(
        box.userId(), source, thread, List.of(new MailTodoExtracted(kind, "견적 보내기", null, "근거")));
    long sid = repo.list(box.userId(), "SUGGESTED").get(0).id();
    IssueSeed issue = PersonalContextFixtures.linkedIssue(dsl, box.userId(), source, "견적", "TODO");
    repo.markAccepted(sid, issue.issueId());
    decidedAt(sid, T0); // 담은 시각을 원본 시각에 맞춘다(실제 now 면 T0 기준 메일이 모두 담기 전이 된다)
    return new Seed(box, source, thread, sid, issue);
  }

  /** 제안의 담은 시각을 바꾼다. */
  private void decidedAt(long suggestionId, OffsetDateTime at) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.DECIDED_AT, at)
        .where(MAIL_TODO_SUGGESTION.ID.eq(suggestionId))
        .execute();
  }

  private TaskCandidate candidate(long suggestionId) {
    return repo.listTaskCandidates(0L, Integer.MAX_VALUE).stream()
        .filter(c -> c.suggestionId() == suggestionId)
        .findFirst()
        .orElseThrow();
  }

  private void closeIssue(long issueId) {
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "DONE"))
        .where(ISSUE.ID.eq(issueId))
        .execute();
  }

  @Test
  void listTaskCandidates_onlyAcceptedOpenMyTaskWithoutMark() {
    Seed open = seed("MY_TASK");
    Seed marked = seed("MY_TASK");
    repo.markLikelyDone(marked.suggestionId(), "DONE", marked.sourceId(), "x", false);
    Seed closed = seed("MY_TASK");
    closeIssue(closed.issue().issueId());
    Seed awaiting = seed("AWAITING_REPLY");

    List<Long> ids =
        repo.listTaskCandidates(0L, Integer.MAX_VALUE).stream()
            .map(TaskCandidate::suggestionId)
            .toList();

    assertThat(ids).contains(open.suggestionId());
    assertThat(ids)
        .doesNotContain(marked.suggestionId(), closed.suggestionId(), awaiting.suggestionId());
    TaskCandidate c = candidate(open.suggestionId());
    assertThat(c.accountId()).isEqualTo(open.box().accountId());
    assertThat(c.issueId()).isEqualTo(open.issue().issueId());
    assertThat(c.sourceMessageId()).isEqualTo(open.sourceId());
    assertThat(c.replyCheckedMessageId()).isNull();
    assertThat(c.mineCheckedMessageId()).isNull();
  }

  @Test
  void nextThreadMessage_myReplyInSent_isMine() {
    Seed s = seed("MY_TASK");
    long sent = PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
    long m = mail(s.box(), sent, s.thread(), 2, s.box().address().toUpperCase());

    Optional<ThreadMessage> next =
        repo.findNextThreadMessage(candidate(s.suggestionId()), Set.of(s.box().address()), NOW);

    assertThat(next).isPresent();
    assertThat(next.get().messageId()).isEqualTo(m);
    assertThat(next.get().mine()).isTrue();
    assertThat(next.get().excerptSource()).isEqualTo("본문 2");
  }

  @Test
  void nextThreadMessage_othersInInbox_notMine() {
    Seed s = seed("MY_TASK");
    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");

    Optional<ThreadMessage> next =
        repo.findNextThreadMessage(candidate(s.suggestionId()), Set.of(s.box().address()), NOW);

    assertThat(next).map(ThreadMessage::messageId).contains(m);
    assertThat(next.get().mine()).isFalse();
    assertThat(next.get().fromAddress()).isEqualTo("b@x.com");
  }

  /** 커서 뒤에 내 회신이 있으면 id 가 더 작은 남의 메일보다 먼저 고른다 — 판정 못 하는 남의 메일이 내 회신을 막지 않게. */
  @Test
  void nextThreadMessage_prefersMyReplyOverSmallerIdOthers() {
    Seed s = seed("MY_TASK");
    long sent = PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
    long others = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    long mineId = mail(s.box(), sent, s.thread(), 3, s.box().address()); // id 가 더 크다
    Set<String> mine = Set.of(s.box().address());

    assertThat(mineId).isGreaterThan(others);
    Optional<ThreadMessage> next =
        repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW);
    assertThat(next).map(ThreadMessage::messageId).contains(mineId);
    assertThat(next.get().mine()).isTrue();
  }

  /** 메일의 제목(공유 content)을 바꾼다. */
  private void subject(long messageId, String subject) {
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.SUBJECT, subject)
        .where(
            EMAIL_CONTENT.ID.eq(
                dsl.select(EMAIL_MESSAGE.CONTENT_ID)
                    .from(EMAIL_MESSAGE)
                    .where(EMAIL_MESSAGE.ID.eq(messageId))))
        .execute();
  }

  /**
   * 같은 스레드로 내가 보낸 전달(Fwd·FW·전달, 대소문자·앞 공백·겹친 머리말 무관)은 내 회신이 아니다 — 동료에게 넘긴 메일로 「완료된 듯」이 뜨지 않게(리뷰
   * 후속). 전달은 건너뛰어 그 뒤의 진짜 회신을 고르고, 맨 앞 머리말이 Re: 인 것(전달에 단 답장)은 회신이다.
   */
  @Test
  void nextThreadMessage_myForward_notMyReply() {
    Seed s = seed("MY_TASK");
    long sent = PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
    Set<String> mine = Set.of(s.box().address());
    String[] forwards = {"Fwd: 견적", "FW: 견적", "fw : 견적", "  전달: 견적", "FWD: Re: 견적", "Fwd：견적"};
    // 다른 언어 전달 머리말 — 독일어 WG·프랑스어 TR·스페인어 RV·중국어 转发·轉寄·일본어 転送
    String[] foreignForwards = {
      "WG: Angebot", "TR: Devis", "rv: Presupuesto", "转发：报价", "轉寄: 報價", "転送：見積"
    };
    for (int i = 0; i < foreignForwards.length; i++) {
      subject(mail(s.box(), sent, s.thread(), 40 + i, s.box().address()), foreignForwards[i]);
    }
    for (int i = 0; i < forwards.length; i++) {
      subject(mail(s.box(), sent, s.thread(), 2 + i, s.box().address()), forwards[i]);
    }
    assertThat(repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW)).isEmpty();

    long reply = mail(s.box(), sent, s.thread(), 20, s.box().address());
    subject(reply, "Re: Fwd: 견적");
    assertThat(repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW))
        .map(ThreadMessage::messageId)
        .contains(reply);
  }

  /** 독일어 답장 「AW:」는 전달이 아니라 답장이라 내 회신으로 본다(다른 언어 전달 머리말 추가의 반대편). */
  @Test
  void nextThreadMessage_germanReplyAw_isMyReply() {
    Seed s = seed("MY_TASK");
    long sent = PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
    long m = mail(s.box(), sent, s.thread(), 2, s.box().address());
    subject(m, "AW: Angebot");

    assertThat(
            repo.findNextThreadMessage(candidate(s.suggestionId()), Set.of(s.box().address()), NOW))
        .map(ThreadMessage::messageId)
        .contains(m);
  }

  /** 제목에 전달 머리말이 가운데 있을 뿐(맨 앞이 아님)이거나 제목이 없는 내 메일은 회신으로 본다. */
  @Test
  void nextThreadMessage_subjectNotStartingWithForward_isMyReply() {
    Seed s = seed("MY_TASK");
    long sent = PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
    long m = mail(s.box(), sent, s.thread(), 2, s.box().address());
    subject(m, "견적 전달: 내일까지");

    assertThat(
            repo.findNextThreadMessage(candidate(s.suggestionId()), Set.of(s.box().address()), NOW))
        .map(ThreadMessage::messageId)
        .contains(m);
    subject(m, null);
    assertThat(
            repo.findNextThreadMessage(candidate(s.suggestionId()), Set.of(s.box().address()), NOW))
        .map(ThreadMessage::messageId)
        .contains(m);
  }

  /** 남의 메일끼리는 id 가 작은 것부터. */
  @Test
  void nextThreadMessage_othersOnly_smallestIdFirst() {
    Seed s = seed("MY_TASK");
    long first = mail(s.box(), s.box().folderId(), s.thread(), 3, "b@x.com");
    mail(s.box(), s.box().folderId(), s.thread(), 2, "c@x.com"); // id 가 더 크다

    assertThat(
            repo.findNextThreadMessage(candidate(s.suggestionId()), Set.of(s.box().address()), NOW))
        .map(ThreadMessage::messageId)
        .contains(first);
  }

  /** 담기 전에 보낸 내 회신·받은 메일은 보지 않고, 담은 뒤 메일만 본다. */
  @Test
  void nextThreadMessage_ignoresMailBeforeAccepted() {
    Seed s = seed("MY_TASK");
    long sent = PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
    Set<String> mine = Set.of(s.box().address());
    mail(s.box(), sent, s.thread(), 1, s.box().address()); // 「처리하겠습니다」 회신
    mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    decidedAt(s.suggestionId(), T0.plusHours(5)); // 그 뒤에 담았다
    assertThat(repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW)).isEmpty();

    long after = mail(s.box(), sent, s.thread(), 6, s.box().address());
    assertThat(repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW))
        .map(ThreadMessage::messageId)
        .contains(after);
  }

  /**
   * 내 회신 커서와 남의 메일 커서는 따로 간다 — 판정 못 한 남의 메일(A, id 작음) 뒤의 내 회신(B)을 먼저 표시해도, 사람이 표시를 지우면 A 를 본다. A 를
   * 본 뒤에는 B 를 다시 고르지 않는다(내 회신 커서 뒤가 아니다).
   */
  @Test
  void findNextThreadMessage_myReplyAfterUnjudgedOthers_thenOthersAfterMineCursor() {
    Seed s = seed("MY_TASK");
    long sent = PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
    long a = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    long b = mail(s.box(), sent, s.thread(), 3, s.box().address());
    Set<String> mine = Set.of(s.box().address());
    assertThat(b).isGreaterThan(a);

    Optional<ThreadMessage> first =
        repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW);
    assertThat(first).map(ThreadMessage::messageId).contains(b);
    assertThat(first.get().mine()).isTrue();
    assertThat(first.get().bodyState()).isEqualTo(BodyState.READY);

    repo.markLikelyDone(s.suggestionId(), "DONE", b, "보냈습니다", true);
    var rec =
        dsl.selectFrom(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
            .fetchOne();
    assertThat(rec.getMineCheckedMessageId()).isEqualTo(b);
    assertThat(rec.getReplyCheckedMessageId()).isNull();
    repo.clearLikelyDone(s.suggestionId());

    TaskCandidate c = candidate(s.suggestionId());
    assertThat(c.mineCheckedMessageId()).isEqualTo(b);
    Optional<ThreadMessage> second = repo.findNextThreadMessage(c, mine, NOW);
    assertThat(second).map(ThreadMessage::messageId).contains(a);
    assertThat(second.get().mine()).isFalse();

    repo.markReplyChecked(s.suggestionId(), a);
    assertThat(repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW)).isEmpty();
  }

  /** 본문이 아직 적재되지 않은 남의 메일도 고르고 본문 상태로 알린다 — 곧 받을 것이면 PENDING, 대기 기간을 넘겼으면 MISSING. */
  @Test
  void findNextThreadMessage_othersUnfetched_returnsPendingOrMissing() {
    Seed s = seed("MY_TASK");
    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    Set<String> mine = Set.of(s.box().address());

    PersonalContextFixtures.markUnfetchedLoadable(dsl, m, NOW.minusMinutes(5));
    Optional<ThreadMessage> pending =
        repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW);
    assertThat(pending).map(ThreadMessage::messageId).contains(m);
    assertThat(pending.get().bodyState()).isEqualTo(BodyState.PENDING);

    PersonalContextFixtures.markUnfetchedLoadable(dsl, m, NOW.minusDays(4));
    Optional<ThreadMessage> missing =
        repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW);
    assertThat(missing).map(ThreadMessage::messageId).contains(m);
    assertThat(missing.get().bodyState()).isEqualTo(BodyState.MISSING);
  }

  /** 본문이 아직 적재되지 않은 내 회신도 고른다(늘 READY) — 근거는 검증 안 된 본문 대신 snippet 이다. */
  @Test
  void findNextThreadMessage_myReplyUnfetched_stillReturned() {
    Seed s = seed("MY_TASK");
    long sent = PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
    String body = "견적서 보내드렸습니다. " + "가".repeat(300);
    long m =
        PersonalContextFixtures.threadMail(
            dsl, contentRepo, s.box(), sent, s.thread(), T0.plusHours(2), s.box().address(), body);
    PersonalContextFixtures.markUnfetched(dsl, m);

    Optional<ThreadMessage> next =
        repo.findNextThreadMessage(candidate(s.suggestionId()), Set.of(s.box().address()), NOW);

    assertThat(next).map(ThreadMessage::messageId).contains(m);
    assertThat(next.get().mine()).isTrue();
    assertThat(next.get().bodyState()).isEqualTo(BodyState.READY);
    assertThat(next.get().excerptSource()).isEqualTo(body.substring(0, 200));
  }

  /** 표시가 이미 있거나 담은 상태가 아니면 markLikelyDone 은 덮어쓰지 않는다. */
  @Test
  void markLikelyDone_onlyWhenUnmarkedAndAccepted() {
    Seed s = seed("MY_TASK");
    long m1 = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    long m2 = mail(s.box(), s.box().folderId(), s.thread(), 3, "c@x.com");
    repo.markLikelyDone(s.suggestionId(), "CANCELED", m1, "첫", false);
    repo.markLikelyDone(s.suggestionId(), "DONE", m2, "둘", false);
    var rec =
        dsl.selectFrom(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
            .fetchOne();
    assertThat(rec.getLikelyDoneKind()).isEqualTo("CANCELED");
    assertThat(rec.getLikelyDoneMessageId()).isEqualTo(m1);

    Seed dismissed = seed("MY_TASK");
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.STATUS, "DISMISSED")
        .where(MAIL_TODO_SUGGESTION.ID.eq(dismissed.suggestionId()))
        .execute();
    repo.markLikelyDone(dismissed.suggestionId(), "DONE", dismissed.sourceId(), "x", false);
    assertThat(
            dsl.select(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT)
                .from(MAIL_TODO_SUGGESTION)
                .where(MAIL_TODO_SUGGESTION.ID.eq(dismissed.suggestionId()))
                .fetchOne(MAIL_TODO_SUGGESTION.LIKELY_DONE_AT))
        .isNull();
  }

  @Test
  void nextThreadMessage_aiDisabled_skipsOthersKeepsMine() {
    Seed s = seed("MY_TASK");
    long sent = PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
    mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    long mineId = mail(s.box(), sent, s.thread(), 3, s.box().address());
    dsl.update(EMAIL_ACCOUNT)
        .set(EMAIL_ACCOUNT.AI_ENABLED, false)
        .where(EMAIL_ACCOUNT.ID.eq(s.box().accountId()))
        .execute();

    assertThat(
            repo.findNextThreadMessage(candidate(s.suggestionId()), Set.of(s.box().address()), NOW))
        .map(ThreadMessage::messageId)
        .contains(mineId);
  }

  @Test
  void nextThreadMessage_beforeSourceOrAtCursor_ignored() {
    Seed s = seed("MY_TASK");
    Set<String> mine = Set.of(s.box().address());
    mail(s.box(), s.box().folderId(), s.thread(), -1, "b@x.com"); // 원본 이전
    assertThat(repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW)).isEmpty();

    long first = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    long second = mail(s.box(), s.box().folderId(), s.thread(), 3, "c@x.com");
    repo.markLikelyDone(s.suggestionId(), "DONE", first, "e", false);
    repo.clearLikelyDone(s.suggestionId());

    assertThat(repo.findNextThreadMessage(candidate(s.suggestionId()), mine, NOW))
        .map(ThreadMessage::messageId)
        .contains(second);
  }

  @Test
  void markLikelyDone_thenClear_keepsCursor() {
    Seed s = seed("MY_TASK");
    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    repo.markLikelyDone(s.suggestionId(), "CANCELED", m, "취소합니다", false);

    var rec =
        dsl.selectFrom(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
            .fetchOne();
    assertThat(rec.getLikelyDoneKind()).isEqualTo("CANCELED");
    assertThat(rec.getLikelyDoneMessageId()).isEqualTo(m);
    assertThat(rec.getLikelyDoneExcerpt()).isEqualTo("취소합니다");
    assertThat(rec.getReplyCheckedMessageId()).isEqualTo(m);

    repo.clearLikelyDone(s.suggestionId());
    rec.refresh();
    assertThat(rec.getLikelyDoneKind()).isNull();
    assertThat(rec.getLikelyDoneAt()).isNull();
    assertThat(rec.getLikelyDoneMessageId()).isNull();
    assertThat(rec.getLikelyDoneExcerpt()).isNull();
    assertThat(rec.getReplyCheckedMessageId()).isEqualTo(m);
  }

  @Test
  void list_likelyDoneOpenIssue_inDoneNotAccepted() {
    Seed s = seed("MY_TASK");
    long userId = s.box().userId();
    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    // 같은 사용자의 자동 완료분 한 건 — 완료된 듯이 먼저 와야 한다
    String th2 = "th2-" + System.nanoTime();
    long src2 = mail(s.box(), s.box().folderId(), th2, 1, s.box().address());
    repo.insertExtracted(
        userId, src2, th2, List.of(new MailTodoExtracted("AWAITING_REPLY", "회신", null, null)));
    long auto = repo.list(userId, "SUGGESTED").get(0).id();
    repo.markAccepted(auto, s.issue().issueId());
    repo.markAutoCompleted(auto, m, "감사", T0.plusHours(9), 1L, 2L);
    int doneBefore = repo.countDone(userId);
    int acceptedBefore = repo.countAccepted(userId);

    repo.markLikelyDone(s.suggestionId(), "DONE_BY_OTHER", m, "김대리가 했습니다", false);

    List<SuggestionRow> done = repo.list(userId, "DONE");
    assertThat(done).extracting(SuggestionRow::id).containsExactly(s.suggestionId(), auto);
    SuggestionRow row = done.get(0);
    assertThat(row.likelyDoneKind()).isEqualTo("DONE_BY_OTHER");
    assertThat(row.likelyDoneExcerpt()).isEqualTo("김대리가 했습니다");
    assertThat(row.likelyDoneMessageId()).isEqualTo(m);
    assertThat(row.likelyDoneAccountId()).isEqualTo(s.box().accountId());
    assertThat(row.likelyDoneAt()).isNotNull();
    assertThat(repo.list(userId, "ACCEPTED"))
        .extracting(SuggestionRow::id)
        .doesNotContain(s.suggestionId());
    assertThat(repo.countDone(userId)).isEqualTo(doneBefore + 1);
    assertThat(repo.countAccepted(userId)).isEqualTo(acceptedBefore - 1);
  }

  /** 표시 뒤 이슈 상태를 바꿨다 되돌린 상태 — 표시 후 STATUS_CHANGED 이력을 남기고 이슈는 다시 열림으로 둔다. */
  private Seed reopenedAfterMark() {
    Seed s = seed("MY_TASK");
    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    repo.markLikelyDone(s.suggestionId(), "DONE", m, "끝", false);
    closeIssue(s.issue().issueId());
    reopen(s);
    dsl.insertInto(ISSUE_HISTORY)
        .set(ISSUE_HISTORY.ISSUE_ID, s.issue().issueId())
        .set(ISSUE_HISTORY.ACTOR_ID, s.box().userId())
        .set(ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(ISSUE_HISTORY.TO_VALUE, doneStatusName(s.issue().issueId())) // 닫힌 범주 상태로 갔다
        .set(ISSUE_HISTORY.CREATED_AT, OffsetDateTime.now().plusHours(1)) // 표시(DB 시계) 뒤
        .execute();
    return s;
  }

  /** 이슈 프로젝트의 DONE 범주 첫 상태 이름 — 이력 TO_VALUE 가 쓰는 값. */
  private String doneStatusName(long issueId) {
    return dsl.select(PROJECT_STATUS.NAME)
        .from(PROJECT_STATUS)
        .join(ISSUE)
        .on(ISSUE.PROJECT_ID.eq(PROJECT_STATUS.PROJECT_ID))
        .where(ISSUE.ID.eq(issueId))
        .and(PROJECT_STATUS.CATEGORY.eq("DONE"))
        .orderBy(PROJECT_STATUS.POSITION, PROJECT_STATUS.ID)
        .limit(1)
        .fetchOne(PROJECT_STATUS.NAME);
  }

  /** 이슈 프로젝트의 해당 범주 첫 상태 id — 이력 TO_STATUS_ID 가 가리키는 값. */
  private long firstStatusId(long issueId, String category) {
    return dsl.select(PROJECT_STATUS.ID)
        .from(PROJECT_STATUS)
        .join(ISSUE)
        .on(ISSUE.PROJECT_ID.eq(PROJECT_STATUS.PROJECT_ID))
        .where(ISSUE.ID.eq(issueId))
        .and(PROJECT_STATUS.CATEGORY.eq(category))
        .orderBy(PROJECT_STATUS.POSITION, PROJECT_STATUS.ID)
        .limit(1)
        .fetchOne(PROJECT_STATUS.ID);
  }

  private String statusName(long statusId) {
    return dsl.select(PROJECT_STATUS.NAME)
        .from(PROJECT_STATUS)
        .where(PROJECT_STATUS.ID.eq(statusId))
        .fetchOne(PROJECT_STATUS.NAME);
  }

  private void renameStatus(long statusId, String name) {
    dsl.update(PROJECT_STATUS)
        .set(PROJECT_STATUS.NAME, name)
        .where(PROJECT_STATUS.ID.eq(statusId))
        .execute();
  }

  /** 표시한 뒤 이슈를 닫은 상태까지 만든다(WP-2985) — 이력은 호출자가 {@link #historyThenReopen} 으로 잇는다. */
  private Seed markedAndClosed() {
    Seed s = seed("MY_TASK");
    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    repo.markLikelyDone(s.suggestionId(), "DONE", m, "끝", false);
    closeIssue(s.issue().issueId());
    return s;
  }

  /** 표시 뒤(+1h) 상태 변경 이력을 넣고 이슈를 다시 연다. TO_VALUE·TO_STATUS_ID 는 호출자가 정한다. */
  private void historyThenReopen(Seed s, String toValue, Long toStatusId) {
    dsl.insertInto(ISSUE_HISTORY)
        .set(ISSUE_HISTORY.ISSUE_ID, s.issue().issueId())
        .set(ISSUE_HISTORY.ACTOR_ID, s.box().userId())
        .set(ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(ISSUE_HISTORY.TO_VALUE, toValue)
        .set(ISSUE_HISTORY.TO_STATUS_ID, toStatusId)
        .set(ISSUE_HISTORY.CREATED_AT, OffsetDateTime.now().plusHours(1))
        .execute();
    reopen(s);
  }

  /** 이슈를 다시 연다(TODO) — 이력을 넣은 뒤 부른다. */
  private void reopen(Seed s) {
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "TODO")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "TODO"))
        .where(ISSUE.ID.eq(s.issue().issueId()))
        .execute();
  }

  private boolean listedInDone(Seed s) {
    return repo.list(s.box().userId(), "DONE").stream().anyMatch(r -> r.id() == s.suggestionId());
  }

  /** 닫힌 상태 id 로 남긴 이력은 그 뒤 완료 상태 이름을 바꿔도 닫힘으로 알아본다(WP-2985). */
  @Test
  void likelyDoneFresh_closedByStatusIdThenRenamed_isStale() {
    Seed s = markedAndClosed();
    long doneId = firstStatusId(s.issue().issueId(), "DONE");
    historyThenReopen(s, statusName(doneId), doneId);
    renameStatus(doneId, "끝");

    assertThat(listedInDone(s)).isFalse();
  }

  /** 열린 상태 id 로 간 이력은, 그 옛 이름을 나중에 완료 상태가 갖게 돼도 닫힘이 아니다. */
  @Test
  void likelyDoneFresh_openStatusIdLaterNamedLikeDone_staysFresh() {
    Seed s = markedAndClosed();
    long openId = firstStatusId(s.issue().issueId(), "IN_PROGRESS");
    long doneId = firstStatusId(s.issue().issueId(), "DONE");
    String openName = statusName(openId);
    historyThenReopen(s, openName, openId);
    renameStatus(openId, "진행");
    renameStatus(doneId, openName);

    assertThat(listedInDone(s)).isTrue();
  }

  /** 상태 id 가 없는 옛 이력은 이름으로 알아본다 — 닫힌 이름이면 낡음. */
  @Test
  void likelyDoneFresh_legacyClosedNameRow_isStale() {
    Seed s = markedAndClosed();
    String doneName = statusName(firstStatusId(s.issue().issueId(), "DONE"));
    historyThenReopen(s, doneName, null);

    assertThat(listedInDone(s)).isFalse();
  }

  /** 상태 id 가 없는 옛 이력의 이름이 앞뒤 공백·대소문자만 달라도 V405 백필과 같이 같은 이름으로 보아 낡음이다. */
  @Test
  void likelyDoneFresh_legacyNameDiffersBySpaces_isStale() {
    Seed s = markedAndClosed();
    String doneName = statusName(firstStatusId(s.issue().issueId(), "DONE"));
    historyThenReopen(s, " " + doneName.toUpperCase() + " ", null);

    assertThat(listedInDone(s)).isFalse();
  }

  /** 상태 id 가 없는 옛 이력이 열린 상태 이름이면 낡음이 아니다. */
  @Test
  void likelyDoneFresh_legacyOpenRow_staysFresh() {
    Seed s = markedAndClosed();
    String openName = statusName(firstStatusId(s.issue().issueId(), "IN_PROGRESS"));
    historyThenReopen(s, openName, null);

    assertThat(listedInDone(s)).isTrue();
  }

  /** 가리키던 상태가 지워진 이력은 이름으로 판정한다. */
  @Test
  void likelyDoneFresh_deletedStatus_fallsBackToName() {
    Seed s = markedAndClosed();
    long doneId = firstStatusId(s.issue().issueId(), "DONE");
    historyThenReopen(s, statusName(doneId), doneId + 1_000_000);

    assertThat(listedInDone(s)).isFalse();
  }

  /** 이슈 프로젝트의 키 — 상태 추가·삭제 서비스가 프로젝트를 키로 받는다. */
  private String projectKey(long issueId) {
    return dsl.select(PROJECT.KEY)
        .from(PROJECT)
        .join(ISSUE)
        .on(ISSUE.PROJECT_ID.eq(PROJECT.ID))
        .where(ISSUE.ID.eq(issueId))
        .fetchOne(PROJECT.KEY);
  }

  /** 이슈 프로젝트에 상태를 하나 더 만든다 — 범주의 마지막 상태는 지울 수 없어서 지울 상태 말고 하나가 더 있어야 한다. */
  private long addStatus(Seed s, String name, String category) {
    return statusService
        .create(
            s.box().userId(),
            projectKey(s.issue().issueId()),
            new CreateProjectStatusRequest(name, category, null, null))
        .id();
  }

  /**
   * 표시 뒤(+1h) 상태 변경 이력을 실제 쓰기 경로(insertStatusChanged)로 남기고 이슈를 다시 연다 — 이후 상태 범주는 손으로 넣지 않고 저장소가 채우게
   * 한다(WP-3017).
   */
  private void realHistoryThenReopen(Seed s, long toStatusId) {
    historyRepository.insertStatusChanged(
        s.issue().issueId(),
        s.box().userId(),
        null,
        "TODO",
        statusName(toStatusId),
        toStatusId,
        OffsetDateTime.now().plusHours(1));
    reopen(s);
  }

  /** 닫았던 완료 상태를 지워도(이력이 가리키던 id 가 사라져도) 이력에 남긴 범주로 닫힘을 알아본다 — 낡음(WP-3017). */
  @Test
  void likelyDoneFresh_closedStatusDeletedAfterReopen_isStale() {
    Seed s = markedAndClosed();
    long deployed = addStatus(s, "배포됨", "DONE"); // 완료 범주에 상태가 둘이 돼야 하나를 지울 수 있다
    realHistoryThenReopen(s, deployed);
    // 활성 이슈가 이 상태에 없으니 moveTo 없이 지운다. 시드 사용자가 프로젝트 OWNER 라 서비스 경로로 지울 수 있다.
    statusDeletionService.delete(s.box().userId(), projectKey(s.issue().issueId()), deployed, null);

    assertThat(listedInDone(s)).isFalse();
  }

  /** 열린 범주 상태로 갔다가 그 상태가 지워져도 낡음이 아니다 — 범주가 IN_PROGRESS 로 남아 있다(WP-3017). */
  @Test
  void likelyDoneFresh_openStatusDeleted_staysFresh() {
    Seed s = markedAndClosed();
    long review = addStatus(s, "검토", "IN_PROGRESS");
    realHistoryThenReopen(s, review);
    statusDeletionService.delete(s.box().userId(), projectKey(s.issue().issueId()), review, null);
    // 지운 뒤 같은 이름의 완료 상태를 만든다 — 이름 폴백이면 닫힘으로 보여 낡음이 되므로, 저장된 범주(IN_PROGRESS)만이 fresh 를 지킨다(WP-3017
    // 리뷰 후속)
    addStatus(s, "검토", "DONE");

    assertThat(listedInDone(s)).isTrue();
  }

  /** 이력에 범주가 있으면 이름·id 가 지금 닫힌 상태를 가리켜도 범주가 이긴다(WP-3017) — 범주 → id → 이름 순. */
  @Test
  void likelyDoneFresh_categoryWinsOverName() {
    Seed s = markedAndClosed();
    String doneName = statusName(firstStatusId(s.issue().issueId(), "DONE"));
    // 저장소는 없는 id 의 범주를 NULL 로 두므로, 범주가 IN_PROGRESS 인 행은 직접 만든다(판정 우선순위만 본다).
    dsl.insertInto(ISSUE_HISTORY)
        .set(ISSUE_HISTORY.ISSUE_ID, s.issue().issueId())
        .set(ISSUE_HISTORY.ACTOR_ID, s.box().userId())
        .set(ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(ISSUE_HISTORY.TO_VALUE, doneName)
        .set(ISSUE_HISTORY.TO_STATUS_ID, 9_000_000_000L)
        .set(ISSUE_HISTORY.TO_STATUS_CATEGORY, "IN_PROGRESS")
        .set(ISSUE_HISTORY.CREATED_AT, OffsetDateTime.now().plusHours(1))
        .execute();
    reopen(s);

    assertThat(listedInDone(s)).isTrue();
  }

  /** 표시 뒤 열린 범주 안의 변경(TODO→IN_PROGRESS)은 낡음이 아니다 — 목록에 보이고 정리 작업도 지우지 않는다. */
  @Test
  void openToOpenAfterMark_keepsLikelyDone() {
    Seed s = seed("MY_TASK");
    long userId = s.box().userId();
    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    repo.markLikelyDone(s.suggestionId(), "DONE", m, "끝", false);
    dsl.insertInto(ISSUE_HISTORY)
        .set(ISSUE_HISTORY.ISSUE_ID, s.issue().issueId())
        .set(ISSUE_HISTORY.ACTOR_ID, userId)
        .set(ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(ISSUE_HISTORY.FROM_VALUE, "TODO")
        .set(ISSUE_HISTORY.TO_VALUE, "IN_PROGRESS")
        .set(ISSUE_HISTORY.CREATED_AT, OffsetDateTime.now().plusHours(1))
        .execute();

    assertThat(repo.list(userId, "DONE")).extracting(SuggestionRow::id).contains(s.suggestionId());
    assertThat(repo.clearStaleLikelyDone()).isZero();
  }

  /** 표시 뒤 이슈 상태가 바뀌었다가 다시 열려도 그 표시는 낡은 것 — 목록이 보이지 않는다. */
  @Test
  void reopenedAfterMark_listHidesLikelyDone() {
    Seed s = reopenedAfterMark();
    long userId = s.box().userId();

    assertThat(repo.list(userId, "DONE"))
        .extracting(SuggestionRow::id)
        .doesNotContain(s.suggestionId());
    SuggestionRow row =
        repo.list(userId, "ACCEPTED").stream()
            .filter(r -> r.id() == s.suggestionId())
            .findFirst()
            .orElseThrow();
    assertThat(row.likelyDoneKind()).isNull();
    assertThat(repo.lockLikelyDone(userId, s.suggestionId())).isEmpty();
  }

  /** 표시보다 앞선 상태 변경 이력만 있으면 낡은 표시가 아니다 — 목록에 그대로 보이고 정리 작업도 지우지 않는다. */
  @Test
  void statusChangedBeforeMark_keepsLikelyDone() {
    Seed s = seed("MY_TASK");
    long userId = s.box().userId();
    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    // 상태 변경 이력(T0+1h)을 먼저 남기고, 그 뒤(T0+3h)에 표시한다 — 이슈는 열린 채다.
    dsl.insertInto(ISSUE_HISTORY)
        .set(ISSUE_HISTORY.ISSUE_ID, s.issue().issueId())
        .set(ISSUE_HISTORY.ACTOR_ID, userId)
        .set(ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(ISSUE_HISTORY.CREATED_AT, T0.plusHours(1))
        .execute();
    repo.markLikelyDone(s.suggestionId(), "DONE", m, "끝", false);

    assertThat(repo.list(userId, "DONE")).extracting(SuggestionRow::id).contains(s.suggestionId());
    assertThat(repo.clearStaleLikelyDone()).isZero();
    var rec =
        dsl.selectFrom(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
            .fetchOne();
    assertThat(rec.getLikelyDoneAt()).isNotNull();
  }

  @Test
  void clearStaleLikelyDone_clearsReopened() {
    Seed s = reopenedAfterMark();

    assertThat(repo.clearStaleLikelyDone()).isEqualTo(1);

    var rec =
        dsl.selectFrom(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
            .fetchOne();
    assertThat(rec.getLikelyDoneAt()).isNull();
    assertThat(rec.getLikelyDoneKind()).isNull();
    assertThat(rec.getReplyCheckedMessageId()).isNotNull(); // 커서는 그대로
    assertThat(repo.listTaskCandidates(0L, Integer.MAX_VALUE))
        .extracting(TaskCandidate::suggestionId)
        .contains(s.suggestionId());
  }

  /**
   * 표시 뒤 이슈가 닫히면(「완료 확정」 포함) 완료 탭의 확인 카드에서도, 담은 할 일에서도 빠진다 — 확정한 항목이 닫힌 이슈로 담은 할 일에 돌아와 되돌린 것처럼 보이지
   * 않게(리뷰 후속).
   */
  @Test
  void list_likelyDoneClosedIssue_leavesDoneAndAccepted() {
    Seed s = seed("MY_TASK");
    long userId = s.box().userId();
    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    repo.markLikelyDone(s.suggestionId(), "DONE", m, "끝", false);
    closeIssue(s.issue().issueId());

    assertThat(repo.list(userId, "DONE"))
        .extracting(SuggestionRow::id)
        .doesNotContain(s.suggestionId());
    assertThat(repo.list(userId, "ACCEPTED"))
        .extracting(SuggestionRow::id)
        .doesNotContain(s.suggestionId());
    assertThat(repo.countDone(userId)).isZero();
    assertThat(repo.countAccepted(userId)).isZero();
  }

  /**
   * 담은 할 일 목록·건수는 이슈가 열린(할 일·진행 중) 항목만 — 사람이 직접 완료·취소로 닫은 담은 이슈도 빠진다. 이슈가 지워진 항목은 닫혔는지 알 수 없어 그대로
   * 남는다(이슈 키 없이 보인다 — 지금 동작 유지).
   */
  @Test
  void list_accepted_excludesClosedIssues() {
    Seed open = seed("MY_TASK");
    long userId = open.box().userId();
    Seed done = seed("MY_TASK");
    Seed canceled = seed("AWAITING_REPLY");
    Seed deleted = seed("MY_TASK");
    for (Seed s : List.of(done, canceled, deleted)) {
      dsl.update(MAIL_TODO_SUGGESTION)
          .set(MAIL_TODO_SUGGESTION.USER_ID, userId)
          .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
          .execute();
    }
    closeIssue(done.issue().issueId());
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "CANCELED")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "CANCELED"))
        .where(ISSUE.ID.eq(canceled.issue().issueId()))
        .execute();
    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, OffsetDateTime.now())
        .where(ISSUE.ID.eq(deleted.issue().issueId()))
        .execute();

    assertThat(repo.list(userId, "ACCEPTED"))
        .extracting(SuggestionRow::id)
        .containsExactlyInAnyOrder(open.suggestionId(), deleted.suggestionId());
    assertThat(repo.countAccepted(userId)).isEqualTo(2);
  }

  @Test
  void lockLikelyDone_othersOrUnmarked_empty() {
    Seed s = seed("MY_TASK");
    long userId = s.box().userId();
    assertThat(repo.lockLikelyDone(userId, s.suggestionId())).isEmpty();

    long m = mail(s.box(), s.box().folderId(), s.thread(), 2, "b@x.com");
    repo.markLikelyDone(s.suggestionId(), "DONE", m, "끝", false);

    Optional<LikelyDone> got = repo.lockLikelyDone(userId, s.suggestionId());
    assertThat(got).isPresent();
    assertThat(got.get().issueId()).isEqualTo(s.issue().issueId());
    assertThat(got.get().issueOpen()).isTrue();
    assertThat(repo.lockLikelyDone(TestFixtures.createHuman(dsl), s.suggestionId())).isEmpty();

    closeIssue(s.issue().issueId());
    assertThat(repo.lockLikelyDone(userId, s.suggestionId()).get().issueOpen()).isFalse();
  }
}
