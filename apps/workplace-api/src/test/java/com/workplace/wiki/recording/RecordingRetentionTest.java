package com.workplace.wiki.recording;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_RECORDING;
import static com.workplace.jooq.Tables.WIKI_RECORDING_SPEAKER;
import static com.workplace.jooq.Tables.WIKI_RECORDING_UTTERANCE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.file.service.FileCleanupService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.dto.RecordingPolicyResponse;
import com.workplace.wiki.recording.dto.RecordingStatus;
import com.workplace.wiki.recording.engine.Utterance;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.RecordingRow;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.recording.service.RecordingFileStorage;
import com.workplace.wiki.recording.service.RecordingPolicyService;
import com.workplace.wiki.recording.service.RecordingRetentionScheduler;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiSpaceService;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import org.jooq.Condition;
import org.jooq.Table;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * 소리 보관 정리와 녹음 정책 API(WP-3232 Task 3) — 보관 기간이 지난 녹음의 소리만 지우고 전문·화자는 남기는지, 정책 읽기·바꾸기·미리보기와 권한.
 *
 * <p>소리 파일은 커밋 뒤에 지워지므로 {@code @Transactional} 을 달지 않는다. 녹음의 나이는 {@code ready_at}·{@code
 * created_at} 을 과거로 옮겨 만든다.
 */
class RecordingRetentionTest extends IntegrationTestBase {

  private static final String POLICY_URL = "/api/v1/admin/wiki/recording-policy";

  @Autowired MockMvc mvc;
  @Autowired JwtTokenProvider jwt;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired RecordingPolicyRepository policies;
  @Autowired WikiRecordingRepository recordings;
  @Autowired RecordingFileStorage files;
  @Autowired RecordingRetentionScheduler retention;
  @Autowired RecordingPolicyService policyService;
  @Autowired FileCleanupService fileCleanup;

  private final List<Long> userIds = new ArrayList<>();
  private long owner;
  private long admin;
  private long spaceId;
  private long pageId;

  @BeforeEach
  void seed() {
    callInTenant(
        1L,
        () -> {
          owner = human();
          admin = human();
          TestFixtures.grantRole(baseDsl, admin, "ADMIN");
          spaceId = spaceService.createTeamSpace(owner, "보관-" + UUID.randomUUID()).id();
          pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "회의")).id();
          policies.save(1L, new RecordingPolicy(true, 90));
          return null;
        });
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
          baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    userIds.clear();
  }

  // ── 도우미 ──────────────────────────────────────────────────────────────

  private long human() {
    long id = withMembership(TestFixtures.createHuman(baseDsl));
    userIds.add(id);
    return id;
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long userId) throws Exception {
    return mvc.perform(
        req.header(
            "Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L)));
  }

  private ResultActions putPolicy(long caller, String body) throws Exception {
    return call(put(POLICY_URL).contentType(MediaType.APPLICATION_JSON).content(body), caller);
  }

  private void policy(boolean enabled, Integer retentionDays) {
    callInTenant(
        1L,
        () -> {
          policies.save(1L, new RecordingPolicy(enabled, retentionDays));
          return null;
        });
  }

  /** 원본·변환한 소리가 디스크에 있고 전문·화자가 있는 준비된 녹음. 준비된 때를 daysAgo 일 전으로 옮긴다. */
  private long readyAged(int daysAgo) {
    long id =
        callInTenant(
            1L,
            () -> {
              long rid = recordings.insertUploading(pageId, owner, "회의.wav", 3);
              recordings.markConverting(rid, store("audio/wav", ".wav"));
              recordings.insertSegment(rid, store("audio/mp4", ".m4a"), 1000);
              recordings.markReady(rid, "fake", true);
              recordings.replaceTranscript(
                  rid,
                  List.of(
                      new Utterance(1, 0, 900, 1, "말 1"), new Utterance(2, 1000, 1900, 2, "말 2")));
              recordings.upsertSpeaker(rid, 1, "김민수", null);
              return rid;
            });
    age(id, daysAgo, daysAgo);
    return id;
  }

  /** 저장소에 소리 파일을 넣고 file id 를 돌려준다(트랜잭션 안에서 부른다). */
  private long store(String mime, String suffix) {
    try {
      Path source = Files.createTempFile("retention-src-", suffix);
      Files.writeString(source, "audio");
      return files.store(owner, "회의" + suffix, mime, source);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** 준비된 때·만든 때를 과거로 옮긴다 — readyDaysAgo 가 null 이면 ready_at 을 비운다. */
  private void age(long id, Integer readyDaysAgo, int createdDaysAgo) {
    callInTenant(
        1L,
        () -> {
          OffsetDateTime now = dbNow();
          return baseDsl
              .update(WIKI_RECORDING)
              .set(
                  WIKI_RECORDING.READY_AT,
                  readyDaysAgo == null ? null : now.minusDays(readyDaysAgo))
              .set(WIKI_RECORDING.CREATED_AT, now.minusDays(createdDaysAgo))
              .where(WIKI_RECORDING.ID.eq(id))
              .execute();
        });
  }

  private void setStatus(long id, RecordingStatus status) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WIKI_RECORDING)
                .set(WIKI_RECORDING.STATUS, status.name())
                .where(WIKI_RECORDING.ID.eq(id))
                .execute());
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

  private RecordingRow row(long id) {
    return callInTenant(1L, () -> recordings.find(id).orElseThrow());
  }

  /** 녹음이 가리키는 소리 파일(원본·변환한 소리)의 디스크 경로. */
  private List<Path> audioPaths(long id) {
    return callInTenant(
        1L,
        () ->
            recordings.findFileIds(List.of(id)).stream()
                .map(fileId -> files.find(fileId).orElseThrow())
                .toList());
  }

  private int purge() {
    return callInTenantWithoutTx(() -> retention.purgeCurrentTenant());
  }

  /** 운영처럼 테넌트만 세우고 트랜잭션 없이 부른다 — 정리는 녹음마다 짧은 트랜잭션을 연다. */
  private <T> T callInTenantWithoutTx(Supplier<T> body) {
    TenantContext.set(1L);
    try {
      return body.get();
    } finally {
      TenantContext.clear();
    }
  }

  private int count(Table<?> table, Condition condition) {
    return callInTenant(1L, () -> baseDsl.fetchCount(table, condition));
  }

  // ── 보관 정리 ───────────────────────────────────────────────────────────

  @Test
  void 보관_91일_된_소리만_지우고_전문은_남긴다() {
    long old = readyAged(91);
    long young = readyAged(89);
    List<Path> oldPaths = audioPaths(old);
    List<Path> youngPaths = audioPaths(young);
    assertThat(oldPaths).hasSize(2);
    oldPaths.forEach(p -> assertThat(p).exists());

    assertThat(purge()).isEqualTo(1);

    assertThat(row(old).audioDeletedAt()).isNotNull();
    oldPaths.forEach(p -> assertThat(p).doesNotExist());
    assertThat(callInTenant(1L, () -> recordings.findFileIds(List.of(old)))).isEmpty();
    assertThat(count(WIKI_RECORDING_UTTERANCE, WIKI_RECORDING_UTTERANCE.RECORDING_ID.eq(old)))
        .isEqualTo(2);
    assertThat(count(WIKI_RECORDING_SPEAKER, WIKI_RECORDING_SPEAKER.RECORDING_ID.eq(old)))
        .isEqualTo(1);

    assertThat(row(young).audioDeletedAt()).isNull();
    youngPaths.forEach(p -> assertThat(p).exists());
  }

  @Test
  void 계속_보관이면_아무것도_지우지_않는다() {
    policy(true, null);
    long id = readyAged(400);
    assertThat(purge()).isZero();
    assertThat(row(id).audioDeletedAt()).isNull();
  }

  @Test
  void 실패한_녹음은_올린_날부터_센다() {
    long id = readyAged(0);
    setStatus(id, RecordingStatus.FAILED);
    age(id, null, 91);
    assertThat(purge()).isEqualTo(1);
    assertThat(row(id).audioDeletedAt()).isNotNull();
  }

  @Test
  void 올리는_중인_녹음은_보관_정리가_건드리지_않는다() {
    long id = callInTenant(1L, () -> recordings.insertUploading(pageId, owner, "a.wav", 3));
    age(id, null, 100);
    assertThat(purge()).isZero();
    assertThat(row(id).audioDeletedAt()).isNull();
  }

  @Test
  void 다시_변환_중인_녹음은_옛_준비_시각이_오래돼도_정리하지_않는다() {
    long id = readyAged(91);
    setStatus(id, RecordingStatus.CONVERTING);
    assertThat(callInTenant(1L, () -> recordings.countAudioExpired(90))).isZero();
    assertThat(purge()).isZero();
    assertThat(row(id).audioDeletedAt()).isNull();
    setStatus(id, RecordingStatus.TRANSCRIBING);
    assertThat(purge()).isZero();
    audioPaths(id).forEach(p -> assertThat(p).exists());
  }

  @Test
  void 고른_뒤_잠그기_전에_다시_변환하면_소리를_지우지_않는다() throws Exception {
    long id = readyAged(91);
    // 다시 변환이 행을 잡은 동안 정리가 옛 상태로 이 녹음을 골라 잠금을 기다리고, 그 뒤 다시 변환이 커밋된다.
    Object removed =
        RowLockWaits.race(
            txManager,
            1L,
            () -> {
              recordings.lock(id);
              recordings.restart(id, RecordingStatus.CONVERTING);
            },
            this::purge);
    assertThat(removed).isEqualTo(0);
    assertThat(row(id).audioDeletedAt()).isNull();
    assertThat(audioPaths(id)).hasSize(2).allSatisfy(p -> assertThat(p).exists());
  }

  @Test
  void 도는_사이_계속_보관으로_바꾸면_남은_녹음은_지우지_않는다() throws Exception {
    long first = readyAged(91);
    long second = readyAged(91);
    // 첫 녹음의 잠금을 기다리는 사이 기간이 바뀐다 — 그 녹음은 이미 옛 기간으로 시작했고, 다음 녹음부터는 바뀐 기간을 본다.
    Object removed =
        RowLockWaits.race(
            txManager,
            1L,
            () -> {
              recordings.lock(first);
              policies.save(1L, new RecordingPolicy(true, null));
            },
            this::purge);
    assertThat(removed).isEqualTo(1);
    assertThat(row(first).audioDeletedAt()).isNotNull();
    assertThat(row(second).audioDeletedAt()).isNull();
  }

  @Test
  void 선점_중인_녹음은_다음_회차로_미룬다() {
    long id = readyAged(91);
    leaseUntil(id, callInTenant(1L, () -> dbNow().plusMinutes(10)));
    assertThat(purge()).isZero();
    assertThat(row(id).audioDeletedAt()).isNull();
    audioPaths(id).forEach(p -> assertThat(p).exists());

    leaseUntil(id, null);
    assertThat(purge()).isEqualTo(1);
    assertThat(row(id).audioDeletedAt()).isNotNull();
  }

  @Test
  void 기능이_꺼져도_보관_정리는_돈다() {
    policy(false, 90);
    long id = readyAged(91);
    assertThat(purge()).isEqualTo(1);
    assertThat(row(id).audioDeletedAt()).isNotNull();
  }

  @Test
  void 임시_파일_정리가_녹음을_지우지_않는다() {
    long id = readyAged(1);
    List<Path> paths = audioPaths(id);
    fileCleanup.cleanupExpiredFiles();
    paths.forEach(p -> assertThat(p).exists());
    assertThat(audioPaths(id)).hasSize(2);
  }

  // ── 정책 API ────────────────────────────────────────────────────────────

  @Test
  void 정책_미리보기는_지금_지워질_개수를_준다() throws Exception {
    readyAged(40);
    readyAged(20);
    call(get(POLICY_URL + "/preview").param("retentionDays", "30"), admin)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.expiringNow").value(1));
    call(get(POLICY_URL + "/preview"), admin)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.expiringNow").value(0));
  }

  @Test
  void 정책을_읽으면_엔진_주소의_host_만_준다() throws Exception {
    // 설정을 바꾼 컨텍스트를 새로 띄우지 않게 서비스를 직접 만든다.
    RecordingPolicyService http =
        new RecordingPolicyService(
            policies,
            recordings,
            retention,
            txManager,
            "http",
            "https://stt.example.internal:8443/v1");
    RecordingPolicyResponse res = callInTenant(1L, http::get);
    assertThat(res.engineHost()).isEqualTo("stt.example.internal");
    assertThat(res.engineName()).isNotBlank();
    assertThat(res.enabled()).isTrue();
    assertThat(res.retentionDays()).isEqualTo(90);

    // 실제 빈(테스트 설정: 가짜 엔진, 주소 없음)도 같은 모양으로 답한다.
    call(get(POLICY_URL), admin)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.enabled").value(true))
        .andExpect(jsonPath("$.retentionDays").value(90))
        .andExpect(jsonPath("$.engineName").value("fake"))
        .andExpect(jsonPath("$.engineHost").doesNotExist());
  }

  @Test
  void 엔진이_없으면_켤_수_없다() {
    RecordingPolicyService none =
        new RecordingPolicyService(policies, recordings, retention, txManager, "none", "");
    assertThatThrownBy(
            () -> callInTenantWithoutTx(() -> none.update(new RecordingPolicy(true, 90))))
        .isInstanceOfSatisfying(
            RecordingException.class,
            e -> assertThat(e.errors()).containsEntry("code", "RECORDING_DISABLED"));
    RecordingPolicyResponse res = callInTenant(1L, none::get);
    assertThat(res.engineName()).isNull();
    assertThat(res.engineHost()).isNull();
    // 끄는 것은 엔진이 없어도 된다.
    assertThat(callInTenantWithoutTx(() -> none.update(new RecordingPolicy(false, 30))).enabled())
        .isFalse();
  }

  @Test
  void 보관_기간은_정한_값만_받는다() throws Exception {
    putPolicy(admin, "{\"enabled\":true,\"retentionDays\":45}")
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.code").value("RECORDING_INVALID_RETENTION"));
    for (String days : List.of("30", "90", "365", "null")) {
      putPolicy(admin, "{\"enabled\":true,\"retentionDays\":" + days + "}")
          .andExpect(status().isOk())
          .andExpect(jsonPath("$.enabled").value(true));
    }
    assertThat(callInTenant(1L, () -> policies.find(1L).retentionDays())).isNull();
  }

  @Test
  void 기간을_줄이면_바로_정리한다() throws Exception {
    policy(true, null);
    long id = readyAged(40);
    putPolicy(admin, "{\"enabled\":true,\"retentionDays\":30}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.retentionDays").value(30));
    assertThat(row(id).audioDeletedAt()).isNotNull();
  }

  @Test
  void 정책_API는_wiki_share_manage_가_필요하다() throws Exception {
    call(get(POLICY_URL), owner).andExpect(status().isForbidden());
    putPolicy(owner, "{\"enabled\":false,\"retentionDays\":30}").andExpect(status().isForbidden());
    call(get(POLICY_URL + "/preview").param("retentionDays", "30"), owner)
        .andExpect(status().isForbidden());
    assertThat(callInTenant(1L, () -> policies.find(1L))).isEqualTo(new RecordingPolicy(true, 90));
  }
}
