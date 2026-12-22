package com.workplace.wiki.recording;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_RECORDING_SEGMENT;
import static com.workplace.jooq.Tables.WIKI_RECORDING_SPEAKER;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.file.storage.FilePathBuilder;
import com.workplace.file.storage.FileStore;
import com.workplace.filepreview.outbound.ConverterProperties;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.outbound.WikiChangeNotifier;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.engine.AudioConverterClient;
import com.workplace.wiki.recording.engine.AudioOutcome;
import com.workplace.wiki.recording.engine.FakeSpeechEngine;
import com.workplace.wiki.recording.engine.SpeechEngine;
import com.workplace.wiki.recording.engine.SpeechEngineException;
import com.workplace.wiki.recording.engine.SpeechEngineException.Reason;
import com.workplace.wiki.recording.engine.SpeechRequest;
import com.workplace.wiki.recording.engine.SpeechResult;
import com.workplace.wiki.recording.engine.Utterance;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.RecordingRow;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.service.RecordingAccess;
import com.workplace.wiki.recording.service.RecordingAdvanceRequested;
import com.workplace.wiki.recording.service.RecordingFileStorage;
import com.workplace.wiki.recording.service.RecordingJobDiscarder;
import com.workplace.wiki.recording.service.RecordingJobsAbandoned;
import com.workplace.wiki.recording.service.RecordingPipeline;
import com.workplace.wiki.recording.service.RecordingScheduler;
import com.workplace.wiki.recording.service.RecordingUploadService;
import com.workplace.wiki.repository.WikiPageRepository;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiSpaceService;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 녹음 진행(WP-3231) — 소리 변환 → 접수 → 결과 조회의 상태 규칙과 선점.
 *
 * <p>{@code @Transactional} 을 달지 않는다(단계마다 따로 커밋된다). 변환기·엔진은 가짜로 바꾼 파이프라인을 직접 만들어, 실제 서비스를 부르지 않고
 * 스프링 컨텍스트도 늘리지 않는다.
 */
@RecordApplicationEvents
class RecordingPipelineTest extends IntegrationTestBase {

  private static final long MAX_DURATION_MS = 14_400_000;

  @Autowired MockMvc mvc;
  @Autowired JwtTokenProvider jwt;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiPageRepository pages;
  @Autowired RecordingPolicyRepository policies;
  @Autowired RecordingAccess access;
  @Autowired RecordingFileStorage files;
  @Autowired FilePathBuilder pathBuilder;
  @Autowired RecordingUploadService uploads;
  @Autowired WikiRecordingRepository recordings;
  @Autowired WikiChangeNotifier notifier;
  @Autowired FileStore fileStore;
  @Autowired ConverterProperties converterProps;
  @Autowired ApplicationEventPublisher publisher;
  @Autowired TenantScopedRunner tenantRunner;
  @Autowired ApplicationEvents events;

  private final List<Long> userIds = new ArrayList<>();
  private long owner;
  private long viewer;
  private long spaceId;
  private long pageId;

  private FakeConverter converter;
  private ScriptedEngine engine;
  private RecordingPipeline pipeline;

  /** 정해 준 결과를 내는 변환기 — 호출 때 트랜잭션이 열려 있었는지 남긴다. */
  private static final class FakeConverter extends AudioConverterClient {
    Supplier<AudioOutcome> next = () -> success(60_000);
    int calls;
    boolean sawTransaction;
    Path lastOutput;

    FakeConverter(ConverterProperties props) {
      super(props, Duration.ofSeconds(1));
    }

    @Override
    public AudioOutcome convert(Path source, Path target) {
      calls++;
      sawTransaction |= TransactionSynchronizationManager.isActualTransactionActive();
      AudioOutcome outcome = next.get();
      lastOutput = target;
      if (outcome instanceof AudioOutcome.Success) {
        try {
          Files.writeString(target, "m4a");
        } catch (IOException e) {
          throw new UncheckedIOException(e);
        }
      }
      return outcome;
    }

    static AudioOutcome success(long durationMs) {
      return new AudioOutcome.Success(durationMs);
    }
  }

  /** 정해 준 결과를 내는 엔진 — 접수 키·조회·삭제를 남긴다. */
  private static final class ScriptedEngine implements SpeechEngine {
    Supplier<String> onSubmit;
    Supplier<SpeechResult> onPoll = () -> done(new Utterance(0, 0, 1000, 1, "안녕하세요"));
    final List<String> keys = new ArrayList<>();
    final List<String> polled = new ArrayList<>();
    final List<String> discarded = new ArrayList<>();
    boolean sawTransaction;

    @Override
    public String name() {
      return "scripted";
    }

    @Override
    public String submit(String idempotencyKey, Path audio, SpeechRequest req) {
      sawTransaction |= TransactionSynchronizationManager.isActualTransactionActive();
      assertThat(audio).hasContent("m4a");
      assertThat(req).isEqualTo(new SpeechRequest("ko", null, List.of()));
      keys.add(idempotencyKey);
      return onSubmit == null ? "job-" + idempotencyKey : onSubmit.get();
    }

    @Override
    public SpeechResult poll(String jobId) {
      sawTransaction |= TransactionSynchronizationManager.isActualTransactionActive();
      polled.add(jobId);
      return onPoll.get();
    }

    @Override
    public void discard(String jobId) {
      sawTransaction |= TransactionSynchronizationManager.isActualTransactionActive();
      discarded.add(jobId);
    }

    static SpeechResult done(Utterance... utterances) {
      return new SpeechResult.Done(true, List.of(utterances));
    }
  }

  private static <T> Supplier<T> failing(Reason reason) {
    return () -> {
      throw new SpeechEngineException(reason, "시험");
    };
  }

  @BeforeEach
  void seed() {
    callInTenant(
        1L,
        () -> {
          owner = human();
          viewer = human();
          spaceId = spaceService.createTeamSpace(owner, "녹음-" + UUID.randomUUID()).id();
          spaceService.addMember(owner, spaceId, viewer, "VIEWER");
          pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "회의")).id();
          policies.save(1L, new RecordingPolicy(true, 90));
          return null;
        });
    converter = new FakeConverter(converterProps);
    engine = new ScriptedEngine();
    pipeline = pipeline(engine);
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          policies.save(1L, new RecordingPolicy(false, 90));
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.ID.eq(spaceId)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(userIds)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    userIds.clear();
  }

  // ── 도우미 ──────────────────────────────────────────────────────────────

  private RecordingPipeline pipeline(SpeechEngine speechEngine) {
    return new RecordingPipeline(
        recordings,
        pages,
        access,
        files,
        notifier,
        converter,
        speechEngine,
        publisher,
        txManager,
        MAX_DURATION_MS);
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(baseDsl));
    userIds.add(id);
    return id;
  }

  /** 다 올라와 변환을 기다리는 녹음. */
  private long converting() {
    return converting("회의.wav");
  }

  private long converting(String name) {
    return callInTenant(
        1L,
        () -> {
          long id = recordings.insertUploading(pageId, owner, name, 3);
          recordings.markConverting(id, storedFile(name));
          return id;
        });
  }

  /** 저장소에 넣은 원본 파일의 id(트랜잭션 안에서 부른다). */
  private long storedFile(String name) {
    try {
      Path source = Files.createTempFile("pipeline-src-", ".wav");
      Files.writeString(source, "wav");
      return files.store(owner, name, "audio/wav", source);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** 소리 변환까지 마친 녹음. */
  private long transcribing() {
    long id = converting();
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    return id;
  }

  /** 전문까지 받은 녹음. */
  private long ready() {
    long id = transcribing();
    advance(id);
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.READY);
    return id;
  }

  /** 운영처럼 테넌트만 세우고 트랜잭션 없이 부른다. */
  private void inTenant(Runnable action) {
    TenantContext.set(1L);
    try {
      action.run();
    } finally {
      TenantContext.clear();
    }
  }

  private void advance(long id) {
    inTenant(() -> pipeline.advance(id));
  }

  /** 실패 뒤의 대기 간격이 지난 것으로 하고 진행한다. */
  private void advanceSkippingBackoff(long id) {
    leaseUntil(id, null);
    advance(id);
  }

  private void leaseUntil(long id, OffsetDateTime until) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_RECORDING)
                .set(WIKI_RECORDING.LEASE_UNTIL, until)
                .where(WIKI_RECORDING.ID.eq(id))
                .execute());
  }

  private void retry(long id) {
    inTenant(() -> pipeline.retry(owner, id));
  }

  private RecordingRow row(long id) {
    return callInTenant(1L, () -> recordings.find(id).orElseThrow());
  }

  private List<Utterance> transcript(long id) {
    return callInTenant(1L, () -> recordings.findUtterances(id, 0, 1000));
  }

  private int fileRows() {
    return callInTenant(1L, () -> baseDsl.fetchCount(FILE, FILE.UPLOADED_BY.in(userIds)));
  }

  private Path sourcePath(long id) {
    return callInTenant(1L, () -> files.find(row(id).sourceFileId()).orElseThrow());
  }

  private void waitingSince(long id, OffsetDateTime at) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_RECORDING)
                .set(WIKI_RECORDING.ENGINE_WAITING_SINCE, at)
                .where(WIKI_RECORDING.ID.eq(id))
                .execute());
  }

  private void submittedAt(long id, OffsetDateTime at) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_RECORDING)
                .set(WIKI_RECORDING.ENGINE_SUBMITTED_AT, at)
                .where(WIKI_RECORDING.ID.eq(id))
                .execute());
  }

  /** 접수 키 — 녹음 번호는 설치마다·DB 를 새로 만들 때마다 겹치므로 행을 만든 시각이 들어간다. */
  private String key(long id, int submitNo) {
    return id + "-" + row(id).createdAt().toInstant().toEpochMilli() + "-" + submitNo;
  }

  private boolean canRetry(long id) {
    TenantContext.set(1L);
    try {
      return uploads.complete(owner, id).canRetry();
    } finally {
      TenantContext.clear();
    }
  }

  // ── 진행 ────────────────────────────────────────────────────────────────

  @Test
  void 변환부터_완료까지() {
    long id = converting();
    Path source = sourcePath(id);

    advance(id);
    RecordingRow converted = row(id);
    assertThat(converted.status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    assertThat(converted.durationMs()).isEqualTo(60_000);
    assertThat(converted.sourceFileId()).isNull();
    assertThat(converted.leaseUntil()).isNull();
    assertThat(source).doesNotExist();
    // 변환 결과는 파드 임시 폴더가 아니라 저장소 안에 바로 받는다.
    assertThat(converter.lastOutput.getParent()).isEqualTo(fileStore.uploadDir(1L));
    assertThat(converter.lastOutput).doesNotExist();
    var segment =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select()
                    .from(WIKI_RECORDING_SEGMENT)
                    .join(FILE)
                    .on(FILE.ID.eq(WIKI_RECORDING_SEGMENT.FILE_ID))
                    .where(WIKI_RECORDING_SEGMENT.RECORDING_ID.eq(id))
                    .fetchSingle());
    assertThat(segment.get(WIKI_RECORDING_SEGMENT.SEQ)).isZero();
    assertThat(segment.get(WIKI_RECORDING_SEGMENT.OFFSET_MS)).isZero();
    assertThat(segment.get(WIKI_RECORDING_SEGMENT.DURATION_MS)).isEqualTo(60_000);
    assertThat(segment.get(FILE.EXPIRES_AT)).isNull();
    assertThat(segment.get(FILE.MIME_TYPE)).isEqualTo("audio/mp4");
    assertThat(fileStore.resolve(segment.get(FILE.STORAGE_PATH))).hasContent("m4a");
    assertThat(fileRows()).isEqualTo(1);

    advance(id);
    assertThat(row(id).engineJobId()).isEqualTo("job-" + key(id, 0));
    engine.onPoll = SpeechResult.Running::new;
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    assertThat(row(id).leaseUntil()).isNull();
    assertThat(engine.discarded).isEmpty();

    engine.onPoll = () -> ScriptedEngine.done(new Utterance(0, 0, 1000, 1, "안녕하세요"));
    advance(id);
    RecordingRow done = row(id);
    assertThat(done.status()).isEqualTo(RecordingStatus.READY);
    assertThat(done.readyAt()).isNotNull();
    assertThat(done.diarized()).isTrue();
    assertThat(done.engine()).isEqualTo("scripted");
    assertThat(transcript(id)).containsExactly(new Utterance(1, 0, 1000, 1, "안녕하세요"));
    assertThat(engine.discarded).containsExactly("job-" + key(id, 0));
    // 상태가 바뀔 때마다 알린다 — 행위자 없이 TRANSCRIBING·READY 두 번.
    assertThat(
            events.stream(ResourceChangedEvent.class)
                .filter(e -> e.resource().equals(WikiChangeNotifier.RESOURCE_WIKI_RECORDING)))
        .hasSize(2);
  }

  @Test
  void 변환한_소리의_이름은_소리_확장자만_바꾸고_칸_길이를_넘지_않는다() {
    assertThat(convertedName("주간 회의.WAV")).isEqualTo("주간 회의.m4a");
    assertThat(convertedName("2026.12.22 인사 평가 회의")).isEqualTo("2026.12.22 인사 평가 회의.m4a");
    assertThat(convertedName("가".repeat(255))).isEqualTo("가".repeat(251) + ".m4a");
  }

  private String convertedName(String original) {
    long id = converting(original);
    advance(id);
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(FILE.ORIGINAL_NAME)
                .from(FILE)
                .where(FILE.ID.eq(recordings.findAudioFileId(id).orElseThrow()))
                .fetchSingle(FILE.ORIGINAL_NAME));
  }

  @Test
  void 서버가_다시_떠도_다시_접수하지_않는다() {
    long id = transcribing();
    advance(id);
    engine.keys.clear();

    pipeline = pipeline(engine); // 새 프로세스 — 이어 갈 정보는 행에만 있다.
    advance(id);
    assertThat(engine.keys).isEmpty();
    assertThat(engine.polled).hasSize(1);
  }

  @Test
  void 접수_번호가_사라졌으면_다시_접수한다() {
    long id = transcribing();
    advanceSkippingBackoff(id);
    engine.onPoll = failing(Reason.UNKNOWN_JOB);
    advanceSkippingBackoff(id);
    assertThat(row(id).engineJobId()).isNull();
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    // 늦은 삭제가 같은 키로 다시 접수한 작업을 지우지 않게 삭제를 보내지 않는다.
    assertThat(engine.discarded).isEmpty();

    advanceSkippingBackoff(id);
    // 사람이 다시 시도한 것도 엔진 실패도 아니다 — 같은 키로 보낸다.
    assertThat(engine.keys).containsExactly(key(id, 0), key(id, 0));
    // 접수 번호를 계속 잃는 엔진에서 끝없이 돌지 않는다.
    advanceSkippingBackoff(id);
    advanceSkippingBackoff(id);
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
  }

  @Test
  void 연결_불가는_실패로_세지_않는다() {
    long id = transcribing();
    engine.onSubmit = failing(Reason.UNREACHABLE);
    for (int i = 0; i < 5; i++) {
      advance(id);
    }
    RecordingRow waiting = row(id);
    assertThat(waiting.status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    assertThat(waiting.attempts()).isZero();
    assertThat(waiting.engineWaitingSince()).isNotNull();

    // 연결되면 기다린 시각을 비운다.
    engine.onSubmit = null;
    advance(id);
    assertThat(row(id).engineWaitingSince()).isNull();

    engine.onPoll = failing(Reason.UNREACHABLE);
    waitingSince(id, dbNow().minusHours(25));
    advance(id);
    RecordingRow failed = row(id);
    assertThat(failed.status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(failed.errorCode()).isEqualTo("ENGINE_UNREACHABLE");
    assertThat(failed.failedStage()).isEqualTo("TRANSCRIBING");
    assertThat(canRetry(id)).isTrue();
  }

  @Test
  void 변환기_BUSY_는_실패로_세지_않는다() {
    for (String code : List.of("BUSY", "UNREACHABLE")) {
      long id = converting();
      converter.next = () -> new AudioOutcome.Failure(code, true);
      for (int i = 0; i < 5; i++) {
        advance(id);
      }
      assertThat(row(id).status()).isEqualTo(RecordingStatus.CONVERTING);
      assertThat(row(id).attempts()).isZero();
      assertThat(row(id).engineWaitingSince()).isNotNull();

      waitingSince(id, dbNow().minusHours(25));
      advance(id);
      assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
      assertThat(row(id).errorCode()).isEqualTo("CONVERTER_UNREACHABLE");
    }
  }

  @Test
  void 변환기가_재시작해도_실패로_세지_않는다() {
    long id = converting();
    converter.next = () -> new AudioOutcome.Failure("OUTAGE", true);
    for (int i = 0; i < 4; i++) {
      advanceSkippingBackoff(id);
    }
    RecordingRow waiting = row(id);
    assertThat(waiting.status()).isEqualTo(RecordingStatus.CONVERTING);
    assertThat(waiting.attempts()).isZero();
    assertThat(waiting.engineWaitingSince()).isNotNull();
    assertThat(converter.lastOutput).doesNotExist();
    // 큰 원본을 주기마다 다시 보내지 않게 간격을 둔다.
    assertBackoff(id, Duration.ofMinutes(5));

    // 기다리기 시작한 시각은 다시 해도 그대로라, 24시간이 지나면 끝난다.
    OffsetDateTime since = waiting.engineWaitingSince();
    advanceSkippingBackoff(id);
    assertThat(row(id).engineWaitingSince()).isEqualTo(since);
    waitingSince(id, dbNow().minusHours(25));
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).errorCode()).isEqualTo("CONVERTER_UNREACHABLE");
    assertThat(row(id).leaseUntil()).isNull();
    assertThat(canRetry(id)).isTrue();
  }

  @Test
  void 변환이_번번이_끊기면_6번째에_끝낸다() {
    // 변환기를 죽이는 원본일 수 있다 — 하루 내내 되풀이하며 한 자리뿐인 변환기를 붙잡지 않는다.
    long id = converting();
    converter.next = () -> new AudioOutcome.Failure("OUTAGE", true);
    for (int i = 0; i < 5; i++) {
      advanceSkippingBackoff(id);
    }
    assertThat(row(id).status()).isEqualTo(RecordingStatus.CONVERTING);
    // 그사이 바쁨 응답이 끼어도 횟수는 이어진다.
    converter.next = () -> new AudioOutcome.Failure("BUSY", true);
    advanceSkippingBackoff(id);
    converter.next = () -> new AudioOutcome.Failure("OUTAGE", true);
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).errorCode()).isEqualTo("UNAVAILABLE");
    assertThat(canRetry(id)).isTrue();

    // 사람이 다시 시도하면 처음부터 센다.
    retry(id);
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.CONVERTING);
  }

  @Test
  void 일시_실패는_3번까지() {
    long id = converting();
    converter.next = () -> new AudioOutcome.Failure("UNAVAILABLE", true);
    advanceSkippingBackoff(id);
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.CONVERTING);
    assertThat(row(id).attempts()).isEqualTo(2);
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).failedStage()).isEqualTo("CONVERTING");
    assertThat(row(id).errorCode()).isEqualTo("UNAVAILABLE");
    assertThat(canRetry(id)).isTrue();
  }

  @Test
  void 센_실패는_1분_5분_간격을_두고_다시_한다() {
    long id = converting();
    converter.next = () -> new AudioOutcome.Failure("UNAVAILABLE", true);
    advance(id);
    assertBackoff(id, Duration.ofMinutes(1));
    // 간격이 지나기 전에는 스케줄러도 줍지 않고, 바로 불러도 하지 않는다.
    assertThat(callInTenant(1L, () -> recordings.findClaimable(1000))).doesNotContain(id);
    advance(id);
    assertThat(converter.calls).isEqualTo(1);

    advanceSkippingBackoff(id);
    assertBackoff(id, Duration.ofMinutes(5));
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).leaseUntil()).isNull();

    // 사람이 다시 시도하면 남은 간격이 있어도 바로 진행할 수 있다.
    leaseUntil(id, dbNow().plusMinutes(5));
    retry(id);
    assertThat(row(id).leaseUntil()).isNull();
  }

  private void assertBackoff(long id, Duration expected) {
    assertThat(row(id).leaseUntil())
        .isBetween(dbNow().plus(expected).minusSeconds(20), dbNow().plus(expected));
  }

  @Test
  void 결과_조회_오류는_세지_않고_엔진_작업을_지우지_않는다() {
    long id = transcribing();
    advance(id);
    engine.onPoll = failing(Reason.ERROR);
    for (int i = 0; i < 5; i++) {
      advance(id);
    }
    RecordingRow waiting = row(id);
    assertThat(engine.polled).hasSize(5);
    assertThat(waiting.status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    assertThat(waiting.attempts()).isZero();
    assertThat(waiting.engineJobId()).isEqualTo("job-" + key(id, 0));
    assertThat(waiting.engineWaitingSince()).isNotNull();
    assertThat(engine.discarded).isEmpty();

    engine.onPoll = SpeechResult.Running::new;
    advance(id);
    assertThat(row(id).engineWaitingSince()).isNull();

    engine.onPoll = failing(Reason.ERROR);
    waitingSince(id, dbNow().minusHours(25));
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).errorCode()).isEqualTo("ENGINE_ERROR");
    assertThat(canRetry(id)).isTrue();
  }

  @Test
  void 접수한_지_24시간이_지나도_진행_중이면_끝낸다() {
    long id = transcribing();
    assertThat(row(id).engineSubmittedAt()).isNull();
    advance(id);
    assertJustSubmitted(id);

    // 진행 중 응답·조회 오류는 접수한 시각을 바꾸지 않는다.
    OffsetDateTime almost = dbNow().minusHours(23);
    submittedAt(id, almost);
    OffsetDateTime stored = row(id).engineSubmittedAt();
    engine.onPoll = failing(Reason.ERROR);
    advance(id);
    engine.onPoll = SpeechResult.Running::new;
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    assertThat(row(id).engineSubmittedAt()).isEqualTo(stored);
    assertThat(engine.discarded).isEmpty();

    submittedAt(id, dbNow().minusHours(25));
    advance(id);
    RecordingRow failed = row(id);
    assertThat(failed.status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(failed.failedStage()).isEqualTo("TRANSCRIBING");
    assertThat(failed.errorCode()).isEqualTo("ENGINE_TIMEOUT");
    assertThat(failed.engineSubmittedAt()).isNull();
    assertThat(engine.discarded).containsExactly("job-" + key(id, 0));
    assertThat(canRetry(id)).isTrue();

    // 사람이 다시 시도하면 새로 접수한 때부터 다시 잰다.
    retry(id);
    advance(id);
    assertJustSubmitted(id);
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
  }

  private void assertJustSubmitted(long id) {
    assertThat(row(id).engineSubmittedAt())
        .isBetween(dbNow().minusSeconds(20), dbNow().plusSeconds(1));
  }

  @Test
  void 늦게라도_끝난_결과는_24시간이_지났어도_쓴다() {
    long id = transcribing();
    advance(id);
    submittedAt(id, dbNow().minusHours(25));
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.READY);
    assertThat(row(id).engineSubmittedAt()).isNull();
  }

  @Test
  void 다시_접수하면_접수한_시각을_새로_잰다() {
    for (Supplier<SpeechResult> lost :
        List.<Supplier<SpeechResult>>of(
            failing(Reason.UNKNOWN_JOB), () -> new SpeechResult.Failed("OOM", true))) {
      long id = transcribing();
      advance(id);
      submittedAt(id, dbNow().minusHours(23));
      engine.onPoll = lost;
      advance(id);
      assertThat(row(id).engineSubmittedAt()).isNull();
      advanceSkippingBackoff(id);
      assertJustSubmitted(id);
    }
  }

  @Test
  void 다시_변환이_24시간을_넘기면_옛_전문으로_돌아간다() {
    long id = ready();
    engine.discarded.clear();
    retry(id);
    advance(id);
    submittedAt(id, dbNow().minusHours(25));
    engine.onPoll = SpeechResult.Running::new;
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.READY);
    assertThat(row(id).errorCode()).isEqualTo("ENGINE_TIMEOUT");
    assertThat(transcript(id)).extracting(Utterance::text).containsExactly("안녕하세요");
    assertThat(engine.discarded).containsExactly("job-" + key(id, 1));
  }

  @Test
  void 진행_중_응답은_실패_횟수를_비우지_않는다() {
    long id = transcribing();
    engine.onSubmit = failing(Reason.ERROR);
    advance(id);
    engine.onSubmit = null;
    advanceSkippingBackoff(id);
    engine.onPoll = SpeechResult.Running::new;
    advance(id);
    assertThat(engine.polled).hasSize(1);
    assertThat(row(id).attempts()).isEqualTo(1);
  }

  @Test
  void 단계가_넘어가면_실패_횟수를_다시_센다() {
    long id = converting();
    converter.next = () -> new AudioOutcome.Failure("TIMEOUT", true);
    advanceSkippingBackoff(id);
    advanceSkippingBackoff(id);
    converter.next = () -> FakeConverter.success(1000);
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    assertThat(row(id).attempts()).isZero();
  }

  @Test
  void NOT_AUDIO_는_바로_FAILED() {
    long id = converting();
    converter.next = () -> new AudioOutcome.Failure("NOT_AUDIO", false);
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).attempts()).isEqualTo(1);
    assertThat(canRetry(id)).isFalse();
    assertThatThrownBy(() -> retry(id)).isInstanceOf(RecordingException.class);
  }

  @Test
  void 너무_긴_녹음은_TOO_LONG() {
    long id = converting();
    converter.next = () -> FakeConverter.success(MAX_DURATION_MS + 1);
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).errorCode()).isEqualTo("TOO_LONG");
    assertThat(converter.lastOutput).doesNotExist();
    assertThat(fileRows()).isEqualTo(1); // 원본만
  }

  // ── 엔진 실패 ───────────────────────────────────────────────────────────

  @Test
  void 재시도_가능한_엔진_실패는_새_키로_다시_접수한다() {
    long id = transcribing();
    engine.onPoll = () -> new SpeechResult.Failed("OOM", true);
    advanceSkippingBackoff(id);
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    advanceSkippingBackoff(id);
    assertThat(engine.keys).containsExactly(key(id, 0), key(id, 1));
    assertThat(engine.discarded).containsExactly("job-" + key(id, 0));
  }

  @Test
  void 응답을_잃은_접수는_같은_키로_다시_보낸다() {
    long id = transcribing();
    engine.onSubmit = failing(Reason.ERROR);
    advanceSkippingBackoff(id);
    assertThat(row(id).attempts()).isEqualTo(1);
    engine.onSubmit = null;
    advanceSkippingBackoff(id);
    assertThat(engine.keys).containsExactly(key(id, 0), key(id, 0));
  }

  @Test
  void 엔진이_소리를_거절하면_바로_FAILED_이고_다시_시도할_수_없다() {
    long id = transcribing();
    advance(id);
    engine.onPoll = () -> new SpeechResult.Failed("엔진이 정한 아주 긴 코드 ".repeat(10), false);
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).errorCode()).isEqualTo("AUDIO_REJECTED");
    assertThat(canRetry(id)).isFalse();
  }

  // ── 다시 시도 ───────────────────────────────────────────────────────────

  @Test
  void 다시_시도하면_다른_Idempotency_Key_로_접수한다() {
    long id = transcribing();
    engine.onSubmit = failing(Reason.REJECTED);
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).errorCode()).isEqualTo("ENGINE_REJECTED");

    engine.onSubmit = null;
    retry(id);
    RecordingRow retried = row(id);
    assertThat(retried.status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    assertThat(retried.attempts()).isZero();
    assertThat(retried.errorCode()).isNull();
    assertThat(retried.failedStage()).isNull();
    advance(id);
    assertThat(engine.keys).containsExactly(key(id, 0), key(id, 1));
    assertThat(converter.calls).isEqualTo(1); // m4a 가 있으면 소리 변환을 다시 하지 않는다.
  }

  @Test
  void 소리_변환에서_실패했으면_변환부터_다시_한다() {
    long id = converting();
    converter.next = () -> new AudioOutcome.Failure("UNAVAILABLE", true);
    for (int i = 0; i < 3; i++) {
      advanceSkippingBackoff(id);
    }
    retry(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.CONVERTING);
    converter.next = () -> FakeConverter.success(1000);
    advanceSkippingBackoff(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
  }

  @Test
  void 다시_변환하면_새_전문이_올_때까지_옛_전문이_남는다() {
    long id = ready();
    OffsetDateTime firstReady = row(id).readyAt();
    callInTenant(
        1L,
        () ->
            baseDsl
                .insertInto(WIKI_RECORDING_SPEAKER)
                .set(WIKI_RECORDING_SPEAKER.RECORDING_ID, id)
                .set(WIKI_RECORDING_SPEAKER.SPEAKER_NO, 1)
                .set(WIKI_RECORDING_SPEAKER.NAME, "김")
                .execute());

    retry(id);
    engine.onPoll = SpeechResult.Running::new;
    advance(id);
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    assertThat(transcript(id)).extracting(Utterance::text).containsExactly("안녕하세요");
    assertThat(callInTenant(1L, () -> recordings.findSpeakers(id))).hasSize(1);

    engine.onPoll = () -> ScriptedEngine.done(new Utterance(0, 0, 10, 2, "새 전문"));
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.READY);
    // 다시 변환해도 소리 보관 기한(ready_at 기준)은 늘지 않는다.
    assertThat(row(id).readyAt()).isEqualTo(firstReady);
    assertThat(transcript(id)).extracting(Utterance::text).containsExactly("새 전문");
    assertThat(callInTenant(1L, () -> recordings.findSpeakers(id))).isEmpty();
    assertThat(engine.keys).containsExactly(key(id, 0), key(id, 1));
  }

  @Test
  void 다시_변환이_실패하면_READY_로_돌아가고_옛_전문을_쓴다() {
    long id = ready();
    retry(id);
    engine.onSubmit = failing(Reason.ERROR);
    for (int i = 0; i < 3; i++) {
      advanceSkippingBackoff(id);
    }
    RecordingRow back = row(id);
    assertThat(back.status()).isEqualTo(RecordingStatus.READY);
    assertThat(back.errorCode()).isEqualTo("ENGINE_ERROR");
    assertThat(back.failedStage()).isNull();
    assertThat(transcript(id)).extracting(Utterance::text).containsExactly("안녕하세요");
  }

  @Test
  void 소리가_지워졌으면_다시_변환은_409() throws Exception {
    long id = ready();
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_RECORDING)
                .set(WIKI_RECORDING.AUDIO_DELETED_AT, dbNow())
                .where(WIKI_RECORDING.ID.eq(id))
                .execute());
    postRetry(id, owner)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_AUDIO_DELETED"));
    assertThat(row(id).status()).isEqualTo(RecordingStatus.READY);
  }

  @Test
  void 다시_시도_API_는_편집_권한이_있어야_하고_진행_중이면_409() throws Exception {
    long id = ready();
    postRetry(id, viewer).andExpect(status().isForbidden());
    postRetry(Long.MAX_VALUE, owner).andExpect(status().isNotFound());
    postRetry(id, owner).andExpect(status().isNoContent());
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    assertThat(events.stream(RecordingAdvanceRequested.class))
        .containsExactly(new RecordingAdvanceRequested(1L, id));
    postRetry(id, owner)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_NOT_RETRYABLE"));
  }

  private org.springframework.test.web.servlet.ResultActions postRetry(long id, long userId)
      throws Exception {
    return mvc.perform(
        post("/api/v1/wiki/recordings/{id}/retry", id)
            .header(
                "Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L)));
  }

  // ── 전문 다듬기 ─────────────────────────────────────────────────────────

  @Test
  void 말이_없으면_READY_이고_발화가_0개() {
    long id = transcribing();
    advance(id);
    engine.onPoll = ScriptedEngine::done;
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.READY);
    assertThat(transcript(id)).isEmpty();
  }

  @Test
  void 발화_시각을_바로잡는다() {
    long id = transcribing();
    advance(id);
    engine.onPoll =
        () ->
            ScriptedEngine.done(
                new Utterance(0, 5000, 4000, 1, "끝이 앞"),
                new Utterance(0, 100, 200, 1, " \u0000 "),
                new Utterance(0, 150, 200, 1, null),
                new Utterance(0, -10, -5, 2, "음\u0000수"));
    advance(id);
    assertThat(transcript(id))
        .containsExactly(new Utterance(1, 0, 0, 2, "음수"), new Utterance(2, 5000, 5000, 1, "끝이 앞"));
  }

  // ── 선점·동시성 ─────────────────────────────────────────────────────────

  @Test
  void 외부_호출_중_트랜잭션이_없다() {
    ready();
    assertThat(converter.calls).isEqualTo(1);
    assertThat(converter.sawTransaction).isFalse();
    assertThat(engine.sawTransaction).isFalse();
  }

  @Test
  void 처리_중인_녹음은_다른_쪽이_잡지_않는다() {
    long id = converting();
    converter.next =
        () -> {
          pipeline.advance(id); // 다른 파드가 같은 녹음을 집은 상황
          return FakeConverter.success(1000);
        };
    advance(id);
    assertThat(converter.calls).isEqualTo(1);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
  }

  @Test
  void 그사이_녹음이_지워지면_결과를_버린다() {
    long id = converting();
    converter.next =
        () -> {
          delete(id);
          return FakeConverter.success(1000);
        };
    int before = fileRows();
    advance(id);
    assertThat(fileRows()).isEqualTo(before);
    assertThat(converter.lastOutput).doesNotExist();

    // 접수하는 사이 지워지면 엔진에 보낸 소리도 지운다.
    converter.next = () -> FakeConverter.success(1000);
    long second = transcribing();
    engine.onSubmit =
        () -> {
          delete(second);
          return "orphan";
        };
    advance(second);
    assertThat(engine.discarded).containsExactly("orphan");
  }

  @Test
  void 선점을_뺏겼으면_결과를_버린다() {
    long id = converting();
    converter.next =
        () -> {
          steal(id);
          return FakeConverter.success(1000);
        };
    advance(id);
    assertThat(row(id).status()).isEqualTo(RecordingStatus.CONVERTING);
    assertThat(row(id).leaseUntil()).isNotNull(); // 새 주인의 선점은 그대로
    assertThat(fileRows()).isEqualTo(1);

    converter.next = () -> FakeConverter.success(1000);
    long second = transcribing();
    engine.onSubmit =
        () -> {
          steal(second);
          return "shared-job";
        };
    advance(second);
    assertThat(row(second).engineJobId()).isNull();
    // 새 주인도 같은 키로 같은 접수를 쓴다 — 지우면 안 된다.
    assertThat(engine.discarded).isEmpty();
  }

  @Test
  void 예상_못한_오류도_실패로_센다() {
    long id = transcribing();
    engine.onSubmit =
        () -> {
          throw new IllegalStateException("시험");
        };
    for (int i = 0; i < 3; i++) {
      advanceSkippingBackoff(id);
    }
    assertThat(row(id).status()).isEqualTo(RecordingStatus.FAILED);
    assertThat(row(id).errorCode()).isEqualTo("INTERNAL_ERROR");
  }

  @Test
  void 서버가_내려가며_끊긴_호출은_세지_않고_선점을_놓는다() {
    long id = converting();
    converter.next =
        () -> {
          Thread.currentThread().interrupt();
          return new AudioOutcome.Failure("UNAVAILABLE", true);
        };
    advance(id);
    assertThat(Thread.interrupted()).isTrue();
    assertThat(row(id).attempts()).isZero();
    assertThat(row(id).leaseUntil()).isNull();
  }

  private void delete(long id) {
    callInTenant(
        1L,
        () -> {
          recordings.delete(id);
          return null;
        });
  }

  /** 선점이 끝나 다른 파드가 다시 잡은 상황. */
  private void steal(long id) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_RECORDING)
                .set(WIKI_RECORDING.LEASE_UNTIL, dbNow().plusHours(1))
                .where(WIKI_RECORDING.ID.eq(id))
                .execute());
  }

  // ── 노트 삭제 ───────────────────────────────────────────────────────────

  /** 변환한 소리의 저장 경로. */
  private Path audioPath(long id) {
    return callInTenant(
        1L, () -> files.find(recordings.findAudioFileId(id).orElseThrow()).orElseThrow());
  }

  @Test
  void 노트를_지우면_하위_노트의_녹음_파일까지_지운다() {
    long parent = pageId;
    Path audio = audioPath(ready());
    pageId =
        callInTenant(
            1L, () -> pageService.create(owner, spaceId, new CreatePageRequest(parent, "하위")).id());
    Path source = sourcePath(converting());
    assertThat(fileRows()).isEqualTo(2);

    callInTenant(
        1L,
        () -> {
          pageService.delete(owner, parent);
          return null;
        });
    assertThat(fileRows()).isZero();
    assertThat(audio).doesNotExist();
    assertThat(source).doesNotExist();
  }

  @Test
  void 스페이스를_지우면_녹음_파일도_지운다() {
    Path audio = audioPath(ready());
    Path source = sourcePath(converting());

    callInTenant(
        1L,
        () -> {
          spaceService.deleteTeamSpace(owner, spaceId);
          return null;
        });
    assertThat(fileRows()).isZero();
    assertThat(audio).doesNotExist();
    assertThat(source).doesNotExist();
  }

  /** {@link RowLockWaits#awaitLockWaiter(Future)} 를 검사 예외를 던질 수 없는 람다 안에서 부른다. */
  private static void awaitBlocked(Future<?> waiter) {
    try {
      RowLockWaits.awaitLockWaiter(waiter);
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  /** 변환 결과를 저장하는 도중(녹음 행을 잠근 채) {@code delete} 를 겹쳐 돌린다. */
  private void deleteWhileSaving(Runnable delete) throws Exception {
    converting();
    CountDownLatch saving = new CountDownLatch(1);
    // 저장 쪽이 잠금 대기를 지켜볼 삭제 작업 — 저장을 시작하기 전에 채운다.
    AtomicReference<Future<?>> deleter = new AtomicReference<>();
    RecordingFileStorage slow =
        new RecordingFileStorage(baseDsl, pathBuilder, fileStore) {
          @Override
          public long store(long uploaderId, String name, String mime, Path source) {
            saving.countDown();
            awaitBlocked(deleter.get());
            return super.store(uploaderId, name, mime, source);
          }
        };
    RecordingFileStorage original = files;
    files = slow;
    pipeline = pipeline(engine);
    files = original;
    long id = callInTenant(1L, () -> recordings.findByPage(pageId).getFirst().id());
    var pool = Executors.newSingleThreadExecutor();
    try {
      Future<?> deleting =
          pool.submit(
              () -> {
                await(saving);
                callInTenant(
                    1L,
                    () -> {
                      delete.run();
                      return null;
                    });
              });
      deleter.set(deleting);
      advance(id);
      deleting.get(30, TimeUnit.SECONDS); // 교착이면 어느 한쪽이 실패한다.
    } finally {
      pool.shutdownNow();
    }
    // 저장이 먼저 커밋되고, 삭제가 그 파일까지 지운다.
    assertThat(callInTenant(1L, () -> recordings.find(id))).isEmpty();
    assertThat(fileRows()).isZero();
  }

  @Test
  void 변환_저장과_스페이스_삭제가_겹쳐도_교착하지_않는다() throws Exception {
    deleteWhileSaving(() -> spaceService.deleteTeamSpace(owner, spaceId));
  }

  @Test
  void 변환_저장과_노트_삭제가_겹쳐도_교착하지_않는다() throws Exception {
    deleteWhileSaving(() -> pageService.delete(owner, pageId));
  }

  @Test
  void 삭제와_겹쳐_만들어진_하위_노트의_녹음_파일도_지운다() throws Exception {
    long parent = pageId;
    CountDownLatch created = new CountDownLatch(1);
    // 삭제는 이 스레드에서 돌므로, 끝났는지를 이 신호로 알린다.
    CompletableFuture<Void> deleted = new CompletableFuture<>();
    var pool = Executors.newSingleThreadExecutor();
    try {
      Future<?> creating =
          pool.submit(
              () ->
                  callInTenant(
                      1L,
                      () -> {
                        long child =
                            pageService
                                .create(owner, spaceId, new CreatePageRequest(parent, "하위"))
                                .id();
                        long id = recordings.insertUploading(child, owner, "a.wav", 3);
                        recordings.markConverting(id, storedFile("a.wav"));
                        created.countDown();
                        awaitBlocked(deleted);
                        return null;
                      }));
      await(created);
      callInTenant(
          1L,
          () -> {
            pageService.delete(owner, parent);
            return null;
          });
      deleted.complete(null);
      creating.get(30, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
    }
    assertThat(fileRows()).isZero();
  }

  @Test
  void 노트를_지우면_진행_중인_엔진_작업도_지우게_한다() {
    long id = transcribing();
    advance(id);
    String jobId = row(id).engineJobId();
    assertThat(jobId).isNotNull();

    callInTenant(
        1L,
        () -> {
          pageService.delete(owner, pageId);
          return null;
        });
    assertThat(events.stream(RecordingJobsAbandoned.class))
        .containsExactly(new RecordingJobsAbandoned(List.of(jobId)));
  }

  @Test
  void 엔진_작업_삭제가_실패해도_나머지를_지운다() throws Exception {
    CountDownLatch done = new CountDownLatch(2);
    SpeechEngine flaky =
        new FakeSpeechEngine() {
          @Override
          public void discard(String jobId) {
            done.countDown();
            throw new IllegalStateException("시험");
          }
        };
    RecordingJobDiscarder discarder = new RecordingJobDiscarder(flaky);
    try {
      discarder.onJobsAbandoned(new RecordingJobsAbandoned(List.of("a", "b")));
      assertThat(done.await(20, TimeUnit.SECONDS)).isTrue();
    } finally {
      discarder.destroy();
    }
  }

  // ── 스케줄러 ────────────────────────────────────────────────────────────

  @Test
  void 스케줄러는_바로_돌아오고_실행기에서_진행한다() throws Exception {
    long id = converting();
    CountDownLatch started = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    converter.next =
        () -> {
          started.countDown();
          await(release);
          return FakeConverter.success(1000);
        };
    RecordingScheduler scheduler = new RecordingScheduler(tenantRunner, recordings, pipeline, true);
    try {
      scheduler.onAdvanceRequested(new RecordingAdvanceRequested(1L, id));
      assertThat(started.await(20, TimeUnit.SECONDS)).isTrue();
      scheduler.runOnce(); // 변환이 끝나지 않았는데도 돌아온다.
      release.countDown();
      for (int i = 0; i < 200 && row(id).status() == RecordingStatus.CONVERTING; i++) {
        Thread.sleep(50);
      }
      assertThat(row(id).status()).isNotEqualTo(RecordingStatus.CONVERTING);
      assertThat(converter.calls).isEqualTo(1);
    } finally {
      release.countDown();
      scheduler.destroy();
    }
  }

  @Test
  void 스케줄러가_찾은_녹음을_실행기에서_진행한다() throws Exception {
    long id = converting();
    // 한 주기에 오래된 것부터 10개만 찾는다 — 다른 시험이 남긴 녹음에 밀리지 않게 맨 앞에 둔다.
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_RECORDING)
                .set(WIKI_RECORDING.UPDATED_AT, dbNow().minusYears(10))
                .where(WIKI_RECORDING.ID.eq(id))
                .execute());
    RecordingScheduler scheduler = new RecordingScheduler(tenantRunner, recordings, pipeline, true);
    try {
      scheduler.runOnce();
      for (int i = 0; i < 200 && row(id).status() == RecordingStatus.CONVERTING; i++) {
        Thread.sleep(50);
      }
      assertThat(row(id).status()).isEqualTo(RecordingStatus.TRANSCRIBING);
    } finally {
      scheduler.destroy();
    }
  }

  private static void await(CountDownLatch latch) {
    try {
      latch.await(20, TimeUnit.SECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }

  @Test
  void 가짜_엔진은_두_화자의_발화_4개를_준다() {
    pipeline = pipeline(new FakeSpeechEngine());
    long id = ready();
    assertThat(transcript(id)).hasSize(4);
    assertThat(transcript(id)).extracting(Utterance::speakerNo).containsOnly(1, 2);
  }
}
