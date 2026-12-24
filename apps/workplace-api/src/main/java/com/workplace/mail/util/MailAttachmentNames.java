package com.workplace.mail.util;

import com.workplace.global.util.SafeFileNames;

/**
 * 받은 메일 첨부의 보이는 이름 규칙(WP-3474) — content_attachment.filename 은 보낸 사람이 지은 원본 그대로 둔다(수신자 사이 첨부 공유의 식별
 * 키, WP-130). 대신 읽어 내보내는 곳에서 이 규칙으로 정리해, 확장자를 뒤집어 보이게 하는 양방향 제어 문자 등이 화면·내려받기에 나가지 않게 한다.
 */
public final class MailAttachmentNames {
  private MailAttachmentNames() {}

  /**
   * 원본 이름을 보여 줄 이름으로 정리한다({@link SafeFileNames#sanitize}). 이름으로 쓸 글자가 없으면 null — 대체 이름은 호출부가 정한다.
   */
  public static String display(String raw) {
    return SafeFileNames.sanitize(raw, null);
  }
}
