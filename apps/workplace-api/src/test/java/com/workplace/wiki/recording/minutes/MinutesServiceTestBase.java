package com.workplace.wiki.recording.minutes;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.CALENDAR;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_MINUTES_JOB;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_RECORDING_SPEAKER;
import static com.workplace.jooq.Tables.WIKI_REVISION;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.tenant.TenantContext;
import com.workplace.jooq.tables.records.WikiMinutesJobRecord;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.recording.dto.MinutesState;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.engine.Utterance;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiSpaceService;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 회의록 작업 테스트 공용 시드(WP-3233) — 노트 주인(owner)·같은 공간 편집자(colleague)·보기만 하는 사람(viewer), 팀 공간과 노트, 비서 사양.
 * AI(MinutesAgentClient)는 목이고 기본으로 부분마다 첫 발화를 근거로 한 안건과 마지막 발화를 근거로 한 할 일을 돌려준다. 단계마다 커밋돼야 하므로
 * {@code @Transactional} 을 달지 않고 {@code @AfterEach} 에서 지운다.
 */
abstract class MinutesServiceTestBase extends ExternalClientMockedTestBase {

  protected static final AssistantSpec SPEC = new AssistantSpec(990_001L, "model", "low", 5, null);

  @Autowired protected MinutesService minutes;
  @Autowired protected MinutesAgentClient agent;
  @Autowired protected AssistantResolver assistantResolver;
  @Autowired protected WikiSpaceService spaceService;
  @Autowired protected WikiPageService pageService;
  @Autowired protected WikiRecordingRepository recordings;
  @Autowired protected RecordingPolicyRepository policies;

  private final List<Long> userIds = new ArrayList<>();
  protected long owner;
  protected long colleague;
  protected long viewer;
  protected long spaceId;
  protected long pageId;

  @BeforeEach
  void seedMinutes() {
    TenantContext.set(1L);
    owner = human();
    colleague = human();
    viewer = human();
    spaceId = spaceService.createTeamSpace(owner, "회의록-" + UUID.randomUUID()).id();
    spaceService.addMember(owner, spaceId, colleague, "EDITOR");
    spaceService.addMember(owner, spaceId, viewer, "VIEWER");
    pageId = page("메모");
    callInTenant(
        1L,
        () -> {
          policies.save(1L, new RecordingPolicy(true, 90));
          return null;
        });
    TenantContext.set(1L);
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(agent.extract(anyString(), anyString(), anyList(), any()))
        .thenAnswer(inv -> defaultItems(inv.getArgument(2)));
    when(agent.merge(anyString(), anyString(), anyList(), any()))
        .thenAnswer(inv -> inv.getArgument(2));
  }

  @AfterEach
  void cleanupMinutes() {
    cleanupInTenant(
        1L,
        () -> {
          policies.save(1L, new RecordingPolicy(false, 90));
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.OWNER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(CALENDAR_EVENT).where(CALENDAR_EVENT.OWNER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(CALENDAR).where(CALENDAR.OWNER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    userIds.clear();
    TenantContext.clear();
  }

  /** 부분마다 첫 발화의 안건 하나와 마지막 발화의 할 일 하나. */
  protected static List<AgentItem> defaultItems(List<NumberedUtterance> part) {
    if (part == null || part.isEmpty()) {
      return List.of(); // 스텁을 다시 걸 때 목이 빈 인자로 한 번 불린다.
    }
    int first = part.get(0).n();
    int last = part.get(part.size() - 1).n();
    return List.of(
        new AgentItem("agenda", "안건 " + first, null, null, List.of(first)),
        new AgentItem("todo", "할 일 " + last, "김하나", null, List.of(last)));
  }

  protected long human() {
    long id = withMembership(TestFixtures.createHuman(baseDsl));
    userIds.add(id);
    return id;
  }

  /** 본문을 직접 넣은 노트. */
  protected long page(String body) {
    TenantContext.set(1L);
    long id = pageService.create(owner, spaceId, new CreatePageRequest(null, "회의")).id();
    setBody(id, body);
    return id;
  }

  protected void setBody(long page, String body) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_PAGE)
                .set(WIKI_PAGE.BODY, body)
                .where(WIKI_PAGE.ID.eq(page))
                .execute());
    TenantContext.set(1L);
  }

  protected String body(long page) {
    String b =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(WIKI_PAGE.BODY)
                    .from(WIKI_PAGE)
                    .where(WIKI_PAGE.ID.eq(page))
                    .fetchOne(WIKI_PAGE.BODY));
    TenantContext.set(1L);
    return b;
  }

  /** 전문이 있는 준비된 녹음. */
  protected long recording(
      long page, OffsetDateTime startedAt, boolean confirmed, List<Utterance> utterances) {
    long id =
        callInTenant(
            1L,
            () -> {
              long rid =
                  baseDsl
                      .insertInto(WIKI_RECORDING)
                      .set(WIKI_RECORDING.PAGE_ID, page)
                      .set(WIKI_RECORDING.CREATED_BY, owner)
                      .set(WIKI_RECORDING.STARTED_AT, startedAt)
                      .set(WIKI_RECORDING.STARTED_AT_CONFIRMED, confirmed)
                      .set(WIKI_RECORDING.DURATION_MS, 3_600_000L)
                      .set(WIKI_RECORDING.STATUS, "READY")
                      .set(WIKI_RECORDING.FILE_NAME, "회의.m4a")
                      .set(WIKI_RECORDING.TOTAL_BYTES, 10L)
                      .set(WIKI_RECORDING.READY_AT, OffsetDateTime.now())
                      .returning(WIKI_RECORDING.ID)
                      .fetchSingle()
                      .getId();
              recordings.replaceTranscript(rid, utterances);
              return rid;
            });
    TenantContext.set(1L);
    return id;
  }

  /** 확인하지 않은 시각의 녹음(올린 시각). */
  protected long recording(long page, List<Utterance> utterances) {
    return recording(page, OffsetDateTime.now(), false, utterances);
  }

  /** 발화 n 개 — 각 「말{번호} 」 + chars 글자, 화자 1·2 번갈아. */
  protected static List<Utterance> utterances(int n, int chars) {
    List<Utterance> out = new ArrayList<>();
    for (int i = 1; i <= n; i++) {
      String text = "말" + i + " " + "가".repeat(chars);
      out.add(new Utterance(i, i * 1000L, i * 1000L + 900, i % 2 == 0 ? 2 : 1, text));
    }
    return out;
  }

  protected void nameSpeaker(long recordingId, int no, String name) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .insertInto(WIKI_RECORDING_SPEAKER)
                .set(WIKI_RECORDING_SPEAKER.RECORDING_ID, recordingId)
                .set(WIKI_RECORDING_SPEAKER.SPEAKER_NO, no)
                .set(WIKI_RECORDING_SPEAKER.NAME, name)
                .execute());
    TenantContext.set(1L);
  }

  protected void deleteRecording(long recordingId) {
    callInTenant(
        1L,
        () -> {
          recordings.delete(recordingId);
          return null;
        });
    TenantContext.set(1L);
  }

  /** 작성을 시작하고(커밋) 실행기 대신 한 번 진행한다. */
  protected long write(long caller, long page, String mode) {
    TenantContext.set(1L);
    MinutesState s = minutes.start(caller, page, mode);
    advance(s.jobId());
    return s.jobId();
  }

  protected void advance(long jobId) {
    TenantContext.set(1L);
    minutes.advance(jobId, null);
    TenantContext.set(1L);
  }

  protected WikiMinutesJobRecord job(long jobId) {
    WikiMinutesJobRecord r =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(WIKI_MINUTES_JOB)
                    .where(WIKI_MINUTES_JOB.ID.eq(jobId))
                    .fetchOne());
    TenantContext.set(1L);
    return r;
  }

  protected int jobCount(long page) {
    int n =
        callInTenant(
            1L, () -> baseDsl.fetchCount(WIKI_MINUTES_JOB, WIKI_MINUTES_JOB.PAGE_ID.eq(page)));
    TenantContext.set(1L);
    return n;
  }

  protected int aiRevisions(long page) {
    int n =
        callInTenant(
            1L,
            () ->
                baseDsl.fetchCount(
                    WIKI_REVISION,
                    WIKI_REVISION.PAGE_ID.eq(page).and(WIKI_REVISION.REASON.eq("AI"))));
    TenantContext.set(1L);
    return n;
  }
}
