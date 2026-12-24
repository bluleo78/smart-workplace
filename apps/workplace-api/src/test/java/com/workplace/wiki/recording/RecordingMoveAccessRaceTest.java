package com.workplace.wiki.recording;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_MINUTES_JOB;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.file.storage.FileStore;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.outbound.WikiChangeNotifier;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.dto.RecordingStartResponse;
import com.workplace.wiki.recording.dto.StartRecordingRequest;
import com.workplace.wiki.recording.minutes.MinutesService;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.service.RecordingPipeline;
import com.workplace.wiki.recording.service.RecordingService;
import com.workplace.wiki.recording.service.RecordingUploadService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiSpaceService;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;

/**
 * 노트가 옮겨지는 순간과 겹친 녹음·회의록 쓰기는 옮겨진 뒤의 스페이스 권한으로 판정한다(WP-3458).
 *
 * <p>이동을 커밋 전에 멈춰 두고 옛 스페이스에서만 확실히 편집할 수 있는 사람의 쓰기를 보내, 그 쓰기가 이동의 행 잠금을 기다리게 만들어 결정적으로 재현한다.
 */
@RecordApplicationEvents
class RecordingMoveAccessRaceTest extends IntegrationTestBase {

  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired RecordingPolicyRepository policies;
  @Autowired RecordingUploadService uploads;
  @Autowired RecordingService recordingService;
  @Autowired RecordingPipeline pipeline;
  @Autowired MinutesService minutes;
  @Autowired FileStore fileStore;
  @Autowired ApplicationEvents events;

  /** WAV 머리 + 채움 — 내용 검사를 통과하는 100바이트 소리. */
  private static final byte[] SOUND = sound();

  private final List<Long> users = new ArrayList<>();
  private final List<Long> spaces = new ArrayList<>();
  private final List<Long> uploadIds = new ArrayList<>();

  /** 원본·대상 스페이스의 소유자 — 이동을 한다. */
  private long owner;

  /** 원본 스페이스에만 EDITOR 인 사람 — 겹친 쓰기를 보낸다. */
  private long editor;

  private long sourceId;
  private long targetId;
  private long pageId;

  private static byte[] sound() {
    byte[] out = new byte[100];
    byte[] header = "RIFF....WAVEfmt ".getBytes(StandardCharsets.US_ASCII);
    System.arraycopy(header, 0, out, 0, header.length);
    Arrays.fill(out, header.length, out.length, (byte) 1);
    return out;
  }

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    editor = user();
    sourceId = space("원본");
    targetId = space("옮길곳");
    spaceService.addMember(owner, sourceId, editor, "EDITOR");
    pageId = pageService.create(owner, sourceId, new CreatePageRequest(null, "회의")).id();
    enable(true);
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          policies.save(1L, new RecordingPolicy(false, 90));
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.ID.in(spaces)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(users)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
        });
    // 완료하지 못한 올리기의 임시 파일이 남는다.
    uploadIds.forEach(
        id ->
            FileStore.deleteQuietly(
                fileStore.rootDir().resolve("tenant-1/upload-sessions/rec-" + id + ".part")));
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  @Test
  void 새_스페이스_권한이_없으면_겹친_녹음_시작은_거절되고_녹음이_생기지_않는다() throws Exception {
    Object result = race(this::moveToTarget, () -> startAsEditor());

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(recordingCount()).isZero();
  }

  @Test
  void 새_스페이스에서_보기만_할_수_있으면_겹친_녹음_시작은_거절된다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "VIEWER");

    Object result = race(this::moveToTarget, () -> startAsEditor());

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(recordingCount()).isZero();
  }

  @Test
  void 새_스페이스도_편집할_수_있으면_겹친_녹음_시작이_되고_새_스페이스에_알린다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");

    Object result = race(this::moveToTarget, () -> startAsEditor());

    assertThat(result).isInstanceOf(RecordingStartResponse.class);
    assertThat(recordingCount()).isEqualTo(1);
    assertThat(
            events.stream(ResourceChangedEvent.class)
                .filter(e -> e.resource().equals(WikiChangeNotifier.RESOURCE_WIKI_RECORDING))
                .filter(e -> e.actorId() == editor))
        .singleElement()
        .satisfies(e -> assertThat(e.scopeId()).isEqualTo(targetId));
  }

  /** 이미 있는 녹음을 바꾸는 요청들. */
  enum Write {
    완료,
    삭제,
    다시_시도,
    시각_수정
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Write.class)
  void 새_스페이스_권한이_없으면_겹친_녹음_쓰기는_거절되고_녹음은_그대로다(Write write) throws Exception {
    long id = write == Write.완료 ? uploaded() : readyRecording();
    String before = snapshot(id);

    Object result = race(this::moveToTarget, () -> send(write, id));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(snapshot(id)).isEqualTo(before);
  }

  @Test
  void 새_스페이스_권한이_없으면_겹친_회의록_시작은_거절된다() throws Exception {
    readyRecording();

    Object result = race(this::moveToTarget, () -> minutes.start(editor, pageId, null));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(
            callInTenant(
                1L,
                () -> baseDsl.fetchCount(WIKI_MINUTES_JOB, WIKI_MINUTES_JOB.PAGE_ID.eq(pageId))))
        .isZero();
  }

  @Test
  void 노트_삭제와_겹친_녹음_완료는_교착_없이_없는_노트로_거절된다() throws Exception {
    long id = uploaded();

    Object result = race(() -> pageService.delete(owner, pageId), () -> send(Write.완료, id));

    assertThat(result).isInstanceOf(WikiPageNotFoundException.class);
  }

  /** 겹친 녹음 시작. */
  private RecordingStartResponse startAsEditor() {
    return uploads.start(editor, pageId, new StartRecordingRequest("회의.wav", (long) SOUND.length));
  }

  private Object send(Write write, long id) {
    switch (write) {
      case 완료 -> uploads.complete(editor, id);
      case 삭제 -> recordingService.delete(editor, id);
      case 다시_시도 -> pipeline.retry(editor, id);
      case 시각_수정 ->
          recordingService.updateStartedAt(
              editor, id, OffsetDateTime.parse("2026-12-01T10:00:00+09:00"));
    }
    return "됨";
  }

  /** editor 가 바이트를 다 올리고 완료만 남긴 녹음. */
  private long uploaded() {
    long id = startAsEditor().id();
    uploadIds.add(id);
    uploads.receiveChunk(editor, id, 0, SOUND.length, new ByteArrayInputStream(SOUND));
    return id;
  }

  /** 준비된 녹음 — 실행기가 건드리지 않게 READY 로 바로 넣는다. */
  private long readyRecording() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .insertInto(WIKI_RECORDING)
                .set(WIKI_RECORDING.PAGE_ID, pageId)
                .set(WIKI_RECORDING.CREATED_BY, editor)
                .set(WIKI_RECORDING.STARTED_AT, dbNow())
                .set(WIKI_RECORDING.STATUS, "READY")
                .set(WIKI_RECORDING.FILE_NAME, "회의.m4a")
                .set(WIKI_RECORDING.TOTAL_BYTES, 10L)
                .set(WIKI_RECORDING.READY_AT, dbNow())
                .returning(WIKI_RECORDING.ID)
                .fetchSingle()
                .getId());
  }

  /** 녹음 행의 상태·시작 시각 — 행이 없으면 "없음". */
  private String snapshot(long id) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_RECORDING.STATUS, WIKI_RECORDING.STARTED_AT)
                .from(WIKI_RECORDING)
                .where(WIKI_RECORDING.ID.eq(id))
                .fetchOptional()
                .map(r -> r.value1() + " " + r.value2())
                .orElse("없음"));
  }

  private int recordingCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_RECORDING, WIKI_RECORDING.PAGE_ID.eq(pageId)));
  }

  private void enable(boolean enabled) {
    callInTenant(
        1L,
        () -> {
          policies.save(1L, new RecordingPolicy(enabled, 90));
          return null;
        });
    TenantContext.set(1L);
  }

  /** 경합의 앞쪽 — 대상 스페이스의 최상위로 옮긴다. */
  private void moveToTarget() {
    pageService.move(owner, pageId, new MovePageRequest(null, 0, targetId));
  }

  /** 소유자의 팀 스페이스를 만들고 끝난 뒤 지울 목록에 넣는다(커밋되는 테스트라 직접 지워야 한다). */
  private long space(String prefix) {
    long id = spaceService.createTeamSpace(owner, prefix + "-" + UUID.randomUUID()).id();
    spaces.add(id);
    return id;
  }

  /** USER 역할과 테넌트#1 멤버십을 가진 사람 한 명. */
  private long user() {
    long id = TestFixtures.createHuman(baseDsl);
    grantUserRole(id);
    withMembership(id);
    users.add(id);
    return id;
  }

  /** first 를 커밋 전에 멈추고 second 가 first 의 잠금을 기다리는 것을 확인한 뒤 커밋한다. second 의 결과(값 또는 예외)를 돌려준다. */
  private Object race(Runnable first, Callable<Object> second) throws Exception {
    return RowLockWaits.race(txManager, 1L, first, second);
  }
}
