"""파일 바이트에서 평문 텍스트를 추출. mime 별 라이브러리 분기.

대부분 순수 함수(외부 IO 없음)지만 레거시 OLE(.doc/.ppt/.xls)·.hwp 4종은 문서 변환 서비스
(workplace-converter) `POST /convert/text` HTTP 호출을 탄다(WP-433). converter 예외는 여기서
잡지 않고 호출측(main._run_extract)으로 올려 일시/영구 오류를 구분하게 한다.

지원 mime 목록은 api `com.workplace.fileai.ExtractableTypes` 와 1:1 미러다 —
한쪽만 고치면 드리프트(#735). 목록 변경 시 양쪽을 함께 수정한다.
"""
import io
import logging
from html.parser import HTMLParser
from xml.etree import ElementTree
from zipfile import ZipFile

from . import config, converter

log = logging.getLogger(__name__)

# PDF·문서 mime — 이 형식만 DOC_MAX_BYTES 까지 받는다(WP-803). api FileUploadService 의 PDF·DOCUMENT 범주와 1:1 미러 —
# 한쪽만 고치면 25MB~100MB 문서가 추출 oversize 로 빠진다. 레거시 .xls 는 데이터 형식이라 변환기 형식에서 뺀다.
_DOC_MIMES: frozenset[str] = (converter.CONVERTER_MIMES - {"application/vnd.ms-excel"}) | {
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/hwp+zip",
}


def max_bytes_for(mime: str) -> int:
    """mime 별 추출·렌더 입력 상한(바이트). PDF·문서는 DOC_MAX_BYTES, 그 밖은 MAX_BYTES."""
    return config.DOC_MAX_BYTES if mime in _DOC_MIMES else config.MAX_BYTES


class _HtmlTextStripper(HTMLParser):
    """HTML 마크업을 제거하고 텍스트 노드만 수집. script/style 내부 텍스트는 버린다.

    표준 라이브러리(html.parser)만 사용 — 신규 의존성 없음.
    """

    def __init__(self):
        super().__init__()
        self._chunks: list[str] = []
        self._skip_depth = 0  # script/style 내부 깊이(중첩 대비 카운터)

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self._skip_depth += 1

    def handle_endtag(self, tag):
        if tag in ("script", "style") and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data):
        if self._skip_depth == 0:
            self._chunks.append(data)

    def get_text(self) -> str:
        return " ".join(chunk.strip() for chunk in self._chunks if chunk.strip())


def _strip_html(data: bytes) -> str:
    """HTML 바이트 → 마크업 제거된 평문. 원문 그대로 넘기면 요약 토큰을 마크업이 잠식한다."""
    stripper = _HtmlTextStripper()
    stripper.feed(data.decode("utf-8", errors="replace"))
    return stripper.get_text().strip()


def _legacy_pptx_shape_text(shapes) -> list[str]:
    """옛 방식: 최상위 도형의 text_frame 글자만. 새 순회(표·그룹)가 실패했을 때의 후퇴 경로."""
    parts: list[str] = []
    for shape in shapes:
        if shape.has_text_frame:
            text = shape.text_frame.text
            if text:
                parts.append(text)
    return parts


def _iter_pptx_shape_text(shapes) -> list[str]:
    """PPTX 도형 목록의 글자를 재귀로 모은다(WP-2655).

    그룹 도형은 안쪽 도형을(중첩 그룹 포함), 표 도형은 셀 글자를(행은 탭 결합) 읽는다.
    예전에는 최상위 text_frame 만 읽어 표·그룹 안 글자가 검색·AI 답변에서 빠졌다.
    """
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    parts: list[str] = []
    for shape in shapes:
        try:
            shape_type = shape.shape_type
        except NotImplementedError:  # 일부 도형은 형식을 판정하지 못한다
            shape_type = None
        if shape_type == MSO_SHAPE_TYPE.GROUP:
            parts.extend(_iter_pptx_shape_text(shape.shapes))
            continue
        if getattr(shape, "has_table", False) and shape.has_table:
            for row in shape.table.rows:
                # 셀 안 개행·탭·연속 공백은 한 칸 공백으로 접는다 — 행(\n)·열(\t) 구분으로 오인되지 않게
                # (DOCX 셀과 같은 규칙, WP-2659).
                cells = [" ".join(c.text_frame.text.split()) for c in row.cells]
                # 첫 셀이 비어도 앞 탭을 지키도록 오른쪽만 정리한다.
                line = "\t".join(cells).rstrip()
                if line.strip():
                    parts.append(line)
            continue
        if shape.has_text_frame:
            text = shape.text_frame.text
            if text:
                parts.append(text)
    return parts


_DOCX_MAX_DEPTH = 20  # 중첩 표·sdt 재귀 깊이 상한(RecursionError 방지)


def _docx_children(parent, tag: str, depth: int = 0, hidden: bool = False):
    """parent 의 직계 자식 중 tag 요소를 문서 순서대로 (요소, 안내 문구 여부) 쌍으로 낸다(WP-2659·2661).

    Word 는 표 행(w:tr)·셀(w:tc)을 w:sdt(콘텐츠 컨트롤)>w:sdtContent 나 w:customXml 로 감싸 저장하기도 한다.
    그래서 직계 자식이 w:sdt 면 w:sdtContent 안을, w:customXml 이면 그 안을 같은 규칙으로 재귀해 따라간다.
    채우지 않은 콘텐츠 컨트롤(안내 문구)이 감싼 행·셀도 건너뛰지 않고 hidden=True 로 낸다 —
    셀을 빼면 뒤 열이 앞으로 밀리므로, 호출자가 빈 칸으로 열 위치만 지키고 안내 문구는 읽지 않게 한다.
    안에 든 채워진 콘텐츠 컨트롤은 hidden 이 다시 꺼져 그대로 읽힌다.
    깊이가 _DOCX_MAX_DEPTH 를 넘으면 아무것도 내지 않는다(RecursionError 방지).
    """
    from docx.oxml.ns import qn

    if depth > _DOCX_MAX_DEPTH:
        return
    for child in parent.iterchildren():
        if child.tag == tag:
            yield child, hidden
        elif child.tag == qn("w:sdt"):
            content = child.find(qn("w:sdtContent"))
            if content is not None:
                yield from _docx_children(content, tag, depth + 1, _docx_is_placeholder_sdt(child))
        elif child.tag == qn("w:customXml"):
            yield from _docx_children(child, tag, depth + 1, hidden)


def _docx_is_placeholder_sdt(sdt) -> bool:
    """sdt 가 「채우지 않은 콘텐츠 컨트롤」(sdtPr/showingPlcHdr 켜짐)인지 판정한다(WP-2661).

    이때 sdtContent 는 사용자가 쓴 글이 아니라 안내 문구(예: 「여기를 눌러 입력」)라서 추출에서 뺀다.
    w:val 이 false·0·off 면 꺼진 것으로 본다(값 없음은 켜짐).
    """
    from docx.oxml.ns import qn

    pr = sdt.find(qn("w:sdtPr"))
    flag = pr.find(qn("w:showingPlcHdr")) if pr is not None else None
    if flag is None:
        return False
    return (flag.get(qn("w:val")) or "true").lower() not in ("false", "0", "off")


def _docx_paragraph_text(p, depth: int = 0, hidden: bool = False) -> str:
    """w:p 요소의 글자를 문서 순서대로 모은다(WP-2660).

    python-docx Paragraph.text 는 직계 w:r·w:hyperlink 만 읽어, 문단 안 인라인 w:sdt(sdtContent)·
    w:customXml·w:smartTag 로 감싼 run 글자가 빠진다. 직계 run 글자는 Run.text 를 그대로
    써 기존 결과와 같게 하고, 하이퍼링크를 포함한 감싼 요소는 자식을 같은 방식으로 재귀해 문서 순서를 지킨다.
    hidden=True 면 채우지 않은 콘텐츠 컨트롤의 안내 문구 안이라 그 run 글자는 읽지 않는다(WP-2661).
    그 안에 든 채워진 콘텐츠 컨트롤은 hidden 이 꺼져 읽는다.
    깊이는 _DOCX_MAX_DEPTH 로 막아 RecursionError 를 피한다(넘으면 그 아래는 읽지 않는다).
    """
    from docx.oxml.ns import qn
    from docx.text.run import Run

    if depth > _DOCX_MAX_DEPTH:
        return ""
    parts: list[str] = []
    for child in p.iterchildren():
        if child.tag == qn("w:r"):
            if not hidden:
                parts.append(Run(child, None).text)
        elif child.tag == qn("w:sdt"):
            content = child.find(qn("w:sdtContent"))
            if content is not None:
                parts.append(_docx_paragraph_text(content, depth + 1, _docx_is_placeholder_sdt(child)))
        elif child.tag in (
            qn("w:hyperlink"), qn("w:customXml"), qn("w:smartTag"),
            # 추적 변경 삽입·이동 도착, 단순 필드 결과, 양방향 감싸기 — 안 run 도 본문 글자다(WP-2661).
            # 하이퍼링크도 같은 재귀로 읽어 안에 든 w:ins·w:sdt 글자가 빠지지 않게 한다.
            # w:del·w:moveFrom 은 지워진 글자라 일부러 넣지 않는다.
            qn("w:ins"), qn("w:moveTo"), qn("w:fldSimple"), qn("w:dir"), qn("w:bdo"),
        ):
            parts.append(_docx_paragraph_text(child, depth + 1, hidden))
    return "".join(parts)


def _docx_walk(
    container, out: list[str], depth: int = 0, table_sink: list[str] | None = None, hidden: bool = False
) -> None:
    """DOCX 컨테이너(본문·머리글·바닥글) 자식의 w:p / w:tbl / w:sdt 를 문서 순서대로 out 에 모은다(WP-2655).

    w:sdt(콘텐츠 컨트롤)는 w:sdtContent 안쪽을, 블록 w:customXml 은 자기 자신을 컨테이너로 삼아 재귀로 읽는다(WP-2659).
    깊이는 상한으로 막는다.
    table_sink 가 주어지면(표 셀 안) 중첩 표의 줄은 거기로 따로 모은다 — 문단 글자의 탭·줄바꿈과
    섞이지 않게 구조로 구분하기 위함이다. 그때 문단 글자 안 탭·줄바꿈은 공백으로 접는다.
    hidden=True 면 채우지 않은 콘텐츠 컨트롤의 안내 문구 안이라 문단 run 글자·표는 읽지 않고,
    그 안에 든 채워진 콘텐츠 컨트롤만 읽는다(WP-2661). 추적 변경 삽입·이동 도착(w:ins·w:moveTo)은
    블록 수준에서도 감싼 문단을 읽는다(지운 글자 w:del·w:moveFrom 은 읽지 않는다).
    """
    from docx.oxml.ns import qn

    if depth > _DOCX_MAX_DEPTH:
        return
    for child in container.iterchildren():
        if child.tag == qn("w:p"):
            text = _docx_paragraph_text(child, hidden=hidden)
            if table_sink is not None:
                text = " ".join(text.split())
            if text.strip():
                out.append(text)
        elif child.tag == qn("w:tbl"):
            if not hidden:
                (out if table_sink is None else table_sink).extend(_docx_table_lines(child, depth + 1))
        elif child.tag == qn("w:sdt"):
            content = child.find(qn("w:sdtContent"))
            if content is not None:
                _docx_walk(content, out, depth + 1, table_sink, _docx_is_placeholder_sdt(child))
        elif child.tag in (qn("w:customXml"), qn("w:ins"), qn("w:moveTo")):
            _docx_walk(child, out, depth + 1, table_sink, hidden)


def _docx_table_lines(tbl, depth: int = 0) -> list[str]:
    """DOCX 표(w:tbl 요소) → 행별 한 줄(셀은 탭 결합). 셀 안 중첩 표는 그 행 뒤에 이어 붙인다(WP-2655).

    python-docx 의 row.cells 는 세로 병합이 높으면 제곱 시간·RecursionError 라서 w:tr/w:tc 를 직접 읽는다.
    - 가로 병합(gridSpan): w:tc 가 하나뿐이라 자연히 한 번만 읽힌다.
    - 세로 병합(vMerge) continuation(val 이 restart 가 아님): 다시 읽지 않고 빈 칸으로 열 위치만 유지.
    - 첫 셀이 비어도 앞 탭을 지키도록 오른쪽만 정리한다.
    """
    from docx.oxml.ns import qn

    if depth > _DOCX_MAX_DEPTH:
        return []
    lines: list[str] = []
    for tr, row_hidden in _docx_children(tbl, qn("w:tr"), depth):
        texts: list[str] = []
        nested: list[str] = []
        for tc, cell_hidden in _docx_children(tr, qn("w:tc"), depth, row_hidden):
            tc_pr = tc.find(qn("w:tcPr"))
            vm = tc_pr.find(qn("w:vMerge")) if tc_pr is not None else None
            if vm is not None and vm.get(qn("w:val")) != "restart":
                texts.append("")
                continue
            cell_parts: list[str] = []
            # 셀 안 문단은 공백으로, 중첩 표 줄은 구조(table_sink)로 분리한다(글자의 탭·개행으로 판정하지 않음).
            _docx_walk(tc, cell_parts, depth + 1, table_sink=nested, hidden=cell_hidden)
            texts.append(" ".join(p.strip() for p in cell_parts if p.strip()))
        line = "\t".join(texts).rstrip()
        if line.strip():
            lines.append(line)
        lines.extend(nested)
    return lines


# 머리글/바닥글 종류별 python-docx Section 속성(기본·첫쪽·짝수쪽 순) — 이어받기 이력과 읽기 목록이 한 곳을 쓴다(WP-2659).
_HF_ATTRS: dict[str, tuple[str, str, str]] = {
    "header": ("header", "first_page_header", "even_page_header"),
    "footer": ("footer", "first_page_footer", "even_page_footer"),
}


def _hf_flag(read, name: str) -> bool:
    """첫쪽·짝수쪽 머리글 켜짐 설정을 읽는다. 값이 깨져 예외가 나면 경고를 남기고 꺼짐(False)으로 본다(WP-2659 리뷰 후속)."""
    try:
        return bool(read())
    except Exception:  # noqa: BLE001
        log.warning("DOCX 머리글/바닥글 설정 %s 읽기 실패 — 꺼짐으로 봄", name, exc_info=True)
        return False


def _extract_docx(data: bytes) -> str:
    """DOCX: 본문 문단·표를 문서 순서대로, 이어서 머리글·바닥글(첫 쪽·짝수 쪽 포함)을 읽는다(WP-2655).

    표·머리글 파싱이 예외를 내도 기존 방식(본문 문단만)의 결과는 잃지 않는다.
    """
    from docx import Document

    doc = Document(io.BytesIO(data))
    fallback = "\n".join(p.text for p in doc.paragraphs).strip()
    try:
        parts: list[str] = []
        _docx_walk(doc.element.body, parts)
    except Exception:  # noqa: BLE001 — 신규 파싱 실패 시 문단만이라도 돌려준다
        return fallback
    try:
        seen_hf: set[tuple[str, str]] = set()
        # 앞 구역에서 이어받는 정의를 앞으로 한 번만 풀기 위한 상태(WP-2659):
        # last[attr] = 지금까지 본 가장 최근의 linked 아닌 정의의 XML 요소. 구역 수 S 에 대해 O(S) 로 푼다.
        last: dict[str, object] = {}
        walked: set = set()  # 이미 훑은 머리글·바닥글 요소(이어받은 같은 요소를 다시 걷지 않는다)
        for section in doc.sections:
            # 켜짐 여부와 무관하게 정의 이력은 계속 이어간다(뒤 구역이 이어받을 수 있다).
            for attr in _HF_ATTRS["header"] + _HF_ATTRS["footer"]:
                # 머리글 하나가 깨져도(끊긴 관계 등) 나머지 머리글·바닥글은 읽도록 종류마다 따로 잡는다(WP-2659)
                # 정의 요소(_element)도 여기서 푼다 — 관계(rId)가 끊긴 머리글은 요소를 풀 때 예외가 나므로 이 try 안에 둬야 한다(WP-2659 리뷰 후속).
                try:
                    hf_def = getattr(section, attr)
                    if not hf_def.is_linked_to_previous:
                        last[attr] = hf_def._element
                except Exception:  # noqa: BLE001
                    # 깨진 정의를 이어받는 뒤 구역이 그 앞 구역의 정의를 잘못 쓰지 않게 이력을 지운다.
                    last.pop(attr, None)
                    log.warning("DOCX 머리글/바닥글 %s 정의 읽기 실패 — 건너뜀", attr, exc_info=True)
            # 첫 쪽(titlePg)·짝수 쪽(settings.evenAndOddHeaders) 머리글/바닥글은 그 설정이 켜진 때만 읽는다.
            # 꺼져 있으면 화면·인쇄에 나오지 않는 잔여 글자라 검색에 잡히면 안 된다.
            # 설정 값이 깨져 읽기에 실패하면 꺼진 것으로 본다 — 한 구역의 설정 때문에 모든 머리글·바닥글을 버리지 않게(WP-2659 리뷰 후속).
            use_first = _hf_flag(lambda: section.different_first_page_header_footer, "titlePg")
            use_even = _hf_flag(lambda: doc.settings.odd_and_even_pages_header_footer, "evenAndOddHeaders")
            for kind, attrs in _HF_ATTRS.items():
                # 순서: 기본 → 첫쪽 → 짝수쪽. 꺼진 쪽은 읽지 않는다.
                default, first, even = attrs
                hfs = [default] + ([first] if use_first else []) + ([even] if use_even else [])
                for attr in hfs:
                    # linked 여도 위에서 갱신한 last 가 앞 구역의 정의를 가리킨다(없으면 건너뜀)
                    hf_el = last.get(attr)
                    if hf_el is None or hf_el in walked:
                        continue
                    walked.add(hf_el)
                    chunk_parts: list[str] = []
                    try:
                        _docx_walk(hf_el, chunk_parts)
                    except Exception:  # noqa: BLE001 — 깨진 머리글 하나만 빼고 이어 간다(WP-2659)
                        log.warning("DOCX 머리글/바닥글 %s 순회 실패 — 건너뜀", attr, exc_info=True)
                        continue
                    chunk = "\n".join(chunk_parts)
                    # (종류, 텍스트) 키: 같은 글이 머리글·바닥글 둘 다 있으면 둘 다 보존한다.
                    if chunk and (kind, chunk) not in seen_hf:
                        seen_hf.add((kind, chunk))
                        parts.append(chunk)
    except Exception:  # noqa: BLE001 — 머리글 실패는 본문 결과만 유지
        pass
    return "\n".join(parts).strip()


def _extract_pptx(data: bytes) -> str:
    """PPTX: python-pptx 로 슬라이드 텍스트(표·그룹 도형 포함) + 노트를 개행 결합."""
    from pptx import Presentation

    prs = Presentation(io.BytesIO(data))
    parts: list[str] = []
    for slide_no, slide in enumerate(prs.slides, start=1):
        try:
            parts.extend(_iter_pptx_shape_text(slide.shapes))
        except Exception:  # noqa: BLE001 — 새 순회 실패 시 옛 결과(has_text_frame 도형)로 물러선다
            try:
                parts.extend(_legacy_pptx_shape_text(slide.shapes))
            except Exception:  # noqa: BLE001 — 후퇴도 실패하면 그 슬라이드 도형만 건너뛴다(WP-2659)
                log.warning("PPTX 슬라이드 %d 도형 추출 실패(새 순회·후퇴 모두) — 도형 건너뜀", slide_no, exc_info=True)
        # 노트가 없는 슬라이드도 있고, 노트 슬라이드에 본문 자리표시자가 없으면
        # notes_text_frame 이 None 이므로 있을 때만 수집한다(WP-2659).
        # 노트 관계·XML 이 깨진 슬라이드 하나 때문에 파일 전체가 실패하지 않게 노트도 슬라이드마다 잡는다.
        try:
            if slide.has_notes_slide:
                frame = slide.notes_slide.notes_text_frame
                if frame is not None and frame.text:
                    parts.append(frame.text)
        except Exception:  # noqa: BLE001
            log.warning("PPTX 슬라이드 %d 노트 추출 실패 — 노트 건너뜀", slide_no, exc_info=True)
    return "\n".join(parts).strip()


def _extract_hwpx(data: bytes) -> str:
    """HWPX = ZIP + XML. Contents/section*.xml 의 모든 텍스트 노드를 수집.

    태그에 네임스페이스가 붙으므로(hp:t 등) 태그명으로 필터하지 않고
    표준 라이브러리(zipfile + xml.etree)만으로 전체 텍스트 노드를 순회한다.
    """
    parts: list[str] = []
    with ZipFile(io.BytesIO(data)) as zf:
        section_names = sorted(
            n for n in zf.namelist() if n.startswith("Contents/section") and n.endswith(".xml")
        )
        for name in section_names:
            root = ElementTree.fromstring(zf.read(name))
            for elem in root.iter():
                if elem.text and elem.text.strip():
                    parts.append(elem.text.strip())
    return "\n".join(parts).strip()


# 텍스트 계열 범용 처리에 포함되는 application/* mime(Global Constraints 표와 동일).
_TEXT_LIKE_APPLICATION_MIMES = (
    "application/json",
    "application/xml",
    "application/x-yaml",
    "application/yaml",
    "application/javascript",
    "application/x-sh",
)


def extract_text(data: bytes, mime: str, max_chars: int, page_markers: bool = False) -> dict:
    """
    파일 바이트를 받아 평문 텍스트를 추출한다.

    :param data: 파일 원본 바이트
    :param mime: MIME 타입 문자열
    :param max_chars: 최대 반환 문자 수 (초과 시 잘라냄)
    :param page_markers: True 면 PDF 에 [페이지 N] 표식을 넣는다(첨부 TEXT_ONLY 전용, WP-242).
                         False(기본)는 드라이브 FULL — 표식이 검색·요약·임베딩을 오염시키지 않도록 \n 으로만 잇는다.
    :return: {text, charCount, lang, truncated, pageCount}
             - text: 추출된 텍스트 (미지원 mime → "")
             - charCount: 반환된 text 길이 (I1: api ExtractResult.charCount 와 키 통일)
             - lang: 언어 코드(현재 미구현, None)
             - truncated: max_chars 초과로 잘렸으면 True
             - pageCount: PDF 만 전체 페이지 수, 그 외 None. 텍스트가 비어도(스캔 PDF) 유지해
               api 가 '페이지 이미지 보기'의 범위(WP-250)를 알 수 있게 한다.
    """
    text, page_count = _dispatch(data, mime, page_markers)
    truncated = len(text) > max_chars
    if truncated:
        text = text[:max_chars]
    # I1 수정: 워커→api 콜백 페이로드 키를 charCount(camelCase)로 통일.
    # 이전 char_count(snake_case)는 Jackson 기본 설정으로 역직렬화 불가(null 폴백).
    return {"text": text, "charCount": len(text), "lang": None, "truncated": truncated, "pageCount": page_count}


def _dispatch(data: bytes, mime: str, page_markers: bool) -> tuple[str, int | None]:
    """mime 타입에 따라 적절한 파서를 선택해 (텍스트, 페이지 수) 추출. 페이지 수는 PDF 만, 그 외 None.

    api `ExtractableTypes` 와 1:1 미러 — 한쪽만 고치면 드리프트(#735).
    """
    if mime == "application/pdf":
        # PDF: pymupdf(fitz) 로 페이지별 텍스트를 뽑아 [페이지 N] 표식으로 잇는다(WP-242).
        # 표식은 첨부(page_markers=True)에만 — 드라이브 검색 오염 방지.
        # 모델이 출처 페이지를 말하고 후속 '페이지 이미지 보기'가 볼 페이지를 정하는 기준이다.
        # 모든 페이지가 비면(스캔 PDF) 표식만 남지 않도록 빈 문자열을 돌려 empty 판정을 유지한다.
        import fitz  # pymupdf
        with fitz.open(stream=data, filetype="pdf") as doc:
            pages = [page.get_text().strip() for page in doc]
        # 페이지 수는 텍스트 유무와 무관하게 돌려준다(스캔 PDF 도 이미지로 볼 수 있어야 함).
        page_count = len(pages)
        if not any(pages):
            return "", page_count
        if not page_markers:
            # 드라이브(FULL): 브랜치 이전 동작 — 표식 없이 페이지를 \n 으로만 잇는다.
            return "\n".join(pages).strip(), page_count
        parts = [pages[0]]
        for no, body in enumerate(pages[1:], start=2):
            parts.append(f"\n\n[페이지 {no}]\n\n{body}")
        return "".join(parts).strip(), page_count

    if mime == "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
        # DOCX: 문단·표·머리글/바닥글 추출(WP-2655)
        return _extract_docx(data), None

    if mime == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
        # XLSX: openpyxl 로 모든 시트 셀 값을 CSV 형태로 결합
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        rows = []
        for ws in wb.worksheets:
            for row in ws.iter_rows(values_only=True):
                rows.append(",".join("" if c is None else str(c) for c in row))
        return "\n".join(rows).strip(), None

    if mime == "application/vnd.openxmlformats-officedocument.presentationml.presentation":
        # PPTX: python-pptx 로 슬라이드 텍스트 + 노트 추출
        return _extract_pptx(data), None

    if mime == "application/hwp+zip":
        # HWPX: ZIP+XML 표준 라이브러리 파싱
        return _extract_hwpx(data), None

    if mime in converter.CONVERTER_MIMES:
        # 레거시 OLE(.doc/.ppt/.xls)·.hwp: 문서 변환 서비스에 텍스트 변환 위임(예외는 호출측이 분류)
        return converter.convert_to_text(data, mime), None

    if mime == "text/html":
        # HTML: 범용 text/ 분기보다 먼저 처리 — 마크업 제거 후 텍스트만 남긴다.
        return _strip_html(data), None

    if mime.startswith("text/") or mime in _TEXT_LIKE_APPLICATION_MIMES:
        # 텍스트 계열: UTF-8 디코딩(오류 문자 대체)
        return data.decode("utf-8", errors="replace").strip(), None

    # 미지원 mime(이미지 등) → 빈 텍스트(호출측이 SKIPPED 판정)
    return "", None
