"""Read Aozora Bunko text files (Shift_JIS, 《ruby》, ［＃notes］) into paragraphs.

A paragraph is a dict {"text": str, "ruby": [[start, end, reading], ...], "heading": bool}
where start/end index into text. The ruby is the reading printed in the book, so the
analyser trusts it over its own guess.
"""
import io
import re
import zipfile

KANJI = r"\u4e00-\u9fff\u3400-\u4dbf々〆ヶ"
_TOKEN = re.compile(r"｜([^《｜]+)《([^》]+)》|([" + KANJI + r"]+|[Ａ-Ｚａ-ｚA-Za-z]+)《([^》]+)》")
_GAIJI = re.compile(r"※［＃[^］]*?(?:U\+([0-9A-Fa-f]{4,5})|第[34]水準(\d)-(\d+)-(\d+))[^］]*］")
_NOTE = re.compile(r"［＃[^］]*］")
_INDENT_HEADING = re.compile(r"［＃[^］]*見出し[^］]*］")


def decode(raw: bytes) -> str:
    for enc in ("utf-8-sig", "cp932", "euc_jp"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("cp932", "replace")


def from_zip(raw: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        for info in z.infolist():
            if info.filename.lower().endswith(".txt"):
                if info.file_size > 20_000_000:
                    raise ValueError("text file is too large")
                return decode(z.read(info))
    raise ValueError("no .txt file in the archive")


def _gaiji(m) -> str:
    """Characters outside Shift_JIS are described in a note; turn them back into text."""
    if m.group(1):
        return chr(int(m.group(1), 16))
    plane, row, cell = (int(m.group(i)) for i in (2, 3, 4))
    raw = (b"\x8f" if plane == 2 else b"") + bytes([0xA0 + row, 0xA0 + cell])
    try:
        return raw.decode("euc_jis_2004")
    except UnicodeDecodeError:
        return "〓"


def parse_line(line: str) -> dict:
    line = _GAIJI.sub(_gaiji, line)
    heading = bool(_INDENT_HEADING.search(line))
    line = _NOTE.sub("", line)
    text, ruby, pos = "", [], 0
    for m in _TOKEN.finditer(line):
        text += line[pos:m.start()]
        base, reading = (m.group(1), m.group(2)) if m.group(1) else (m.group(3), m.group(4))
        ruby.append([len(text), len(text) + len(base), reading])
        text += base
        pos = m.end()
    text += line[pos:].replace("｜", "")
    # Leading full-width spaces are only paragraph indentation.
    lead = len(text) - len(text.lstrip("\u3000 "))
    text = text.strip("\u3000 ")
    return {"text": text, "ruby": [[a - lead, b - lead, r] for a, b, r in ruby],
            "heading": heading or bool(re.fullmatch(r"[一二三四五六七八九十〇０-９\d]{1,4}", text))}


def parse(source: str) -> dict:
    """Parse a complete Aozora file; also accepts ordinary pasted text."""
    source = source.replace("\r\n", "\n").replace("\r", "\n")
    title = author = None
    m = re.search(r"\n(底本[：:].*)", source, re.S)
    if m:
        source = source[: m.start()]
    parts = re.split(r"\n-{20,}\n", source)
    if len(parts) >= 3:
        head = [l.strip() for l in parts[0].split("\n") if l.strip()]
        title = head[0] if head else None
        author = " / ".join(head[1:]) or None
        source = "\n".join(parts[2:])
    elif m:
        head, _, source = source.partition("\n\n")
        head = [l.strip() for l in head.split("\n") if l.strip()]
        title = head[0] if head else None
        author = " / ".join(head[1:]) or None
    paras = [parse_line(l) for l in source.split("\n") if l.strip("\u3000 \t")]
    return {"title": title, "author": author, "paragraphs": [p for p in paras if p["text"]]}
