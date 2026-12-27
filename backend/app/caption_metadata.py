"""Metadata directives supported in Telegram upload captions."""
import re


HASHTAG = re.compile(r"""(?<![\w/=#])#([^\s#.,،؛؟;:!?'"()\[\]{}<>/\\+=*&^%$@~|\x60]+)""")
TAG_LINE = re.compile(r"^(\s*(?:تگ(?:‌|\s)*ها|تگ|برچسب(?:‌|\s)*ها|برچسب|tags?)\s*[:：]\s*)(.*)$", re.IGNORECASE)
TAG_SEPARATOR = re.compile(r"[,،;؛\s]+")


def extract_tags_from_caption(caption: str | None, excluded_tags: list[str] | None = None, *, limit: int | None = 20) -> list[str]:
    if not caption:
        return []
    seen = {str(tag).strip().lstrip("#").casefold() for tag in (excluded_tags or [])}
    cleaned = []

    def add(value):
        tag = value.strip().lstrip("#")[:40]
        if tag and tag.casefold() not in seen:
            cleaned.append(tag)
            seen.add(tag.casefold())

    for match in HASHTAG.finditer(caption):
        add(match.group(1))
    for line in caption.splitlines():
        if match := TAG_LINE.match(line):
            for value in TAG_SEPARATOR.split(match.group(2)):
                add(value)
    return cleaned[:limit]


def remove_tags_from_caption(caption: str | None, names: list[str] | set[str]) -> str | None:
    """Keep unrelated lines, URLs and Markdown indentation intact."""
    keys = {str(name).strip().lstrip("#").casefold() for name in names if str(name).strip()}
    if not caption or not keys:
        return caption

    output = []
    for raw in caption.splitlines(keepends=True):
        line = raw.rstrip("\r\n")
        ending = raw[len(line):]
        if match := TAG_LINE.match(line):
            parts = [v for v in TAG_SEPARATOR.split(match.group(2)) if v]
            kept = [v for v in parts if v.lstrip("#")[:40].casefold() not in keys]
            if kept != parts:
                if kept:
                    output.append(match.group(1) + "، ".join(kept) + ending)
                continue
        cleaned = HASHTAG.sub(lambda m: "" if m[1][:40].casefold() in keys else m[0], line)
        if cleaned == line:
            output.append(raw)
        elif cleaned.strip():
            output.append(cleaned.rstrip() + ending)
    result = "".join(output)
    if not caption.endswith(("\r", "\n")):
        result = result.rstrip("\r\n")
    return result or None


CAPTION_DIRECTIVE_RE = re.compile(
    r"^\s*\[(کشو|پوشه|folder|نام|title|تگ(?:‌|\s)*ها?|برچسب(?:‌|\s)*ها?|tags?|توضیح|description)\s*[:：=]\s*(.*?)\]\s*$",
    flags=re.IGNORECASE,
)


def parse_file_caption(caption: str | None, excluded_tags: list[str] | None = None) -> dict[str, object]:
    """Parse upload directives and return clean user-facing metadata."""
    values: dict[str, object] = {"folder": None, "title": None, "description": None, "tags": []}
    remaining: list[str] = []
    explicit_description: list[str] = []
    explicit_tags: list[str] = []
    for line in (caption or "").splitlines():
        match = CAPTION_DIRECTIVE_RE.match(line)
        if not match:
            remaining.append(line)
            continue
        raw_key, raw_value = match.groups()
        key = re.sub(r"[‌\s]", "", raw_key).casefold()
        value = raw_value.strip()
        if key in {"کشو", "پوشه", "folder"}:
            values["folder"] = value[:255] or None
        elif key in {"نام", "title"}:
            values["title"] = value[:240] or None
        elif key in {"تگ", "تگها", "برچسب", "برچسبها", "tag", "tags"}:
            explicit_tags.extend(part.strip().lstrip("#") for part in re.split(r"[,،;؛]+", value))
        elif key in {"توضیح", "description"} and value:
            explicit_description.append(value)
    clean_caption = "\n".join(remaining).strip()
    description = "\n".join(explicit_description).strip() if explicit_description else clean_caption
    tags: list[str] = []
    seen: set[str] = set()
    for tag in [*explicit_tags, *extract_tags_from_caption(clean_caption, excluded_tags)]:
        clean_tag = tag.strip()[:40]
        key = clean_tag.casefold()
        if clean_tag and key not in seen:
            tags.append(clean_tag)
            seen.add(key)
    values.update(description=description[:1024] or None, tags=tags[:20], clean_caption=clean_caption)
    return values
