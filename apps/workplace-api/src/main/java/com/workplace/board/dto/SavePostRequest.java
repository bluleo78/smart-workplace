package com.workplace.board.dto;

import com.workplace.global.util.SingleLineTitles;
import com.workplace.global.util.UnicodeNames;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.util.List;

/**
 * 글 쓰기·고치기 요청. attachmentFileIds 는 저장 뒤의 첨부 전체(남길 것 + 새 것)를 보여 줄 순서로 담는다. 비우면(null) 만들 때는 첨부 없음, 고칠
 * 때는 그대로 둔다 — 필드를 빠뜨린 요청이 파일을 지우지 않게. version 은 고칠 때만 쓴다 — 화면이 읽은 버전이며, 그사이 다른 사람이 고쳤으면 409 다(고칠 때
 * 비면 400 — {@code BoardPostService}).
 */
public record SavePostRequest(
    @NotBlank(message = "제목을 입력해 주세요") @Size(max = 200, message = "제목은 200자까지 입력할 수 있습니다")
        String title,
    @NotNull(message = "본문을 입력해 주세요")
        @Size(max = BODY_MAX, message = "글 본문은 1,000,000자까지 입력할 수 있습니다")
        String body,
    List<Long> attachmentFileIds,
    Long version,
    // 필독·상단 고정(WP-3167) — null 이면 만들 때는 없음, 고칠 때는 그대로.
    PostNotice notice,
    // 게시할 초안(WP-3169) — 글을 만들 때만 쓴다. 고칠 때 오면 400.
    Long draftId,
    // 작성자·작성일 지정(WP-3446) — 테넌트 관리자만. null 이면 바꾸지 않는다(만들 때는 나·지금).
    Long authorId,
    OffsetDateTime createdAt) {

  /** 본문 최대 글자 수 — 노트 본문과 같다. 그림은 첨부로 따로 올라가 본문엔 주소만 들어간다. */
  public static final int BODY_MAX = 1_000_000;

  public SavePostRequest {
    // 제목은 한 줄로 다듬는다 — 보이지 않는 문자만 있는 제목은 비어 위 검증이 거절한다.
    title = SingleLineTitles.normalize(title);
    // 본문의 글자도 제목처럼 NFC 로 맞춘다(WP-3451) — 검색어를 늘 NFC 로 바꾸므로 분해형(맥에서 붙여 넣은 한글 등)으로 저장하면 찾아지지 않는다.
    // 링크·그림 주소는 바꾸면 열리지 않을 수 있어 그대로 둔다. null 은 위 검증이 거절한다.
    body = UnicodeNames.toNfcOutsideUrls(body);
  }
}
