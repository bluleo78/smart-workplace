package com.workplace.drive.controller;

import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.drive.dto.DriveFolderPathSegment;
import com.workplace.drive.service.DriveFolderService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;

/**
 * 비구성원의 폴더 이름 변경·삭제·경로 조회는 없는 폴더와 같은 404 다(WP-3341) — 문구가 다르면 폴더 id 를 넣어 보는 것만으로 있는지 알 수 있다. 응답 본문
 * 비교가 핵심이라 실제 API 로 부른다. {@code @Transactional}: 끝나면 롤백된다.
 */
@Transactional
class DriveFolderHiddenFromNonMemberTest extends IntegrationTestBase {
  private static final String URL = "/api/v1/drive/folders/";
  private static final long MISSING_ID = 999999999L;
  private static final String FOLDER_NAME = "비밀 폴더";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFolderService folderService;

  private long ownerId;
  private long viewerId; // 보기 권한 구성원
  private long strangerId; // 공간에 없는 사람
  private long spaceId;
  private long folderId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = withMembership(TestFixtures.createHuman(dsl));
    viewerId = withMembership(TestFixtures.createHuman(dsl));
    strangerId = withMembership(TestFixtures.createHuman(dsl));
    spaceId = spaceService.createTeamSpace(ownerId, "폴더은닉-" + UUID.randomUUID()).id();
    TenantContext.set(1L);
    spaceService.addMember(ownerId, spaceId, viewerId, "VIEWER");
    TenantContext.set(1L);
    folderId = folderService.create(ownerId, spaceId, null, FOLDER_NAME).id();
    TenantContext.set(1L);
  }

  @Test
  void 비구성원의_이름_변경은_없는_폴더와_같은_404() throws Exception {
    assertHidden(renameRequest(folderId), renameRequest(MISSING_ID));
    assertFolderUnchanged();
  }

  @Test
  void 비구성원의_삭제는_없는_폴더와_같은_404() throws Exception {
    assertHidden(delete(URL + folderId), delete(URL + MISSING_ID));
    assertFolderUnchanged();
  }

  @Test
  void 비구성원의_경로_조회는_없는_폴더와_같은_404() throws Exception {
    assertHidden(get(URL + folderId + "/path"), get(URL + MISSING_ID + "/path"));
  }

  @Test
  void 휴지통_폴더와_보관_공간의_폴더도_비구성원에게는_같은_404() throws Exception {
    long trashed = folderService.create(ownerId, spaceId, null, "지운 폴더").id();
    TenantContext.set(1L);
    folderService.delete(ownerId, trashed);
    TenantContext.set(1L);
    assertAllHidden(trashed);

    dsl.update(DRIVE_SPACE)
        .set(DRIVE_SPACE.ARCHIVED_AT, OffsetDateTime.now())
        .where(DRIVE_SPACE.ID.eq(spaceId))
        .execute();
    assertAllHidden(folderId);
    assertFolderUnchanged();
  }

  @Test
  void 보기_권한_구성원은_이름_변경과_삭제가_403_이고_경로는_볼_수_있다() throws Exception {
    call(renameRequest(folderId), viewerId).andExpect(status().isForbidden());
    call(delete(URL + folderId), viewerId).andExpect(status().isForbidden());
    call(get(URL + folderId + "/path"), viewerId).andExpect(status().isOk());
    assertFolderUnchanged();
  }

  private MockHttpServletRequestBuilder renameRequest(long id) {
    return patch(URL + id).contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"새 이름\"}");
  }

  /** 이름 변경·삭제·경로 조회 셋 다 없는 폴더와 같은지. */
  private void assertAllHidden(long id) throws Exception {
    assertHidden(renameRequest(id), renameRequest(MISSING_ID));
    assertHidden(delete(URL + id), delete(URL + MISSING_ID));
    assertHidden(get(URL + id + "/path"), get(URL + MISSING_ID + "/path"));
  }

  /** 비구성원에게 있는 폴더와 없는 폴더의 404 본문이 같은지. */
  private void assertHidden(
      MockHttpServletRequestBuilder existing, MockHttpServletRequestBuilder missing)
      throws Exception {
    Map<String, Object> expected = notFound(missing);
    assertThat(expected.get("message")).isEqualTo("드라이브 폴더를 찾을 수 없습니다");
    assertThat(notFound(existing)).isEqualTo(expected);
  }

  /** 거절된 요청 뒤에도 폴더가 그 이름 그대로 남아 있다(주인 눈으로 확인). */
  private void assertFolderUnchanged() {
    assertThat(folderService.path(ownerId, folderId))
        .extracting(DriveFolderPathSegment::name)
        .containsExactly(FOLDER_NAME);
  }

  /**
   * 그 사용자의 토큰으로 요청한다. 인증 필터가 요청을 마치며 같은 스레드의 {@code TenantContext} 를 비우므로, 뒤이은 서비스 호출·DB 조회가 테넌트 없이
   * 돌지 않게 다시 넣는다. 요청 앞에서도 넣어 직전 호출이 무엇을 남겼든 같은 상태에서 시작한다.
   */
  private ResultActions call(MockHttpServletRequestBuilder request, long userId) throws Exception {
    TenantContext.set(1L);
    ResultActions r =
        mvc.perform(
            request.header(
                "Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L)));
    TenantContext.set(1L);
    return r;
  }

  /** 비구성원이 받는 404 본문. */
  private Map<String, Object> notFound(MockHttpServletRequestBuilder request) throws Exception {
    return DriveNotFoundBody.of(call(request, strangerId));
  }
}
