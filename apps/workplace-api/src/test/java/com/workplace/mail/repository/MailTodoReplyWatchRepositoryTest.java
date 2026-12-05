package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.mail.dto.MailTodoExtracted;
import com.workplace.mail.repository.MailTodoSuggestionRepository.BodyState;
import com.workplace.mail.repository.MailTodoSuggestionRepository.ReplyMessage;
import com.workplace.mail.repository.MailTodoSuggestionRepository.SuggestionRow;
import com.workplace.mail.repository.MailTodoSuggestionRepository.WatchCandidate;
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

/** 회신 대기 감시(WP-2394) 저장소 통합 테스트 — 완료 목록·감시 후보·답장 조회·지연 표시·되돌리기 가능 여부. */
@Transactional
class MailTodoReplyWatchRepositoryTest extends IntegrationTestBase {

  private static final OffsetDateTime T0 = OffsetDateTime.parse("2026-12-01T00:00:00Z");

  /** 판정 시각 — 이 클래스의 메일은 모두 T0 기준 하루 안에 받았으므로 미적재 답장도 대기 기간(3일) 안이다. */
  private static final OffsetDateTime NOW = T0.plusDays(1);

  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired MailTodoSuggestionRepository repo;

  /** 원본 메일(보낸 요청) + 그 제안(이슈로 담음). */
  private record Seed(Box box, long sourceId, String thread, long suggestionId, IssueSeed issue) {}

  private long mail(Box box, String thread, int hour, String from) {
    return PersonalContextFixtures.threadMail(
        dsl, contentRepo, box, box.folderId(), thread, T0.plusHours(hour), from, "본문 " + hour);
  }

  /** kind 의 제안을 만들어 이슈로 담는다. */
  private Seed seed(String kind) {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    String thread = "th-" + System.nanoTime();
    long source = mail(box, thread, 0, box.address());
    repo.insertExtracted(
        box.userId(), source, thread, List.of(new MailTodoExtracted(kind, "견적 회신 받기", null, "근거")));
    long sid = repo.list(box.userId(), "SUGGESTED").get(0).id();
    IssueSeed issue = PersonalContextFixtures.linkedIssue(dsl, box.userId(), source, "견적", "TODO");
    repo.markAccepted(sid, issue.issueId());
    return new Seed(box, source, thread, sid, issue);
  }

  /** 공유 DB 에 후보가 많아도 놓치지 않게 상한 없이 읽어 이 제안 id 로 거른다. */
  private WatchCandidate candidate(long suggestionId) {
    return repo.listWatchCandidates(0L, Integer.MAX_VALUE).stream()
        .filter(c -> c.suggestionId() == suggestionId)
        .findFirst()
        .orElseThrow();
  }

  private SuggestionRow row(long userId, String status, long id) {
    return repo.list(userId, status).stream().filter(r -> r.id() == id).findFirst().orElseThrow();
  }

  @Test
  void list_DONE_returns_only_auto_completed_and_ACCEPTED_excludes_them() {
    Seed done = seed("AWAITING_REPLY");
    long reply = mail(done.box(), done.thread(), 5, "a@x.com");
    repo.markAutoCompleted(done.suggestionId(), reply, "감사합니다", T0.plusHours(6), 1L, 2L);
    // 같은 사용자의 자동 완료 아닌 ACCEPTED 한 건
    String th2 = "th2-" + System.nanoTime();
    long src2 = mail(done.box(), th2, 1, done.box().address());
    repo.insertExtracted(
        done.box().userId(),
        src2,
        th2,
        List.of(new MailTodoExtracted("AWAITING_REPLY", "다른 회신", null, null)));
    long plain =
        repo.list(done.box().userId(), "SUGGESTED").stream()
            .filter(r -> r.title().equals("다른 회신"))
            .findFirst()
            .orElseThrow()
            .id();
    repo.markAccepted(plain, done.issue().issueId());

    List<SuggestionRow> doneRows = repo.list(done.box().userId(), "DONE");
    List<SuggestionRow> accepted = repo.list(done.box().userId(), "ACCEPTED");

    assertThat(doneRows).extracting(SuggestionRow::id).containsExactly(done.suggestionId());
    assertThat(doneRows.get(0).autoCompleteMessageId()).isEqualTo(reply);
    assertThat(doneRows.get(0).autoCompleteAccountId()).isEqualTo(done.box().accountId());
    assertThat(doneRows.get(0).autoCompleteExcerpt()).isEqualTo("감사합니다");
    assertThat(accepted).extracting(SuggestionRow::id).containsExactly(plain);
  }

  @Test
  void listWatchCandidates_skips_closed_issue_and_my_task_and_auto_completed() {
    Seed open = seed("AWAITING_REPLY");
    Seed closed = seed("AWAITING_REPLY");
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        // 같은 행의 프로젝트 id 로 그 프로젝트의 기본 완료 상태를 고른다(이슈 id 를 넘기면 다른 프로젝트·없는 상태를 집어 순서에 따라 깨진다).
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "DONE"))
        .where(ISSUE.ID.eq(closed.issue().issueId()))
        .execute();
    Seed mine = seed("MY_TASK");
    Seed auto = seed("AWAITING_REPLY");
    repo.markAutoCompleted(auto.suggestionId(), auto.sourceId(), "x", T0, 1L, 2L);

    List<Long> ids =
        repo.listWatchCandidates(0L, Integer.MAX_VALUE).stream()
            .map(WatchCandidate::suggestionId)
            .toList();

    assertThat(ids).contains(open.suggestionId());
    assertThat(ids).doesNotContain(closed.suggestionId(), mine.suggestionId(), auto.suggestionId());
    WatchCandidate c = candidate(open.suggestionId());
    assertThat(c.accountId()).isEqualTo(open.box().accountId());
    assertThat(c.issueId()).isEqualTo(open.issue().issueId());
    assertThat(c.sourceMessageId()).isEqualTo(open.sourceId());
  }

  @Test
  void findNextUnjudgedReply_ignores_my_own_address_and_earlier_mail_and_checked_cursor() {
    Seed s = seed("AWAITING_REPLY");
    Set<String> mine = Set.of(s.box().address());
    mail(s.box(), s.thread(), -1, "a@x.com"); // 원본 이전
    mail(s.box(), s.thread(), 2, s.box().address().toUpperCase()); // 내 주소(대소문자 무시)
    WatchCandidate c = candidate(s.suggestionId());
    assertThat(repo.findNextUnjudgedReply(c, mine, NOW)).isEmpty();

    long first = mail(s.box(), s.thread(), 3, "a@x.com");
    long second = mail(s.box(), s.thread(), 4, "b@x.com");
    // 판정하지 않은 답장 중 가장 오래된 것부터 — 커서가 앞선 답을 건너뛰지 않게
    Optional<ReplyMessage> next = repo.findNextUnjudgedReply(c, mine, NOW);
    assertThat(next).map(ReplyMessage::messageId).contains(first);
    assertThat(next.get().fromAddress()).isEqualTo("a@x.com");
    repo.markReplyChecked(s.suggestionId(), first);
    assertThat(repo.findNextUnjudgedReply(candidate(s.suggestionId()), mine, NOW))
        .map(ReplyMessage::messageId)
        .contains(second);
    assertThat(repo.hasReplyAfter(c, mine, T0.plusHours(3), NOW)).isTrue();
    assertThat(repo.hasReplyAfter(c, mine, T0.plusHours(4), NOW)).isFalse();

    // 커서가 둘째까지 옮겨지면 더 볼 것이 없다 — 판정한 답장은 hasReplyAfter 에서도 빠진다
    repo.markReplyChecked(s.suggestionId(), second);
    WatchCandidate moved = candidate(s.suggestionId());
    assertThat(moved.replyCheckedMessageId()).isEqualTo(second);
    assertThat(repo.findNextUnjudgedReply(moved, mine, NOW)).isEmpty();
    assertThat(repo.hasReplyAfter(moved, mine, T0.plusHours(2), NOW)).isFalse();
    // 커서를 첫째에만 두면 판정 안 한 둘째가 남아 있다
    repo.markReplyChecked(s.suggestionId(), first);
    assertThat(repo.hasReplyAfter(candidate(s.suggestionId()), mine, T0.plusHours(2), NOW))
        .isTrue();
    assertThat(first).isLessThan(second);
  }

  /**
   * 본문 미적재 답장도 판정 대상으로 고르고 본문 상태로 가른다 — 적재됨(READY)·곧 받을 대상이고 대기 안(PENDING)·받을 가망 없음(MISSING: 보충 대상
   * 밖이거나 서버가 봉투를 저장한 지 3일 넘음). 대기는 수신 시각이 아니라 서버 저장 시각으로 잰다.
   */
  @Test
  void findNextUnjudgedReply_classifies_body_state() {
    Seed ready = seed("AWAITING_REPLY");
    mail(ready.box(), ready.thread(), 3, "a@x.com");
    Seed pending = seed("AWAITING_REPLY");
    long p = mail(pending.box(), pending.thread(), 3, "a@x.com");
    PersonalContextFixtures.markUnfetchedLoadable(dsl, p, NOW.minusHours(5));
    Seed expired = seed("AWAITING_REPLY");
    long e = mail(expired.box(), expired.thread(), 3, "a@x.com");
    PersonalContextFixtures.markUnfetchedLoadable(dsl, e, NOW.minusDays(4));
    Seed unloadable = seed("AWAITING_REPLY");
    long u = mail(unloadable.box(), unloadable.thread(), 3, "a@x.com");
    PersonalContextFixtures.markUnfetched(dsl, u); // 서버 식별자 없음 — 보충 대상 밖
    Seed lateEnvelope = seed("AWAITING_REPLY");
    long l = mail(lateEnvelope.box(), lateEnvelope.thread(), 3, "a@x.com");
    // 메일은 오래전에 받았지만 서버가 봉투를 저장한 건 방금이다(늦은 동기화) — 수신 시각으로 재면 처음부터 대기 밖이 된다
    PersonalContextFixtures.markUnfetchedLoadable(dsl, l, NOW.minusMinutes(5));

    assertThat(bodyState(ready)).isEqualTo(BodyState.READY);
    assertThat(bodyState(pending)).isEqualTo(BodyState.PENDING);
    assertThat(bodyState(expired)).isEqualTo(BodyState.MISSING);
    assertThat(bodyState(unloadable)).isEqualTo(BodyState.MISSING);
    assertThat(bodyState(lateEnvelope)).isEqualTo(BodyState.PENDING);
  }

  private BodyState bodyState(Seed s) {
    return repo.findNextUnjudgedReply(candidate(s.suggestionId()), Set.of(s.box().address()), NOW)
        .map(ReplyMessage::bodyState)
        .orElseThrow();
  }

  /** 본문을 늦게 받은 앞선 답장(A)이 뒤 답장(B)보다 먼저 골라져야 커서가 건너뛰지 않는다. */
  @Test
  void findNextUnjudgedReply_unfetched_earlier_reply_comes_before_later_fetched_one() {
    Seed s = seed("AWAITING_REPLY");
    Set<String> mine = Set.of(s.box().address());
    long a = mail(s.box(), s.thread(), 3, "a@x.com");
    PersonalContextFixtures.markUnfetchedLoadable(dsl, a, NOW.minusHours(1));
    long b = mail(s.box(), s.thread(), 4, "b@x.com");

    assertThat(repo.findNextUnjudgedReply(candidate(s.suggestionId()), mine, NOW))
        .map(ReplyMessage::messageId)
        .isEqualTo(Optional.of(a));
    repo.markReplyChecked(s.suggestionId(), a);
    assertThat(repo.findNextUnjudgedReply(candidate(s.suggestionId()), mine, NOW))
        .map(ReplyMessage::messageId)
        .isEqualTo(Optional.of(b));
  }

  /**
   * hasReplyAfter 는 본문이 적재됐거나 곧 적재될(PENDING) 답장만 센다 — 받을 가망 없는 미적재 답장(수신 확인·자동 응답일 수도 있다)은 지연 알림을
   * 늦추지 않는다.
   */
  @Test
  void hasReplyAfter_counts_only_fetched_or_pending_replies() {
    Seed pending = seed("AWAITING_REPLY");
    long p = mail(pending.box(), pending.thread(), 3, "a@x.com");
    PersonalContextFixtures.markUnfetchedLoadable(dsl, p, NOW.minusHours(1));
    Seed expired = seed("AWAITING_REPLY");
    long e = mail(expired.box(), expired.thread(), 3, "a@x.com");
    PersonalContextFixtures.markUnfetchedLoadable(dsl, e, NOW.minusDays(4));
    Seed unloadable = seed("AWAITING_REPLY");
    long u = mail(unloadable.box(), unloadable.thread(), 3, "a@x.com");
    PersonalContextFixtures.markUnfetched(dsl, u);

    assertThat(hasReplyAfter(pending)).isTrue();
    assertThat(hasReplyAfter(expired)).isFalse();
    assertThat(hasReplyAfter(unloadable)).isFalse();
  }

  private boolean hasReplyAfter(Seed s) {
    return repo.hasReplyAfter(
        candidate(s.suggestionId()), Set.of(s.box().address()), T0.plusHours(1), NOW);
  }

  @Test
  void findNextUnjudgedReply_matches_by_in_reply_to_when_thread_id_differs() {
    Seed s = seed("AWAITING_REPLY");
    String origMsgId =
        dsl.select(EMAIL_MESSAGE.MESSAGE_ID)
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ID.eq(s.sourceId()))
            .fetchOne(EMAIL_MESSAGE.MESSAGE_ID);
    long byReplyTo = mail(s.box(), "other-" + System.nanoTime(), 2, "a@x.com");
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.IN_REPLY_TO, "<" + origMsgId + ">")
        .where(EMAIL_MESSAGE.ID.eq(byReplyTo))
        .execute();
    long byRefs = mail(s.box(), "other2-" + System.nanoTime(), 3, "a@x.com");
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.MAIL_REFERENCES, "<root@x> <" + origMsgId + ">")
        .where(EMAIL_MESSAGE.ID.eq(byRefs))
        .execute();
    mail(s.box(), "unrelated-" + System.nanoTime(), 4, "a@x.com"); // 무관한 스레드

    Set<String> mine = Set.of(s.box().address());
    WatchCandidate c = candidate(s.suggestionId());

    assertThat(repo.findNextUnjudgedReply(c, mine, NOW))
        .map(ReplyMessage::messageId)
        .contains(byReplyTo);
    repo.markReplyChecked(s.suggestionId(), byReplyTo);
    assertThat(repo.findNextUnjudgedReply(candidate(s.suggestionId()), mine, NOW))
        .map(ReplyMessage::messageId)
        .contains(byRefs);
    repo.markReplyChecked(s.suggestionId(), byRefs);
    assertThat(repo.findNextUnjudgedReply(candidate(s.suggestionId()), mine, NOW)).isEmpty();
  }

  /** 원본 Message-ID 를 바꾼다. */
  private void setMessageId(long messageId, String value) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.MESSAGE_ID, value)
        .where(EMAIL_MESSAGE.ID.eq(messageId))
        .execute();
  }

  /** 다른 스레드 메일에 머리글(In-Reply-To·References)을 단다. */
  private long headerMail(Seed s, int hour, String inReplyTo, String references) {
    long id = mail(s.box(), "hdr-" + System.nanoTime(), hour, "a@x.com");
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.IN_REPLY_TO, inReplyTo)
        .set(EMAIL_MESSAGE.MAIL_REFERENCES, references)
        .where(EMAIL_MESSAGE.ID.eq(id))
        .execute();
    return id;
  }

  /** 원본 Message-ID 가 비었으면('' · '<>') 머리글로 아무 메일도 답장으로 잡지 않는다 — 빈 문자열은 모든 References 에 들어 있다. */
  @Test
  void empty_source_message_id_does_not_match_unrelated_mail_with_headers() {
    Seed s = seed("AWAITING_REPLY");
    Set<String> mine = Set.of(s.box().address());
    headerMail(s, 2, "", "<root@x> <other@x>");
    headerMail(s, 3, "<>", "<>");

    setMessageId(s.sourceId(), "");
    assertThat(repo.findNextUnjudgedReply(candidate(s.suggestionId()), mine, NOW)).isEmpty();
    setMessageId(s.sourceId(), "<>");
    assertThat(repo.findNextUnjudgedReply(candidate(s.suggestionId()), mine, NOW)).isEmpty();
  }

  /**
   * References 는 토큰 전체가 같아야 한다 — 다른 Message-ID 안에 원본 id 가 부분 문자열로 들어 있어도 답장이 아니다. 꺾쇠 없는 토큰은 잡는다.
   */
  @Test
  void references_match_whole_token_only() {
    Seed s = seed("AWAITING_REPLY");
    Set<String> mine = Set.of(s.box().address());
    setMessageId(s.sourceId(), "<abc@x.com>");
    headerMail(s, 2, null, "<root@x> <zabc@x.com>"); // 부분 문자열 — 아니다
    headerMail(s, 3, "<xabc@x.com>", null); // In-Reply-To 부분 일치 — 아니다
    assertThat(repo.findNextUnjudgedReply(candidate(s.suggestionId()), mine, NOW)).isEmpty();

    long bare = headerMail(s, 4, null, "root@x,abc@x.com"); // 꺾쇠 없이 쉼표로 이은 토큰
    assertThat(repo.findNextUnjudgedReply(candidate(s.suggestionId()), mine, NOW))
        .map(ReplyMessage::messageId)
        .contains(bare);
  }

  /** 키셋 페이지 — afterId 보다 큰 id 만, limit 건까지. */
  @Test
  void listWatchCandidates_pages_by_after_id() {
    Seed a = seed("AWAITING_REPLY");
    Seed b = seed("AWAITING_REPLY");

    List<Long> afterA =
        repo.listWatchCandidates(a.suggestionId(), Integer.MAX_VALUE).stream()
            .map(WatchCandidate::suggestionId)
            .toList();
    assertThat(afterA).contains(b.suggestionId()).doesNotContain(a.suggestionId());
    assertThat(repo.listWatchCandidates(a.suggestionId() - 1, 1))
        .extracting(WatchCandidate::suggestionId)
        .containsExactly(a.suggestionId());
  }

  /** 지연 기준은 앞으로만 간다 — 지금 기준보다 오래된 중간 답은 커서만 옮기고 기준·제목·지연 표시를 그대로 둔다. */
  @Test
  void markInterim_ignores_older_reply_for_wait_since_and_title() {
    Seed s = seed("AWAITING_REPLY");
    repo.markInterim(s.suggestionId(), 7L, "새 행동", T0.plusDays(2));
    repo.markDelayed(s.suggestionId(), T0.plusDays(6));

    repo.markInterim(s.suggestionId(), 8L, "옛 행동", T0.plusDays(1));

    var rec =
        dsl.selectFrom(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
            .fetchOne();
    assertThat(rec.getReplyCheckedMessageId()).isEqualTo(8L);
    assertThat(rec.getWaitSince().toInstant()).isEqualTo(T0.plusDays(2).toInstant());
    assertThat(rec.getTitle()).isEqualTo("새 행동");
    assertThat(rec.getDelayedAt()).isNotNull();
  }

  /** 제목 자르기는 서로게이트 쌍(이모지)을 가르지 않는다. */
  @Test
  void markInterim_title_truncation_keeps_surrogate_pairs() {
    Seed s = seed("AWAITING_REPLY");

    repo.markInterim(s.suggestionId(), 7L, "a" + "😀".repeat(150), T0.plusDays(1));

    String title =
        dsl.select(MAIL_TODO_SUGGESTION.TITLE)
            .from(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
            .fetchOne(MAIL_TODO_SUGGESTION.TITLE);
    assertThat(title).hasSize(199).endsWith("😀");
    assertThat(Character.isHighSurrogate(title.charAt(title.length() - 1))).isFalse();
  }

  @Test
  void markDelayed_is_once() {
    Seed s = seed("AWAITING_REPLY");

    assertThat(repo.markDelayed(s.suggestionId(), T0)).isTrue();
    assertThat(repo.markDelayed(s.suggestionId(), T0.plusHours(1))).isFalse();
    assertThat(row(s.box().userId(), "ACCEPTED", s.suggestionId()).delayedAt()).isNotNull();
  }

  @Test
  void markInterim_moves_cursor_and_clears_delay_and_truncates_title() {
    Seed s = seed("AWAITING_REPLY");
    repo.markDelayed(s.suggestionId(), T0);

    repo.markInterim(s.suggestionId(), 7L, "가".repeat(250), T0.plusDays(1));

    var rec =
        dsl.selectFrom(MAIL_TODO_SUGGESTION)
            .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
            .fetchOne();
    assertThat(rec.getReplyCheckedMessageId()).isEqualTo(7L);
    assertThat(rec.getTitle()).hasSize(200);
    assertThat(rec.getDelayedAt()).isNull();
    assertThat(rec.getWaitSince().toInstant()).isEqualTo(T0.plusDays(1).toInstant());

    repo.markInterim(s.suggestionId(), 8L, null, T0.plusDays(2));
    assertThat(
            dsl.select(MAIL_TODO_SUGGESTION.TITLE)
                .from(MAIL_TODO_SUGGESTION)
                .where(MAIL_TODO_SUGGESTION.ID.eq(s.suggestionId()))
                .fetchOne(MAIL_TODO_SUGGESTION.TITLE))
        .hasSize(200); // 다음 행동이 없으면 제목 유지
  }

  @Test
  void lockAutoCompleted_and_clearAutoCompleted() {
    Seed s = seed("AWAITING_REPLY");
    assertThat(repo.lockAutoCompleted(s.box().userId(), s.suggestionId())).isEmpty();
    repo.markAutoCompleted(s.suggestionId(), s.sourceId(), "x", T0, 11L, 22L);

    var ac = repo.lockAutoCompleted(s.box().userId(), s.suggestionId());
    assertThat(ac).isPresent();
    assertThat(ac.get().prevStatusId()).isEqualTo(11L);
    assertThat(ac.get().doneStatusId()).isEqualTo(22L);
    assertThat(ac.get().issueId()).isEqualTo(s.issue().issueId());
    assertThat(repo.lockAutoCompleted(TestFixtures.createHuman(dsl), s.suggestionId())).isEmpty();

    repo.clearAutoCompleted(s.suggestionId());

    assertThat(repo.lockAutoCompleted(s.box().userId(), s.suggestionId())).isEmpty();
    assertThat(candidate(s.suggestionId()).replyCheckedMessageId())
        .isEqualTo(s.sourceId()); // 커서 유지
    assertThat(row(s.box().userId(), "ACCEPTED", s.suggestionId()).autoCompletedAt()).isNull();
  }

  @Test
  void undoable_false_after_later_status_change_history() {
    Seed s = seed("AWAITING_REPLY");
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(s.issue().issueId()))
            .fetchOne(ISSUE.PROJECT_ID);
    long doneStatus =
        dsl.select(TestFixtures.defaultStatusId(projectId, "DONE")).fetchOne().value1();
    long todoStatus =
        dsl.select(ISSUE.STATUS_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(s.issue().issueId()))
            .fetchOne(ISSUE.STATUS_ID);
    // 이슈를 완료로 닫고 자동 완료 기록
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, doneStatus)
        .where(ISSUE.ID.eq(s.issue().issueId()))
        .execute();
    OffsetDateTime at = OffsetDateTime.now().minusHours(1);
    repo.markAutoCompleted(s.suggestionId(), s.sourceId(), "x", at, todoStatus, doneStatus);
    long uid = s.box().userId();

    assertThat(row(uid, "DONE", s.suggestionId()).undoable()).isTrue();

    // 완료 전 이력은 무시
    dsl.insertInto(ISSUE_HISTORY)
        .set(ISSUE_HISTORY.ISSUE_ID, s.issue().issueId())
        .set(ISSUE_HISTORY.ACTOR_ID, uid)
        .set(ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(ISSUE_HISTORY.CREATED_AT, at.minusMinutes(5))
        .execute();
    assertThat(row(uid, "DONE", s.suggestionId()).undoable()).isTrue();

    // 완료 뒤 상태 변경 이력이 있으면 되돌릴 수 없다
    dsl.insertInto(ISSUE_HISTORY)
        .set(ISSUE_HISTORY.ISSUE_ID, s.issue().issueId())
        .set(ISSUE_HISTORY.ACTOR_ID, uid)
        .set(ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(ISSUE_HISTORY.CREATED_AT, at.plusMinutes(5))
        .execute();
    assertThat(row(uid, "DONE", s.suggestionId()).undoable()).isFalse();
  }

  @Test
  void undoable_false_when_issue_status_differs_from_recorded_done_status() {
    Seed s = seed("AWAITING_REPLY");
    long current =
        dsl.select(ISSUE.STATUS_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(s.issue().issueId()))
            .fetchOne(ISSUE.STATUS_ID);
    repo.markAutoCompleted(
        s.suggestionId(), s.sourceId(), "x", OffsetDateTime.now(), current, current + 1);

    assertThat(row(s.box().userId(), "DONE", s.suggestionId()).undoable()).isFalse();
    // 자동 완료가 아닌 제안은 항상 false
    Seed plain = seed("AWAITING_REPLY");
    assertThat(row(plain.box().userId(), "ACCEPTED", plain.suggestionId()).undoable()).isFalse();
  }

  /** 판정 실패 횟수는 커서가 옮겨지면 0 으로 돌아가고, 「답 받음」 표시는 후보에 실려 처음 시각을 지킨다(WP-2394 리뷰 후속). */
  @Test
  void replyCheckFailures_reset_on_cursor_move_and_answeredAt_keeps_first_time() {
    Seed s = seed("AWAITING_REPLY");
    long reply = mail(s.box(), s.thread(), 3, "a@x.com");

    assertThat(repo.incrementReplyCheckFailures(s.suggestionId())).isEqualTo(1);
    assertThat(repo.incrementReplyCheckFailures(s.suggestionId())).isEqualTo(2);
    repo.markReplyChecked(s.suggestionId(), reply);
    assertThat(repo.incrementReplyCheckFailures(s.suggestionId())).isEqualTo(1);

    repo.markDelayed(s.suggestionId(), T0.plusDays(4));
    repo.markAnsweredNotClosed(s.suggestionId(), reply, T0.plusHours(5));
    repo.markAnsweredNotClosed(s.suggestionId(), reply, T0.plusHours(9));
    WatchCandidate c = candidate(s.suggestionId());
    assertThat(c.answeredAt().toInstant()).isEqualTo(T0.plusHours(5).toInstant());
    assertThat(c.waitSince().toInstant()).isEqualTo(T0.plusHours(9).toInstant()); // 기준은 앞으로만
    assertThat(c.delayedAt()).isNull();
    assertThat(c.replyCheckedMessageId()).isEqualTo(reply);
    assertThat(repo.incrementReplyCheckFailures(s.suggestionId())).isEqualTo(1);
  }

  /**
   * content 가 없는 답장도 판정 대상으로 고른다(빼면 뒤 답장 판정이 커서를 그 너머로 옮긴다). 계정 AI 를 끈 메일함의 답장은 고르지 않지만 지연 판정에서는
   * 여전히 답장으로 본다.
   */
  @Test
  void findNextUnjudgedReply_keeps_no_content_reply_and_skips_ai_off_account() {
    Seed s = seed("AWAITING_REPLY");
    Set<String> mine = Set.of(s.box().address());
    long noContent = mail(s.box(), s.thread(), 3, "a@x.com");
    dsl.update(EMAIL_MESSAGE)
        .setNull(EMAIL_MESSAGE.CONTENT_ID)
        .where(EMAIL_MESSAGE.ID.eq(noContent))
        .execute();
    WatchCandidate c = candidate(s.suggestionId());
    assertThat(repo.findNextUnjudgedReply(c, mine, NOW))
        .map(ReplyMessage::messageId)
        .contains(noContent);
    assertThat(repo.hasReplyAfter(c, mine, T0, NOW)).isTrue();

    dsl.update(EMAIL_ACCOUNT)
        .set(EMAIL_ACCOUNT.AI_ENABLED, false)
        .where(EMAIL_ACCOUNT.ID.eq(s.box().accountId()))
        .execute();
    assertThat(repo.findNextUnjudgedReply(c, mine, NOW)).isEmpty();
    assertThat(repo.hasReplyAfter(c, mine, T0, NOW)).isTrue();
  }
}
