package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.mail.dto.MailTodoExtracted;
import com.workplace.mail.repository.MailTodoSuggestionRepository.SuggestionRow;
import com.workplace.mail.service.MailAnalysisFixtures;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.mail.service.PersonalContextFixtures;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.LocalDate;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 메일 할 일 제안 저장소(WP-2391) 통합 테스트 — 테스트별 트랜잭션 롤백으로 격리한다. */
@Transactional
class MailTodoSuggestionRepositoryTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired MailTodoSuggestionRepository repo;
  @Autowired MailUserSettingRepository settingRepo;

  /** 사용자·계정을 만들고 그 받은편지함에 메일 1통을 넣는다. 반환: {box, 메일 id}. */
  private record Seed(Box box, long messageId) {}

  private Seed seed() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, "본문", "스니펫");
    long msg = MailAnalysisFixtures.envelope(dsl, box, content, "a@x.com", box.address(), null);
    return new Seed(box, msg);
  }

  private long extraMessage(Box box) {
    long content = MailAnalysisFixtures.content(dsl, contentRepo, "본문2", "스니펫2");
    return MailAnalysisFixtures.envelope(dsl, box, content, "a@x.com", box.address(), null);
  }

  private static MailTodoExtracted todo(String title) {
    return new MailTodoExtracted("MY_TASK", title, null, "근거");
  }

  @Test
  void insertExtracted_두건을_넣는다() {
    Seed s = seed();
    int n =
        repo.insertExtracted(
            s.box().userId(),
            s.messageId(),
            "t1",
            List.of(
                todo("견적서 보내기"),
                new MailTodoExtracted(
                    "AWAITING_REPLY", "회신 받기", LocalDate.of(2026, 12, 20), null)));

    assertThat(n).isEqualTo(2);
    List<SuggestionRow> rows = repo.list(s.box().userId(), "SUGGESTED");
    assertThat(rows).hasSize(2);
    // 마감 있는 것이 먼저
    assertThat(rows.get(0).title()).isEqualTo("회신 받기");
    assertThat(rows.get(0).kind()).isEqualTo("AWAITING_REPLY");
    assertThat(rows.get(0).messageId()).isEqualTo(s.messageId());
    assertThat(rows.get(0).accountId()).isEqualTo(s.box().accountId());
    assertThat(rows.get(0).subject()).isEqualTo("배포 일정 확인");
    assertThat(rows.get(0).issueKey()).isNull();
    assertThat(repo.countSuggested(s.box().userId())).isEqualTo(2);
  }

  @Test
  void insertExtracted_할일아님이_있는_메일은_넣지_않는다() {
    Seed s = seed();
    repo.insertExtracted(s.box().userId(), s.messageId(), "t1", List.of(todo("견적서 보내기")));
    long id = repo.list(s.box().userId(), "SUGGESTED").get(0).id();
    repo.markDismissed(id);

    int n = repo.insertExtracted(s.box().userId(), s.messageId(), "t1", List.of(todo("계약서 검토하기")));

    assertThat(n).isZero();
    assertThat(repo.countSuggested(s.box().userId())).isZero();
    assertThat(repo.list(s.box().userId(), "DISMISSED")).hasSize(1);
  }

  @Test
  void insertExtracted_같은스레드_같은요청은_건너뛰고_새요청만_넣는다() {
    Seed s = seed();
    long second = extraMessage(s.box());
    repo.insertExtracted(s.box().userId(), s.messageId(), "t", List.of(todo("견적서 보내기")));

    int n =
        repo.insertExtracted(
            s.box().userId(), second, "t", List.of(todo("견적서  보내기"), todo("계약서 검토하기")));

    assertThat(n).isEqualTo(1);
    assertThat(repo.countSuggested(s.box().userId())).isEqualTo(2);
  }

  @Test
  void insertExtracted_같은_메일은_상태와_무관하게_두번째는_0() {
    Seed s = seed();
    long userId = s.box().userId();
    assertThat(repo.insertExtracted(userId, s.messageId(), "t", List.of(todo("A 하기"))))
        .isEqualTo(1);
    // SUGGESTED 상태에서 재호출
    assertThat(repo.insertExtracted(userId, s.messageId(), "t", List.of(todo("B 하기")))).isZero();
    // ACCEPTED 상태에서 재호출 — 이슈 연결 없이 상태만 바꿔 흉내 낸다
    dsl.update(com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION)
        .set(com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION.STATUS, "ACCEPTED")
        .execute();
    assertThat(repo.insertExtracted(userId, s.messageId(), "t", List.of(todo("C 하기")))).isZero();
  }

  @Test
  void insertExtracted_한호출_안의_중복도_건너뛴다() {
    Seed s = seed();
    int n =
        repo.insertExtracted(
            s.box().userId(),
            s.messageId(),
            "t",
            List.of(todo("Send Quote"), todo(" send  quote ")));
    assertThat(n).isEqualTo(1);
  }

  @Test
  void normalize_공백과_대소문자를_맞춘다() {
    assertThat(MailTodoSuggestionRepository.normalize("  A   b\tC ")).isEqualTo("a b c");
  }

  @Test
  void list_남의_제안은_보이지_않는다() {
    Seed s = seed();
    repo.insertExtracted(s.box().userId(), s.messageId(), "t", List.of(todo("견적서 보내기")));
    long id = repo.list(s.box().userId(), "SUGGESTED").get(0).id();
    long other = TestFixtures.createHuman(dsl);

    assertThat(repo.list(other, "SUGGESTED")).isEmpty();
    assertThat(repo.countSuggested(other)).isZero();
    assertThat(repo.lockOwned(other, id)).isEmpty();
    assertThat(repo.lockOwned(s.box().userId(), id)).isPresent();
  }

  @Test
  void clearStaleLikelyDone_닫힌_이슈_행만_비운다() {
    Seed open = seed();
    Seed closed = seed();
    long openId = acceptedLikelyDone(open, "TODO");
    long closedId = acceptedLikelyDone(closed, "DONE");

    assertThat(repo.clearStaleLikelyDone()).isEqualTo(1);

    var c =
        dsl.selectFrom(MAIL_TODO_SUGGESTION).where(MAIL_TODO_SUGGESTION.ID.eq(closedId)).fetchOne();
    assertThat(c.getLikelyDoneAt()).isNull();
    assertThat(c.getLikelyDoneKind()).isNull();
    assertThat(c.getLikelyDoneMessageId()).isNull();
    assertThat(c.getLikelyDoneExcerpt()).isNull();
    assertThat(c.getReplyCheckedMessageId()).isEqualTo(closed.messageId()); // 커서는 그대로
    var o =
        dsl.selectFrom(MAIL_TODO_SUGGESTION).where(MAIL_TODO_SUGGESTION.ID.eq(openId)).fetchOne();
    assertThat(o.getLikelyDoneAt()).isNotNull();
    assertThat(o.getLikelyDoneKind()).isEqualTo("DONE");
  }

  /** 내 할 일 제안을 담고(이슈 상태 지정) 「완료된 듯」 표시까지 한 행의 id. */
  private long acceptedLikelyDone(Seed s, String issueStatus) {
    repo.insertExtracted(
        s.box().userId(), s.messageId(), "t-" + s.messageId(), List.of(todo("견적서")));
    long id = repo.list(s.box().userId(), "SUGGESTED").get(0).id();
    var issue =
        PersonalContextFixtures.linkedIssue(
            dsl, s.box().userId(), s.messageId(), "견적", issueStatus);
    repo.markAccepted(id, issue.issueId());
    repo.markLikelyDone(id, "DONE", s.messageId(), "보냈습니다", false);
    return id;
  }

  @Test
  void upsertTodoProjectId_행이_없어도_저장한다() {
    Seed s = seed();
    long userId = s.box().userId();
    long projectId =
        dsl.insertInto(PROJECT)
            .set(PROJECT.KEY, TestFixtures.uniqueProjectKey("MT"))
            .set(PROJECT.NAME, "메일 할 일")
            .set(PROJECT.OWNER_ID, userId)
            .set(PROJECT.TYPE, "TEAM")
            .returning(PROJECT.ID)
            .fetchOne()
            .getId();
    assertThat(settingRepo.findTodoProjectKey(userId)).isEmpty();

    settingRepo.upsertTodoProjectId(userId, projectId);
    // 리뷰 후속: 멤버가 아닌 프로젝트는 기본값으로 내주지 않는다
    assertThat(settingRepo.findTodoProjectKey(userId)).isEmpty();

    dsl.insertInto(PROJECT_MEMBER)
        .set(PROJECT_MEMBER.PROJECT_ID, projectId)
        .set(PROJECT_MEMBER.USER_ID, userId)
        .set(PROJECT_MEMBER.ROLE, "OWNER")
        .execute();
    assertThat(settingRepo.findTodoProjectKey(userId)).isPresent();
    assertThat(settingRepo.findSetting(userId))
        .hasValueSatisfying(row -> assertThat(row.composeMode()).isEqualTo("DOCK"));
  }
}
