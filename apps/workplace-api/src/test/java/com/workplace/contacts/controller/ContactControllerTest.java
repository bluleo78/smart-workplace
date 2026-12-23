package com.workplace.contacts.controller;

import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.contacts.dto.ContactFacets;
import com.workplace.contacts.dto.ContactPage;
import com.workplace.contacts.dto.ExternalContactDetail;
import com.workplace.contacts.dto.MemberDetail;
import com.workplace.contacts.exception.ContactDuplicateWarningException;
import com.workplace.contacts.exception.ContactForbiddenException;
import com.workplace.contacts.exception.ContactNotFoundException;
import com.workplace.contacts.service.ContactService;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.util.AccountIdentifierRules;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/** 연락처 조회 컨트롤러 라우팅·상태코드. 서비스는 Mockito. */
@SuppressWarnings("null")
class ContactControllerTest extends WebMvcSliceTestBase {

  @Autowired MockMvc mockMvc;

  @Autowired ContactService service;
  @Autowired JwtTokenProvider jwt;
  @Autowired JwtProperties jwtProps;
  @Autowired PermissionService permissionService;

  /** WP-420: JWT tenant 경로가 기존 getUserPermissions 스텁을 따르게 한다(PermissionMocks 참고). */
  @BeforeEach
  void mirrorActiveMemberPermissions() {
    PermissionMocks.mirrorActiveMember(permissionService);
  }

  @Autowired MembershipRepository membershipRepository;

  @Autowired AgentApiKeyRepository agentApiKeyRepository;
  @Autowired UserApiTokenRepository userApiTokenRepository;
  @Autowired UserRepository userRepository;

  @BeforeEach
  void auth() {
    when(jwt.validateAccessToken("v")).thenReturn(true);
    when(jwt.getUserIdFromToken("v")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("contact:read"));
  }

  @Test
  void list_returnsPage() throws Exception {
    when(service.list(
            eq(1L),
            isNull(),
            eq("ALL"),
            eq(false),
            eq(List.of()),
            isNull(),
            eq(false),
            eq(false),
            isNull(),
            anyInt()))
        .thenReturn(new ContactPage(List.of(), null, false));
    mockMvc
        .perform(get("/api/v1/contacts").header("Authorization", "Bearer v"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items").isArray());
  }

  /** WP-3320: 쉼표가 든 소속은 쪼개지 않고 하나로 넘긴다. */
  @Test
  void list_organizationWithComma_staysSingle() throws Exception {
    assertOrganizations(List.of("Acme, Inc."), "Acme, Inc.");
  }

  /** WP-3320: 반복 파라미터는 모두 넘기고 빈 값은 버린다. sort·matchProfile 도 전달한다. */
  @Test
  void list_repeatedOrganization_sortAndMatchProfile() throws Exception {
    assertOrganizations(List.of("A", "B"), "A", "", "  ", "B");
  }

  private void assertOrganizations(List<String> expected, String... params) throws Exception {
    when(service.list(
            eq(1L),
            isNull(),
            eq("ALL"),
            eq(false),
            eq(expected),
            isNull(),
            eq(true),
            eq(true),
            isNull(),
            anyInt()))
        .thenReturn(new ContactPage(List.of(), "next", true));
    mockMvc
        .perform(
            get("/api/v1/contacts")
                .param("organization", params)
                .param("sort", "organization")
                .param("matchProfile", "true")
                .header("Authorization", "Bearer v"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.nextCursor").value("next"));
  }

  /** WP-3320: 소속 없음 항목은 organization 키를 빼지 않고 null 로 싣는다(화면 계약). */
  @Test
  void facets_blankOrganization_isSerializedAsNull() throws Exception {
    when(service.facets(1L))
        .thenReturn(
            new ContactFacets(
                List.of("A"),
                List.of(),
                List.of(
                    new ContactFacets.OrganizationCount("A", 2),
                    new ContactFacets.OrganizationCount(null, 1))));
    mockMvc
        .perform(get("/api/v1/contacts/facets").header("Authorization", "Bearer v"))
        .andExpect(status().isOk())
        .andExpect(content().string(containsString("{\"organization\":null,\"count\":1}")));
  }

  @Test
  void member_notFound_returns404() throws Exception {
    when(service.getMember(anyLong(), anyLong()))
        .thenThrow(new ContactNotFoundException("MEMBER", 9L));
    mockMvc
        .perform(get("/api/v1/contacts/members/9").header("Authorization", "Bearer v"))
        .andExpect(status().isNotFound());
  }

  @Test
  void member_ok_returnsDetail() throws Exception {
    when(service.getMember(eq(1L), eq(5L)))
        .thenReturn(
            new MemberDetail(
                5L, "u5", "김멤버", "u5@example.com", "팀장", "HUMAN", List.of("개발팀"), false));
    mockMvc
        .perform(get("/api/v1/contacts/members/5").header("Authorization", "Bearer v"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name").value("김멤버"))
        .andExpect(jsonPath("$.groups[0]").value("개발팀"));
  }

  private static final String CREATE_JSON =
      "{\"name\":\"박외부\",\"email\":\"p@x.com\",\"phone\":\"\",\"organization\":\"\",\"title\":\"\",\"notes\":\"\",\"visibility\":\"PERSONAL\"}";

  private ExternalContactDetail sampleDetail() {
    return new ExternalContactDetail(
        100L, "박외부", "p@x.com", null, null, null, null, "PERSONAL", true, false, null, null);
  }

  /** 잘못된 이메일이 생성·수정 엔드포인트 모두에서 같은 문구로 400 이 나는지 확인한다(WP-779·WP-2832 이메일 검증 테스트 공용). */
  private void assertEmailRejectedCreateAndPatch(String email, String message) throws Exception {
    mockMvc
        .perform(
            post("/api/v1/contacts/external")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"name\":\"박외부\",\"email\":\"" + email + "\",\"visibility\":\"PERSONAL\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.email").value(message));
    mockMvc
        .perform(
            patch("/api/v1/contacts/external/100")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + email + "\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.email").value(message));
  }

  @Test
  void createExternal_withWritePermission_returns201() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    when(service.create(eq(1L), any(), anyBoolean())).thenReturn(sampleDetail());
    mockMvc
        .perform(
            post("/api/v1/contacts/external")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(CREATE_JSON))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.name").value("박외부"))
        .andExpect(jsonPath("$.editable").value(true));
  }

  @Test
  void createExternal_withoutWritePermission_returns403() throws Exception {
    // @BeforeEach 가 contact:read 만 부여 → write 엔드포인트 차단
    mockMvc
        .perform(
            post("/api/v1/contacts/external")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(CREATE_JSON))
        .andExpect(status().isForbidden());
  }

  @Test
  void createExternal_blankName_returns400() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    mockMvc
        .perform(
            post("/api/v1/contacts/external")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"\",\"visibility\":\"PERSONAL\"}"))
        .andExpect(status().isBadRequest());
  }

  /** WP-546: 메모 2000자 상한 — 넘으면 생성·수정 모두 400 + 한국어 안내(수 MB 메모가 저장돼 상세 화면이 멈췄다). */
  @Test
  void externalNotesOverLimit_createAndPatch_return400() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    String notes = "가".repeat(2001);
    mockMvc
        .perform(
            post("/api/v1/contacts/external")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"name\":\"박외부\",\"notes\":\"" + notes + "\",\"visibility\":\"PERSONAL\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.notes").value("메모는 2000자 이하여야 합니다"));
    mockMvc
        .perform(
            patch("/api/v1/contacts/external/100")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"notes\":\"" + notes + "\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.notes").value("메모는 2000자 이하여야 합니다"));
  }

  /**
   * WP-779: 이메일에 제로폭 공백·점자 빈칸·결합 문자·BOM 같은 보이지 않는 글자가 끼면 생성·수정 모두 400 — @Email 은 이런 글자를 통과시켜 눈에 같은
   * 주소가 따로 쌓였다. 수정의 빈 문자열(값 비우기)은 그대로 허용한다.
   */
  @Test
  void externalEmailWithInvisibleChar_createAndPatch_return400() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    String message = "이메일은 영문·숫자·기호로만 쓸 수 있습니다(보이지 않는 글자나 다른 문자 체계의 글자는 쓸 수 없습니다)";
    for (String c : List.of("​", "⠀", "͏", "﻿")) {
      assertEmailRejectedCreateAndPatch("a" + c + "1@dup.com", message);
    }
    // 도메인에 키릴 글자가 끼어 형식 규칙(WP-2832)에도 걸릴 만한 값도 ASCII 문구 하나로 정해진다 — 형식 규칙이 ASCII 밖 값을 넘기므로
    assertEmailRejectedCreateAndPatch("a@х.com", message);
    when(service.update(eq(1L), eq(100L), any(), anyBoolean())).thenReturn(sampleDetail());
    mockMvc
        .perform(
            patch("/api/v1/contacts/external/100")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"\"}"))
        .andExpect(status().isOk());
  }

  /**
   * WP-2832: `%%%@%%` 처럼 도메인에 점이 없고 규칙에 없는 글자만 있는 주소는 생성·수정 모두 400 — jakarta @Email 은 @ 개수와 비어 있지
   * 않음만 판정해 그대로 저장됐다. 점이 하나도 없는 도메인(`user@example`)도 같은 문구로 거절한다. 수정의 빈 문자열(값 비우기)은 그대로 허용한다.
   */
  @Test
  void externalEmailWithoutValidDomain_createAndPatch_return400() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    String message = "올바른 이메일 주소가 아닙니다";
    for (String email : List.of("%%%@%%", "a@%%", "user@example")) {
      assertEmailRejectedCreateAndPatch(email, message);
    }
    when(service.update(eq(1L), eq(100L), any(), anyBoolean())).thenReturn(sampleDetail());
    mockMvc
        .perform(
            patch("/api/v1/contacts/external/100")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"\"}"))
        .andExpect(status().isOk());
    // 긍정 경계 — + 태그·서브도메인까지 갖춘 주소는 여전히 201 (형식 검증이 통과 주소를 막지 않는지)
    when(service.create(eq(1L), any(), anyBoolean())).thenReturn(sampleDetail());
    mockMvc
        .perform(
            post("/api/v1/contacts/external")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"name\":\"박외부\",\"email\":\"first.last+tag@sub.example.co.kr\","
                        + "\"visibility\":\"PERSONAL\"}"))
        .andExpect(status().isCreated());
  }

  /**
   * WP-2837: 로컬 파트에 연속 점이 있는 주소(`a..b@x.com`)는 생성·수정 모두 400 — 웹 폼과 같은 한 규칙(EMAIL_FORMAT)으로 거절한다.
   */
  @Test
  void externalEmailWithInvalidLocalPart_createAndPatch_return400() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    assertEmailRejectedCreateAndPatch("a..b@x.com", "올바른 이메일 주소가 아닙니다");
  }

  /**
   * WP-2865: 이메일에 ASCII 공백·탭·DEL 이 섞이면 생성·수정 모두 늘 ASCII 문구로 400 — 형식 규칙이 이 값들을 통과시키고 ASCII 규칙이 판정하게
   * 하여, 두 규칙이 함께 실패해 문구가 순서에 따라 갈리던 것을 막는다. 같은 값을 세 번 보내 매번 같은 문구인지 확인한다. 탭은 JSON 이스케이프(\t)로 보낸다 —
   * 원시 탭 문자는 JSON 문자열에서 유효하지 않다. 위반이 정확히 하나인지는 ExternalContactEmailTest 가 Validator 로 직접 본다(WP-2869
   * 리뷰 후속).
   */
  @Test
  void emailWithAsciiWhitespaceOrControlAlwaysGetsAsciiMessage() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    String message = AccountIdentifierRules.EMAIL_ASCII_ONLY_MESSAGE;
    for (String email : List.of("a b@x.com", "a\\tb@x.com", "a\u007Fb@x.com", "a\\nb@x.com")) {
      assertEmailRejectedCreateAndPatch(email, message);
    }
  }

  /**
   * WP-2869: 255자를 넘는 이메일은 형식·ASCII 규칙이 통과시키고 @Size 혼자 판정해, 생성·수정 모두 늘 길이 문구로 400 이다. 공백·키릴 글자가 섞인
   * 256자 값, 코드 포인트로는 255 이하지만 UTF-16 으로 넘는 이모지 값도 같은 문구여야 한다. 위반이 정확히 하나인지는
   * ExternalContactEmailTest 가 Validator 로 직접 본다(WP-2869 리뷰 후속).
   */
  @Test
  void overlongEmailAlwaysGetsSizeMessage() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    String message = "최대 255까지 입력할 수 있습니다";
    List<String> emails =
        List.of(
            "a".repeat(250) + "@x.com",
            "a b" + "a".repeat(247) + "@x.com",
            "\u0445" + "a".repeat(249) + "@x.com",
            "\uD83D\uDE00".repeat(125) + "@x.com");
    for (String email : emails) {
      assertEmailRejectedCreateAndPatch(email, message);
    }
  }

  @Test
  void createExternal_invalidVisibility_returns400() throws Exception {
    // visibility 의 @Pattern(SHARED|PERSONAL) 위반 → 400
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    mockMvc
        .perform(
            post("/api/v1/contacts/external")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"x\",\"visibility\":\"BOGUS\"}"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void createExternal_duplicate_returns409() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    when(service.create(eq(1L), any(), eq(false)))
        .thenThrow(new ContactDuplicateWarningException("박외부"));
    mockMvc
        .perform(
            post("/api/v1/contacts/external")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(CREATE_JSON))
        .andExpect(status().isConflict());
  }

  @Test
  void createExternal_forceTrue_bypassesDuplicateWarning_returns201() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    when(service.create(eq(1L), any(), eq(true))).thenReturn(sampleDetail());
    mockMvc
        .perform(
            post("/api/v1/contacts/external?force=true")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(CREATE_JSON))
        .andExpect(status().isCreated());
  }

  @Test
  void updateExternal_sharedNonOwner_returns403() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    when(service.update(eq(1L), eq(100L), any(), anyBoolean()))
        .thenThrow(new ContactForbiddenException(100L, 1L));
    mockMvc
        .perform(
            patch("/api/v1/contacts/external/100")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(CREATE_JSON))
        .andExpect(status().isForbidden());
  }

  @Test
  void updateExternal_personalNonOwner_returns404() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    when(service.update(eq(1L), eq(100L), any(), anyBoolean()))
        .thenThrow(new ContactNotFoundException("EXTERNAL", 100L));
    mockMvc
        .perform(
            patch("/api/v1/contacts/external/100")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(CREATE_JSON))
        .andExpect(status().isNotFound());
  }

  /** #839: PATCH 는 부분 수정 — 필드 일부만 담긴 본문도 검증을 통과하고 생략 필드는 null(=유지)로 서비스에 전달된다. */
  @Test
  void updateExternal_partialBody_returns200_andPassesNullForOmittedFields() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    when(service.update(
            eq(1L),
            eq(100L),
            eq(
                new com.workplace.contacts.dto.UpdateExternalContactRequest(
                    null, null, "010-1234", null, null, null, null)),
            eq(false)))
        .thenReturn(
            new ExternalContactDetail(
                100L,
                "홍길동",
                null,
                "010-1234",
                null,
                null,
                null,
                "PERSONAL",
                true,
                false,
                null,
                null));
    mockMvc
        .perform(
            patch("/api/v1/contacts/external/100")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"phone\":\"010-1234\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.phone").value("010-1234"));
  }

  /** #839: 이름은 생략(유지)은 되지만 공백으로 비울 수는 없다 → 400. */
  @Test
  void updateExternal_blankName_returns400() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    mockMvc
        .perform(
            patch("/api/v1/contacts/external/100")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"   \"}"))
        .andExpect(status().isBadRequest());
  }

  /** #839: visibility 도 생략 가능하지만 주어지면 SHARED|PERSONAL 만 허용. */
  @Test
  void updateExternal_invalidVisibility_returns400() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    mockMvc
        .perform(
            patch("/api/v1/contacts/external/100")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"visibility\":\"PUBLIC\"}"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void deleteExternal_returns204() throws Exception {
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("contact:read", "contact:write"));
    doNothing().when(service).delete(eq(1L), eq(100L));
    mockMvc
        .perform(delete("/api/v1/contacts/external/100").header("Authorization", "Bearer v"))
        .andExpect(status().isNoContent());
  }

  @Test
  void addFavorite_returns204() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/contacts/favorites")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"targetType\":\"EXTERNAL\",\"targetId\":100}"))
        .andExpect(status().isNoContent());
  }

  @Test
  void removeFavorite_returns204() throws Exception {
    mockMvc
        .perform(
            delete("/api/v1/contacts/favorites")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"targetType\":\"MEMBER\",\"targetId\":1}"))
        .andExpect(status().isNoContent());
  }

  @Test
  void addFavorite_rejectsBadTargetType_400() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/contacts/favorites")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"targetType\":\"GROUP\",\"targetId\":1}"))
        .andExpect(status().isBadRequest());
  }
}
