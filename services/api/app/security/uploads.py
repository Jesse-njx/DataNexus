"""Upload validation: extension + magic bytes, size, zip-bomb limits for OOXML, image pixel limits."""
from __future__ import annotations

import hashlib
import io
import os
import stat
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import PurePosixPath

from ..config import get_settings
from ..errors import ApiError

ALLOWED_EXT = {
    ".pdf": "pdf",
    ".csv": "csv",
    ".xlsx": "xlsx",
    ".docx": "docx",
    ".png": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".html": "html",
    ".htm": "html",
}
MIME = {
    "pdf": "application/pdf",
    "csv": "text/csv",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "html": "text/html",
}


@dataclass
class ValidatedFile:
    kind: str
    mime: str
    ext: str
    sha256: str
    size: int
    temp_path: str
    safe_name: str


def safe_filename(name: str) -> str:
    """Display-only name: strip directories, control chars, limit length. Never used as a storage path."""
    base = PurePosixPath(name.replace("\\", "/")).name
    base = "".join(ch for ch in base if ch.isprintable() and ch not in '<>:"|?*\x00')
    base = base.strip(" .") or "upload"
    return base[:180]


def stream_to_quarantine(fileobj, max_bytes: int, chunk: int = 1 << 16) -> tuple[str, str, int]:
    """Copy an upload stream into a private temp file while hashing; abort once max_bytes is exceeded."""
    qdir = os.path.join(get_settings().storage_dir, "_quarantine")
    os.makedirs(qdir, mode=0o700, exist_ok=True)
    fd, path = tempfile.mkstemp(dir=qdir, prefix="q-")
    h = hashlib.sha256()
    total = 0
    try:
        with os.fdopen(fd, "wb") as out:
            while True:
                buf = fileobj.read(chunk)
                if not buf:
                    break
                total += len(buf)
                if total > max_bytes:
                    raise ApiError(413, "file_too_large", f"File exceeds the {max_bytes // (1024 * 1024)} MB limit.")
                h.update(buf)
                out.write(buf)
    except BaseException:
        try:
            os.unlink(path)
        except OSError:
            pass
        raise
    if total == 0:
        os.unlink(path)
        raise ApiError(422, "empty_file", "File is empty.")
    return path, h.hexdigest(), total


def _check_ooxml(path: str, kind: str) -> None:
    st = get_settings()
    try:
        zf = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        raise ApiError(415, "invalid_file", "File is not a valid Office Open XML package.")
    with zf:
        infos = zf.infolist()
        if len(infos) > st.max_zip_entries:
            raise ApiError(422, "zip_limit", "Archive has too many entries.")
        total = 0
        names = set()
        for info in infos:
            n = info.filename
            if n.startswith("/") or ".." in PurePosixPath(n).parts or "\\" in n or ":" in n:
                raise ApiError(422, "zip_path_traversal", "Archive contains an unsafe path.")
            mode = (info.external_attr >> 16) & 0xFFFF
            if mode and stat.S_ISLNK(mode):
                raise ApiError(422, "zip_symlink", "Archive contains a symbolic link.")
            if info.flag_bits & 0x1:
                raise ApiError(422, "encrypted", "Encrypted documents are not supported.")
            total += info.file_size
            if total > st.max_zip_uncompressed_bytes:
                raise ApiError(422, "zip_bomb", "Archive expands beyond the allowed size.")
            if info.compress_size > 0 and info.file_size / info.compress_size > st.max_zip_ratio:
                raise ApiError(422, "zip_bomb", "Archive compression ratio is suspicious.")
            low = n.lower()
            if low.endswith((".zip", ".xlsx", ".docx", ".jar", ".exe", ".dll")):
                raise ApiError(422, "nested_archive", "Nested archives or executables are not allowed.")
            if "vbaproject" in low or low.endswith(".bin") and "embeddings" in low:
                raise ApiError(422, "macro_content", "Macro-enabled or embedded binary content is not allowed.")
            names.add(n)
        if "[Content_Types].xml" not in names:
            raise ApiError(415, "invalid_file", "Missing [Content_Types].xml.")
        ct = zf.read("[Content_Types].xml")[:200_000].lower()
        if b"macroenabled" in ct or b"vbaproject" in ct:
            raise ApiError(422, "macro_content", "Macro-enabled documents are not allowed.")
        marker = "xl/workbook.xml" if kind == "xlsx" else "word/document.xml"
        if marker not in names:
            raise ApiError(415, "type_mismatch", f"Package is not a valid {kind.upper()} file.")


def _check_text(path: str, kind: str) -> None:
    with open(path, "rb") as f:
        head = f.read(1 << 20)
    if b"\x00" in head:
        raise ApiError(415, "type_mismatch", "Text file contains binary data.")
    if head.startswith((b"%PDF", b"\x89PNG", b"PK\x03\x04", b"MZ", b"\x7fELF")):
        raise ApiError(415, "type_mismatch", "File content does not match its extension.")
    text = None
    for enc in ("utf-8-sig", "cp1252"):
        try:
            text = head.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise ApiError(415, "encoding", "Unsupported text encoding.")
    if kind == "html" and "<" not in text:
        raise ApiError(415, "type_mismatch", "File does not look like HTML.")


def validate_file(path: str, original_name: str, sha: str, size: int) -> ValidatedFile:
    name = safe_filename(original_name)
    ext = os.path.splitext(name)[1].lower()
    kind = ALLOWED_EXT.get(ext)
    if kind is None:
        raise ApiError(415, "unsupported_type", f"File type '{ext or 'none'}' is not allowed.")
    with open(path, "rb") as f:
        magic = f.read(16)
    mime = MIME.get(kind, "")
    if kind == "pdf":
        if not magic.startswith(b"%PDF-"):
            raise ApiError(415, "type_mismatch", "File content is not a PDF.")
        from pypdf import PdfReader

        try:
            reader = PdfReader(path)
            if reader.is_encrypted:
                raise ApiError(422, "encrypted", "Encrypted PDFs are not supported.")
            if len(reader.pages) > 500:
                raise ApiError(422, "too_many_pages", "PDF has too many pages.")
        except ApiError:
            raise
        except Exception:
            raise ApiError(415, "invalid_file", "PDF could not be read.")
    elif kind in ("xlsx", "docx"):
        if not magic.startswith(b"PK\x03\x04"):
            raise ApiError(415, "type_mismatch", "File content does not match its extension.")
        _check_ooxml(path, kind)
    elif kind == "image":
        if magic.startswith(b"\x89PNG\r\n\x1a\n"):
            mime = "image/png"
            if ext not in (".png",):
                raise ApiError(415, "type_mismatch", "PNG content with a non-PNG extension.")
        elif magic.startswith(b"\xff\xd8\xff"):
            mime = "image/jpeg"
            if ext not in (".jpg", ".jpeg"):
                raise ApiError(415, "type_mismatch", "JPEG content with a non-JPEG extension.")
        else:
            raise ApiError(415, "type_mismatch", "File content is not a supported image.")
        from PIL import Image

        Image.MAX_IMAGE_PIXELS = get_settings().max_image_pixels
        try:
            with Image.open(path) as im:
                if im.width * im.height > get_settings().max_image_pixels:
                    raise ApiError(422, "image_too_large", "Image has too many pixels.")
                im.verify()
        except ApiError:
            raise
        except Exception:
            raise ApiError(415, "invalid_file", "Image could not be decoded.")
    else:
        _check_text(path, kind)
    return ValidatedFile(kind=kind, mime=mime, ext=ext, sha256=sha, size=size, temp_path=path, safe_name=name)


def strip_image_metadata(path: str, mime: str) -> bytes:
    """Re-encode image pixels only (drops EXIF/GPS/text chunks)."""
    from PIL import Image, ImageOps

    with Image.open(path) as im:
        im.load()
        # bake the camera's EXIF orientation into the pixels before the metadata is dropped (phone photos)
        im = ImageOps.exif_transpose(im) or im
        clean = Image.frombytes(im.mode, im.size, im.tobytes())  # pixels only, no metadata
        out = io.BytesIO()
        clean.save(out, format="PNG" if mime == "image/png" else "JPEG", quality=92)
        return out.getvalue()
