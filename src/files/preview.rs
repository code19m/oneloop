//! HTML previews, which attachments and Knowledge files share: the page made
//! from a stored file, and the addresses written in that file. The headers in
//! `http::file_response` keep the page away from the app and the network.

use std::{
    collections::BTreeSet,
    ops::Range,
    pin::Pin,
    task::{Context, Poll, ready},
};

use tokio_stream::{Stream, StreamExt};
use url::Url;

use crate::markdown::entity;

/// Runs before any script of the page itself.
pub(crate) const PAGE_SCRIPT: &str = concat!(
    "<script>",
    include_str!("../../frontend/views/html-preview.js"),
    "</script>"
);
/// How much of a file is searched for its doctype.
const START_BYTES: usize = 64 * 1024;
const BYTE_ORDER_MARK: &[u8] = b"\xef\xbb\xbf";

/// The validator of the page of a file with this checksum. Another release may
/// send the page differently, so it doesn't reuse older copies.
pub(crate) fn html_preview_etag(checksum: &str) -> String {
    format!("\"{checksum}-html-{}\"", crate::build_info::VERSION)
}

/// The page of an HTML file: the file's `chunks` as they are stored, with the
/// page script added.
pub(crate) struct PreviewPage<S> {
    chunks: S,
    /// The start of the file, until the script is in it.
    start: Option<Vec<u8>>,
    /// The bytes of the whole page.
    pub(crate) length: u64,
}

impl<S> PreviewPage<S> {
    /// The page of a file of `size` bytes.
    pub(crate) fn new(chunks: S, size: u64) -> Self {
        Self {
            chunks,
            start: Some(Vec::new()),
            length: size + PAGE_SCRIPT.len() as u64,
        }
    }
}

impl<S, B, E> Stream for PreviewPage<S>
where
    S: Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]> + From<Vec<u8>>,
{
    type Item = Result<B, E>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = &mut *self;
        while let Some(start) = &mut this.start {
            let chunk = ready!(Pin::new(&mut this.chunks).poll_next(context)).transpose()?;
            if let Some(chunk) = &chunk {
                start.extend_from_slice(chunk.as_ref());
            }
            if chunk.is_none() || start.len() >= START_BYTES {
                let at = script_position(start);
                start.splice(at..at, PAGE_SCRIPT.bytes());
                return Poll::Ready(this.start.take().map(|start| Ok(start.into())));
            }
        }
        Pin::new(&mut this.chunks).poll_next(context)
    }
}

/// Where the page script goes: right after the doctype, or at the start of a
/// page without one. Before the doctype it would turn a browser's old layout
/// rules on.
fn script_position(start: &[u8]) -> usize {
    let first = if start.starts_with(BYTE_ORDER_MARK) {
        BYTE_ORDER_MARK.len()
    } else {
        0
    };
    let mut at = first;
    loop {
        let rest = start[at..].trim_ascii_start();
        at = start.len() - rest.len();
        let doctype = rest
            .get(..9)
            .is_some_and(|tag| tag.eq_ignore_ascii_case(b"<!doctype"));
        let end = if rest.starts_with(b"<!--") {
            // `<!-->` is a whole comment: its end may use the dashes that open it.
            find(&rest[2..], b"-->").map(|end| 2 + end + 3)
        } else if doctype || rest.starts_with(b"<?") {
            // Browsers read `<?xml …?>` as a comment.
            find(rest, b">").map(|end| end + 1)
        } else {
            None
        };
        match end {
            None => return first,
            Some(end) if doctype => return at + end,
            Some(end) => at += end,
        }
    }
}

fn find(text: &[u8], pattern: &[u8]) -> Option<usize> {
    text.windows(pattern.len())
        .position(|window| window == pattern)
}

/// A longer address isn't listed.
const MAX_LINK_BYTES: usize = 8 * 1024;
/// A file whose addresses take more than this in all lists none.
const MAX_LIST_BYTES: usize = 1024 * 1024;
/// No website has a longer name, and a long international one is slow to parse.
const MAX_HOST_BYTES: usize = 255;
/// What the search looks at before the `:` of an address: a quote and `https`.
const LINK_LEAD_BYTES: usize = 6;

/// The `http` and `https` addresses written in an HTML file, each as a browser
/// writes it. The app opens them at once, and asks about any other address:
/// one that a script made can carry what someone typed into the page.
pub(crate) async fn written_links<S, B, E>(mut chunks: S) -> Result<Vec<String>, E>
where
    S: Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let mut links = BTreeSet::new();
    let mut list_bytes = 0;
    let mut text = Vec::new();
    let mut searched = 0;
    loop {
        let chunk = chunks.next().await.transpose()?;
        // An address that starts near the end may go on in the next chunk.
        let mut ready = text.len();
        if let Some(chunk) = &chunk {
            text.extend_from_slice(chunk.as_ref());
            ready = text.len().saturating_sub(MAX_LINK_BYTES);
        }
        while let Some(colon) = (searched..ready).find(|&at| text[at] == b':') {
            let Some(written) = written_at(&text, colon) else {
                searched = colon + 1;
                continue;
            };
            // The search goes on after the address, so each byte is read only
            // a few times. Text in quotes may only start with an address, so
            // there it goes on from the first space.
            let word = text[written.clone()]
                .iter()
                .position(u8::is_ascii_whitespace);
            searched = word.map_or(written.end, |length| written.start + length);
            if let Some(link) = address(&text[written])
                && !links.contains(&link)
            {
                list_bytes += link.len();
                if list_bytes > MAX_LIST_BYTES {
                    return Ok(Vec::new());
                }
                links.insert(link);
            }
        }
        if chunk.is_none() {
            return Ok(links.into_iter().collect());
        }
        searched = searched.max(ready);
        let done = searched.saturating_sub(LINK_LEAD_BYTES);
        text.drain(..done);
        searched -= done;
    }
}

/// Where the address stands whose scheme ends at `colon`. In quotes it goes on
/// until they close, and otherwise until its brackets close or the word ends.
/// One that is too long ends a byte after the limit.
fn written_at(text: &[u8], colon: usize) -> Option<Range<usize>> {
    if !text[colon..].starts_with(b"://") {
        return None;
    }
    let start = ["https", "http"].into_iter().find_map(|scheme| {
        let start = colon.checked_sub(scheme.len())?;
        text[start..colon]
            .eq_ignore_ascii_case(scheme.as_bytes())
            .then_some(start)
    })?;
    let (quoted, close) = match text[..start].last() {
        Some(quote @ (b'"' | b'\'' | b'`')) => (true, *quote),
        Some(b'(') => (false, b')'),
        _ => (false, b' '),
    };
    let word = &text[start..text.len().min(start + MAX_LINK_BYTES + 1)];
    let length = word.iter().position(|byte| {
        *byte == close
            || *byte == b'\\'
            || !quoted && (byte.is_ascii_whitespace() || b"\"'`<>".contains(byte))
    });
    Some(start..start + length.unwrap_or(word.len()))
}

/// The address that a browser opens for a `written` one.
fn address(written: &[u8]) -> Option<String> {
    if written.len() > MAX_LINK_BYTES {
        return None;
    }
    // Markup writes some characters as references, such as `&amp;`.
    let mut rest = std::str::from_utf8(written).ok()?;
    let mut text = String::with_capacity(rest.len());
    while let Some(at) = rest.find('&') {
        let (character, length) = entity(&rest.as_bytes()[at..]).unwrap_or(('&', 1));
        text.push_str(&rest[..at]);
        text.push(character);
        rest = &rest[at + length..];
    }
    text.push_str(rest);
    let mut parts = text.split(['/', '?', '#']).filter(|part| !part.is_empty());
    if parts.nth(1)?.len() > MAX_HOST_BYTES {
        return None;
    }
    Url::parse(&text).ok().map(String::from)
}

#[cfg(test)]
mod tests;
