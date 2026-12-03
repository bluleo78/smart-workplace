package com.workplace.issue.export;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.dto.DriveSpaceResponse;
import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveFolderService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.global.util.AppWebLinks;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * 드라이브 저장 결과의 url 이 공개 웹 주소 설정을 따르는지(WP-2315 리뷰 후속).
 *
 * <p>공개 웹 주소(workplace.public-base-url)가 비어 있는 배포에서 url 을 상대 경로로 채우면 AI 가 호스트를 지어 붙인다(AppWebLinks 가
 * 일부러 null 을 주는 까닭). 그래서 url 은 비우고(JSON 에서 빠짐) 웹은 path 를 쓴다. 통합 테스트 프로필은 공개 웹 주소가 있어 이 경우를 만들 수
 * 없으므로 드라이브 서비스를 목으로 두고 AppWebLinks 만 실제 값으로 바꿔 본다.
 */
class IssueExportDriveServiceUrlTest {

  private static final long USER = 7L;
  private static final long SPACE = 11L;
  private static final long FOLDER = 22L;
  private static final long FILE = 33L;

  /** 공개 웹 주소가 없으면 url 은 null 이고 JSON 에 나오지 않는다 — path 는 그대로. */
  @Test
  void noPublicBaseUrl_urlOmitted() {
    SavedIssueExport saved = service("").save(USER, prepared());

    assertThat(saved.url()).isNull();
    assertThat(saved.path()).isEqualTo("/drive/spaces/11?folderId=22&preview=33");
    String json = JsonMapper.builder().build().writeValueAsString(saved);
    assertThat(json).doesNotContain("\"url\"").contains("\"path\"");
  }

  /** 공개 웹 주소가 있으면 url 은 그 주소 + path 인 절대 주소다. */
  @Test
  void publicBaseUrl_absoluteUrl() {
    SavedIssueExport saved = service("https://works.example.com").save(USER, prepared());

    assertThat(saved.url())
        .isEqualTo("https://works.example.com/drive/spaces/11?folderId=22&preview=33");
  }

  /** 드라이브 서비스는 목 — 개인 공간·「내보낸 파일」 폴더·업로드 결과 id 만 정해 준다. */
  private static IssueExportDriveService service(String publicBaseUrl) {
    DriveSpaceService spaces = mock(DriveSpaceService.class);
    DriveFolderService folders = mock(DriveFolderService.class);
    DriveFileService files = mock(DriveFileService.class);
    DriveSpaceResponse space = mock(DriveSpaceResponse.class);
    when(space.id()).thenReturn(SPACE);
    when(spaces.ensurePersonalSpace(USER)).thenReturn(space);
    DriveFolderResponse folder = mock(DriveFolderResponse.class);
    when(folder.id()).thenReturn(FOLDER);
    when(folders.resolveOrCreate(
            eq(USER), eq(SPACE), isNull(), eq(IssueExportDriveService.EXPORT_FOLDER)))
        .thenReturn(folder);
    DriveFileResponse file = mock(DriveFileResponse.class);
    when(file.id()).thenReturn(FILE);
    when(file.name()).thenReturn("WP-이슈.csv");
    try {
      when(files.uploadNew(anyLong(), anyLong(), any(), any())).thenReturn(file);
    } catch (java.io.IOException e) {
      throw new IllegalStateException(e);
    }
    return new IssueExportDriveService(spaces, folders, files, new AppWebLinks(publicBaseUrl));
  }

  /** 행·열 없는 CSV 내보내기 — 본문 내용은 이 테스트의 관심이 아니다. */
  private static IssueExportService.Prepared prepared() {
    return new IssueExportService.Prepared(
        List.of(), List.of(), IssueExportFormat.CSV, "WP-이슈.csv", false);
  }
}
