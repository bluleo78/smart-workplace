package com.workplace.file.controller;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.TENANT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.drive.exception.DriveQuotaExceededException;
import com.workplace.drive.service.DriveQuotaService;
import com.workplace.file.storage.FileStore;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import javax.imageio.ImageIO;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * 파일 업로드·조회 API({@code /api/v1/files})가 권한 없는 일반 계정에도 열려 있는지 검증한다(WP-3241).
 *
 * <p>예전에는 카탈로그에 없는 {@code ai:write} 를 요구해 모든 계정이 403 이었다. 인증만 요구하고, 소유권은 서비스가 업로더 본인으로 거른다. 커밋된 시드를
 * 쓰므로 {@code @Transactional} 을 달지 않고 {@link #cleanup} 이 정리한다.
 */
class FileUploadPermissionIntegrationTest extends IntegrationTestBase {
  @Autowired MockMvc mockMvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ObjectMapper objectMapper;
  @MockitoSpyBean DriveQuotaService quotaService;
  @MockitoSpyBean FileStore fileStore;

  private final List<Long> userIds = new ArrayList<>();
  private long owner;
  private long other;

  /** 권한을 따로 주지 않은 일반 사용자 두 명(업로더·타인)을 만든다. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              st -> {
                owner = withMembership(TestFixtures.createHuman(dsl));
                other = withMembership(TestFixtures.createHuman(dsl));
              });
      userIds.add(owner);
      userIds.add(other);
    } finally {
      TenantContext.clear();
    }
  }

  /** 커밋된 시드(감사 로그·파일 행·사용자)를 지운다. */
  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
          dsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(userIds)).execute();
          dsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    userIds.clear();
  }

  private String bearer(long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId, 1L);
  }

  /** owner 가 a.txt 를 올리고 응답의 파일 id 를 돌려준다. */
  private long uploadAsOwner() throws Exception {
    String body =
        mockMvc
            .perform(
                multipart("/api/v1/files")
                    .file(new MockMultipartFile("files", "a.txt", "text/plain", "hello".getBytes()))
                    .header("Authorization", bearer(owner)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[0].id").exists())
            .andExpect(jsonPath("$[0].originalName").value("a.txt"))
            .andReturn()
            .getResponse()
            .getContentAsString();
    return objectMapper.readTree(body).get(0).get("id").asLong();
  }

  /** 권한이 없는 일반 사용자도 올리고, 자기 파일 정보·내용을 읽을 수 있다. */
  @Test
  void uploadAndReadOwnFile_withoutAiWritePermission_returnsOk() throws Exception {
    long id = uploadAsOwner();

    mockMvc
        .perform(get("/api/v1/files/" + id).header("Authorization", bearer(owner)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(id));
    mockMvc
        .perform(get("/api/v1/files/" + id + "/content").header("Authorization", bearer(owner)))
        .andExpect(status().isOk())
        .andExpect(content().string("hello"));
  }

  /**
   * 테넌트#1 한도를 「지금 사용량 + room」으로 잠시 바꿔 {@code body} 를 돌리고 되돌린다(WP-3241) — 커밋되는 테스트라 한도도 직접 복원한다.
   * StagedUploadIntegrationTest 와 같은 방식이다.
   */
  private void withQuotaRoom(long room, Runnable body) {
    long previous =
        callInTenant(
            1L,
            () -> {
              long prev =
                  dsl.select(TENANT.QUOTA_BYTES)
                      .from(TENANT)
                      .where(TENANT.ID.eq(1L))
                      .fetchOne(TENANT.QUOTA_BYTES);
              dsl.update(TENANT)
                  .set(TENANT.QUOTA_BYTES, quotaService.usedBytes() + room)
                  .where(TENANT.ID.eq(1L))
                  .execute();
              return prev;
            });
    try {
      body.run();
    } finally {
      cleanupInTenant(
          1L,
          () ->
              dsl.update(TENANT)
                  .set(TENANT.QUOTA_BYTES, previous)
                  .where(TENANT.ID.eq(1L))
                  .execute());
    }
  }

  /** 코어 업로드도 테넌트 저장 한도를 본다(WP-3241) — 넘으면 스테이징 업로드와 같은 409 이고 FILE 행이 남지 않는다. 한도 안이면 올라간다. */
  @Test
  void upload_overTenantQuota_returnsConflict_andLeavesNoFileRow() {
    withQuotaRoom(
        2,
        () -> {
          try {
            mockMvc
                .perform(
                    multipart("/api/v1/files")
                        .file(
                            new MockMultipartFile(
                                "files", "a.txt", "text/plain", "hello".getBytes()))
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value(containsString("저장 용량을 초과했습니다")));
            mockMvc
                .perform(
                    multipart("/api/v1/files")
                        .file(
                            new MockMultipartFile("files", "b.txt", "text/plain", "hi".getBytes()))
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isOk());
          } catch (Exception e) {
            throw new IllegalStateException(e);
          }
          assertThat(callInTenant(1L, () -> dsl.fetchCount(FILE, FILE.UPLOADED_BY.eq(owner))))
              .isEqualTo(1);
        });
  }

  /** 4x4 PNG 바이트 — 썸네일이 만들어지는 이미지 업로드용. */
  private static byte[] tinyPng() throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ImageIO.write(new BufferedImage(4, 4, BufferedImage.TYPE_INT_RGB), "png", out);
    return out.toByteArray();
  }

  /** owner 로 이미지 한 장을 코어 업로드에 올리고 결과를 돌려준다. */
  private ResultActions uploadPngAsOwner() throws Exception {
    return mockMvc.perform(
        multipart("/api/v1/files")
            .file(new MockMultipartFile("files", "p.png", "image/png", tinyPng()))
            .header("Authorization", bearer(owner)));
  }

  /**
   * 썸네일은 한도 잠금 트랜잭션 밖에서 만든다(WP-3241 리뷰 후속) — 전체 비트맵 디코드가 잠금을 쥔 채 돌면 같은 테넌트의 다른 업로드가 줄 선다. 썸네일 경로를
   * 상대경로로 바꾸는 순간 트랜잭션이 없어야 하고, 만든 썸네일은 FILE 행에 남는다.
   */
  @Test
  void imageUpload_generatesThumbnailOutsideQuotaLockTransaction() throws Exception {
    List<Boolean> txActiveAtThumbnail = new ArrayList<>();
    doAnswer(
            inv -> {
              if (inv.<Path>getArgument(0).getFileName().toString().startsWith("thumb_")) {
                txActiveAtThumbnail.add(
                    TransactionSynchronizationManager.isActualTransactionActive());
              }
              return inv.callRealMethod();
            })
        .when(fileStore)
        .toRelative(any(Path.class));

    uploadPngAsOwner().andExpect(status().isOk());

    // 썸네일 경로(thumb_*.png)를 바꾸는 호출만 본다 — 다른 흐름이 toRelative 를 불러도 판정이 흔들리지 않게.
    assertThat(txActiveAtThumbnail).containsExactly(false);
    String thumb =
        callInTenant(
            1L,
            () ->
                dsl.select(FILE.THUMBNAIL_PATH)
                    .from(FILE)
                    .where(FILE.UPLOADED_BY.eq(owner))
                    .fetchOne(FILE.THUMBNAIL_PATH));
    assertThat(thumb).isNotNull();
    assertThat(fileStore.exists(thumb)).isTrue();
  }

  /**
   * 저장 트랜잭션 안(잠근 채 다시 본 한도)에서 실패해 롤백이 확정되면 미리 쓴 blob·썸네일을 지운다(WP-3241 리뷰 후속) — 정리는 트랜잭션 종료 콜백(롤백일
   * 때만)이 하므로, 커밋됐는지 모르는 실패에는 지우지 않는다.
   */
  @Test
  void imageUpload_rolledBackInsideSaveTransaction_removesStagedBlobAndThumbnail()
      throws Exception {
    AtomicInteger checks = new AtomicInteger();
    doAnswer(
            inv -> {
              // 첫 번째(빠른 거절)는 통과시키고, 잠근 채 다시 보는 두 번째에서 한도 초과로 롤백시킨다.
              if (checks.incrementAndGet() == 2) {
                throw new DriveQuotaExceededException("저장 용량을 초과했습니다");
              }
              return inv.callRealMethod();
            })
        .when(quotaService)
        .assertWithinQuotaLocked(anyLong());
    List<String> written = new ArrayList<>();
    doAnswer(
            inv -> {
              written.add(inv.getArgument(0));
              return inv.callRealMethod();
            })
        .when(fileStore)
        .store(anyString(), any());
    doAnswer(
            inv -> {
              String relative = (String) inv.callRealMethod();
              written.add(relative);
              return relative;
            })
        .when(fileStore)
        .toRelative(any(Path.class));

    uploadPngAsOwner().andExpect(status().isConflict());

    assertThat(checks.get()).isEqualTo(2);
    assertThat(written).hasSize(2); // 원본 blob + 썸네일
    assertThat(written).allSatisfy(path -> assertThat(fileStore.exists(path)).isFalse());
    assertThat(callInTenant(1L, () -> dsl.fetchCount(FILE, FILE.UPLOADED_BY.eq(owner)))).isZero();
  }

  /** 다른 사용자가 올린 파일은 존재를 숨기고 404 다. */
  @Test
  void getFileInfo_ofOtherUsersFile_returnsNotFound() throws Exception {
    long id = uploadAsOwner();

    mockMvc
        .perform(get("/api/v1/files/" + id).header("Authorization", bearer(other)))
        .andExpect(status().isNotFound());
  }
}
