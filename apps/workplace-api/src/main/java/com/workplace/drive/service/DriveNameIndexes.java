package com.workplace.drive.service;

import org.springframework.dao.DuplicateKeyException;

/**
 * 드라이브 활성 이름 유일 인덱스 이름과 그 위반 판정 — 같은 폴더 같은 이름 경합을 다른 유일 위반과 가려 처리하는 곳(파일 새로 저장의 409, 휴지통 복원의 재시도)이
 * 인덱스 이름을 한 곳에서 쓰게 한다(WP-2552). 인덱스 이름을 바꾸는 마이그레이션이 생기면 여기만 고친다.
 */
final class DriveNameIndexes {

  /** 살아 있는 파일 (space, folder, name) 유일 인덱스(V81). */
  static final String FILE_ACTIVE_NAME = "uq_drive_file_active_name";

  /** 살아 있는 폴더 (space, parent, name) 유일 인덱스(V30·V36). */
  static final String FOLDER_ACTIVE_NAME = "uq_drive_folder_name";

  private DriveNameIndexes() {}

  /**
   * 유일 위반이 {@code indexName} 인덱스 때문인지 — 가장 안쪽 원인(PSQLException) 메시지에 인덱스 이름이 있는지 본다. 다른 제약의 위반을 이름
   * 경합으로 잘못 다루지 않으려는 것이다.
   */
  static boolean violates(DuplicateKeyException e, String indexName) {
    String msg = e.getMostSpecificCause().getMessage();
    return msg != null && msg.contains(indexName);
  }
}
