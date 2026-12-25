package com.workplace.wiki.recording.minutes;

import static com.workplace.jooq.Tables.WIKI_MINUTES_JOB;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.calendar.repository.CalendarEventNoteRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.wiki.exception.CollabUnavailableException;
import com.workplace.wiki.exception.WikiAccessChangingException;
import com.workplace.wiki.exception.WikiConflictException;
import com.workplace.wiki.exception.WikiEditPermissionLostException;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.outbound.CollabClient;
import com.workplace.wiki.outbound.CollabClient.CollabApplyResult;
import com.workplace.wiki.outbound.CollabClient.MergeBase;
import com.workplace.wiki.recording.dto.MinutesState;
import com.workplace.wiki.recording.exception.RecordingException;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.invocation.InvocationOnMock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * 회의록 작업(WP-3233) — 동기화 서버가 켜진 설치. 동기화 서버(CollabClient)는 목이고, 줄 단위 3-way 병합(기준본→새 본문에서 빠진 줄은 지금
 * 본문에서 빼고, 생긴 줄은 끝에 더한다)을 흉내 내 지금 본문에 쓴다. 실제 병합 규칙은 collab internalRoutes 테스트가 본다 — 여기서는 우리가 어떤
 * 기준본을 보내는지를 본다.
 */
@TestPropertySource(properties = "workplace.collab.enabled=true")
class MinutesServiceCollabTest extends MinutesServiceTestBase {

  @Autowired CollabClient collab;

  /** 작업 행 기록을 한 번 실패시키는 데 쓴다(나머지는 진짜로 쓴다). */
  @MockitoSpyBean MinutesJobRepository jobs;

  /** 연결된 일정 읽기를 실패시키는 데 쓴다(나머지는 진짜로 읽는다). */
  @MockitoSpyBean CalendarEventNoteRepository noteLinks;

  /** 동기화 서버에 보낸 (기준본, 새 본문, 빈 본문 허용). */
  private record Sent(String base, String body, boolean allowEmpty) {}

  private final List<Sent> sent = new ArrayList<>();

  /** 병합 직전에 한 번 도는 일(동료가 그사이 쓴 줄). */
  private Runnable beforeMerge;

  @BeforeEach
  void stubCollab() {
    sent.clear();
    beforeMerge = null;
    when(collab.applyMarkdown(
            anyLong(),
            anyLong(),
            any(),
            anyString(),
            anyLong(),
            anyString(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            any()))
        .thenAnswer(this::mergeAnswer);
  }

  /** 동기화 서버 병합 흉내 — 보낸 것을 적고, 기준본으로 지금 본문에 병합해 저장한다. */
  private CollabApplyResult mergeAnswer(InvocationOnMock inv) {
    long page = inv.getArgument(1);
    MergeBase base = inv.getArgument(2);
    String body = inv.getArgument(3);
    sent.add(new Sent(base.body(), body, inv.getArgument(8)));
    runBeforeMerge();
    String merged = merge(base.body(), body(page), body);
    int version = save(page, merged);
    return new CollabApplyResult(version, merged);
  }

  /** 걸어 둔 {@link #beforeMerge} 를 한 번만 돌린다. */
  private void runBeforeMerge() {
    if (beforeMerge == null) return;
    Runnable r = beforeMerge;
    beforeMerge = null;
    r.run();
  }

  /** 다음 병합 한 번만 바꾼다 — merged 면 본문에 병합한 뒤(응답을 잃은 것처럼) error 를 던지고, 아니면 병합 없이 던진다. 그 뒤는 정상 병합. */
  private void nextApply(boolean merged, RuntimeException error) {
    doAnswer(
            inv -> {
              if (merged) {
                mergeAnswer(inv);
              } else {
                MergeBase base = inv.getArgument(2);
                sent.add(new Sent(base.body(), inv.getArgument(3), inv.getArgument(8)));
                runBeforeMerge();
              }
              throw error;
            })
        .doAnswer(this::mergeAnswer)
        .when(collab)
        .applyMarkdown(
            anyLong(),
            anyLong(),
            any(),
            anyString(),
            anyLong(),
            anyString(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            any());
  }

  /** 작업의 넣기 시도 횟수를 정한다. */
  private void setAttempts(long jobId, int attempts) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_MINUTES_JOB)
                .set(WIKI_MINUTES_JOB.ATTEMPTS, attempts)
                .where(WIKI_MINUTES_JOB.ID.eq(jobId))
                .execute());
    TenantContext.set(1L);
  }

  /** 본문에 「## 안건」 틀이 몇 개인지. */
  private int templates(long page) {
    return body(page).split("## 안건", -1).length - 1;
  }

  @Test
  void 병합은_됐지만_응답을_잃고_넣기가_실패하면_본문을_보고_APPLIED_로_마친다() {
    recording(pageId, utterances(2, 10));
    nextApply(true, new IllegalStateException("read timeout"));

    long jobId = write(owner, pageId, null);

    // 결과를 모르는 실패 — 본문에 이 작업의 항목 줄이 있으니 넣은 것이다. FAILED 로 끝내면 되돌릴 수 없다.
    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(templates(pageId)).isEqualTo(1);
    assertThat(minutes.state(owner, pageId).canUndo()).isTrue();
  }

  @Test
  void 동기화_서버를_기다리다_상한에_닿아도_이미_들어갔으면_APPLIED_로_마친다() {
    recording(pageId, utterances(2, 10));
    nextApply(false, new CollabUnavailableException("down", null));
    long jobId = write(owner, pageId, null);
    assertThat(job(jobId).getStatus()).isEqualTo("GENERATED");

    // 마지막 시도 — 병합은 됐는데 응답을 잃어(읽기 시간 초과) 동기화 서버가 멈춘 것으로 보인다.
    setAttempts(jobId, 59);
    expireLease(jobId);
    nextApply(true, new CollabUnavailableException("read timeout", null));
    advance(jobId);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(templates(pageId)).isEqualTo(1);
    assertThat(minutes.state(owner, pageId).canUndo()).isTrue();
  }

  @Test
  void 시도를_다_써서_잡자마자_끝내도_이미_들어갔으면_APPLIED_로_마친다() {
    recording(pageId, utterances(2, 10));
    nextApply(true, new CollabUnavailableException("read timeout", null));
    long jobId = write(owner, pageId, null);
    assertThat(job(jobId).getStatus()).isEqualTo("GENERATED");

    setAttempts(jobId, 60);
    expireLease(jobId);
    advance(jobId);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(sent).hasSize(1);
  }

  @Test
  void 응답을_잃은_넣기를_다시_잡으면_다시_보내지_않고_APPLIED_로_마친다() {
    recording(pageId, utterances(2, 10));
    nextApply(true, new CollabUnavailableException("read timeout", null));
    long jobId = write(owner, pageId, null);
    assertThat(job(jobId).getStatus()).isEqualTo("GENERATED");
    // 다시 잡기 전에 동료가 넣은 항목 옆을 고친다 — 같은 두 본문을 다시 병합하면 항목이 겹칠 수 있다.
    setBody(pageId, body(pageId).replace("## 결정", "동료 줄\n\n## 결정"));

    expireLease(jobId);
    advance(jobId);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(sent).hasSize(1);
    assertThat(templates(pageId)).isEqualTo(1);
    assertThat(body(pageId)).contains("동료 줄");
  }

  @Test
  void 결과를_모르는_실패는_앞에_넣은_회의록을_다시_되돌릴_수_있게_하지_않는다() {
    recording(pageId, utterances(2, 10));
    long applied = write(owner, pageId, null);
    assertThat(minutes.state(owner, pageId).undoJobId()).isEqualTo(applied);
    recording(pageId, OffsetDateTime.now().minusHours(1), true, utterances(2, 10));
    // 새로 추가의 넣기가 알 수 없는 오류로 끝난다 — 지금 본문(DB)에는 없지만 동기화 서버가 넣었을 수도 있다.
    nextApply(false, new IllegalStateException("boom"));

    long added = write(owner, pageId, "ADD");

    assertThat(job(added).getStatus()).isEqualTo("FAILED");
    assertThat(job(added).getErrorCode()).isEqualTo("APPLY_FAILED");
    // 옛 회의록을 되돌리면 그 아래 들어갔을지 모르는 새 회의록 밑에서 거꾸로 병합하게 된다 — 막는다.
    MinutesState s = minutes.state(owner, pageId);
    assertThat(s.canUndo()).isFalse();
    assertThat(s.undoJobId()).isNull();
    assertThatThrownBy(() -> minutes.undo(owner, pageId, applied))
        .isInstanceOfSatisfying(
            RecordingException.class,
            e -> assertThat(e.errors()).containsEntry("code", "MINUTES_NOT_UNDOABLE"));
  }

  @Test
  void 연결된_일정을_읽다_실패해도_사실_줄만_빼고_회의록을_넣는다() {
    recording(pageId, utterances(2, 10));
    // linkedEvents(@Transactional) 안에서 난 오류 — 회의록 조립 트랜잭션까지 롤백 전용으로 만들면 안 된다.
    doThrow(new DataAccessResourceFailureException("calendar"))
        .when(noteLinks)
        .findByPageId(anyLong());

    long jobId = write(owner, pageId, null);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(body(pageId)).contains("## 안건");
  }

  @Test
  void 동기화_서버가_멈췄으면_AI_를_다시_부르지_않고_넣기만_다시_한다() {
    recording(pageId, utterances(2, 10));
    // 첫 넣기는 동기화 서버가 멈춰 실패하고, 다시 하면 된다.
    doAnswer(
            inv -> {
              MergeBase base = inv.getArgument(2);
              sent.add(new Sent(base.body(), inv.getArgument(3), inv.getArgument(8)));
              throw new CollabUnavailableException("down", null);
            })
        .doAnswer(
            inv -> {
              long page = inv.getArgument(1);
              MergeBase base = inv.getArgument(2);
              String body = inv.getArgument(3);
              sent.add(new Sent(base.body(), body, inv.getArgument(8)));
              String merged = merge(base.body(), body(page), body);
              return new CollabApplyResult(save(page, merged), merged);
            })
        .when(collab)
        .applyMarkdown(
            anyLong(),
            anyLong(),
            any(),
            anyString(),
            anyLong(),
            anyString(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            any());
    long jobId = write(owner, pageId, null);
    assertThat(job(jobId).getStatus()).isEqualTo("GENERATED");
    String base = job(jobId).getBaseBody();
    String next = job(jobId).getNewBody();
    assertThat(body(pageId)).isEqualTo("메모");

    // 그사이 사람이 본문을 고쳐도 남긴 두 본문으로 넣기만 다시 한다.
    setBody(pageId, "메모\n동료 줄");
    expireLease(jobId);
    advance(jobId);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    verify(agent, times(1)).extract(anyString(), anyString(), anyList(), any());
    assertThat(sent).hasSize(2);
    assertThat(sent.get(1)).isEqualTo(sent.get(0)).isEqualTo(new Sent(base, next, false));
    assertThat(job(jobId).getBaseBody()).isEqualTo(base);
    assertThat(job(jobId).getNewBody()).isEqualTo(next);
    assertThat(body(pageId)).contains("동료 줄").contains("## 안건");
  }

  @Test
  void 되돌려도_동료가_고친_다른_줄은_남는다() {
    setBody(pageId, "메모\n고칠 줄");
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    String inserted = body(pageId);
    assertThat(inserted).contains("## 안건");
    setBody(pageId, inserted.replace("고칠 줄", "동료가 고친 줄"));

    minutes.undo(owner, pageId, jobId);

    Sent undo = sent.get(sent.size() - 1);
    assertThat(undo).isEqualTo(new Sent(job(jobId).getNewBody(), job(jobId).getBaseBody(), true));
    assertThat(body(pageId)).isEqualTo("메모\n동료가 고친 줄");
  }

  @Test
  void 본문을_읽은_뒤_넣기_전에_동료가_쓴_줄도_되돌린_뒤_남는다() {
    recording(pageId, utterances(2, 10));
    beforeMerge = () -> setBody(pageId, "메모\n동료 줄");
    long jobId = write(owner, pageId, null);
    assertThat(job(jobId).getBaseBody()).isEqualTo("메모");
    assertThat(body(pageId)).contains("동료 줄").contains("## 안건");

    minutes.undo(owner, pageId, jobId);

    // 기준본은 병합 뒤 본문이 아니라 우리가 만들어 보낸 본문 — 동료 줄은 기준본에 없어 지워지지 않는다.
    assertThat(sent.get(sent.size() - 1).base()).doesNotContain("동료 줄");
    assertThat(body(pageId)).isEqualTo("메모\n동료 줄");
  }

  @Test
  void 응답을_잃은_되돌리기는_본문을_보고_UNDONE_으로_마친다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    beforeMerge = () -> setBody(pageId, body(pageId) + "\n동료 줄");
    nextApply(true, new CollabUnavailableException("read timeout", null));

    MinutesState after = minutes.undo(owner, pageId, jobId);

    assertThat(job(jobId).getStatus()).isEqualTo("UNDONE");
    assertThat(job(jobId).getLeaseUntil()).isNull();
    assertThat(after.canUndo()).isFalse();
    assertThat(body(pageId)).isEqualTo("메모\n동료 줄");
  }

  @Test
  void 병합되지_않은_되돌리기_실패는_다시_되돌릴_수_있다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    nextApply(false, new CollabUnavailableException("down", null));

    assertThatThrownBy(() -> minutes.undo(owner, pageId, jobId))
        .isInstanceOf(CollabUnavailableException.class);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(minutes.state(owner, pageId).canUndo()).isTrue();
    minutes.undo(owner, pageId, jobId);
    assertThat(job(jobId).getStatus()).isEqualTo("UNDONE");
    assertThat(body(pageId)).isEqualTo("메모");
  }

  @Test
  void 되돌리는_동안_선점이_끝나_다른_되돌리기가_잡았어도_UNDONE_으로_적는다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    // 병합이 선점보다 오래 걸린 사이 다른 되돌리기가 새 선점을 잡은 것처럼 표식을 바꾼다.
    beforeMerge =
        () -> {
          expireLease(jobId);
          callInTenant(1L, () -> jobs.claimUndo(jobId, Duration.ofMinutes(5)));
          TenantContext.set(1L);
        };

    minutes.undo(owner, pageId, jobId);

    assertThat(job(jobId).getStatus()).isEqualTo("UNDONE");
    assertThat(minutes.state(owner, pageId).canUndo()).isFalse();
    // 다른 되돌리기의 선점은 남는다 — 그쪽 병합이 끝날 때까지 새 작업을 시작하지 않는다.
    assertThat(job(jobId).getLeaseUntil()).isNotNull();
    assertThatThrownBy(() -> minutes.start(owner, pageId, null))
        .isInstanceOfSatisfying(
            RecordingException.class,
            e -> assertThat(e.errors()).containsEntry("code", "MINUTES_UNDO_BUSY"));
  }

  @Test
  void 거절된_되돌리기는_그새_동료가_항목을_지웠어도_UNDONE_으로_보지_않는다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    // 병합 없이 충돌로 거절되고, 그사이 동료가 항목 줄만 지웠다 — 제목은 남아 있어 되돌린 것이 아니다.
    beforeMerge = () -> setBody(pageId, body(pageId).replaceAll("(?m)^- .*recordings.*$", ""));
    nextApply(false, new WikiConflictException(pageId));

    assertThatThrownBy(() -> minutes.undo(owner, pageId, jobId))
        .isInstanceOf(WikiConflictException.class);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(job(jobId).getLeaseUntil()).isNull();
  }

  @Test
  void 뽑은_뒤_기록이_실패하면_지금_선점으로_곧바로_실패로_끝낸다() {
    recording(pageId, utterances(2, 10));
    // renew 로 선점이 바뀐 뒤의 DB 오류 — 잡을 때의 표식으로 끝내려 하면 버려져 RUNNING 으로 남고 AI 를 다시 부른다.
    doThrow(new DataAccessResourceFailureException("db"))
        .when(jobs)
        .markGenerated(anyLong(), anyString());

    long jobId = write(owner, pageId, null);

    assertThat(job(jobId).getStatus()).isEqualTo("FAILED");
    assertThat(job(jobId).getErrorCode()).isEqualTo("INTERNAL_ERROR");
    assertThat(job(jobId).getLeaseUntil()).isNull();
    verify(agent, times(1)).extract(anyString(), anyString(), anyList(), any());
    assertThat(sent).isEmpty();
    assertThat(body(pageId)).isEqualTo("메모");
  }

  @Test
  void 본문에_넣은_뒤_기록이_실패하면_선점만_놓고_재개가_같은_본문으로_APPLIED_를_마친다() {
    recording(pageId, utterances(2, 10));
    doThrow(new DataAccessResourceFailureException("db"))
        .doCallRealMethod()
        .when(jobs)
        .markApplied(anyLong());

    long jobId = write(owner, pageId, null);

    // 본문에는 들어갔다 — FAILED 로 끝내면 되돌릴 수 없으니 넣기 단계에 둔 채 선점만 놓는다.
    assertThat(job(jobId).getStatus()).isEqualTo("GENERATED");
    assertThat(job(jobId).getLeaseUntil()).isNull();
    assertThat(body(pageId)).contains("## 안건");
    String base = job(jobId).getBaseBody();
    String next = job(jobId).getNewBody();

    advance(jobId);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    verify(agent, times(1)).extract(anyString(), anyString(), anyList(), any());
    // 본문에 이미 이 작업의 항목이 있어 다시 보내지 않는다 — 회의록이 겹치지 않는다.
    assertThat(sent).containsExactly(new Sent(base, next, false));
    assertThat(body(pageId).split("## 안건", -1)).hasSize(2);
    assertThat(minutes.state(owner, pageId).canUndo()).isTrue();
  }

  // ── 도우미 ──────────────────────────────────────────────────────────────

  /**
   * 줄 단위 3-way 병합 흉내 — 기준본에 있고 새 본문에 없는 줄은 지금 본문에서 빼고, 새 본문에만 있는 줄은 지금 본문 끝에 더한다. 빈 줄은 비교하지 않고 남은 빈
   * 줄은 정리한다.
   */
  private static String merge(String base, String current, String next) {
    Set<String> baseLines = nonBlank(base);
    Set<String> nextLines = nonBlank(next);
    List<String> out = new ArrayList<>();
    for (String line : current.split("\n", -1)) {
      if (!line.isBlank() && baseLines.contains(line) && !nextLines.contains(line)) {
        continue;
      }
      out.add(line);
    }
    for (String line : next.split("\n", -1)) {
      if (!line.isBlank() && !baseLines.contains(line) && !out.contains(line)) {
        out.add(line);
      }
    }
    List<String> tidy = new ArrayList<>();
    for (String line : out) {
      if (line.isBlank() && (tidy.isEmpty() || tidy.get(tidy.size() - 1).isBlank())) {
        continue;
      }
      tidy.add(line);
    }
    return String.join("\n", tidy).strip();
  }

  private static Set<String> nonBlank(String body) {
    Set<String> out = new LinkedHashSet<>();
    for (String line : body.split("\n", -1)) {
      if (!line.isBlank()) {
        out.add(line);
      }
    }
    return out;
  }

  /** 동기화 서버가 본문을 저장한 것처럼 쓰고 판을 올린다. */
  private int save(long page, String body) {
    int version =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .update(WIKI_PAGE)
                    .set(WIKI_PAGE.BODY, body)
                    .set(WIKI_PAGE.VERSION, WIKI_PAGE.VERSION.plus(1))
                    .where(WIKI_PAGE.ID.eq(page))
                    .returning(WIKI_PAGE.VERSION)
                    .fetchSingle()
                    .getVersion());
    TenantContext.set(1L);
    return version;
  }

  /** 미룬 넣기를 지금 다시 잡을 수 있게 선점을 지난 시각으로 돌린다. */
  private void expireLease(long jobId) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_MINUTES_JOB)
                .set(WIKI_MINUTES_JOB.LEASE_UNTIL, OffsetDateTime.now().minusMinutes(1))
                .where(WIKI_MINUTES_JOB.ID.eq(jobId))
                .execute());
    TenantContext.set(1L);
  }

  // ── 넣기·되돌리기가 동기화 서버를 거치는 동안의 권한 거절(WP-3524) ──

  /** 저장 확정이 권한 상실로 거절된 것처럼 — 그사이 {@code meanwhile} 을 커밋한다. */
  private void rejectApply(Runnable meanwhile, RuntimeException error) {
    clearInvocations(collab);
    doAnswer(
            inv -> {
              meanwhile.run();
              TenantContext.set(1L);
              throw error;
            })
        .when(collab)
        .applyMarkdown(
            anyLong(),
            anyLong(),
            any(),
            anyString(),
            anyLong(),
            anyString(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            any());
  }

  private void verifyApplyCount(int count) {
    verify(collab, times(count))
        .applyMarkdown(
            anyLong(),
            anyLong(),
            any(),
            anyString(),
            anyLong(),
            anyString(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            anyBoolean(),
            any());
  }

  @Test
  void 넣는_도중_노트_공간에서_빠지면_FORBIDDEN_으로_끝내고_다시_보내지_않는다() {
    recording(pageId, utterances(2, 10));
    rejectApply(
        () -> spaceService.removeMember(owner, spaceId, colleague),
        new WikiEditPermissionLostException());

    long jobId = write(colleague, pageId, null);

    assertThat(job(jobId).getStatus()).isEqualTo("FAILED");
    assertThat(job(jobId).getErrorCode()).isEqualTo("FORBIDDEN");
    assertThat(body(pageId)).isEqualTo("메모");
    verifyApplyCount(1);
  }

  @Test
  void 넣는_도중_보기_전용이_되면_FORBIDDEN_으로_끝낸다() {
    recording(pageId, utterances(2, 10));
    rejectApply(
        () -> spaceService.changeRole(owner, spaceId, colleague, "VIEWER"),
        new WikiEditPermissionLostException());

    long jobId = write(colleague, pageId, null);

    assertThat(job(jobId).getStatus()).isEqualTo("FAILED");
    assertThat(job(jobId).getErrorCode()).isEqualTo("FORBIDDEN");
    verifyApplyCount(1);
  }

  /** 409 는 본문 충돌이 아니다 — 곧바로 되풀이해 CONFLICT 로 끝내지 않고 잠시 뒤 넣기만 다시 한다. */
  @Test
  void 권한이_바뀌는_중이면_실패로_끝내지_않고_넣기를_미룬다() {
    recording(pageId, utterances(2, 10));
    rejectApply(() -> {}, new WikiAccessChangingException());

    long jobId = write(owner, pageId, null);

    assertThat(job(jobId).getStatus()).isEqualTo("GENERATED");
    assertThat(body(pageId)).isEqualTo("메모");
    verifyApplyCount(1);
  }

  @Test
  void 되돌리는_도중_권한을_잃으면_권한_오류를_내고_되돌린_것으로_적지_않는다() {
    recording(pageId, utterances(2, 10));
    spaceService.addMember(owner, spaceId, human(), "EDITOR");
    long jobId = write(colleague, pageId, null);
    String inserted = body(pageId);
    rejectApply(
        () -> spaceService.changeRole(owner, spaceId, colleague, "VIEWER"),
        new WikiEditPermissionLostException());

    assertThatThrownBy(() -> minutes.undo(colleague, pageId, jobId))
        .isInstanceOf(WikiForbiddenException.class);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(body(pageId)).isEqualTo(inserted);
    verifyApplyCount(1);
  }

  @Test
  void 되돌리는_도중_권한이_바뀌는_중이면_409를_내고_선점을_풀어_다시_할_수_있다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    String inserted = body(pageId);
    rejectApply(() -> {}, new WikiAccessChangingException());

    assertThatThrownBy(() -> minutes.undo(owner, pageId, jobId))
        .isInstanceOf(WikiAccessChangingException.class);

    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(body(pageId)).isEqualTo(inserted);
    assertThat(minutes.state(owner, pageId).canUndo()).isTrue();
    verifyApplyCount(1);
  }
}
