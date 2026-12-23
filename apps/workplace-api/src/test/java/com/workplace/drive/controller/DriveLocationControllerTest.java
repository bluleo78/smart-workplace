package com.workplace.drive.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveFolderService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.drive.service.DriveSpaceTransfers;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * 파일·폴더의 지금 위치 조회(GET /api/v1/drive/locations, WP-3317) — 공간을 옮긴 뒤 옛 주소를 지금 위치로 바꾸는 데 쓴다. 없는
 * 대상·휴지통· 비구성원이 같은 응답인지가 핵심이라 실제 API 로 부른다. {@code @Transactional}: 끝나면 롤백된다.
 */
@Transactional
class DriveLocationControllerTest extends IntegrationTestBase {
  private static final String URL = "/api/v1/drive/locations";
  private static final long MISSING_ID = 999999999L;

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFileService fileService;
  @Autowired DriveFolderService folderService;
  @Autowired DriveSpaceTransfers transfers;

  private long ownerId; // 두 공간의 주인
  private long oldMemberId; // 옮기기 전 공간만 볼 수 있는 사람
  private long strangerId; // 어느 공간에도 없는 사람
  private long fromSpace;
  private long toSpace;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = withMembership(TestFixtures.createHuman(dsl));
    oldMemberId = withMembership(TestFixtures.createHuman(dsl));
    strangerId = withMembership(TestFixtures.createHuman(dsl));
    fromSpace = createSpace("위치원본-");
    toSpace = createSpace("위치대상-");
    spaceService.addMember(ownerId, fromSpace, oldMemberId, "VIEWER");
    TenantContext.set(1L);
  }

  @Test
  void 파일을_다른_공간으로_옮기면_지금_공간과_폴더를_준다() throws Exception {
    long sourceFolder = createFolder(fromSpace, "원본 폴더");
    long fileId = upload(fromSpace, sourceFolder);
    expectLocation("fileId=" + fileId, ownerId, fromSpace, sourceFolder);
    expectLocation("fileId=" + fileId, oldMemberId, fromSpace, sourceFolder);

    long targetFolder = createFolder(toSpace, "대상 폴더");
    transfers.moveFile(ownerId, fileId, toSpace, targetFolder);
    TenantContext.set(1L);

    expectLocation("fileId=" + fileId, ownerId, toSpace, targetFolder);
    // 옛 공간만 볼 수 있는 사람에게는 없는 파일과 같다.
    assertThat(notFound("fileId=" + fileId, oldMemberId))
        .isEqualTo(notFound("fileId=" + MISSING_ID, oldMemberId));
  }

  @Test
  void 루트의_파일은_폴더_id_가_null_이다() throws Exception {
    long fileId = upload(fromSpace, null);

    call("fileId=" + fileId, ownerId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.spaceId").value(fromSpace))
        .andExpect(jsonPath("$.folderId").value((Object) null));
  }

  @Test
  void 폴더를_다른_공간으로_옮기면_지금_공간과_그_폴더를_준다() throws Exception {
    long folderId = createFolder(fromSpace, "옮길 폴더");
    expectLocation("folderId=" + folderId, ownerId, fromSpace, folderId);

    transfers.moveFolder(ownerId, folderId, toSpace, null);
    TenantContext.set(1L);

    expectLocation("folderId=" + folderId, ownerId, toSpace, folderId);
    assertThat(notFound("folderId=" + folderId, oldMemberId))
        .isEqualTo(notFound("folderId=" + MISSING_ID, oldMemberId));
  }

  @Test
  void 비구성원과_휴지통은_없는_id_와_같은_404() throws Exception {
    long folderId = createFolder(fromSpace, "비밀 폴더");
    long fileId = upload(fromSpace, folderId);
    // 양성 대조 — 주인에게는 보인다(아래 404 비교가 조회 자체의 부재로 통과하지 않게).
    expectLocation("fileId=" + fileId, ownerId, fromSpace, folderId);
    expectLocation("folderId=" + folderId, ownerId, fromSpace, folderId);

    Map<String, Object> missingFile = notFound("fileId=" + MISSING_ID, strangerId);
    Map<String, Object> missingFolder = notFound("folderId=" + MISSING_ID, strangerId);
    assertThat(missingFile.get("message")).isEqualTo("드라이브 파일을 찾을 수 없습니다");
    assertThat(missingFolder.get("message")).isEqualTo("드라이브 폴더를 찾을 수 없습니다");
    assertThat(notFound("fileId=" + fileId, strangerId)).isEqualTo(missingFile);
    assertThat(notFound("folderId=" + folderId, strangerId)).isEqualTo(missingFolder);

    // 휴지통에 간 것은 주인에게도 없는 것과 같다(폴더를 지우면 안의 파일도 함께 간다).
    folderService.delete(ownerId, folderId);
    TenantContext.set(1L);
    assertThat(notFound("fileId=" + fileId, ownerId)).isEqualTo(missingFile);
    assertThat(notFound("folderId=" + folderId, ownerId)).isEqualTo(missingFolder);
  }

  @Test
  void 둘_다_주면_파일_기준이다() throws Exception {
    // 파일만 옮겨지면 옛 주소의 folderId 는 낡는다 — 파일의 지금 폴더를 준다.
    long staleFolder = createFolder(fromSpace, "낡은 폴더");
    long fileId = upload(fromSpace, staleFolder);
    transfers.moveFile(ownerId, fileId, toSpace, null);
    TenantContext.set(1L);

    call("fileId=" + fileId + "&folderId=" + staleFolder, ownerId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.spaceId").value(toSpace))
        .andExpect(jsonPath("$.folderId").value((Object) null));
    // 파일이 없으면 폴더로 넘어가지 않는다.
    call("fileId=" + MISSING_ID + "&folderId=" + staleFolder, ownerId)
        .andExpect(status().isNotFound());
  }

  @Test
  void 둘_다_없으면_400() throws Exception {
    call("", ownerId).andExpect(status().isBadRequest());
  }

  private long createSpace(String prefix) {
    long id = spaceService.createTeamSpace(ownerId, prefix + UUID.randomUUID()).id();
    TenantContext.set(1L);
    return id;
  }

  private long createFolder(long spaceId, String name) {
    long id = folderService.create(ownerId, spaceId, null, name).id();
    TenantContext.set(1L);
    return id;
  }

  private long upload(long spaceId, Long folderId) throws IOException {
    long id =
        fileService
            .upload(
                ownerId,
                spaceId,
                folderId,
                new MockMultipartFile("file", "a.pdf", "application/pdf", "pdf".getBytes()))
            .id();
    TenantContext.set(1L);
    return id;
  }

  private ResultActions call(String query, long userId) throws Exception {
    TenantContext.set(1L);
    ResultActions r =
        mvc.perform(
            get(URL + "?" + query)
                .header(
                    "Authorization",
                    "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L)));
    TenantContext.set(1L);
    return r;
  }

  private void expectLocation(String query, long userId, long spaceId, long folderId)
      throws Exception {
    call(query, userId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.spaceId").value(spaceId))
        .andExpect(jsonPath("$.folderId").value(folderId));
  }

  /** 404 응답 본문에서 요청마다 다른 칸(시각·경로)을 뺀 나머지 — 상태·코드·메시지가 통째로 같은지 비교한다. */
  private Map<String, Object> notFound(String query, long userId) throws Exception {
    ResultActions r = call(query, userId).andExpect(status().isNotFound());
    Map<String, Object> body =
        JsonPath.read(r.andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8), "$");
    for (String volatileKey : List.of("timestamp", "path", "traceId")) {
      body.remove(volatileKey);
    }
    return body;
  }
}
