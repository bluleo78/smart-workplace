package com.workplace.wiki.recording.minutes;

import static com.workplace.jooq.Tables.WIKI_MINUTES_JOB;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.atLeast;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.service.AssistantResolution;
import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.calendar.dto.NoteKey;
import com.workplace.calendar.repository.CalendarEventNoteRepository;
import com.workplace.calendar.service.CalendarEventService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.recording.dto.MinutesState;
import com.workplace.wiki.recording.dto.MinutesStatus;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.repository.WikiPageRepository;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;

/**
 * 회의록 작업(WP-3233) — 동기화 서버가 꺼진 설치(본문을 바로 저장하고 AI 사유 판을 남긴다)에서 작성·되돌리기·재료 고르기를 본다. 3-way 병합이 필요한
 * 경우(동료가 그사이 쓴 글)는 {@link MinutesServiceCollabTest} 가 본다.
 */
class MinutesServiceTest extends MinutesServiceTestBase {

  private static final OffsetDateTime AT = OffsetDateTime.parse("2026-12-22T15:10:00+09:00");

  @Autowired MockMvc mvc;
  @Autowired JwtTokenProvider jwt;
  @Autowired CalendarEventService eventService;
  @Autowired CalendarEventNoteRepository noteLinks;
  @Autowired MinutesJobRepository jobs;
  @Autowired WikiPageRepository pages;

  @Test
  void 작성하면_본문에_들어가고_직전_판이_남는다() {
    recording(pageId, utterances(3, 10));
    TenantContext.set(1L);
    MinutesState started = minutes.start(owner, pageId, null);
    assertThat(started.status()).isEqualTo(MinutesStatus.RUNNING);
    assertThat(started.requestedBy()).isEqualTo(owner);

    advance(started.jobId());

    assertThat(job(started.jobId()).getStatus()).isEqualTo("APPLIED");
    String body = body(pageId);
    assertThat(body).startsWith("메모\n\n").contains("## 안건\n\n- 안건 1 [▶ 0:01](/wiki/recordings/");
    assertThat(body).contains("## 할 일\n\n- 할 일 3 · 김하나 [▶ 0:03]");
    assertThat(aiRevisions(pageId)).isEqualTo(1);
    MinutesState state = minutes.state(owner, pageId);
    assertThat(state.status()).isEqualTo(MinutesStatus.APPLIED);
    assertThat(state.hasMinutes()).isTrue();
    assertThat(state.canAdd()).isFalse();
    assertThat(state.canUndo()).isTrue();
    assertThat(minutes.state(colleague, pageId).canUndo()).isFalse();
  }

  @Test
  void 긴_전문의_마지막_발화도_전달된다() {
    recording(pageId, utterances(300, 300));
    write(owner, pageId, null);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<NumberedUtterance>> parts = ArgumentCaptor.forClass(List.class);
    verify(agent, atLeast(5)).extract(anyString(), anyString(), parts.capture(), any());
    List<Integer> sent = new ArrayList<>();
    for (List<NumberedUtterance> part : parts.getAllValues()) {
      int chars = part.stream().mapToInt(u -> u.text().length()).sum();
      assertThat(chars).isLessThanOrEqualTo(MinutesService.PART_CHARS);
      part.forEach(u -> sent.add(u.n()));
    }
    // 모든 발화가 한 번씩, 겹치지 않고 순서대로 — 마지막 300번도 어느 한 호출에 있다.
    assertThat(sent).hasSize(300).doesNotHaveDuplicates().endsWith(300).isSorted();
    verify(agent, times(1)).merge(anyString(), anyString(), anyList(), any());
    assertThat(body(pageId)).contains("할 일 300");
  }

  @Test
  void 긴_전문의_한_부분이_실패하면_FAILED_이고_본문은_그대로() {
    recording(pageId, utterances(300, 300));
    int[] calls = {0};
    when(agent.extract(anyString(), anyString(), anyList(), any()))
        .thenAnswer(
            inv -> {
              if (++calls[0] == 3) {
                throw new ResourceAccessException("끊김");
              }
              return defaultItems(inv.getArgument(2));
            });
    long jobId = write(owner, pageId, null);
    assertThat(job(jobId).getStatus()).isEqualTo("FAILED");
    assertThat(job(jobId).getErrorCode()).isEqualTo("AI_FAILED");
    assertThat(body(pageId)).isEqualTo("메모");
    verify(agent, never()).merge(anyString(), anyString(), anyList(), any());
  }

  @Test
  void 동시에_누르면_작업은_하나() throws Exception {
    recording(pageId, utterances(3, 10));
    ExecutorService pool = Executors.newFixedThreadPool(2);
    CountDownLatch go = new CountDownLatch(1);
    try {
      List<Future<Long>> results = new ArrayList<>();
      for (long caller : List.of(owner, colleague)) {
        results.add(
            pool.submit(
                () -> {
                  TenantContext.set(1L);
                  try {
                    go.await();
                    return minutes.start(caller, pageId, null).jobId();
                  } finally {
                    TenantContext.clear();
                  }
                }));
      }
      go.countDown();
      long a = results.get(0).get();
      long b = results.get(1).get();
      assertThat(a).isEqualTo(b);
      assertThat(jobCount(pageId)).isEqualTo(1);
      advance(a);
      advance(a);
      verify(agent, times(1)).extract(anyString(), anyString(), anyList(), any());
    } finally {
      pool.shutdownNow();
    }
  }

  @Test
  void 작성_중_녹음을_지우면_그_근거를_뺀다() {
    long first = recording(pageId, utterances(2, 10));
    long second = recording(pageId, utterances(2, 10));
    when(agent.extract(anyString(), anyString(), anyList(), any()))
        .thenAnswer(
            inv -> {
              deleteRecording(first);
              // 1·2 번은 첫 녹음, 3·4 번은 둘째 녹음의 발화다.
              return List.of(
                  new AgentItem("agenda", "첫 녹음만", null, null, List.of(1)),
                  new AgentItem("decision", "둘 다", null, null, List.of(2, 3)));
            });
    long jobId = write(owner, pageId, null);
    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(body(pageId))
        .doesNotContain("첫 녹음만")
        .contains("- 둘 다 [▶ 0:01](/wiki/recordings/" + second + "?t=1)\n")
        .doesNotContain("/wiki/recordings/" + first);
  }

  @Test
  void 작성_중_모든_근거의_녹음을_지우면_NO_CONTENT() {
    long only = recording(pageId, utterances(2, 10));
    when(agent.extract(anyString(), anyString(), anyList(), any()))
        .thenAnswer(
            inv -> {
              deleteRecording(only);
              return defaultItems(inv.getArgument(2));
            });
    long jobId = write(owner, pageId, null);
    assertThat(job(jobId).getStatus()).isEqualTo("FAILED");
    assertThat(job(jobId).getErrorCode()).isEqualTo("NO_CONTENT");
    assertThat(body(pageId)).isEqualTo("메모");
  }

  @Test
  void 작성_중_노트를_지우면_조용히_끝난다() {
    recording(pageId, utterances(2, 10));
    when(agent.extract(anyString(), anyString(), anyList(), any()))
        .thenAnswer(
            inv -> {
              TenantContext.set(1L);
              pageService.delete(owner, pageId);
              return defaultItems(inv.getArgument(2));
            });
    TenantContext.set(1L);
    long jobId = minutes.start(owner, pageId, null).jobId();
    advance(jobId);
    assertThat(job(jobId)).isNull();
  }

  @Test
  void 작성_중_편집_권한을_잃으면_본문을_바꾸지_않는다() {
    recording(pageId, utterances(2, 10));
    when(agent.extract(anyString(), anyString(), anyList(), any()))
        .thenAnswer(
            inv -> {
              TenantContext.set(1L);
              spaceService.changeRole(owner, spaceId, colleague, "VIEWER");
              return defaultItems(inv.getArgument(2));
            });
    long jobId = write(colleague, pageId, null);
    assertThat(job(jobId).getStatus()).isEqualTo("FAILED");
    assertThat(job(jobId).getErrorCode()).isEqualTo("FORBIDDEN");
    assertThat(body(pageId)).isEqualTo("메모");
    assertThat(aiRevisions(pageId)).isZero();
  }

  @Test
  void 작성_중_볼_수_없는_공간으로_옮겨지면_본문을_바꾸지_않는다() {
    recording(pageId, utterances(2, 10));
    long hidden = spaceService.createTeamSpace(owner, "숨은-" + UUID.randomUUID()).id();
    when(agent.extract(anyString(), anyString(), anyList(), any()))
        .thenAnswer(
            inv -> {
              TenantContext.set(1L);
              pageService.move(owner, pageId, new MovePageRequest(null, 0, hidden));
              return defaultItems(inv.getArgument(2));
            });
    long jobId = write(colleague, pageId, null);
    assertThat(job(jobId).getStatus()).isEqualTo("FAILED");
    assertThat(job(jobId).getErrorCode()).isEqualTo("FORBIDDEN");
    assertThat(body(pageId)).isEqualTo("메모");
    assertThat(aiRevisions(pageId)).isZero();
  }

  @Test
  void 되돌리기도_판을_남긴다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    assertThat(body(pageId)).contains("## 안건");
    MinutesState after = minutes.undo(owner, pageId, jobId);
    assertThat(after.status()).isEqualTo(MinutesStatus.UNDONE);
    assertThat(after.canUndo()).isFalse();
    assertThat(body(pageId)).isEqualTo("메모");
    assertThat(aiRevisions(pageId)).isEqualTo(2);
  }

  @Test
  void 빈_노트에_쓴_회의록도_되돌린다() {
    long empty = page("");
    recording(empty, utterances(2, 10));
    long jobId = write(owner, empty, null);
    assertThat(body(empty)).startsWith("## 안건");
    minutes.undo(owner, empty, jobId);
    assertThat(body(empty)).isEmpty();
  }

  @Test
  void 누른_사람만_되돌린다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    assertThatThrownBy(() -> minutes.undo(colleague, pageId, jobId))
        .isInstanceOfSatisfying(
            RecordingException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.FORBIDDEN));
    assertThat(body(pageId)).contains("## 안건");
  }

  @Test
  void 두_번_되돌리면_409() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    minutes.undo(owner, pageId, jobId);
    assertThatThrownBy(() -> minutes.undo(owner, pageId, jobId))
        .isInstanceOfSatisfying(
            RecordingException.class,
            e -> {
              assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT);
              assertThat(e.errors()).containsEntry("code", "MINUTES_NOT_UNDOABLE");
            });
  }

  @Test
  void 앞의_틀에서_근거로_쓴_녹음은_빈_틀을_채울_때_다시_쓰지_않는다() {
    long first = recording(pageId, utterances(2, 10));
    write(owner, pageId, null);
    // 사람이 회의록 아래에 빈 틀을 새로 붙였다 — 마지막 틀이 비어 「회의록 있음」 이 아니다.
    setBody(pageId, body(pageId) + "\n\n## 안건\n\n## 결정\n\n## 할 일\n");
    long second = recording(pageId, utterances(2, 10));

    long jobId = write(owner, pageId, null);

    assertThat(job(jobId).getRecordingIds()).containsExactly(second).doesNotContain(first);
    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
  }

  @Test
  void 노트_본문은_상한까지만_첫_부분과_합치기에만_싣는다() {
    setBody(pageId, "메모" + "가".repeat(MinutesService.NOTES_CHARS + 5_000));
    recording(pageId, utterances(300, 300));

    write(owner, pageId, null);

    ArgumentCaptor<String> notes = ArgumentCaptor.forClass(String.class);
    verify(agent, atLeast(2)).extract(anyString(), notes.capture(), anyList(), any());
    assertThat(notes.getAllValues().get(0)).hasSize(MinutesService.NOTES_CHARS).startsWith("메모");
    assertThat(notes.getAllValues().subList(1, notes.getAllValues().size()))
        .allMatch(String::isEmpty);
    ArgumentCaptor<String> mergeNotes = ArgumentCaptor.forClass(String.class);
    verify(agent).merge(anyString(), mergeNotes.capture(), anyList(), any());
    assertThat(mergeNotes.getValue()).hasSize(MinutesService.NOTES_CHARS);
  }

  @Test
  void 되돌리는_중에는_새_작업을_시작하지_않고_되돌리기도_보이지_않는다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    recording(pageId, utterances(2, 10));
    // 거꾸로 넣기가 도는 중(APPLIED 행에 살아 있는 선점).
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_MINUTES_JOB)
                .set(WIKI_MINUTES_JOB.LEASE_UNTIL, OffsetDateTime.now().plusMinutes(5))
                .where(WIKI_MINUTES_JOB.ID.eq(jobId))
                .execute());
    TenantContext.set(1L);

    assertThatThrownBy(() -> minutes.start(owner, pageId, "ADD"))
        .isInstanceOfSatisfying(
            RecordingException.class,
            e -> {
              assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT);
              assertThat(e.errors()).containsEntry("code", "MINUTES_UNDO_BUSY");
            });
    assertThat(jobCount(pageId)).isEqualTo(1);
    assertThat(minutes.state(owner, pageId).canUndo()).isFalse();
  }

  @Test
  void 되돌리기가_노트를_잡고_있으면_새로_추가는_기다렸다가_막힌다() throws Exception {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    recording(pageId, AT, true, utterances(2, 10));
    ExecutorService pool = Executors.newFixedThreadPool(2);
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    try {
      // 되돌리기 트랜잭션이 노트를 잠그고 선점을 건 채 아직 커밋하지 않았다.
      Future<?> undoing =
          pool.submit(
              () ->
                  callInTenant(
                      1L,
                      () -> {
                        pages.lockSpaceId(pageId);
                        assertThat(jobs.claimUndo(jobId, Duration.ofMinutes(5))).isPresent();
                        locked.countDown();
                        await(release);
                        return null;
                      }));
      assertThat(locked.await(30, TimeUnit.SECONDS)).isTrue();
      Future<MinutesState> starting =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  return minutes.start(owner, pageId, "ADD");
                } finally {
                  TenantContext.clear();
                }
              });
      // 노트 잠금을 기다린다 — 커밋 안 된 선점을 못 본 채 새 작업을 만들지 않는다.
      Thread.sleep(500);
      assertThat(starting.isDone()).isFalse();
      release.countDown();
      undoing.get(30, TimeUnit.SECONDS);
      assertThatThrownBy(() -> starting.get(30, TimeUnit.SECONDS))
          .cause()
          .isInstanceOfSatisfying(
              RecordingException.class,
              e -> assertThat(e.errors()).containsEntry("code", "MINUTES_UNDO_BUSY"));
      assertThat(jobCount(pageId)).isEqualTo(1);
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
  }

  @Test
  void 새로_추가가_노트를_잡고_있으면_되돌리기는_기다렸다가_막힌다() throws Exception {
    long rec = recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    String body = body(pageId);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    try {
      // 「새로 추가」 시작 트랜잭션이 노트를 잠그고 새 작업을 만든 채 아직 커밋하지 않았다.
      Future<?> starting =
          pool.submit(
              () ->
                  callInTenant(
                      1L,
                      () -> {
                        pages.lockSpaceId(pageId);
                        assertThat(
                                jobs.insertRunning(
                                    pageId, owner, MinutesBody.Mode.ADD, List.of(rec)))
                            .isPresent();
                        locked.countDown();
                        await(release);
                        return null;
                      }));
      assertThat(locked.await(30, TimeUnit.SECONDS)).isTrue();
      Future<MinutesState> undoing =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  return minutes.undo(owner, pageId, jobId);
                } finally {
                  TenantContext.clear();
                }
              });
      // 노트 잠금을 기다린다 — 커밋 안 된 새 작업을 못 본 채 넣은 회의록을 빼지 않는다.
      Thread.sleep(500);
      assertThat(undoing.isDone()).isFalse();
      release.countDown();
      starting.get(30, TimeUnit.SECONDS);
      assertThatThrownBy(() -> undoing.get(30, TimeUnit.SECONDS))
          .cause()
          .isInstanceOfSatisfying(
              RecordingException.class,
              e -> assertThat(e.errors()).containsEntry("code", "MINUTES_NOT_UNDOABLE"));
      assertThat(body(pageId)).isEqualTo(body);
      assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
  }

  /** 테스트 스레드에서 latch 를 기다린다(검사 예외를 풀어 람다 안에서 쓴다). */
  private static void await(CountDownLatch latch) {
    try {
      if (!latch.await(30, TimeUnit.SECONDS)) {
        throw new IllegalStateException("기다림이 끝나지 않았습니다");
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException(e);
    }
  }

  @Test
  void 최근_작업이_아니면_되돌릴_수_없다() {
    recording(pageId, utterances(2, 10));
    long first = write(owner, pageId, null);
    long replaced = write(owner, pageId, "REPLACE");
    assertThat(job(replaced).getStatus()).isEqualTo("APPLIED");
    String body = body(pageId);

    // 뒤에 바꾼 작업이 있으면 옛 작업은 APPLIED 여도 되돌리지 않는다 — 상태 응답의 canUndo 와 같은 규칙.
    assertThatThrownBy(() -> minutes.undo(owner, pageId, first))
        .isInstanceOfSatisfying(
            RecordingException.class,
            e -> {
              assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT);
              assertThat(e.errors()).containsEntry("code", "MINUTES_NOT_UNDOABLE");
            });
    assertThat(body(pageId)).isEqualTo(body);
    assertThat(job(first).getLeaseUntil()).isNull();
  }

  @Test
  void 넣은_뒤_새로_추가가_실패해도_넣은_회의록을_되돌린다() {
    recording(pageId, utterances(2, 10));
    long applied = write(owner, pageId, null);
    recording(pageId, AT, true, utterances(2, 10));
    // 「새로 추가」 가 본문을 바꾸지 않고 실패한다(뽑은 항목 없음 → NO_CONTENT).
    doReturn(List.of()).when(agent).extract(anyString(), anyString(), anyList(), any());
    long failed = write(owner, pageId, "ADD");
    assertThat(job(failed).getStatus()).isEqualTo("FAILED");

    // 상태는 가장 최근 작업(실패)을 보이되, 되돌릴 작업으로 넣은 회의록을 가리킨다.
    MinutesState s = minutes.state(owner, pageId);
    assertThat(s.jobId()).isEqualTo(failed);
    assertThat(s.status()).isEqualTo(MinutesStatus.FAILED);
    assertThat(s.canUndo()).isTrue();
    assertThat(s.undoJobId()).isEqualTo(applied);
    assertThat(minutes.state(colleague, pageId).undoJobId()).isNull();

    MinutesState after = minutes.undo(owner, pageId, applied);
    assertThat(job(applied).getStatus()).isEqualTo("UNDONE");
    assertThat(body(pageId)).isEqualTo("메모");
    assertThat(after.canUndo()).isFalse();
    assertThat(after.undoJobId()).isNull();
  }

  @Test
  void 넣은_뒤_기록에_실패해_다시_잡아도_회의록을_두_번_넣지_않는다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    String applied = body(pageId);
    assertThat(job(jobId).getNewBody()).isEqualTo(applied);
    // 본문에는 넣었지만 APPLIED 기록이 실패해 선점만 놓인 상태(GENERATED·두 본문 남음)로 되돌린다.
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_MINUTES_JOB)
                .set(WIKI_MINUTES_JOB.STATUS, "GENERATED")
                .setNull(WIKI_MINUTES_JOB.FINISHED_AT)
                .setNull(WIKI_MINUTES_JOB.LEASE_UNTIL)
                .set(WIKI_MINUTES_JOB.ATTEMPTS, 1)
                .where(WIKI_MINUTES_JOB.ID.eq(jobId))
                .execute());
    TenantContext.set(1L);

    advance(jobId);

    // 지금 본문이 이미 만든 본문이라 다시 조립해 붙이지 않고 넣은 것으로 마친다.
    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(body(pageId)).isEqualTo(applied);
    assertThat(aiRevisions(pageId)).isEqualTo(1);
    assertThat(minutes.state(owner, pageId).canUndo()).isTrue();
    verify(agent, times(1)).extract(anyString(), anyString(), anyList(), any());
  }

  @Test
  void 넣은_뒤_기록에_실패하고_동료가_고친_뒤_다시_잡아도_회의록을_두_번_넣지_않는다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    String applied = body(pageId);
    // 본문에는 넣었지만 APPLIED 기록이 실패해 선점만 놓인 상태로 되돌리고, 다시 잡기 전에 동료가 한 줄 더한다.
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_MINUTES_JOB)
                .set(WIKI_MINUTES_JOB.STATUS, "GENERATED")
                .setNull(WIKI_MINUTES_JOB.FINISHED_AT)
                .setNull(WIKI_MINUTES_JOB.LEASE_UNTIL)
                .set(WIKI_MINUTES_JOB.ATTEMPTS, 1)
                .where(WIKI_MINUTES_JOB.ID.eq(jobId))
                .execute());
    TenantContext.set(1L);
    setBody(pageId, applied + "\n\n동료 줄");

    advance(jobId);

    // 지금 본문이 만든 본문과 달라도 이 작업의 항목 줄이 이미 있으니 다시 조립해 붙이지 않는다.
    assertThat(job(jobId).getStatus()).isEqualTo("APPLIED");
    assertThat(body(pageId)).isEqualTo(applied + "\n\n동료 줄");
    assertThat(aiRevisions(pageId)).isEqualTo(1);
    assertThat(minutes.state(owner, pageId).canUndo()).isTrue();
  }

  @Test
  void 바꾸기는_다시_뽑는_녹음의_항목만_지우고_못_쓰게_된_녹음의_항목은_남긴다() {
    long kept = recording(pageId, utterances(2, 10));
    long gone = recording(pageId, AT, true, utterances(2, 10));
    write(owner, pageId, null);
    String before = body(pageId);
    assertThat(before).contains("/wiki/recordings/" + gone + "?");
    // 두 번째 녹음을 지운다 — 바꾸기는 첫 녹음만 다시 뽑는다.
    deleteRecording(gone);

    long replaced = write(owner, pageId, "REPLACE");

    assertThat(job(replaced).getRecordingIds()).containsExactly(kept);
    assertThat(job(replaced).getStatus()).isEqualTo("APPLIED");
    // 다시 뽑지 않은 녹음의 항목은 그대로 남는다(조용히 사라지지 않는다).
    for (String line : before.split("\n")) {
      if (line.contains("/wiki/recordings/" + gone + "?")) {
        assertThat(body(pageId)).contains(line);
      }
    }
  }

  @Test
  void 긴_전문에서_뽑은_항목이_하나도_없으면_합치지_않고_NO_CONTENT() {
    recording(pageId, utterances(300, 300));
    doReturn(List.of()).when(agent).extract(anyString(), anyString(), anyList(), any());

    long jobId = write(owner, pageId, null);

    assertThat(job(jobId).getStatus()).isEqualTo("FAILED");
    assertThat(job(jobId).getErrorCode()).isEqualTo("NO_CONTENT");
    verify(agent, atLeast(2)).extract(anyString(), anyString(), anyList(), any());
    verify(agent, never()).merge(anyString(), anyString(), anyList(), any());
    assertThat(body(pageId)).isEqualTo("메모");
  }

  @Test
  void 칠_일이_지나면_본문을_비우고_되돌릴_수_없다() {
    recording(pageId, utterances(2, 10));
    long jobId = write(owner, pageId, null);
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(com.workplace.jooq.Tables.WIKI_MINUTES_JOB)
                .set(
                    com.workplace.jooq.Tables.WIKI_MINUTES_JOB.FINISHED_AT,
                    OffsetDateTime.now().minusDays(8))
                .where(com.workplace.jooq.Tables.WIKI_MINUTES_JOB.ID.eq(jobId))
                .execute());
    assertThat(callInTenant(1L, () -> minutes.clearExpired())).isGreaterThanOrEqualTo(1);
    TenantContext.set(1L);
    assertThat(job(jobId).getNewBody()).isNull();
    assertThat(job(jobId).getItems()).isNull();
    assertThat(job(jobId).getFactLines()).isNotNull();
    assertThat(minutes.state(owner, pageId).canUndo()).isFalse();
    assertThatThrownBy(() -> minutes.undo(owner, pageId, jobId))
        .isInstanceOfSatisfying(
            RecordingException.class,
            e -> assertThat(e.errors()).containsEntry("code", "MINUTES_UNDO_EXPIRED"));
  }

  @Test
  void 확인되지_않은_시각은_일시에_없다() {
    recording(pageId, utterances(2, 10));
    write(owner, pageId, null);
    assertThat(body(pageId)).contains("## 안건").doesNotContain("일시");
  }

  @Test
  void 일정이_여럿이면_녹음_시각과_겹치는_것() {
    // 둘 다 이어졌고 녹음(15:10, 확인한 시각)은 첫 일정과만 겹친다 — 첫 일정의 값을 쓴다.
    long both = page("");
    linkEvent(both, AT.minusMinutes(10), AT.plusMinutes(50), "3층 회의실");
    linkEvent(both, AT.plusHours(3), AT.plusHours(4), "1층 로비");
    recording(both, AT, true, utterances(2, 10));
    write(owner, both, null);
    assertThat(body(both))
        .contains("- 일시: 12월 22일 (화) 15:00–16:00\n- 장소: 3층 회의실\n")
        .doesNotContain("1층 로비");

    // 둘 다 겹치지 않으면(올린 시각뿐) 일정 정보를 쓰지 않는다.
    long none = page("");
    linkEvent(none, AT.minusMinutes(10), AT.plusMinutes(50), "3층 회의실");
    linkEvent(none, AT.plusHours(3), AT.plusHours(4), "1층 로비");
    recording(none, utterances(2, 10));
    write(owner, none, null);
    assertThat(body(none)).doesNotContain("장소").doesNotContain("일시");

    // 일정이 하나뿐이면 녹음 시각과 겹치지 않아도 그대로 쓴다.
    long single = page("");
    linkEvent(single, AT.plusHours(3), AT.plusHours(4), "1층 로비");
    recording(single, utterances(2, 10));
    write(owner, single, null);
    assertThat(body(single)).contains("- 일시: 12월 22일 (화) 18:10–19:10\n- 장소: 1층 로비\n");
  }

  @Test
  void 이름을_붙인_화자는_이름으로_보낸다() {
    long rec = recording(pageId, AT, true, utterances(2, 10));
    nameSpeaker(rec, 1, "김하나");
    write(owner, pageId, null);
    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<NumberedUtterance>> part = ArgumentCaptor.forClass(List.class);
    verify(agent).extract(anyString(), anyString(), part.capture(), any());
    assertThat(part.getValue())
        .extracting(NumberedUtterance::speaker)
        .containsExactly("김하나", "화자 2");
    // 일정이 없으면 확인한 녹음 시각과 이름을 붙인 화자만 사실 줄에 쓴다.
    assertThat(body(pageId)).contains("- 일시: 12월 22일 (화) 15:10\n- 참석: 김하나\n");
  }

  @Test
  void 한도_대기면_FAILED_와_한도_문구() {
    recording(pageId, utterances(2, 10));
    // ① ai-agent 가 사용 한도로 실패했다(503 PROVIDER_LIMIT).
    when(agent.extract(anyString(), anyString(), anyList(), any()))
        .thenThrow(
            HttpServerErrorException.create(
                HttpStatus.SERVICE_UNAVAILABLE,
                "limit",
                HttpHeaders.EMPTY,
                "{\"reason\":\"PROVIDER_LIMIT\"}".getBytes(StandardCharsets.UTF_8),
                StandardCharsets.UTF_8));
    long first = write(owner, pageId, null);
    assertThat(job(first).getStatus()).isEqualTo("FAILED");
    assertThat(job(first).getErrorCode()).isEqualTo("ASSISTANT_LIMIT");
    assertThat(minutes.state(owner, pageId).errorMessage()).startsWith("사용 한도에 걸렸습니다");

    // ② 진행할 때 비서가 한도 대기 중이다 — AI 를 부르지 않고 실패하고, 풀리는 시각을 문구에 싣는다.
    long other = page("");
    recording(other, utterances(2, 10));
    TenantContext.set(1L);
    long second = minutes.start(owner, other, null).jobId();
    doReturn(AssistantResolution.waiting(1L, Instant.now().plusSeconds(3600)))
        .when(assistantResolver)
        .resolution(owner);
    advance(second);
    assertThat(job(second).getErrorCode()).isEqualTo("ASSISTANT_LIMIT");
    assertThat(minutes.state(owner, other).errorMessage())
        .startsWith("사용 한도에 걸렸습니다(")
        .contains("이후 다시 시도해 주세요");
    verify(agent, times(1)).extract(anyString(), anyString(), anyList(), any());
  }

  @Test
  void 새로_추가와_바꾸기가_고르는_녹음() {
    long a = recording(pageId, utterances(2, 10));
    long firstJob = write(owner, pageId, null);
    assertThat(job(firstJob).getRecordingIds()).containsExactly(a);
    // 아직 쓰지 않은 녹음이 생기면 새로 추가할 수 있다.
    long b = recording(pageId, AT, true, utterances(2, 10));
    MinutesState s = minutes.state(owner, pageId);
    assertThat(s.hasMinutes()).isTrue();
    assertThat(s.canAdd()).isTrue();
    assertThatThrownBy(() -> minutes.start(owner, pageId, null))
        .isInstanceOfSatisfying(
            RecordingException.class,
            e ->
                assertThat(e.errors())
                    .containsEntry("code", "MINUTES_EXISTS")
                    .containsEntry("canAdd", "true"));

    long added = write(owner, pageId, "ADD");
    assertThat(job(added).getRecordingIds()).containsExactly(b);
    assertThat(body(pageId)).contains("## 회의록 · 12월 22일 15:10\n").contains("### 안건");

    long replaced = write(owner, pageId, "REPLACE");
    // 바꾸기는 마지막 틀(새로 추가한 것)의 녹음만 — 첫 녹음은 이미 앞 틀에 쓰였다.
    assertThat(job(replaced).getRecordingIds()).containsExactly(b);
    assertThat(job(replaced).getStatus()).isEqualTo("APPLIED");
  }

  @Test
  void HTTP_로_상태를_보고_작성한다() throws Exception {
    long fresh = page("");
    mvc.perform(get("/api/v1/wiki/pages/{id}/minutes", fresh).headers(auth(viewer)))
        .andExpect(status().isOk())
        .andExpect(content().string(org.hamcrest.Matchers.containsString("\"jobId\":null")));
    mvc.perform(post("/api/v1/wiki/pages/{id}/minutes", fresh).headers(auth(owner)))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("MINUTES_NO_RECORDINGS"));
    recording(fresh, utterances(2, 10));
    mvc.perform(post("/api/v1/wiki/pages/{id}/minutes", fresh).headers(auth(viewer)))
        .andExpect(status().isForbidden());
    mvc.perform(post("/api/v1/wiki/pages/{id}/minutes", fresh).headers(auth(owner)))
        .andExpect(status().isAccepted())
        .andExpect(jsonPath("$.status").value("RUNNING"));
    TenantContext.set(1L);
    advance(minutes.state(owner, fresh).jobId());
    mvc.perform(
            post("/api/v1/wiki/pages/{id}/minutes", fresh)
                .headers(auth(owner))
                .contentType("application/json")
                .content("{}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("MINUTES_EXISTS"))
        .andExpect(jsonPath("$.errors.canAdd").value("false"));
    mvc.perform(
            post("/api/v1/wiki/pages/{id}/minutes", fresh)
                .headers(auth(owner))
                .contentType("application/json")
                .content("{\"mode\":\"FILL\"}"))
        .andExpect(status().isBadRequest());
  }

  // ── 도우미 ──────────────────────────────────────────────────────────────

  private HttpHeaders auth(long userId) {
    HttpHeaders h = new HttpHeaders();
    h.add("Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L));
    return h;
  }

  /** 주인의 일정을 만들어 노트에 잇는다. */
  private void linkEvent(long page, OffsetDateTime start, OffsetDateTime end, String location) {
    TenantContext.set(1L);
    long eventId =
        eventService
            .create(
                owner,
                new CalendarEventRequest(
                    "주간 회의", null, start, end, false, location, null, null, null, List.of(), null),
                false)
            .id();
    callInTenant(
        1L,
        () -> {
          noteLinks.replace(new NoteKey(eventId, null), page, owner);
          return null;
        });
    TenantContext.set(1L);
  }
}
