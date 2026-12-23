package com.workplace.global.share;

import java.nio.file.Path;
import java.util.Collection;
import java.util.List;
import org.springframework.web.multipart.MultipartFile;

/**
 * 첨부 파일의 저장·수명 포트(WP-3193) — file 모듈을 import 하지 못하는 도메인(결재)이 쓰고 file 모듈이 구현한다. 어느 문서에 붙었는지와 볼 권한은
 * 부르는 도메인이 자기 표로 관리한다. 여기는 파일 자체만 다루며 권한을 확인하지 않는다(클레임의 「내가 올린 임시 파일」 판정은 예외).
 */
public interface AttachmentFilePort {

  /** 첨부 한 건의 표시 값. */
  record Attachment(long fileId, String name, String mimeType, long sizeBytes) {}

  /** 내려줄 파일 — 저장소의 절대 경로와 응답 헤더에 쓸 값. */
  record Content(Path path, String name, String mimeType, long sizeBytes) {}

  /** 올린 파일을 임시 첨부로 저장한다 — 파일이 없거나 상한(25MB)을 넘으면 400. 붙이지 않으면 만료 스윕이 지운다. */
  Attachment stage(long userId, MultipartFile file);

  /**
   * 임시 첨부를 영구 파일로 바꾼다 — 내가 올렸고 아직 어디에도 안 붙은 살아 있는 임시 파일이 아니면 400. 정션 INSERT 와 같은 쓰기 트랜잭션 안에서 부른다(동시
   * 클레임이 한 번만 성공하게).
   */
  void claim(long userId, List<Long> fileIds);

  /** 파일을 지금 만료시킨다 — 다음 정리 스윕이 저장소 객체와 file 행을 지운다. */
  void expire(Collection<Long> fileIds);

  /** 이미 저장된 파일의 바이트를 복사한 새 임시 첨부의 id. 원본을 읽을 권한은 호출자가 확인한다. */
  long copyOwned(long userId, long sourceFileId);

  /** 내려줄 파일 — 파일이 없거나 저장소에 본문이 없으면 404. */
  Content load(long fileId);
}
