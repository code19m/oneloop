//! The content rules that attachments and Knowledge files share: media types
//! and previews detected from the bytes, and safe original file names.

use std::path::Path;

use super::PreviewKind;
use crate::{AppError, AppResult};

pub(crate) fn preview_kind_from_metadata(name: &str, media: &str) -> Option<PreviewKind> {
    if media.starts_with("image/") {
        Some(PreviewKind::Image)
    } else if media == "application/pdf" {
        Some(PreviewKind::Pdf)
    } else if media == "text/html" {
        Some(PreviewKind::Html)
    } else {
        let ext = extension(name);
        if media.starts_with("text/") && matches!(ext.as_str(), "md" | "markdown") {
            Some(PreviewKind::Markdown)
        } else if media.starts_with("text/") {
            Some(PreviewKind::Text)
        } else {
            None
        }
    }
}
pub(super) fn detect_preview(name: &str, bytes: &[u8]) -> Option<PreviewKind> {
    if signature_image(bytes).is_some() {
        return Some(PreviewKind::Image);
    }
    if bytes.starts_with(b"%PDF-") {
        return Some(PreviewKind::Pdf);
    }
    std::str::from_utf8(bytes).ok()?;
    if has_binary_control(name, bytes) {
        return None;
    }
    let ext = extension(name);
    if matches!(ext.as_str(), "html" | "htm") {
        Some(PreviewKind::Html)
    } else if matches!(ext.as_str(), "md" | "markdown") {
        Some(PreviewKind::Markdown)
    } else if is_text_name(name, &ext) {
        Some(PreviewKind::Text)
    } else {
        None
    }
}
pub(super) fn detected_media_type(bytes: &[u8], preview: Option<PreviewKind>) -> String {
    if let Some(kind) = signature_image(bytes) {
        return kind.into();
    }
    if bytes.starts_with(b"%PDF-") {
        return "application/pdf".into();
    }
    match preview {
        Some(PreviewKind::Html) => "text/html".into(),
        Some(PreviewKind::Markdown | PreviewKind::Text) => "text/plain".into(),
        Some(PreviewKind::Image | PreviewKind::Pdf) => "application/octet-stream".into(),
        // Unknown and damaged originals remain downloadable, without granting
        // execution rights based on a client-controlled filename.
        None => "application/octet-stream".into(),
    }
}
pub(super) fn signature_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && matches!(&bytes[8..12], b"avif" | b"avis")
    {
        Some("image/avif")
    } else {
        None
    }
}
pub(super) fn extension(name: &str) -> String {
    name.rsplit_once('.')
        .filter(|(base, ext)| !base.is_empty() && !ext.is_empty())
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default()
}
pub(super) fn is_text_name(name: &str, ext: &str) -> bool {
    // Kept in parity with frontend/src/features/files/preview.js by
    // frontend/tests/src/features/files/preview.test.cjs.
    matches!(
        ext,
        "txt"
            | "log"
            | "md"
            | "markdown"
            | "mdx"
            | "json"
            | "jsonc"
            | "jsonl"
            | "ndjson"
            | "csv"
            | "tsv"
            | "yaml"
            | "yml"
            | "toml"
            | "xml"
            | "ini"
            | "cfg"
            | "conf"
            | "config"
            | "properties"
            | "sql"
            | "graphql"
            | "gql"
            | "js"
            | "mjs"
            | "cjs"
            | "jsx"
            | "ts"
            | "mts"
            | "cts"
            | "tsx"
            | "py"
            | "pyi"
            | "rs"
            | "go"
            | "java"
            | "c"
            | "h"
            | "cc"
            | "cpp"
            | "cxx"
            | "hpp"
            | "cs"
            | "php"
            | "rb"
            | "swift"
            | "kt"
            | "kts"
            | "scala"
            | "dart"
            | "lua"
            | "pl"
            | "pm"
            | "r"
            | "sh"
            | "bash"
            | "zsh"
            | "fish"
            | "ps1"
            | "bat"
            | "cmd"
            | "css"
            | "scss"
            | "sass"
            | "less"
            | "svelte"
            | "vue"
            | "astro"
            | "diff"
            | "patch"
            | "gitignore"
            | "gitattributes"
            | "editorconfig"
            | "env"
            | "dockerfile"
            | "makefile"
            | "cmake"
            | "tex"
            | "rst"
            | "adoc"
            | "svg"
    ) || matches!(
        name.to_ascii_lowercase().as_str(),
        ".dockerignore"
            | ".editorconfig"
            | ".env"
            | ".gitattributes"
            | ".gitignore"
            | ".npmrc"
            | ".nvmrc"
            | "authors"
            | "changelog"
            | "containerfile"
            | "dockerfile"
            | "gemfile"
            | "gnumakefile"
            | "justfile"
            | "licence"
            | "license"
            | "makefile"
            | "notice"
            | "procfile"
            | "rakefile"
            | "readme"
    )
}
pub(super) fn may_be_text(name: &str) -> bool {
    let ext = extension(name);
    matches!(ext.as_str(), "html" | "htm" | "md" | "markdown") || is_text_name(name, &ext)
}

pub(crate) fn validate_original_name(value: &str) -> AppResult<()> {
    crate::text::validate(value, "fileName", crate::text::Lines::Single, true)?;
    let count = value.chars().count();
    if count == 0
        || count > 255
        || value == "."
        || value == ".."
        || value.contains('/')
        || value.contains('\\')
        || value.chars().any(|c| c == '\0' || c.is_control())
    {
        return Err(AppError::validation(
            "fileName",
            "must be a plain filename of 1–255 characters",
        ));
    }
    Ok(())
}

/// Whether UTF-8 `bytes` of the file `name` hold a control character that only
/// binary files have. In an HTML page that is NUL alone: minified libraries
/// hold others, and browsers run them.
fn has_binary_control(name: &str, bytes: &[u8]) -> bool {
    let html = matches!(extension(name).as_str(), "html" | "htm");
    // In UTF-8, a byte below 0x20 is always a whole character.
    bytes.iter().any(|byte| match byte {
        0 => true,
        b'\t' | b'\n' | 0x0c | b'\r' => false,
        _ => *byte < b' ' && !html,
    })
}

// Whole-file UTF-8/control validation on a blocking worker, with bounded memory.
// Keep up to three trailing bytes between reads for a split Unicode scalar.
pub(super) fn inspect_file_media(name: &str, path: &Path, prefix: &[u8]) -> AppResult<String> {
    let preview = if may_be_text(name)
        && signature_image(prefix).is_none()
        && !prefix.starts_with(b"%PDF-")
    {
        if valid_text_reader(name, std::fs::File::open(path)?)? {
            detect_preview(name, b"")
        } else {
            None
        }
    } else {
        detect_preview(name, prefix)
    };
    Ok(detected_media_type(prefix, preview))
}

pub(super) fn valid_text_reader(
    name: &str,
    mut reader: impl std::io::Read,
) -> std::io::Result<bool> {
    let mut buffer = [0_u8; 64 * 1024 + 3];
    let mut carry = 0;
    loop {
        let read = match reader.read(&mut buffer[carry..]) {
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            result => result?,
        };
        if read == 0 {
            return Ok(carry == 0);
        }
        let len = carry + read;
        let bytes = &buffer[..len];
        if has_binary_control(name, bytes) {
            return Ok(false);
        }
        match std::str::from_utf8(bytes) {
            Ok(_) => carry = 0,
            Err(error) if error.error_len().is_none() => {
                let valid = error.valid_up_to();
                carry = len - valid;
                buffer.copy_within(valid..len, 0);
            }
            Err(_) => return Ok(false),
        }
    }
}

/// The media type and preview kind of complete file contents, decided as for
/// uploads: by content first, with the name only choosing among text formats.
pub(crate) fn classify_bytes(name: &str, bytes: &[u8]) -> (String, Option<PreviewKind>) {
    let media = detected_media_type(bytes, detect_preview(name, bytes));
    let preview = preview_kind_from_metadata(name, &media);
    (media, preview)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_inspection_preserves_utf8_across_every_chunk_boundary() {
        struct Chunks<'a> {
            bytes: &'a [u8],
            size: usize,
        }
        impl std::io::Read for Chunks<'_> {
            fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
                let n = self.bytes.len().min(self.size).min(out.len());
                out[..n].copy_from_slice(&self.bytes[..n]);
                self.bytes = &self.bytes[n..];
                Ok(n)
            }
        }
        for size in 1..=8 {
            for bytes in ["aé世界👩‍💻\r\n\t\u{c}".as_bytes(), b"plain", b""] {
                assert!(valid_text_reader("notes.txt", Chunks { bytes, size }).unwrap());
            }
            for bytes in [
                b"a\xe2\x82".as_slice(),
                b"a\xff",
                b"a\0",
                b"a\xe2X\x82",
                b"a\x7f\x01",
            ] {
                assert!(!valid_text_reader("notes.txt", Chunks { bytes, size }).unwrap());
            }
        }
    }

    #[test]
    fn only_an_html_page_may_hold_a_control_character_and_never_nul() {
        for (name, page) in [
            ("report.html", true),
            ("REPORT.HTM", true),
            ("notes.md", false),
            ("app.js", false),
        ] {
            for (bytes, text) in [
                (b"var keys = '\x01\x1b'", page),
                (b"var keys = '\x01\x00'", false),
            ] {
                assert_eq!(detect_preview(name, bytes).is_some(), text, "{name}");
                assert_eq!(valid_text_reader(name, &bytes[..]).unwrap(), text, "{name}");
            }
        }
    }
}
