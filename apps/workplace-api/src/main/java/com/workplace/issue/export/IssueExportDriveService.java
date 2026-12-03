package com.workplace.issue.export;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveFolderService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.file.service.UploadSource;
import com.workplace.global.util.AppWebLinks;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * 이슈 내보내기 결과를 내 드라이브(개인 공간)의 「내보낸 파일」 폴더에 저장한다(WP-2315).
 *
 * <p>다운로드용 {@link IssueExportResponses} 와 같은 파일 본문을 쓰되 응답 스트림 대신 바이트로 모아 드라이브에 올린다. 폴더는 없으면 만들고 있으면
 * 재사용한다. 같은 분에 두 번 저장하면 파일 이름(분 단위 시각)이 같아지므로, 앞 파일의 새 버전으로 흡수되지 않게 「 (2)」 같은 번호를 붙여 늘 새 파일로 만든다 —
 * 저장마다 열기 링크가 그 저장의 내용을 가리키게 하려는 것이다.
 */
@Service
@RequiredArgsConstructor
public class IssueExportDriveService {

  /** 저장 폴더 이름 — 개인 공간 최상위. */
  public static final String EXPORT_FOLDER = "내보낸 파일";

  /** 번호 붙인 이름을 찾아보는 최대 횟수 — 같은 분에 이보다 많이 저장하는 일은 없다고 보고 넘으면 409 를 그대로 낸다. */
  static final int MAX_NAME_ATTEMPTS = 20;

  private final DriveSpaceService spaceService;
  private final DriveFolderService folderService;
  private final DriveFileService fileService;
  private final AppWebLinks webLinks;

  /** 준비된 내보내기를 파일로 만들어 내 드라이브에 올리고 열기 링크를 돌려준다. 파일 본문을 먼저 만들어, 만들기가 실패하면 드라이브(공간·폴더)를 건드리지 않는다. */
  public SavedIssueExport save(long callerId, IssueExportService.Prepared p) {
    byte[] bytes = render(p);
    long spaceId = spaceService.ensurePersonalSpace(callerId).id();
    long folderId = folderService.resolveOrCreate(callerId, spaceId, null, EXPORT_FOLDER).id();
    String name = freeName(callerId, spaceId, folderId, p.filename());
    DriveFileResponse file;
    try {
      // uploadNew 는 같은 이름이면 덮지 않고 409, 업로드 활동(최근 목록)도 남긴다.
      file =
          fileService.uploadNew(
              callerId,
              spaceId,
              folderId,
              UploadSource.ofBytes(name, IssueExportResponses.contentType(p.format()), bytes));
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    String path = AppWebLinks.driveFilePath(spaceId, folderId, file.id());
    // 공개 웹 주소가 없는 배포면 url 은 null 이다 — path 로 채우지 않는다. AI 가 상대 경로를 받으면 호스트를 지어 붙이므로(AppWebLinks) 비워
    // 두고,
    // 웹은 path 로 이동한다.
    String url = webLinks.driveFile(spaceId, folderId, file.id());
    return new SavedIssueExport(
        file.id(), spaceId, folderId, file.name(), url, path, p.rows().size(), p.truncated());
  }

  /** 다운로드와 같은 파일 본문을 바이트로 만든다(최대 5,000행이라 메모리에 담아도 된다). */
  private static byte[] render(IssueExportService.Prepared p) {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    try {
      IssueExportWriter.write(p.format(), p.columns(), p.rows(), out);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    return out.toByteArray();
  }

  /**
   * 폴더에 아직 없는 이름을 고른다 — 같은 분에 두 번 저장하면 이름(분 단위 시각)이 같아지므로 「이름 (n).확장자」로 바꿔 본다. 쓰기 없는 이름 검사로 고르므로 파일
   * 본문은 한 번만 올린다(동시에 같은 이름을 저장하는 드문 경합은 uploadNew 의 409 로 드러난다).
   */
  private String freeName(long callerId, long spaceId, long folderId, String filename) {
    for (int n = 1; ; n++) {
      String name = numbered(filename, n);
      try {
        fileService.validateNewFileTarget(callerId, spaceId, folderId, name, null);
        return name;
      } catch (DriveDuplicateNameException e) {
        if (n >= MAX_NAME_ATTEMPTS) {
          throw e;
        }
      }
    }
  }

  /** n 번째 후보 이름 — 1 이면 원래 이름, 아니면 확장자 앞에 「 (n)」. */
  public static String numbered(String filename, int n) {
    if (n == 1) {
      return filename;
    }
    int dot = filename.lastIndexOf('.');
    return dot < 0
        ? filename + " (" + n + ")"
        : filename.substring(0, dot) + " (" + n + ")" + filename.substring(dot);
  }
}
