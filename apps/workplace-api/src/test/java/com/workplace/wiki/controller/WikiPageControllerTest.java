package com.workplace.wiki.controller;

import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.WikiBacklink;
import com.workplace.wiki.dto.WikiBacklinksResponse;
import com.workplace.wiki.dto.WikiMentionRef;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageKind;
import com.workplace.wiki.exception.WikiAccessChangingException;
import com.workplace.wiki.exception.WikiConflictException;
import com.workplace.wiki.exception.WikiInvalidMoveException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.service.WikiCollabDocService;
import com.workplace.wiki.service.WikiHydrationService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiRevisionService;
import com.workplace.wiki.service.WikiShareAccess;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;

/** WikiPageController WebMvcTest — 낙관적 충돌 HTTP 계약(stale 저장 → 409). */
@SuppressWarnings("null")
class WikiPageControllerTest extends WebMvcSliceTestBase {

  @Autowired private MockMvc mockMvc;

  @Autowired private WikiPageService pageService;
  @Autowired private WikiHydrationService hydrationService;
  // WP-286 collab-access 엔드포인트가 주입받는 서비스 — 이 슬라이스 테스트는 다루지 않으므로 목으로 채운다.
  @Autowired private WikiCollabDocService collabService;
  // WP-297 버전 기록 엔드포인트가 주입받는 서비스 — 통합 테스트(WikiRevisionIntegrationTest)가 다룬다.
  @Autowired private WikiRevisionService revisionService;
  // WP-579 공유 링크 판정기(알림 진입 entry 가 쓴다) — 컨트롤러가 주입받으므로 목으로 둔다.
  @Autowired private WikiShareAccess shareAccess;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private JwtProperties jwtProperties;
  @Autowired private PermissionService permissionService;

  /** WP-420: JWT tenant 경로가 기존 getUserPermissions 스텁을 따르게 한다(PermissionMocks 참고). */
  @BeforeEach
  void mirrorActiveMemberPermissions() {
    PermissionMocks.mirrorActiveMember(permissionService);
  }

  @Autowired private MembershipRepository membershipRepository;

  @Autowired private AgentApiKeyRepository agentApiKeyRepository;
  @Autowired private UserApiTokenRepository userApiTokenRepository;
  @Autowired private UserRepository userRepository;

  @BeforeEach
  void setUp() {
    when(jwtTokenProvider.validateAccessToken("test-token")).thenReturn(true);
    when(jwtTokenProvider.getUserIdFromToken("test-token")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of());
  }

  /** stale 버전 저장 → WikiConflictException → 409. 코드 없는 409 가 판 충돌이다. */
  @Test
  void save_staleVersion_returns409() throws Exception {
    when(pageService.save(
            anyLong(),
            anyLong(),
            org.mockito.ArgumentMatchers.any(SavePageRequest.class),
            org.mockito.ArgumentMatchers.anyBoolean(),
            isNull()))
        .thenThrow(new WikiConflictException(7L));

    mockMvc
        .perform(
            put("/api/v1/wiki/pages/7")
                .header("Authorization", "Bearer test-token")
                .contentType("application/json")
                .content("{\"title\":\"t\",\"body\":\"b\",\"version\":1,\"snapshot\":false}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").doesNotExist());
  }

  /** WP-3498: 옮겨 간 스페이스의 권한이 바뀌는 중 → 판 충돌과 다른 문구·코드의 409(아무도 먼저 저장하지 않았다). */
  @Test
  void save_accessChanging_returns409_withOwnCodeAndMessage() throws Exception {
    when(pageService.save(
            anyLong(),
            anyLong(),
            org.mockito.ArgumentMatchers.any(SavePageRequest.class),
            org.mockito.ArgumentMatchers.anyBoolean(),
            isNull()))
        .thenThrow(new WikiAccessChangingException());

    mockMvc
        .perform(
            put("/api/v1/wiki/pages/7")
                .header("Authorization", "Bearer test-token")
                .contentType("application/json")
                .content("{\"title\":\"t\",\"body\":null,\"version\":null,\"snapshot\":false}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("PAGE_ACCESS_CHANGING"))
        .andExpect(jsonPath("$.message").value("노트 권한이 바뀌는 중입니다. 잠시 뒤 다시 시도해 주세요"));
  }

  /**
   * WP-625: 본문 크기 상한(100만 자). 넘으면 서비스까지 가지 않고 400 + 한국어 안내 — 예전엔 약 10MB 본문이 그대로 저장돼 그 페이지를 열 때마다 수
   * MB 가 내려갔다. 딱 상한까지는 받는다.
   */
  @Test
  void save_bodyOverLimit_returns400_andLimitItselfPasses() throws Exception {
    String over = "가".repeat(1_000_001);
    mockMvc
        .perform(
            put("/api/v1/wiki/pages/7")
                .header("Authorization", "Bearer test-token")
                .contentType("application/json")
                .content(
                    "{\"title\":\"t\",\"body\":\"" + over + "\",\"version\":1,\"snapshot\":false}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.body").value("노트 본문은 1,000,000자 이하여야 합니다"));
    org.mockito.Mockito.verify(pageService, org.mockito.Mockito.never())
        .save(
            anyLong(),
            anyLong(),
            org.mockito.ArgumentMatchers.any(SavePageRequest.class),
            org.mockito.ArgumentMatchers.anyBoolean(),
            isNull());

    String atLimit = "가".repeat(1_000_000);
    // 저장 응답에는 화면 주소(url)가 붙는다(WP-1523) — 컨트롤러가 응답의 spaceId·id 로 만든다.
    when(pageService.save(
            anyLong(),
            anyLong(),
            org.mockito.ArgumentMatchers.any(SavePageRequest.class),
            org.mockito.ArgumentMatchers.anyBoolean(),
            isNull()))
        .thenReturn(
            new com.workplace.wiki.dto.WikiPageDetail(
                7L,
                3L,
                null,
                "t",
                "b",
                2,
                1L,
                null,
                null,
                null,
                false,
                false,
                false,
                com.workplace.wiki.dto.WikiPageKind.NOTE,
                null,
                null,
                null,
                null,
                null));
    mockMvc
        .perform(
            put("/api/v1/wiki/pages/7")
                .header("Authorization", "Bearer test-token")
                .contentType("application/json")
                .content(
                    "{\"title\":\"t\",\"body\":\""
                        + atLimit
                        + "\",\"version\":1,\"snapshot\":false}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(7))
        .andExpect(
            jsonPath("$.url").value(org.hamcrest.Matchers.endsWith("/wiki/spaces/3/pages/7")));
  }

  /**
   * #758 트리를 깨는 이동 → WikiInvalidMoveException → 400 + 사유 메시지. 서비스 테스트는 예외 "타입" 만 단언하므로 이 매핑을 고정하지
   * 못한다 — 핸들러를 지우면 catch-all 이 500 을 돌려 사용자가 사유를 못 보는데도 전건 초록이었다.
   */
  @Test
  void move_invalidParent_returns400WithReason() throws Exception {
    org.mockito.Mockito.doThrow(new WikiInvalidMoveException("자기 자신이나 자기 하위 페이지를 부모로 지정할 수 없습니다"))
        .when(pageService)
        .move(anyLong(), anyLong(), org.mockito.ArgumentMatchers.any());

    mockMvc
        .perform(
            patch("/api/v1/wiki/pages/7/move")
                .header("Authorization", "Bearer test-token")
                .contentType("application/json")
                .content("{\"parentId\":7,\"position\":0}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("자기 자신이나 자기 하위 페이지를 부모로 지정할 수 없습니다"));
  }

  /** mentions: VIEWER 가드 통과 후 하이드레이션 결과를 200 으로 반환. */
  @Test
  void mentions_returns200WithRefs() throws Exception {
    when(pageService.mentionSource(eq(1L), eq(7L), isNull()))
        .thenReturn(
            new WikiPageService.MentionSource(
                new WikiPageDetail(
                    7L,
                    3L,
                    null,
                    "제목",
                    "<#page:9>",
                    1,
                    1L,
                    OffsetDateTime.now(),
                    null,
                    null,
                    false,
                    false,
                    false,
                    WikiPageKind.NOTE,
                    null,
                    null,
                    null,
                    null,
                    null),
                null));
    when(hydrationService.resolveMentions(eq(1L), eq("<#page:9>"), isNull()))
        .thenReturn(List.of(new WikiMentionRef("PAGE", 9L, "참조페이지", 3L, null, null)));

    mockMvc
        .perform(get("/api/v1/wiki/pages/7/mentions").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].type").value("PAGE"))
        .andExpect(jsonPath("$[0].id").value(9))
        .andExpect(jsonPath("$[0].label").value("참조페이지"))
        .andExpect(jsonPath("$[0].spaceId").value(3));
  }

  /** backlinks: VIEWER 가드 통과 후 백링크 목록을 200 으로 반환. */
  @Test
  void backlinks_returns200WithItems() throws Exception {
    when(pageService.get(eq(1L), eq(7L)))
        .thenReturn(
            new WikiPageDetail(
                7L,
                3L,
                null,
                "제목",
                "본문",
                1,
                1L,
                OffsetDateTime.now(),
                null,
                null,
                false,
                false,
                false,
                WikiPageKind.NOTE,
                null,
                null,
                null,
                null,
                null));
    when(hydrationService.backlinks(eq(1L), eq(7L)))
        .thenReturn(
            new WikiBacklinksResponse(
                List.of(new WikiBacklink(11L, 3L, "공간", "소스", OffsetDateTime.now()))));

    mockMvc
        .perform(get("/api/v1/wiki/pages/7/backlinks").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items[0].pageId").value(11))
        .andExpect(jsonPath("$.items[0].title").value("소스"));
  }

  /** 비멤버(VIEWER 가드 실패) → mentionSource() 가 NotFound → mentions 도 404(존재 은닉). */
  @Test
  void mentions_nonMember_returns404() throws Exception {
    when(pageService.mentionSource(eq(1L), eq(7L), isNull()))
        .thenThrow(new WikiPageNotFoundException(7L));

    mockMvc
        .perform(get("/api/v1/wiki/pages/7/mentions").header("Authorization", "Bearer test-token"))
        .andExpect(status().isNotFound());
  }

  /** 비멤버(VIEWER 가드 실패) → get() 이 NotFound → backlinks 도 404(존재 은닉). */
  @Test
  void backlinks_nonMember_returns404() throws Exception {
    when(pageService.get(eq(1L), eq(7L))).thenThrow(new WikiPageNotFoundException(7L));

    mockMvc
        .perform(get("/api/v1/wiki/pages/7/backlinks").header("Authorization", "Bearer test-token"))
        .andExpect(status().isNotFound());
  }
}
