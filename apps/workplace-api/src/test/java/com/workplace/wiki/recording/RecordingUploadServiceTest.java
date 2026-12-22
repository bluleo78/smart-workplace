package com.workplace.wiki.recording;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.TENANT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.drive.exception.DriveQuotaExceededException;
import com.workplace.drive.service.DriveQuotaService;
import com.workplace.file.storage.FileStore;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreateHtmlPageRequest;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.dto.StartRecordingRequest;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.service.RecordingAccess;
import com.workplace.wiki.recording.service.RecordingAdvanceRequested;
import com.workplace.wiki.recording.service.RecordingUploadCleanupScheduler;
import com.workplace.wiki.recording.service.RecordingUploadService;
import com.workplace.wiki.service.WikiHtmlPageService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareAccess;
import com.workplace.wiki.service.WikiSpaceService;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.ObjectMapper;

/**
 * 노트 녹음 나눠 올리기(WP-3231) HTTP 전 구간 — 시작·조각·완료와 권한·상한·거절.
 *
 * <p>일부러 {@code @Transactional} 을 달지 않는다 — 조각 받기의 짧은 트랜잭션, 완료의 "거절하되 지우기는 커밋", 커밋 뒤 임시 파일 삭제는 테스트
 * 트랜잭션이 감싸면 보이지 않는다.
 */
@RecordApplicationEvents
class RecordingUploadServiceTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwt;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiHtmlPageService htmlPageService;
  @Autowired RecordingPolicyRepository policies;
  @Autowired RecordingUploadService uploads;
  @Autowired RecordingUploadCleanupScheduler cleanup;
  @Autowired WikiRecordingRepository recordings;
  @Autowired DriveQuotaService quota;
  @Autowired FileStore fileStore;
  @Autowired ApplicationEvents events;

  /** WAV 머리 + 채움 — 내용 검사를 통과하는 100바이트 소리. */
  private static final byte[] SOUND = sound();

  private final List<Long> userIds = new ArrayList<>();
  private long owner;
  private long editor;
  private long viewer;
  private long outsider;
  private long spaceId;
  private long pageId;
  private Long originalQuota;

  private static byte[] sound() {
    byte[] out = new byte[100];
    byte[] header = "RIFF....WAVEfmt ".getBytes(StandardCharsets.US_ASCII);
    System.arraycopy(header, 0, out, 0, header.length);
    for (int i = header.length; i < out.length; i++) {
      out[i] = (byte) i;
    }
    return out;
  }

  @BeforeEach
  void seed() {
    callInTenant(
        1L,
        () -> {
          owner = human();
          editor = human();
          viewer = human();
          outsider = human();
          spaceId = spaceService.createTeamSpace(owner, "녹음-" + UUID.randomUUID()).id();
          spaceService.addMember(owner, spaceId, editor, "EDITOR");
          spaceService.addMember(owner, spaceId, viewer, "VIEWER");
          pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "회의")).id();
          enable(true);
          return null;
        });
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          enable(false);
          if (originalQuota != null) {
            baseDsl
                .update(TENANT)
                .set(TENANT.QUOTA_BYTES, originalQuota)
                .where(TENANT.ID.eq(1L))
                .execute();
            originalQuota = null;
          }
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.ID.eq(spaceId)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(userIds)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    userIds.clear();
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(baseDsl));
    userIds.add(id);
    return id;
  }

  private void enable(boolean enabled) {
    policies.save(1L, new RecordingPolicy(enabled, 90));
  }

  // ── HTTP 도우미 ─────────────────────────────────────────────────────────

  private ResultActions call(MockHttpServletRequestBuilder req, long userId) throws Exception {
    return mvc.perform(
        req.header(
            "Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L)));
  }

  private static MockHttpServletRequestBuilder startRequest(long page, String name, long size) {
    return post("/api/v1/wiki/pages/{id}/recordings", page)
        .contentType(MediaType.APPLICATION_JSON)
        .content("{\"fileName\":\"" + name + "\",\"size\":" + size + "}");
  }

  private long start(long caller, long size) throws Exception {
    String body =
        call(startRequest(pageId, "회의.wav", size), caller)
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.receivedBytes").value(0))
            .andExpect(jsonPath("$.chunkSize").value(8 * 1024 * 1024))
            .andReturn()
            .getResponse()
            .getContentAsString();
    return om.readTree(body).get("id").asLong();
  }

  private ResultActions chunk(long caller, long id, long offset, byte[] bytes) throws Exception {
    return call(
        put("/api/v1/wiki/recordings/{id}/chunks", id)
            .param("offset", String.valueOf(offset))
            .contentType(MediaType.APPLICATION_OCTET_STREAM)
            .content(bytes),
        caller);
  }

  private ResultActions complete(long caller, long id) throws Exception {
    return call(post("/api/v1/wiki/recordings/{id}/complete", id), caller);
  }

  private long uploadAll(byte[] content) throws Exception {
    long id = start(owner, content.length);
    chunk(owner, id, 0, content).andExpect(status().isOk());
    return id;
  }

  private Path part(long id) {
    return fileStore.rootDir().resolve("tenant-1/upload-sessions/rec-" + id + ".part");
  }

  private int recordingRows() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_RECORDING, WIKI_RECORDING.PAGE_ID.eq(pageId)));
  }

  private int fileRows() {
    return callInTenant(1L, () -> baseDsl.fetchCount(FILE, FILE.UPLOADED_BY.in(userIds)));
  }

  private String statusOf(long id) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_RECORDING.STATUS)
                .from(WIKI_RECORDING)
                .where(WIKI_RECORDING.ID.eq(id))
                .fetchOne(0, String.class));
  }

  private void insertRows(int count, long totalBytes) {
    callInTenant(
        1L,
        () -> {
          for (int i = 0; i < count; i++) {
            baseDsl
                .insertInto(WIKI_RECORDING)
                .set(WIKI_RECORDING.PAGE_ID, pageId)
                .set(WIKI_RECORDING.CREATED_BY, owner)
                .set(WIKI_RECORDING.STARTED_AT, dbNow())
                .set(WIKI_RECORDING.STATUS, i % 2 == 0 ? "UPLOADING" : "FAILED")
                .set(WIKI_RECORDING.FILE_NAME, "a.mp3")
                .set(WIKI_RECORDING.TOTAL_BYTES, totalBytes)
                .execute();
          }
          return null;
        });
  }

  // ── 올리기 ──────────────────────────────────────────────────────────────

  @Test
  void 조각을_다_받고_완료하면_CONVERTING_이다() throws Exception {
    long id = start(owner, SOUND.length);
    chunk(owner, id, 0, Arrays.copyOfRange(SOUND, 0, 40))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.receivedBytes").value(40));
    call(get("/api/v1/wiki/recordings/{id}/upload", id), owner)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.receivedBytes").value(40))
        .andExpect(jsonPath("$.size").value(SOUND.length));
    chunk(owner, id, 40, Arrays.copyOfRange(SOUND, 40, SOUND.length)).andExpect(status().isOk());

    complete(owner, id)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("CONVERTING"))
        .andExpect(jsonPath("$.startedAtConfirmed").value(false))
        .andExpect(jsonPath("$.canRetry").value(false))
        .andExpect(jsonPath("$.speakers").isEmpty())
        .andExpect(jsonPath("$.audioExpiresAt").isNotEmpty());

    var file =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(FILE.STORAGE_PATH, FILE.EXPIRES_AT, FILE.MIME_TYPE, FILE.SIZE_BYTES)
                    .from(WIKI_RECORDING)
                    .join(FILE)
                    .on(FILE.ID.eq(WIKI_RECORDING.SOURCE_FILE_ID))
                    .where(WIKI_RECORDING.ID.eq(id))
                    .fetchOne());
    assertThat(file).isNotNull();
    assertThat(file.get(FILE.EXPIRES_AT)).isNull();
    assertThat(file.get(FILE.MIME_TYPE)).isEqualTo("audio/wav");
    assertThat(file.get(FILE.SIZE_BYTES)).isEqualTo(SOUND.length);
    assertThat(Files.readAllBytes(fileStore.resolve(file.get(FILE.STORAGE_PATH)))).isEqualTo(SOUND);
    assertThat(part(id)).doesNotExist();
  }

  @Test
  void 파일_이름은_저장_경로에_들어가지_않는다() throws Exception {
    // 확장자 없는 점 이름 — 마지막 점 뒤를 확장자로 쓰면 이름이 경로(오류·로그에 남는다)에 섞이고 파일 시스템 이름 한도를 넘는다.
    String name = "2026.12.22 " + "인사 평가 회의 ".repeat(20);
    String body =
        call(startRequest(pageId, name, SOUND.length), owner)
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    long id = om.readTree(body).get("id").asLong();
    chunk(owner, id, 0, SOUND).andExpect(status().isOk());
    complete(owner, id).andExpect(status().isOk());

    var file =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(FILE.STORAGE_PATH, FILE.ORIGINAL_NAME)
                    .from(WIKI_RECORDING)
                    .join(FILE)
                    .on(FILE.ID.eq(WIKI_RECORDING.SOURCE_FILE_ID))
                    .where(WIKI_RECORDING.ID.eq(id))
                    .fetchOne());
    assertThat(file.get(FILE.STORAGE_PATH)).endsWith(".wav").doesNotContain("인사");
    assertThat(file.get(FILE.ORIGINAL_NAME)).isEqualTo(name.strip());
  }

  @Test
  void 위치가_어긋나면_409_와_받은_바이트() throws Exception {
    long id = start(owner, SOUND.length);
    chunk(owner, id, 5, SOUND)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.receivedBytes").value("0"));

    byte[] first = Arrays.copyOfRange(SOUND, 0, 40);
    chunk(owner, id, 0, first).andExpect(status().isOk());
    chunk(owner, id, 0, first)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.receivedBytes").value("40"));
    assertThat(Files.size(part(id))).isEqualTo(40);
  }

  @Test
  void 같은_조각을_동시에_보내면_하나만_받는다() throws Exception {
    long id = start(owner, SOUND.length);
    byte[] first = Arrays.copyOfRange(SOUND, 0, 40);
    // 둘 다 사전 확인을 지난 뒤 본문을 받게 해, 잠근 행 아래의 재확인을 시험한다.
    CountDownLatch bothReading = new CountDownLatch(2);
    var pool = Executors.newFixedThreadPool(2);
    try {
      List<Future<Boolean>> results = new ArrayList<>();
      for (int i = 0; i < 2; i++) {
        results.add(
            pool.submit(
                () -> {
                  TenantContext.set(1L);
                  try {
                    InputStream gated =
                        new ByteArrayInputStream(first) {
                          private boolean waited;

                          @Override
                          public synchronized int read(byte[] b, int off, int len) {
                            if (!waited) {
                              waited = true;
                              bothReading.countDown();
                              try {
                                bothReading.await(10, TimeUnit.SECONDS);
                              } catch (InterruptedException e) {
                                Thread.currentThread().interrupt();
                              }
                            }
                            return super.read(b, off, len);
                          }
                        };
                    uploads.receiveChunk(owner, id, 0, first.length, gated);
                    return true;
                  } catch (RecordingException e) {
                    assertThat(e.errors()).containsEntry("receivedBytes", "40");
                    return false;
                  } finally {
                    TenantContext.clear();
                  }
                }));
      }
      assertThat(
              List.of(
                  results.get(0).get(30, TimeUnit.SECONDS),
                  results.get(1).get(30, TimeUnit.SECONDS)))
          .containsExactlyInAnyOrder(true, false);
    } finally {
      pool.shutdownNow();
    }
    assertThat(Files.readAllBytes(part(id))).isEqualTo(first);
  }

  @Test
  void 조각이_전체_크기를_넘거나_비면_400() throws Exception {
    long id = start(owner, 40);
    chunk(owner, id, 0, SOUND).andExpect(status().isBadRequest());
    chunk(owner, id, 0, new byte[0]).andExpect(status().isBadRequest());
  }

  @Test
  void 덜_받고_완료하면_409_이고_UPLOADING_그대로() throws Exception {
    long id = start(owner, SOUND.length);
    chunk(owner, id, 0, Arrays.copyOfRange(SOUND, 0, 40)).andExpect(status().isOk());

    complete(owner, id)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.receivedBytes").value("40"));
    assertThat(statusOf(id)).isEqualTo("UPLOADING");
    assertThat(fileRows()).isZero();
  }

  @Test
  void 완료를_두_번_불러도_file_행은_하나() throws Exception {
    long id = uploadAll(SOUND);
    complete(owner, id).andExpect(status().isOk());
    complete(owner, id)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("CONVERTING"));
    assertThat(fileRows()).isEqualTo(1);
    // 커밋 뒤 진행 요청은 처음 완료할 때 한 번만 낸다.
    assertThat(events.stream(RecordingAdvanceRequested.class))
        .containsExactly(new RecordingAdvanceRequested(1L, id));
    // 완료 뒤 조각은 받지 않는다 — 임시 파일이 다시 생기지 않는다.
    chunk(owner, id, SOUND.length, new byte[] {1}).andExpect(status().isConflict());
    assertThat(part(id)).doesNotExist();
  }

  @Test
  void 임시_파일이_사라졌으면_404_이고_행을_지운다() throws Exception {
    long id = uploadAll(SOUND);
    Files.delete(part(id));
    complete(owner, id).andExpect(status().isNotFound());
    assertThat(recordingRows()).isZero();
  }

  // ── 거절 ────────────────────────────────────────────────────────────────

  @Test
  void 꺼진_워크스페이스는_409() throws Exception {
    long id = start(owner, SOUND.length);
    callInTenant(
        1L,
        () -> {
          enable(false);
          return null;
        });
    call(startRequest(pageId, "a.wav", 10), owner)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_DISABLED"));
    chunk(owner, id, 0, SOUND)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_DISABLED"));
  }

  @Test
  void 엔진_없으면_409() {
    // 켜진 워크스페이스라도 엔진 설정이 none 이면 쓸 수 없다 — 설정값이 다른 빈은 컨텍스트를 새로 띄우지 않고 직접 만든다.
    // 배포가 WIKI_STT_TYPE 을 빈 문자열로 넣어도 none 과 같다.
    for (String type : List.of("none", "", " ")) {
      RecordingAccess noEngine = new RecordingAccess(null, null, policies, type);
      assertThatThrownBy(
              () ->
                  callInTenant(
                      1L,
                      () -> {
                        noEngine.requireUsable();
                        return null;
                      }))
          .isInstanceOfSatisfying(
              RecordingException.class,
              e -> assertThat(e.errors()).containsEntry("code", "RECORDING_DISABLED"));
    }
  }

  @Test
  void 보기_권한은_403() throws Exception {
    call(startRequest(pageId, "a.wav", 10), viewer).andExpect(status().isForbidden());
  }

  @Test
  void 비멤버는_404() throws Exception {
    call(startRequest(pageId, "a.wav", 10), outsider).andExpect(status().isNotFound());
    long id = start(owner, SOUND.length);
    call(get("/api/v1/wiki/recordings/{id}/upload", id), outsider).andExpect(status().isNotFound());
    chunk(outsider, id, 0, SOUND).andExpect(status().isNotFound());
    complete(outsider, id).andExpect(status().isNotFound());
    complete(owner, Long.MAX_VALUE).andExpect(status().isNotFound());
  }

  @Test
  void 공유_링크_토큰으로는_열리지_않는다() throws Exception {
    String token = "wsh_test" + UUID.randomUUID().toString().replace("-", "");
    callInTenant(
        1L,
        () ->
            baseDsl
                .insertInto(WIKI_PAGE_SHARE)
                .set(WIKI_PAGE_SHARE.PAGE_ID, pageId)
                .set(WIKI_PAGE_SHARE.SPACE_ID, spaceId)
                .set(WIKI_PAGE_SHARE.TOKEN, token)
                .set(WIKI_PAGE_SHARE.AUDIENCE, "WORKSPACE")
                .set(WIKI_PAGE_SHARE.PERMISSION, "EDIT")
                .set(WIKI_PAGE_SHARE.INCLUDE_CHILDREN, false)
                .set(WIKI_PAGE_SHARE.CREATED_BY, owner)
                .execute());
    // 대조: 같은 토큰은 노트 읽기에는 통한다.
    call(get("/api/v1/wiki/pages/{id}", pageId).header(WikiShareAccess.HEADER, token), outsider)
        .andExpect(status().isOk());
    call(startRequest(pageId, "a.wav", 10).header(WikiShareAccess.HEADER, token), outsider)
        .andExpect(status().isNotFound());
  }

  @Test
  void HTML_페이지는_거절() throws Exception {
    long html =
        callInTenant(
            1L,
            () ->
                htmlPageService
                    .create(owner, spaceId, new CreateHtmlPageRequest(null, "문서", "<p>a</p>"))
                    .id());
    call(startRequest(html, "a.wav", 10), owner).andExpect(status().isConflict());
  }

  @Test
  void 올린_사람이_아니면_이어_올릴_수_없다() throws Exception {
    long id = start(owner, SOUND.length);
    call(get("/api/v1/wiki/recordings/{id}/upload", id), editor).andExpect(status().isNotFound());
    chunk(editor, id, 0, SOUND).andExpect(status().isNotFound());
    complete(editor, id).andExpect(status().isNotFound());
  }

  @Test
  void 상한_파일_크기는_400_이고_21번째는_409() throws Exception {
    call(startRequest(pageId, "a.wav", 1_073_741_825L), owner)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_TOO_LARGE"));

    insertRows(19, 10);
    start(owner, 10);
    call(startRequest(pageId, "a.wav", 10), owner)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_LIMIT"));
  }

  @Test
  void 상한_용량은_열린_올리기의_크기를_더해_본다() throws Exception {
    callInTenant(
        1L,
        () -> {
          originalQuota =
              baseDsl
                  .select(TENANT.QUOTA_BYTES)
                  .from(TENANT)
                  .where(TENANT.ID.eq(1L))
                  .fetchOne(0, Long.class);
          baseDsl
              .update(TENANT)
              .set(TENANT.QUOTA_BYTES, quota.usedBytes() + 1000)
              .where(TENANT.ID.eq(1L))
              .execute();
          return null;
        });
    start(owner, 600);
    assertThatThrownBy(
            () ->
                callInTenant(
                    1L,
                    () -> uploads.start(owner, pageId, new StartRecordingRequest("b.wav", 600L))))
        .isInstanceOf(DriveQuotaExceededException.class);
  }

  // ── 버려진 올리기 정리 ──────────────────────────────────────────────────

  /** 마지막으로 바뀐 지 하루가 넘은 것으로 한다. */
  private void age(long id) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_RECORDING)
                .set(WIKI_RECORDING.UPDATED_AT, dbNow().minusHours(25))
                .where(WIKI_RECORDING.ID.eq(id))
                .execute());
  }

  private static Path aged(Path file) throws Exception {
    return Files.setLastModifiedTime(
        file, FileTime.from(Instant.now().minus(Duration.ofHours(25))));
  }

  @Test
  void 하루_넘게_멈춘_올리기만_행과_임시_파일을_지운다() throws Exception {
    long abandoned = uploadAll(SOUND);
    age(abandoned);
    long fresh = uploadAll(SOUND);
    long converting = uploadAll(SOUND);
    complete(owner, converting).andExpect(status().isOk());
    age(converting);

    cleanup.purgeExpired();

    assertThat(statusOf(abandoned)).isNull();
    assertThat(part(abandoned)).doesNotExist();
    assertThat(statusOf(fresh)).isEqualTo("UPLOADING");
    assertThat(part(fresh)).exists();
    assertThat(statusOf(converting)).isEqualTo("CONVERTING");
    assertThat(fileRows()).isEqualTo(1);
    // 지운 뒤 늦게 온 조각·완료는 없는 녹음으로 답한다.
    complete(owner, abandoned).andExpect(status().isNotFound());
  }

  @Test
  void 완료가_용량으로_거절된_올리기도_나중에_정리된다() throws Exception {
    long id = uploadAll(SOUND);
    callInTenant(
        1L,
        () -> {
          originalQuota =
              baseDsl
                  .select(TENANT.QUOTA_BYTES)
                  .from(TENANT)
                  .where(TENANT.ID.eq(1L))
                  .fetchOne(0, Long.class);
          return baseDsl
              .update(TENANT)
              .set(TENANT.QUOTA_BYTES, 1L)
              .where(TENANT.ID.eq(1L))
              .execute();
        });
    complete(owner, id).andExpect(status().isConflict());
    assertThat(statusOf(id)).isEqualTo("UPLOADING");

    age(id);
    cleanup.purgeExpired();
    assertThat(recordingRows()).isZero();
    assertThat(part(id)).doesNotExist();
  }

  @Test
  void 처리_중이라_잠긴_올리기는_정리가_건너뛴다() throws Exception {
    long id = uploadAll(SOUND);
    age(id);
    var pool = Executors.newSingleThreadExecutor();
    try {
      callInTenant(
          1L,
          () -> {
            recordings.lock(id).orElseThrow();
            try {
              // 잠금을 기다리지 않고 끝나야 한다.
              pool.submit(cleanup::purgeExpired).get(20, TimeUnit.SECONDS);
            } catch (Exception e) {
              throw new IllegalStateException(e);
            }
            return null;
          });
    } finally {
      pool.shutdownNow();
    }
    assertThat(part(id)).exists();
    complete(owner, id).andExpect(status().isOk());
  }

  @Test
  void 주인_없는_옛_임시_파일을_지우고_드라이브_것은_둔다() throws Exception {
    long live = uploadAll(SOUND);
    aged(part(live));
    Path dir = part(live).getParent();
    // 파드가 갑자기 죽으면 남는 것들 — 행이 없는 모으는 파일, 조각, 변환 결과.
    Path orphan = aged(Files.writeString(dir.resolve("rec-999999999.part"), "a"));
    Path chunk = aged(Files.writeString(dir.resolve("rec-" + live + ".1.chunk"), "a"));
    Path converted = aged(Files.writeString(dir.resolve("rec-999999999.1.m4a"), "a"));
    Path recent = Files.writeString(dir.resolve("rec-999999998.part"), "a");
    Path drive = aged(Files.writeString(dir.resolve(UUID.randomUUID() + ".part"), "a"));
    try {
      cleanup.purgeExpired();

      assertThat(orphan).doesNotExist();
      assertThat(chunk).doesNotExist();
      assertThat(converted).doesNotExist();
      assertThat(part(live)).exists();
      assertThat(recent).exists();
      assertThat(drive).exists();
    } finally {
      Files.deleteIfExists(recent);
      Files.deleteIfExists(drive);
    }
  }

  @Test
  void 노트를_지우면_올리던_임시_파일도_지운다() throws Exception {
    long id = uploadAll(SOUND);
    callInTenant(
        1L,
        () -> {
          pageService.delete(owner, pageId);
          return null;
        });
    assertThat(part(id)).doesNotExist();
  }

  // ── 내용 검사 ───────────────────────────────────────────────────────────

  @Test
  void 영상과_글_파일은_완료에서_400_이고_파일이_남지_않는다() throws Exception {
    for (byte[] bad :
        List.of(AudioSnifferTest.mp4("vide"), "회의록 글".getBytes(StandardCharsets.UTF_8))) {
      long id = uploadAll(bad);
      complete(owner, id)
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors.code").value("NOT_AUDIO"));
      assertThat(part(id)).doesNotExist();
    }
    assertThat(fileRows()).isZero();
  }

  @Test
  void 내용_검사에_실패한_complete_는_행과_part_파일을_지운다() throws Exception {
    long id = uploadAll("이름만 mp3 인 글".getBytes(StandardCharsets.UTF_8));
    assertThat(part(id)).exists();
    complete(owner, id).andExpect(status().isBadRequest());
    assertThat(recordingRows()).isZero();
    assertThat(part(id)).doesNotExist();
  }
}
