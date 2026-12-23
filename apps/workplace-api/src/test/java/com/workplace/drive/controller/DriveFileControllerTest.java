package com.workplace.drive.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.service.DriveFileService;
import com.workplace.file.service.FileUploadService.FileContentResult;
import com.workplace.file.service.FileUploadService.ThumbnailLookup;
import com.workplace.file.service.UploadSource;
import com.workplace.fileai.dto.ExtractedTextSlice;
import com.workplace.fileai.service.AttachmentViewService;
import com.workplace.filepreview.service.FilePreviewService;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.Set;
import org.hamcrest.Matchers;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;

/** DriveFileController WebMvcTest — 썸네일 HTTP 계약(없으면 404, 있으면 200 image/png). */
@SuppressWarnings("null")
class DriveFileControllerTest extends WebMvcSliceTestBase {

  @Autowired private MockMvc mockMvc;

  @Autowired private DriveFileService fileService;

  /** WP-250: 컨트롤러가 /view 용으로 주입받는 공통 서비스 — 슬라이스 컨텍스트에 빈이 있어야 한다. */
  @Autowired private AttachmentViewService attachmentView;

  /** WP-431: 컨트롤러 생성자 의존 — 미리보기 계약은 DriveFilePreviewTest 가 종단으로 본다. */
  @Autowired private FilePreviewService previewService;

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

  /** 썸네일 없음 → 404. 다시 물어도 없으므로 Retry-After 는 없다. */
  @Test
  void thumbnail_missing_returns404() throws Exception {
    when(fileService.thumbnail(anyLong(), anyLong()))
        .thenReturn(new ThumbnailLookup(Optional.empty(), false));
    mockMvc
        .perform(
            get("/api/v1/drive/files/1/thumbnail").header("Authorization", "Bearer test-token"))
        .andExpect(status().isNotFound())
        .andExpect(header().doesNotExist("Retry-After"));
  }

  /** WP-3262: 곧 만들어질 썸네일 → 404 에 다시 물을 간격(Retry-After)을 싣는다. */
  @Test
  void thumbnail_pending_returns404WithRetryAfter() throws Exception {
    when(fileService.thumbnail(anyLong(), anyLong()))
        .thenReturn(new ThumbnailLookup(Optional.empty(), true));
    mockMvc
        .perform(
            get("/api/v1/drive/files/1/thumbnail").header("Authorization", "Bearer test-token"))
        .andExpect(status().isNotFound())
        .andExpect(header().string("Retry-After", "30"));
  }

  /** 썸네일 있음 → 200 image/png. */
  @Test
  void thumbnail_present_returnsPng() throws Exception {
    byte[] data = "png-bytes".getBytes();
    when(fileService.thumbnail(anyLong(), anyLong()))
        .thenReturn(
            new ThumbnailLookup(
                Optional.of(
                    new FileContentResult(
                        new ByteArrayResource(data), "image/png", "thumbnail.png", data.length)),
                false));
    mockMvc
        .perform(
            get("/api/v1/drive/files/1/thumbnail").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(header().string("Content-Type", Matchers.containsString("image/png")));
  }

  /**
   * WP-1323: 원본 inline 응답은 저장 MIME(text/html 등) 그대로 내주되 CSP sandbox·nosniff 를 붙인다 — 직접 열어도 이 출처로
   * 스크립트가 돌지 않는다.
   */
  @Test
  void content_html_isServedInlineWithSandboxCsp() throws Exception {
    byte[] data = "<script>alert(1)</script>".getBytes();
    when(fileService.download(anyLong(), anyLong()))
        .thenReturn(
            new FileContentResult(
                new ByteArrayResource(data), "text/html", "page.html", data.length));
    mockMvc
        .perform(get("/api/v1/drive/files/1/content").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(header().string("Content-Type", Matchers.containsString("text/html")))
        .andExpect(header().string("Content-Disposition", Matchers.startsWith("inline")))
        .andExpect(header().string("Content-Security-Policy", "sandbox"))
        .andExpect(header().string("X-Content-Type-Options", "nosniff"));
  }

  /** 인증 없으면 401. */
  @Test
  void thumbnail_withoutAuth_returns401() throws Exception {
    mockMvc.perform(get("/api/v1/drive/files/1/thumbnail")).andExpect(status().isUnauthorized());
  }

  // ── WP-346: 추출 텍스트 구간 읽기 ──

  /** GET /files/{id}/text — 기본 offset=0·limit=32000 으로 서비스에 넘기고 이슈 첨부 /text 와 같은 JSON 을 돌려준다. */
  @Test
  void readText_defaults_returnsSlice() throws Exception {
    when(fileService.readText(1L, 7L, 0, 32000))
        .thenReturn(
            new ExtractedTextSlice(55L, "READY", 0, 3, false, null, "본문입", null, null, null));
    mockMvc
        .perform(get("/api/v1/drive/files/7/text").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.fileId").value(55))
        .andExpect(jsonPath("$.status").value("READY"))
        .andExpect(jsonPath("$.text").value("본문입"))
        .andExpect(jsonPath("$.totalChars").value(3));
  }

  /** offset·limit 쿼리 파라미터 전달, 추출 전 상태는 본문 없이 status 만. */
  @Test
  void readText_passesRange_andPendingHasNoText() throws Exception {
    when(fileService.readText(1L, 7L, 100, 50))
        .thenReturn(
            new ExtractedTextSlice(55L, "PENDING", 100, null, null, null, null, null, null, null));
    mockMvc
        .perform(
            get("/api/v1/drive/files/7/text?offset=100&limit=50")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("PENDING"))
        .andExpect(jsonPath("$.offset").value(100))
        .andExpect(jsonPath("$.text").doesNotExist());
  }

  /** 인증 없으면 401. */
  @Test
  void readText_withoutAuth_returns401() throws Exception {
    mockMvc.perform(get("/api/v1/drive/files/7/text")).andExpect(status().isUnauthorized());
  }

  // ── WP-335: 파일 이름 변경 ──

  /** PATCH /files/{id} → 200 + 바뀐 파일 응답. */
  @Test
  void rename_returnsUpdatedFile() throws Exception {
    when(fileService.rename(eq(1L), eq(7L), eq("회의록.txt"))).thenReturn(fileResponse("회의록.txt"));
    mockMvc
        .perform(
            patch("/api/v1/drive/files/7")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"회의록.txt\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name").value("회의록.txt"));
  }

  /** 같은 폴더 동명 → 409. */
  @Test
  void rename_duplicate_returns409() throws Exception {
    when(fileService.rename(anyLong(), anyLong(), org.mockito.ArgumentMatchers.anyString()))
        .thenThrow(new DriveDuplicateNameException("a.txt"));
    mockMvc
        .perform(
            patch("/api/v1/drive/files/7")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"a.txt\"}"))
        .andExpect(status().isConflict());
  }

  /** WP-1424: 공간 비멤버의 이름 변경은 서비스가 던지는 「파일 없음」 → 404, 응답에 공간 없음 문구가 없다. */
  @Test
  void rename_nonMember_returnsFileNotFound404() throws Exception {
    when(fileService.rename(anyLong(), anyLong(), org.mockito.ArgumentMatchers.anyString()))
        .thenThrow(new DriveFileNotFoundException(7L));
    mockMvc
        .perform(
            patch("/api/v1/drive/files/7")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"a.txt\"}"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("드라이브 파일을 찾을 수 없습니다"));
  }

  /** 빈 이름 → 400, 서비스 미호출(금지 문자 검사는 서비스 몫 — DriveFileServiceTest). */
  @Test
  void rename_blankName_returns400() throws Exception {
    mockMvc
        .perform(
            patch("/api/v1/drive/files/7")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"  \"}"))
        .andExpect(status().isBadRequest());
    verify(fileService, never())
        .rename(anyLong(), anyLong(), org.mockito.ArgumentMatchers.anyString());
  }

  private static DriveFileResponse fileResponse(String name) {
    java.time.OffsetDateTime now = java.time.OffsetDateTime.now();
    return new DriveFileResponse(
        7L, null, 70L, name, "text/plain", 5L, "DOCUMENT", now, now, 1, true, null);
  }

  /** WP-2704: 업로드 파일 이름이 「..」 면 blob 을 써 두기 전에 400 으로 거절한다 — 저장 핵심까지 가지 않는다(바이트를 다 받고 버리지 않게). */
  @Test
  void upload_dotDotName_isRejectedBeforeStaging() throws Exception {
    MockMultipartFile mf =
        new MockMultipartFile("file", "..", "text/plain", "x".getBytes(StandardCharsets.UTF_8));
    mockMvc
        .perform(
            multipart("/api/v1/drive/spaces/1/files")
                .file(mf)
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isBadRequest());
    verify(fileService, never()).upload(anyLong(), anyLong(), any(), any(UploadSource.class));
  }
}
