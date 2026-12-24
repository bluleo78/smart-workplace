package com.workplace.board.service;

import static com.workplace.jooq.Tables.BOARD_POST_ATTACHMENT;

import com.workplace.fileai.inbound.ExtractionBackfillSource;
import com.workplace.fileai.repository.BackfillQueries;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Component;

/**
 * 게시글 첨부 중 추출 행이 없는 파일 — 추출 요청을 넣기 전에 올라간 첨부의 백필 대상(WP-3450). 글에서 뺀 첨부와 지운 글의 첨부는 정션 행이 없어 잡히지 않는다.
 */
@Component
@RequiredArgsConstructor
public class BoardAttachmentExtractionBackfill implements ExtractionBackfillSource {

  private final DSLContext dsl;

  /** file_extraction 행이 없는 게시글 첨부 파일을 id 오름차순으로 limit 건 조회한다. */
  @Override
  public List<Target> findMissing(int limit) {
    return BackfillQueries.findMissingFor(dsl, BOARD_POST_ATTACHMENT.FILE_ID, limit);
  }
}
