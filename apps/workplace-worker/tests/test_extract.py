"""
extract_text 순수 함수 단위 테스트.
txt/csv 는 인라인 바이트, docx/xlsx 는 라이브러리로 생성.
"""
import pytest
from app.extract import extract_text


def test_plain_text():
    """일반 텍스트 추출 + charCount 검증(I1: snake→camelCase 통일)."""
    r = extract_text(b"hello world", "text/plain", max_chars=1000)
    assert r["text"] == "hello world"
    assert r["charCount"] == 11  # I1: char_count → charCount
    assert r["truncated"] is False


def test_csv_text():
    """CSV는 text/ prefix로 일반 텍스트 처리."""
    r = extract_text(b"a,b\n1,2", "text/csv", max_chars=1000)
    assert "a,b" in r["text"]


def test_truncation():
    """max_chars 초과 시 잘라내고 truncated=True."""
    r = extract_text(b"x" * 5000, "text/plain", max_chars=100)
    assert r["charCount"] == 100  # I1: char_count → charCount
    assert r["truncated"] is True


def test_unsupported_mime_returns_empty():
    """미지원 mime → 빈 텍스트 반환(호출측이 SKIPPED 판정)."""
    r = extract_text(b"\x00\x01", "application/octet-stream", max_chars=1000)
    assert r["text"] == ""


def test_unsupported_mime_zip_returns_empty():
    """application/zip 도 미지원 목록 밖 → 빈 텍스트."""
    r = extract_text(b"\x00\x01", "application/zip", max_chars=10_000)
    assert r["text"] == ""


def test_html_strips_tags_and_script():
    """HTML 은 마크업을 제거한 텍스트만 남긴다 — 원문 그대로면 요약 토큰을 마크업이 잠식한다."""
    html = b"<html><head><style>p{color:red}</style><script>alert(1)</script></head><body><h1>\xec\xa0\x9c\xeb\xaa\xa9</h1><p>\xeb\xb3\xb8\xeb\xac\xb8</p></body></html>"
    out = extract_text(html, "text/html", 10_000)
    assert "제목" in out["text"]
    assert "본문" in out["text"]
    assert "alert(1)" not in out["text"]
    assert "color:red" not in out["text"]
    assert "<h1>" not in out["text"]


def test_hwpx_extracts_section_text():
    """hwpx = ZIP + XML — 표준 라이브러리만으로 section*.xml 의 텍스트 노드를 수집한다."""
    import zipfile, io
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(
            "Contents/section0.xml",
            '<?xml version="1.0"?><root xmlns:hp="x"><hp:t>한글 문서 본문</hp:t></root>',
        )
    out = extract_text(buf.getvalue(), "application/hwp+zip", 10_000)
    assert "한글 문서 본문" in out["text"]


def test_pptx_extracts_slide_text():
    """PPTX: python-pptx 로 생성한 픽스처를 왕복 검증."""
    from pptx import Presentation
    from pptx.util import Inches
    import io

    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    box = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1))
    box.text_frame.text = "발표 자료 핵심"
    buf = io.BytesIO()
    prs.save(buf)

    out = extract_text(
        buf.getvalue(),
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        10_000,
    )
    assert "발표 자료 핵심" in out["text"]


def test_docx(tmp_path):
    """docx 파일에서 본문 단락 추출."""
    from docx import Document
    p = tmp_path / "d.docx"
    doc = Document()
    doc.add_paragraph("도큐먼트 본문")
    doc.save(p)
    r = extract_text(
        p.read_bytes(),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        max_chars=1000,
    )
    assert "도큐먼트 본문" in r["text"]


def test_xlsx(tmp_path):
    """xlsx 파일에서 셀 값 추출."""
    from openpyxl import Workbook
    p = tmp_path / "s.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.append(["이름", "점수"])
    ws.append(["홍길동", 100])
    wb.save(p)
    r = extract_text(
        p.read_bytes(),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        max_chars=1000,
    )
    assert "이름" in r["text"]
    assert "홍길동" in r["text"]


def _make_pdf(pages: list[str]) -> bytes:
    """pymupdf 로 페이지별 텍스트를 가진 PDF 바이트를 만든다(빈 문자열이면 텍스트 없는 페이지)."""
    import fitz
    doc = fitz.open()
    for body in pages:
        page = doc.new_page()
        if body:
            page.insert_text((72, 72), body)
    data = doc.tobytes()
    doc.close()
    return data


def test_pdf_page_markers():
    """2페이지부터 [페이지 N] 표식으로 페이지 경계를 남긴다(WP-242 — 출처 인용·후속 페이지 이미지 보기 기준)."""
    r = extract_text(_make_pdf(["first", "second", "third"]), "application/pdf", max_chars=10_000, page_markers=True)
    assert r["text"] == "first\n\n[페이지 2]\n\nsecond\n\n[페이지 3]\n\nthird"


def test_pdf_without_markers_joins_pages():
    """page_markers 기본값(False, 드라이브 FULL) 은 표식 없이 페이지를 \n 으로만 잇는다 — 드라이브 검색 오염 방지."""
    r = extract_text(_make_pdf(["first", "second", "third"]), "application/pdf", max_chars=10_000)
    assert r["text"] == "first\nsecond\nthird"


def test_pdf_without_text_is_empty():
    """텍스트 레이어가 없는(스캔) PDF 는 표식만 남기지 않고 빈 문자열 — 워커가 SKIPPED/empty 로 보고해야 한다."""
    for markers in (False, True):
        r = extract_text(_make_pdf(["", ""]), "application/pdf", max_chars=10_000, page_markers=markers)
        assert r["text"] == ""


def test_pdf_page_count():
    """PDF 는 추출 결과에 pageCount 를 싣는다(WP-250 — 페이지 이미지 보기의 범위 기준)."""
    r = extract_text(_make_pdf(["first", "second"]), "application/pdf", max_chars=10_000)
    assert r["pageCount"] == 2


def test_pdf_without_text_still_reports_page_count():
    """텍스트 없는 PDF 도 text 는 비어도 pageCount 는 유지 — SKIPPED/empty 콜백에 실린다."""
    r = extract_text(_make_pdf(["", "", ""]), "application/pdf", max_chars=10_000)
    assert r["text"] == "" and r["pageCount"] == 3


def test_non_pdf_page_count_is_none():
    """PDF 가 아니면 페이지 개념이 없으므로 None."""
    from docx import Document
    import io
    d = Document(); d.add_paragraph("hello")
    buf = io.BytesIO(); d.save(buf)
    r = extract_text(buf.getvalue(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", max_chars=10_000)
    assert r["pageCount"] is None


@pytest.mark.parametrize(
    "mime",
    ["application/msword", "application/vnd.ms-powerpoint", "application/vnd.ms-excel", "application/x-hwp"],
)
def test_legacy_mimes_go_through_converter(mime, monkeypatch):
    """레거시 OLE·.hwp 4종은 converter HTTP 로 텍스트를 받는다(WP-433)."""
    calls = []
    monkeypatch.setattr("app.converter.convert_to_text", lambda d, m: calls.append(m) or "본문")
    r = extract_text(b"raw", mime, 1000)
    assert r["text"] == "본문" and calls == [mime] and r["pageCount"] is None


def test_hwpx_never_calls_converter(monkeypatch):
    """HWPX 는 ZIP/XML 직접 파싱 — converter 장애의 영향을 받지 않아야 한다."""
    import zipfile, io
    monkeypatch.setattr("app.converter.convert_to_text", lambda *a: pytest.fail("converter 호출 금지"))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(
            "Contents/section0.xml",
            '<?xml version="1.0"?><root xmlns:hp="x"><hp:t>한글 문서 본문</hp:t></root>',
        )
    out = extract_text(buf.getvalue(), "application/hwp+zip", 10_000)
    assert "한글 문서 본문" in out["text"]


# ---- WP-2655: DOCX·PPTX 표·머리글·그룹 도형 추출 ----
_DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"


def _docx_bytes(doc) -> bytes:
    import io
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def test_docx_table_only():
    """표만 있는 DOCX: 셀 글자가 추출되고 같은 행은 탭, 행은 개행으로 이어진다."""
    from docx import Document
    doc = Document()
    t = doc.add_table(rows=2, cols=2)
    t.cell(0, 0).text = "이름"
    t.cell(0, 1).text = "점수"
    t.cell(1, 0).text = "홍길동"
    t.cell(1, 1).text = "100"
    out = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)
    assert out["text"] == "이름\t점수\n홍길동\t100"


def test_docx_paragraph_and_table_keep_order():
    """문단·표가 섞인 DOCX 는 문서 순서대로 나온다."""
    from docx import Document
    doc = Document()
    doc.add_paragraph("앞 문단")
    t = doc.add_table(rows=1, cols=1)
    t.cell(0, 0).text = "표 안 글자"
    doc.add_paragraph("뒤 문단")
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert text.index("앞 문단") < text.index("표 안 글자") < text.index("뒤 문단")


def test_docx_nested_table():
    """셀 안에 중첩된 표의 글자도 읽는다."""
    from docx import Document
    doc = Document()
    t = doc.add_table(rows=1, cols=1)
    inner = t.cell(0, 0).add_table(rows=1, cols=1)
    inner.cell(0, 0).text = "중첩 표 글자"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "중첩 표 글자" in text


def test_docx_header_footer():
    """섹션 머리글·바닥글 글자를 포함한다."""
    from docx import Document
    doc = Document()
    doc.add_paragraph("본문")
    sec = doc.sections[0]
    sec.header.paragraphs[0].text = "머리글 문구"
    sec.footer.paragraphs[0].text = "바닥글 문구"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "머리글 문구" in text
    assert "바닥글 문구" in text


def test_docx_merged_cell_not_duplicated():
    """병합 셀은 같은 셀을 여러 번 돌려줘도 한 번만 나온다."""
    from docx import Document
    doc = Document()
    t = doc.add_table(rows=1, cols=2)
    merged = t.cell(0, 0).merge(t.cell(0, 1))
    merged.text = "병합셀"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert text.count("병합셀") == 1


def test_pptx_table_text():
    """PPTX 표 셀 안 글자를 추출한다."""
    import io
    from pptx import Presentation
    from pptx.util import Inches
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    gf = slide.shapes.add_table(1, 2, Inches(1), Inches(1), Inches(4), Inches(1))
    gf.table.cell(0, 0).text = "표 왼쪽"
    gf.table.cell(0, 1).text = "표 오른쪽"
    buf = io.BytesIO()
    prs.save(buf)
    text = extract_text(buf.getvalue(), _PPTX_MIME, 10_000)["text"]
    assert "표 왼쪽" in text
    assert "표 오른쪽" in text


def test_pptx_nested_group_shape_text():
    """PPTX 그룹 도형(중첩 그룹 포함) 안쪽 글자를 추출한다."""
    import io
    from pptx import Presentation
    from pptx.util import Inches
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    outer = slide.shapes.add_group_shape()
    outer.shapes.add_textbox(Inches(1), Inches(1), Inches(2), Inches(1)).text_frame.text = "바깥 그룹 글자"
    inner = outer.shapes.add_group_shape()
    inner.shapes.add_textbox(Inches(1), Inches(2), Inches(2), Inches(1)).text_frame.text = "안쪽 그룹 글자"
    buf = io.BytesIO()
    prs.save(buf)
    text = extract_text(buf.getvalue(), _PPTX_MIME, 10_000)["text"]
    assert "바깥 그룹 글자" in text
    assert "안쪽 그룹 글자" in text


def test_docx_vertical_merge_not_repeated():
    """세로 병합 셀은 행마다 반복되지 않고 한 번만 나온다."""
    from docx import Document
    doc = Document()
    t = doc.add_table(rows=3, cols=2)
    m = t.cell(0, 0).merge(t.cell(2, 0))
    m.text = "세로병합"
    for i in range(3):
        t.cell(i, 1).text = f"값{i}"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert text.count("세로병합") == 1
    assert "값0" in text and "값2" in text


def test_docx_empty_first_cell_keeps_leading_tab():
    """첫 셀이 비어도 앞 탭이 남아 열 위치가 유지된다."""
    from docx import Document
    doc = Document()
    t = doc.add_table(rows=2, cols=2)
    t.cell(0, 0).text = "가"
    t.cell(0, 1).text = "나"
    t.cell(1, 1).text = "둘째"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert text == "가\t나\n\t둘째"


def test_pptx_table_empty_first_cell_keeps_leading_tab():
    """PPTX 표 행도 첫 셀이 비면 앞 탭을 유지한다."""
    import io
    from pptx import Presentation
    from pptx.util import Inches
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    gf = slide.shapes.add_table(2, 2, Inches(1), Inches(1), Inches(4), Inches(1))
    gf.table.cell(0, 0).text = "가"
    gf.table.cell(0, 1).text = "나"
    gf.table.cell(1, 1).text = "오른쪽만"
    buf = io.BytesIO()
    prs.save(buf)
    text = extract_text(buf.getvalue(), _PPTX_MIME, 10_000)["text"]
    assert text == "가\t나\n\t오른쪽만"


def test_docx_same_header_in_two_sections_once():
    """두 섹션이 같은 머리글을 가져도 한 번만 나온다."""
    from docx import Document
    from docx.enum.section import WD_SECTION
    doc = Document()
    doc.add_paragraph("본문")
    doc.sections[0].header.paragraphs[0].text = "공통 머리글"
    s2 = doc.add_section(WD_SECTION.NEW_PAGE)
    s2.header.is_linked_to_previous = False
    s2.header.paragraphs[0].text = "공통 머리글"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert text.count("공통 머리글") == 1


def test_docx_table_inside_header():
    """머리글 안 표의 글자도 읽는다."""
    from docx import Document
    from docx.shared import Inches
    doc = Document()
    hdr = doc.sections[0].header
    t = hdr.add_table(1, 1, Inches(4))
    t.cell(0, 0).text = "머리글 표 글자"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "머리글 표 글자" in text


def test_docx_tall_vertical_merge_is_fast():
    """세로 병합 1200행도 제곱 시간·RecursionError 없이 한 번만 읽는다."""
    import time
    from docx import Document
    doc = Document()
    from docx.oxml import parse_xml
    t = doc.add_table(rows=1200, cols=2)
    # python-docx 의 merge() 자체가 높이에 재귀하므로 vMerge 를 직접 심는다.
    ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    for i, tr in enumerate(t._tbl.tr_lst):
        tc = tr.tc_lst[0]
        val = ' w:val="restart"' if i == 0 else ""
        tc.insert(0, parse_xml(f'<w:tcPr {ns}><w:vMerge{val}/></w:tcPr>'))
    t.cell(0, 0).text = "긴병합"
    t.cell(1199, 1).text = "끝값"
    start = time.time()
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 100_000)["text"]
    assert time.time() - start < 5
    assert text.count("긴병합") == 1
    assert "끝값" in text


def test_docx_table_parse_failure_keeps_paragraphs(monkeypatch):
    """표 파싱이 예외를 내도 기존 문단 추출 결과는 유지한다."""
    from docx import Document
    from app import extract as ex
    doc = Document()
    doc.add_paragraph("살아남을 문단")
    doc.add_table(rows=1, cols=1).cell(0, 0).text = "표"

    def boom(*a, **k):
        raise RuntimeError("boom")

    monkeypatch.setattr(ex, "_docx_table_lines", boom)
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert text == "살아남을 문단"


def test_docx_sdt_content_is_read():
    """w:sdt(콘텐츠 컨트롤) 안 문단·표도 본문에서 읽는다."""
    from docx import Document
    from docx.oxml import parse_xml
    doc = Document()
    ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    sdt = parse_xml(
        f'<w:sdt {ns}><w:sdtContent><w:p><w:r><w:t>컨트롤 문단</w:t></w:r></w:p>'
        f'<w:tbl><w:tr><w:tc><w:p><w:r><w:t>컨트롤 표</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
        f'</w:sdtContent></w:sdt>'
    )
    doc.element.body.insert(0, sdt)
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "컨트롤 문단" in text
    assert "컨트롤 표" in text


def test_docx_first_and_even_page_header_footer():
    """첫 쪽·짝수 쪽 머리글/바닥글도 읽는다."""
    from docx import Document
    doc = Document()
    sec = doc.sections[0]
    sec.different_first_page_header_footer = True
    doc.settings.odd_and_even_pages_header_footer = True
    sec.first_page_header.paragraphs[0].text = "첫쪽 머리글"
    sec.first_page_footer.paragraphs[0].text = "첫쪽 바닥글"
    sec.even_page_header.paragraphs[0].text = "짝수쪽 머리글"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "첫쪽 머리글" in text
    assert "첫쪽 바닥글" in text
    assert "짝수쪽 머리글" in text


def test_docx_same_text_header_and_footer_both_kept():
    """같은 글이 머리글·바닥글 둘 다 있으면 둘 다 보존한다."""
    from docx import Document
    doc = Document()
    sec = doc.sections[0]
    sec.header.paragraphs[0].text = "같은 글"
    sec.footer.paragraphs[0].text = "같은 글"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert text.count("같은 글") == 2


def test_pptx_merged_cell_text_once():
    """PPTX 가로 병합 표 셀의 글자는 한 번만 나온다."""
    import io
    from pptx import Presentation
    from pptx.util import Inches
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    gf = slide.shapes.add_table(1, 2, Inches(1), Inches(1), Inches(4), Inches(1))
    gf.table.cell(0, 0).merge(gf.table.cell(0, 1))
    gf.table.cell(0, 0).text = "병합제목"
    buf = io.BytesIO()
    prs.save(buf)
    text = extract_text(buf.getvalue(), _PPTX_MIME, 10_000)["text"]
    assert text.count("병합제목") == 1


def test_docx_disabled_first_and_even_headers_not_read():
    """titlePg·evenAndOddHeaders 가 꺼져 있으면 첫 쪽·짝수 쪽 머리글/바닥글(잔여 글자)은 읽지 않는다."""
    from docx import Document
    doc = Document()
    sec = doc.sections[0]
    sec.header.paragraphs[0].text = "기본 머리글"
    # 부품을 만들어 글자를 넣되, 설정 스위치는 켜지 않는다(꺼진 상태 유지).
    sec.first_page_header.paragraphs[0].text = "꺼진 첫쪽 머리글"
    sec.even_page_footer.paragraphs[0].text = "꺼진 짝수쪽 바닥글"
    sec.different_first_page_header_footer = False
    doc.settings.odd_and_even_pages_header_footer = False
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "기본 머리글" in text
    assert "꺼진 첫쪽 머리글" not in text
    assert "꺼진 짝수쪽 바닥글" not in text


def test_docx_cell_tab_and_break_not_mistaken_for_nested_table():
    """셀 문단 안 탭·줄바꿈 글자는 중첩 표가 아니다 — 셀 안에서 공백으로 이어지고 행은 하나로 남는다."""
    from docx import Document
    doc = Document()
    t = doc.add_table(rows=1, cols=2)
    p = t.cell(0, 0).paragraphs[0]
    p.add_run("가")
    p.add_run().add_tab()
    p.add_run("나")
    p.add_run().add_break()
    p.add_run("다")
    t.cell(0, 1).text = "옆칸"
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert text == "가 나 다\t옆칸"


def test_pptx_cell_newline_folded_not_row_break():
    """PPTX 표 셀 안 개행(문단·줄바꿈)은 공백으로 접혀 행 구분처럼 보이지 않는다."""
    import io
    from pptx import Presentation
    from pptx.util import Inches
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    gf = slide.shapes.add_table(1, 2, Inches(1), Inches(1), Inches(4), Inches(1))
    gf.table.cell(0, 0).text = "윗줄\n아랫줄"
    gf.table.cell(0, 1).text = "옆칸"
    buf = io.BytesIO()
    prs.save(buf)
    text = extract_text(buf.getvalue(), _PPTX_MIME, 10_000)["text"]
    assert "윗줄 아랫줄\t옆칸" in text


def test_pptx_new_traversal_failure_falls_back_to_legacy(monkeypatch):
    """새 순회(표·그룹)가 예외를 내도 옛 방식(has_text_frame 도형) 결과는 유지한다."""
    import io
    from pptx import Presentation
    from pptx.util import Inches
    from app import extract as ex
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    slide.shapes.add_textbox(Inches(1), Inches(1), Inches(2), Inches(1)).text_frame.text = "살아남을 글자"
    buf = io.BytesIO()
    prs.save(buf)

    def boom(*a, **k):
        raise RuntimeError("boom")

    monkeypatch.setattr(ex, "_iter_pptx_shape_text", boom)
    text = extract_text(buf.getvalue(), _PPTX_MIME, 10_000)["text"]
    assert "살아남을 글자" in text


# ---- WP-2659: 감싼 표 행·셀과 블록 customXml ----

def _wrap_el(el, kind):
    """el 을 w:sdt>w:sdtContent 또는 w:customXml 로 감싸 원래 자리에 둔다(테스트 도우미, WP-2659)."""
    from docx.oxml import parse_xml
    from docx.oxml.ns import nsdecls
    if kind == "sdt":
        wrapper = parse_xml("<w:sdt %s><w:sdtContent/></w:sdt>" % nsdecls("w"))
        holder = wrapper[0]
    else:
        wrapper = parse_xml('<w:customXml %s w:uri="x" w:element="item"/>' % nsdecls("w"))
        holder = wrapper
    el.addprevious(wrapper)
    holder.append(el)
    return wrapper


def _table_2col(rows):
    from docx import Document
    doc = Document()
    tbl = doc.add_table(rows=len(rows), cols=2)
    for r, (a, b) in zip(tbl.rows, rows):
        r.cells[0].text = a
        r.cells[1].text = b
    return doc, tbl


def test_docx_table_rows_in_sdt():
    doc, tbl = _table_2col([("품목", "수량"), ("사과", "3")])
    for tr in list(tbl._tbl.tr_lst):
        _wrap_el(tr, "sdt")
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "품목\t수량" in text
    assert "사과\t3" in text


def test_docx_table_rows_in_nested_sdt():
    doc, tbl = _table_2col([("품목", "수량"), ("배", "5")])
    tr = tbl._tbl.tr_lst[1]
    _wrap_el(_wrap_el(tr, "sdt"), "sdt")
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "배\t5" in text


def test_docx_table_row_in_custom_xml():
    doc, tbl = _table_2col([("품목", "수량"), ("감", "7")])
    _wrap_el(tbl._tbl.tr_lst[1], "custom")
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "감\t7" in text


def test_docx_table_cell_in_sdt():
    doc, tbl = _table_2col([("가", "나")])
    _wrap_el(tbl._tbl.tr_lst[0].tc_lst[1], "sdt")
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "가\t나" in text


def test_docx_block_custom_xml_paragraph():
    from docx import Document
    doc = Document()
    p = doc.add_paragraph("고객명 홍길동")
    _wrap_el(p._p, "custom")
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "고객명 홍길동" in text


def _docx_two_sections(attr: str, text: str | None, *, even: bool = False):
    """구역 1 에 attr 머리글/바닥글(없으면 생략)을 정의하고, 구역 2 는 linked 로 두어 스위치만 켠 문서 바이트를 만든다 (WP-2659)."""
    from docx import Document
    doc = Document()
    doc.add_paragraph("본문")
    s1 = doc.sections[0]
    if text is not None:
        hf = getattr(s1, attr)
        hf.is_linked_to_previous = False
        hf.paragraphs[0].text = text
    s1.different_first_page_header_footer = False
    s2 = doc.add_section()
    if even:
        doc.settings.odd_and_even_pages_header_footer = True
    else:
        s2.different_first_page_header_footer = True
    return _docx_bytes(doc)


def test_docx_linked_first_header_follows_previous_section():
    """구역 2 의 첫 쪽 머리글이 linked 면 앞 구역의 첫 쪽 머리글을 이어받아 한 번 읽는다 (WP-2659)."""
    text = extract_text(_docx_two_sections("first_page_header", "첫쪽 머리"), _DOCX_MIME, 10_000)["text"]
    assert text.count("첫쪽 머리") == 1


def test_docx_linked_first_footer_follows_previous_section():
    """첫 쪽 바닥글도 앞 구역에서 이어받는다 (WP-2659)."""
    text = extract_text(_docx_two_sections("first_page_footer", "첫쪽 바닥"), _DOCX_MIME, 10_000)["text"]
    assert text.count("첫쪽 바닥") == 1


def test_docx_linked_even_header_follows_previous_section():
    """짝수 쪽 머리글이 linked 면 앞 구역의 것을 이어받는다 (WP-2659).

    evenAndOddHeaders 는 문서 전체 설정이라 구역별로 갈리지 않으므로, 이 테스트는 판별력 있는 검증이 아니라 회귀 방지용이다.
    """
    text = extract_text(_docx_two_sections("even_page_header", "짝수 머리", even=True), _DOCX_MIME, 10_000)["text"]
    assert text.count("짝수 머리") == 1


def test_docx_linked_first_header_without_definition():
    """앞 구역에도 정의가 없으면 예외 없이 본문만 남는다 (WP-2659)."""
    text = extract_text(_docx_two_sections("first_page_header", None), _DOCX_MIME, 10_000)["text"]
    assert "본문" in text
    assert "첫쪽" not in text


def test_docx_many_linked_sections_walk_once(monkeypatch):
    """linked 구역이 수백 개여도 이어받은 머리글은 한 번만 훑고 글도 한 번만 나온다(O(S²) 회귀 방지, WP-2659)."""
    from docx import Document
    from app import extract as ex
    doc = Document()
    s0 = doc.sections[0]
    s0.header.is_linked_to_previous = False
    s0.header.paragraphs[0].text = "공통 머리"
    s0.first_page_header.is_linked_to_previous = False
    s0.first_page_header.paragraphs[0].text = "공통 첫쪽"
    for i in range(300):
        doc.add_paragraph("본문%d" % i)
        sec = doc.add_section()
        sec.different_first_page_header_footer = True
    data = _docx_bytes(doc)
    from docx.oxml.ns import qn
    real = ex._docx_walk
    hf_tags = {qn("w:hdr"), qn("w:ftr")}
    calls = {"n": 0}

    def counting(container, *a, **k):
        if container.tag in hf_tags:
            calls["n"] += 1
        return real(container, *a, **k)

    monkeypatch.setattr(ex, "_docx_walk", counting)
    text = extract_text(data, _DOCX_MIME, 10**6)["text"]
    assert text.count("공통 머리") == 1
    assert text.count("공통 첫쪽") == 1
    # 머리글·바닥글 컨테이너는 정의 수(기본·첫쪽 2개)만큼만 훑는다 — 구역마다 다시 걸으면 수백 번이 된다.
    assert calls["n"] == 2


def test_docx_table_cell_in_custom_xml_keeps_column():
    """w:customXml 로 감싼 셀도 열 위치를 유지한다 (WP-2659)."""
    doc, tbl = _table_2col([("가", "나")])
    _wrap_el(tbl._tbl.tr_lst[0].tc_lst[0], "custom")
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "가\t나" in text


def test_docx_row_beyond_max_depth_does_not_break_rest():
    """_DOCX_MAX_DEPTH 보다 깊게 sdt 로 감싼 행이 있어도 예외 없이 나머지 본문은 추출된다 (WP-2659)."""
    from docx import Document
    from app import extract as ex
    doc = Document()
    doc.add_paragraph("앞 문단")
    tbl = doc.add_table(rows=1, cols=2)
    tbl.rows[0].cells[0].text = "깊은"
    tbl.rows[0].cells[1].text = "행"
    el = tbl._tbl.tr_lst[0]
    for _ in range(ex._DOCX_MAX_DEPTH + 2):
        el = _wrap_el(el, "sdt")
    doc.add_paragraph("뒤 문단")
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "앞 문단" in text
    assert "뒤 문단" in text


# ---- WP-2659: PPTX 노트 자리표시자 없음·셀 탭·후퇴 실패 ----

def _pptx_two_slides():
    """텍스트 상자 「하나」·「둘」 슬라이드 2장짜리 Presentation(테스트 도우미, WP-2659)."""
    from pptx import Presentation
    from pptx.util import Inches
    prs = Presentation()
    for label in ("하나", "둘"):
        slide = prs.slides.add_slide(prs.slide_layouts[6])
        slide.shapes.add_textbox(Inches(1), Inches(1), Inches(2), Inches(1)).text_frame.text = label
    return prs


def _pptx_save(prs):
    import io
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def test_pptx_notes_without_body_placeholder():
    """노트 슬라이드에 본문 자리표시자가 없어도(notes_text_frame None) 추출이 죽지 않는다."""
    prs = _pptx_two_slides()
    notes = prs.slides[0].notes_slide
    ph = notes.notes_placeholder
    ph._element.getparent().remove(ph._element)
    text = extract_text(_pptx_save(prs), _PPTX_MIME, 10_000)["text"]
    assert "하나" in text and "둘" in text


def test_pptx_cell_tab_folded():
    """PPTX 표 셀 안 탭은 공백으로 접혀 열 구분처럼 보이지 않는다."""
    from pptx import Presentation
    from pptx.util import Inches
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    gf = slide.shapes.add_table(1, 2, Inches(1), Inches(1), Inches(4), Inches(1))
    gf.table.cell(0, 0).text = "A\tB"
    gf.table.cell(0, 1).text = "C"
    text = extract_text(_pptx_save(prs), _PPTX_MIME, 10_000)["text"]
    assert "A B\tC" in text.split("\n")


def test_pptx_legacy_fallback_failure_skips_only_that_slide(monkeypatch):
    """새 순회와 후퇴 경로가 모두 첫 슬라이드에서 실패해도 그 슬라이드만 건너뛴다."""
    from app import extract as ex
    data = _pptx_save(_pptx_two_slides())
    calls = {"new": 0, "old": 0}
    real_new, real_old = ex._iter_pptx_shape_text, ex._legacy_pptx_shape_text

    def new(shapes):
        calls["new"] += 1
        if calls["new"] == 1:
            raise RuntimeError("boom")
        return real_new(shapes)

    def old(shapes):
        calls["old"] += 1
        if calls["old"] == 1:
            raise RuntimeError("boom")
        return real_old(shapes)

    monkeypatch.setattr(ex, "_iter_pptx_shape_text", new)
    monkeypatch.setattr(ex, "_legacy_pptx_shape_text", old)
    text = extract_text(data, _PPTX_MIME, 10_000)["text"]
    assert "하나" not in text
    assert "둘" in text


def test_pptx_both_paths_fail_still_reads_notes(monkeypatch):
    """새 순회·후퇴 경로가 모두 실패한 슬라이드도 노트는 읽는다 (WP-2659)."""
    from app import extract as ex
    prs = _pptx_two_slides()
    prs.slides[0].notes_slide.notes_text_frame.text = "발표자 노트"

    def boom(*a, **k):
        raise RuntimeError("boom")

    monkeypatch.setattr(ex, "_iter_pptx_shape_text", boom)
    monkeypatch.setattr(ex, "_legacy_pptx_shape_text", boom)
    text = extract_text(_pptx_save(prs), _PPTX_MIME, 10_000)["text"]
    assert "발표자 노트" in text
    assert "하나" not in text

def test_pptx_broken_notes_on_one_slide_keeps_other_slides(monkeypatch):
    """한 슬라이드의 노트 읽기가 실패해도 파일 전체가 실패하지 않고 나머지는 남는다 (WP-2659 리뷰)."""
    from pptx.slide import Slide

    prs = _pptx_two_slides()
    prs.slides[1].notes_slide.notes_text_frame.text = "둘째 노트"
    data = _pptx_save(prs)
    original = Slide.has_notes_slide
    calls = {"n": 0}

    def flaky(self):
        calls["n"] += 1
        if calls["n"] == 1:
            raise KeyError("rId9")
        return original.fget(self)

    monkeypatch.setattr(Slide, "has_notes_slide", property(flaky))
    text = extract_text(data, _PPTX_MIME, 10_000)["text"]
    assert "하나" in text
    assert "둘" in text
    assert "둘째 노트" in text


def test_docx_broken_header_keeps_footer(monkeypatch):
    """머리글 하나의 순회가 실패해도 바닥글·본문은 남는다 (WP-2659 리뷰)."""
    from docx import Document
    from docx.oxml.ns import qn
    from app import extract as ex

    doc = Document()
    doc.add_paragraph("본문 글")
    doc.sections[0].header.paragraphs[0].text = "머리 A"
    doc.sections[0].footer.paragraphs[0].text = "바닥 B"
    data = _docx_bytes(doc)
    real_walk = ex._docx_walk

    def walk(container, *a, **k):
        if container.tag == qn("w:hdr"):
            raise ValueError("broken header")
        return real_walk(container, *a, **k)

    monkeypatch.setattr(ex, "_docx_walk", walk)
    text = extract_text(data, _DOCX_MIME, 10_000)["text"]
    assert "본문 글" in text
    assert "바닥 B" in text
    assert "머리 A" not in text

def test_docx_header_with_broken_rel_keeps_other_headers_and_footers():
    """관계(rId)가 끊긴 머리글 하나가 있어도 뒤 구역 머리글·바닥글은 남는다 (WP-2659 리뷰 후속)."""
    from docx import Document
    from docx.enum.section import WD_SECTION
    from docx.oxml.ns import qn

    doc = Document()
    doc.add_paragraph("본문 글")
    doc.sections[0].header.paragraphs[0].text = "머리 A"
    doc.sections[0].footer.paragraphs[0].text = "바닥 B"
    second = doc.add_section(WD_SECTION.NEW_PAGE)
    second.header.is_linked_to_previous = False
    second.header.paragraphs[0].text = "머리 C"
    # 첫 구역 기본 머리글의 관계 id 를 없는 값으로 바꿔 끊는다(손상 문서 흉내).
    ref = doc.sections[0]._sectPr.find(qn("w:headerReference"))
    ref.set(qn("r:id"), "rIdBroken")
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "본문 글" in text
    assert "바닥 B" in text
    assert "머리 C" in text
    assert "머리 A" not in text


def test_docx_broken_title_pg_setting_keeps_headers():
    """첫쪽 머리글 설정 값이 깨져도 기본 머리글·바닥글은 남는다 (WP-2659 리뷰 후속)."""
    from docx import Document
    from docx.oxml import parse_xml

    doc = Document()
    doc.add_paragraph("본문 글")
    doc.sections[0].header.paragraphs[0].text = "머리 A"
    doc.sections[0].footer.paragraphs[0].text = "바닥 B"
    ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    doc.sections[0]._sectPr.append(parse_xml(f'<w:titlePg {ns} w:val="garbage"/>'))
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "머리 A" in text
    assert "바닥 B" in text


def _docx_with_p(inner: str) -> bytes:
    """본문 맨 앞에 `<w:p>inner</w:p>` 를 넣은 DOCX 바이트(문단 안 감싼 요소 시험용)."""
    from docx import Document
    from docx.oxml import parse_xml
    doc = Document()
    ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    doc.element.body.insert(0, parse_xml(f'<w:p {ns}>{inner}</w:p>'))
    return _docx_bytes(doc)


def _run(t: str) -> str:
    return f'<w:r><w:t>{t}</w:t></w:r>'


def test_docx_inline_custom_xml_is_read():
    """문단 안 w:customXml 로 감싼 run 글자도 읽는다(WP-2660)."""
    data = _docx_with_p(f'<w:customXml>{_run("홍길동")}</w:customXml>')
    assert extract_text(data, _DOCX_MIME, 10_000)["text"].strip() == "홍길동"


def test_docx_inline_sdt_is_read():
    """문단 안 인라인 w:sdt>w:sdtContent>w:r 글자도 읽는다."""
    data = _docx_with_p(f'<w:sdt><w:sdtContent>{_run("컨트롤")}</w:sdtContent></w:sdt>')
    assert extract_text(data, _DOCX_MIME, 10_000)["text"].strip() == "컨트롤"


def test_docx_inline_smart_tag_is_read():
    """문단 안 w:smartTag 로 감싼 run 글자도 읽는다."""
    data = _docx_with_p(f'<w:smartTag>{_run("스마트")}</w:smartTag>')
    assert extract_text(data, _DOCX_MIME, 10_000)["text"].strip() == "스마트"


def test_docx_wrapped_runs_keep_document_order():
    """직계 run 과 감싼 run 이 섞여도 문서 순서를 지킨다."""
    data = _docx_with_p(f'{_run("가")}<w:customXml>{_run("나")}</w:customXml>{_run("다")}')
    assert extract_text(data, _DOCX_MIME, 10_000)["text"].strip() == "가나다"


def test_docx_wrapped_nested_multiple_levels():
    """sdt 안 smartTag 안 run 같은 다중 중첩도 읽는다."""
    data = _docx_with_p(
        f'<w:sdt><w:sdtContent><w:smartTag>{_run("깊은")}</w:smartTag></w:sdtContent></w:sdt>'
    )
    assert extract_text(data, _DOCX_MIME, 10_000)["text"].strip() == "깊은"


def test_docx_wrapped_hyperlink_and_tab():
    """감싼 요소 안 w:hyperlink 글자와 w:tab 도 읽는다."""
    data = _docx_with_p(
        f'<w:customXml><w:hyperlink>{_run("링크")}</w:hyperlink>'
        f'<w:r><w:tab/><w:t>끝</w:t></w:r></w:customXml>'
    )
    assert extract_text(data, _DOCX_MIME, 10_000)["text"].strip() == "링크\t끝"


def test_docx_wrapped_empty_sdt_adds_no_blank_line():
    """빈 sdtContent 만 가진 문단은 빈 줄을 만들지 않는다."""
    data = _docx_with_p('<w:sdt><w:sdtContent/></w:sdt>')
    assert extract_text(data, _DOCX_MIME, 10_000)["text"].strip() == ""


def test_docx_wrapped_over_depth_limit_does_not_raise():
    """깊이 상한을 넘는 30겹 중첩에서도 예외 없이 끝난다."""
    data = _docx_with_p("<w:customXml>" * 30 + _run("바닥") + "</w:customXml>" * 30)
    result = extract_text(data, _DOCX_MIME, 10_000)
    assert isinstance(result["text"], str)


def test_docx_direct_run_text_matches_python_docx_paragraph_text():
    """감싸지 않은 직계 run 의 탭·줄바꿈·줄바꿈 없는 하이픈은 python-docx Paragraph.text 와 같게 읽는다(기존 결과 유지)."""
    import io
    from docx import Document
    inner = (
        '<w:r><w:t>가</w:t><w:br/><w:t>나</w:t><w:tab/><w:t>다</w:t><w:noBreakHyphen/><w:t>라</w:t></w:r>'
    )
    data = _docx_with_p(inner)
    expected = Document(io.BytesIO(data)).paragraphs[0].text
    assert expected == "가\n나\t다-라"
    assert extract_text(data, _DOCX_MIME, 10_000)["text"].strip() == expected


def _text_of(inner: str) -> str:
    """문단 하나(`<w:p>inner</w:p>`)만 든 DOCX 에서 추출한 글자(앞뒤 공백 제거)를 돌려준다(테스트 도우미, WP-2661)."""
    return extract_text(_docx_with_p(inner), _DOCX_MIME, 10_000)["text"].strip()


def test_docx_tracked_insert_is_read():
    """w:ins(추적 변경 삽입) 안 run 글자를 읽는다(WP-2661)."""
    assert _text_of(f'{_run("계약자 ")}<w:ins>{_run("홍길동")}</w:ins>') == "계약자 홍길동"


def test_docx_move_to_is_read():
    """w:moveTo(이동 도착) 안 글자를 읽는다."""
    assert _text_of(f'<w:moveTo>{_run("옮김")}</w:moveTo>') == "옮김"


def test_docx_deleted_and_move_from_are_not_read():
    """w:del·w:moveFrom 안 글자는 읽지 않고 삽입분만 나온다."""
    dele = '<w:del><w:r><w:delText>지움</w:delText></w:r></w:del>'
    mf = f'<w:moveFrom>{_run("이동전")}</w:moveFrom>'
    assert _text_of(f'{_run("가")}{dele}{mf}<w:ins>{_run("나")}</w:ins>') == "가나"


def test_docx_fld_simple_is_read():
    """w:fldSimple 결과 run 글자를 읽는다."""
    assert _text_of(f'<w:fldSimple w:instr="PAGE">{_run("7")}</w:fldSimple>') == "7"


def test_docx_dir_and_bdo_are_read():
    """w:dir·w:bdo(양방향 감싸기) 안 글자를 읽는다."""
    assert _text_of(f'<w:dir w:val="rtl">{_run("가")}</w:dir><w:bdo w:val="ltr">{_run("나")}</w:bdo>') == "가나"


def test_docx_placeholder_inline_sdt_is_skipped():
    """showingPlcHdr 가 켜진 인라인 sdt 의 안내 문구는 읽지 않고 앞뒤 순서는 유지한다."""
    sdt = f'<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>{_run("여기를 눌러 입력")}</w:sdtContent></w:sdt>'
    assert _text_of(f'{_run("앞")}{sdt}{_run("뒤")}') == "앞뒤"


def test_docx_placeholder_false_val_is_read():
    """showingPlcHdr w:val="0" 이면 채워진 컨트롤로 보고 읽는다."""
    sdt = f'<w:sdt><w:sdtPr><w:showingPlcHdr w:val="0"/></w:sdtPr><w:sdtContent>{_run("채움")}</w:sdtContent></w:sdt>'
    assert _text_of(sdt) == "채움"


def _body_sdt_text(plc: str) -> str:
    """본문 직계 블록 sdt(sdtPr=plc, 안에 「블록문단」 문단 하나)만 든 DOCX 에서 추출한 글자를 돌려준다(테스트 도우미, WP-2661)."""
    from docx import Document
    from docx.oxml import parse_xml
    doc = Document()
    ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    sdt = parse_xml(
        f'<w:sdt {ns}><w:sdtPr>{plc}</w:sdtPr><w:sdtContent><w:p>{_run("블록문단")}</w:p></w:sdtContent></w:sdt>'
    )
    doc.element.body.insert(0, sdt)
    return extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"].strip()


def test_docx_placeholder_block_sdt_is_skipped():
    """본문 직계 showingPlcHdr sdt 안 문단은 읽지 않는다."""
    assert _body_sdt_text("<w:showingPlcHdr/>") == ""


def test_docx_filled_block_sdt_is_read():
    """채워진 블록 sdt 는 읽는다."""
    assert _body_sdt_text("") == "블록문단"


def test_docx_deleted_run_with_plain_t_is_not_read():
    """w:del 안 run 이 (비표준으로) w:t 를 써도 지운 글자는 읽지 않는다 — 감싸기 집합에 w:del 이 들어가면 실패한다(WP-2661)."""
    data = _docx_with_p(f'{_run("남김")}<w:del>{_run("지움")}</w:del>')
    assert extract_text(data, _DOCX_MIME, 10_000)["text"].strip() == "남김"


def _mark_placeholder(sdt):
    """sdt 래퍼에 showingPlcHdr(채우지 않은 콘텐츠 컨트롤)를 켠다(테스트 도우미, WP-2661)."""
    from docx.oxml import parse_xml
    from docx.oxml.ns import nsdecls
    sdt.insert(0, parse_xml("<w:sdtPr %s><w:showingPlcHdr/></w:sdtPr>" % nsdecls("w")))


def test_docx_table_row_in_placeholder_sdt_is_not_read():
    """안내 문구만 든 콘텐츠 컨트롤이 표 행을 감싸면 그 행은 읽지 않는다(WP-2661) — 다른 행은 그대로."""
    doc, tbl = _table_2col([("품목", "수량"), ("안내", "문구")])
    _mark_placeholder(_wrap_el(tbl._tbl.tr_lst[1], "sdt"))
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "품목\t수량" in text
    assert "안내" not in text


def test_docx_table_cell_in_placeholder_sdt_keeps_column_position():
    """안내 문구만 든 콘텐츠 컨트롤이 가운데 표 셀을 감싸도 그 칸은 빈 칸으로 남아 뒤 열이 밀리지 않는다(WP-2661)."""
    from docx import Document
    doc = Document()
    tbl = doc.add_table(rows=1, cols=3)
    for cell, t in zip(tbl.rows[0].cells, ("이름", "안내문구", "서울")):
        cell.text = t
    _mark_placeholder(_wrap_el(tbl._tbl.tr_lst[0].tc_lst[1], "sdt"))
    text = extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"]
    assert "안내문구" not in text
    assert "이름\t\t서울" in text


def test_docx_filled_sdt_inside_placeholder_sdt_is_read():
    """안내 컨트롤 안에 든 채워진 인라인 컨트롤 글자는 읽고 안내 run 만 뺀다(WP-2661)."""
    inner = f'<w:sdt><w:sdtContent>{_run("홍길동")}</w:sdtContent></w:sdt>'
    outer = f'<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>{_run("안내")}{inner}</w:sdtContent></w:sdt>'
    assert _text_of(f'{_run("앞")}{outer}{_run("뒤")}') == "앞홍길동뒤"


def test_docx_filled_block_sdt_inside_placeholder_sdt_is_read():
    """안내 블록 컨트롤 안에 든 채워진 블록 컨트롤의 문단은 읽고 안내 문단은 뺀다(WP-2661)."""
    from docx import Document
    from docx.oxml import parse_xml
    doc = Document()
    ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    inner = f'<w:sdt><w:sdtContent><w:p>{_run("채움")}</w:p></w:sdtContent></w:sdt>'
    outer = (
        f'<w:sdt {ns}><w:sdtPr><w:showingPlcHdr/></w:sdtPr>'
        f'<w:sdtContent><w:p>{_run("안내")}</w:p>{inner}</w:sdtContent></w:sdt>'
    )
    doc.element.body.insert(0, parse_xml(outer))
    assert extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"].strip() == "채움"


def test_docx_hyperlink_with_tracked_insert_is_read():
    """하이퍼링크 안 w:ins 로 감싼 run 글자도 읽는다(WP-2661)."""
    assert _text_of(f'<w:hyperlink w:anchor="a"><w:ins>{_run("삽입링크")}</w:ins></w:hyperlink>') == "삽입링크"


def _body_text(xml: str) -> str:
    """본문 맨 앞에 블록 요소(w 네임스페이스가 이미 붙은 xml)를 넣은 DOCX 에서 추출한 글자(앞뒤 공백 제거)를 돌려준다(테스트 도우미, WP-2661)."""
    from docx import Document
    from docx.oxml import parse_xml
    doc = Document()
    doc.element.body.insert(0, parse_xml(xml))
    return extract_text(_docx_bytes(doc), _DOCX_MIME, 10_000)["text"].strip()


_W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'


def test_docx_block_tracked_insert_and_move_to_are_read():
    """문단을 통째로 감싼 블록 수준 w:ins·w:moveTo 안 글자를 읽는다(WP-2661)."""
    assert _body_text(f'<w:ins {_W_NS}><w:p>{_run("삽입문단")}</w:p></w:ins>') == "삽입문단"
    assert _body_text(f'<w:moveTo {_W_NS}><w:p>{_run("이동문단")}</w:p></w:moveTo>') == "이동문단"


def test_docx_block_deleted_and_move_from_are_not_read():
    """블록 수준 w:del·w:moveFrom 안 문단은 읽지 않는다(WP-2661)."""
    assert _body_text(f'<w:del {_W_NS}><w:p>{_run("지움")}</w:p></w:del>') == ""
    assert _body_text(f'<w:moveFrom {_W_NS}><w:p>{_run("이동전")}</w:p></w:moveFrom>') == ""
