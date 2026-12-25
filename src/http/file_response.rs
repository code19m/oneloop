//! Serving file bytes safely. Attachments, avatars, Knowledge files and MCP
//! downloads answer through these helpers, so the type, `nosniff`, download
//! and cache rules and the HTML preview sandbox have one owner.

use std::io::SeekFrom;

use axum::{
    Json,
    body::{Body, Bytes},
    extract::Request,
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    middleware::Next,
    response::{IntoResponse, Redirect, Response},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt, Take};
use tokio_stream::Stream;
use tokio_util::io::ReaderStream;
use url::Url;

use crate::{
    AppError, AppResult,
    files::{ConditionalRead, FileRead, LeasedFile, PAGE_SCRIPT, PreviewPage, written_links},
};

/// How the browser treats a file.
#[derive(Clone, Copy)]
pub(crate) enum Disposition {
    /// Shown in the page, such as an image or a source view.
    Inline,
    /// Saved as a file.
    Attachment,
}

/// What caches may do with a file.
pub(crate) enum Caching {
    /// Keep nothing. Downloads ignore validators, so they always send bytes.
    NoStore,
    /// Keep it, but check this ETag with the server before each use. A
    /// request's `If-None-Match: *` matches any current file.
    Revalidate(String),
}

/// The `If-None-Match` of a request that may revalidate.
pub(crate) fn validator(request: &HeaderMap) -> Option<String> {
    request
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
}

/// The validator of an HTML preview request. **Reload preview** asks for a
/// new copy, so its request has none.
pub(crate) fn preview_validator(request: &HeaderMap, reload: bool) -> Option<String> {
    if reload { None } else { validator(request) }
}

/// Refuses requests that would load a file as code or a plugin.
pub(crate) fn require_safe_destination(request: &HeaderMap) -> AppResult<()> {
    if request
        .get("sec-fetch-dest")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|value| {
            matches!(
                value,
                "script"
                    | "worker"
                    | "sharedworker"
                    | "serviceworker"
                    | "style"
                    | "object"
                    | "embed"
            )
        })
    {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

/// A 200 response with the whole file in `body`.
pub(crate) fn full(
    body: Body,
    length: u64,
    media_type: &str,
    name: &str,
    disposition: Disposition,
    caching: Caching,
) -> AppResult<Response> {
    let mut response = Response::new(body);
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(media_type)
            .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
    );
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    headers.insert(
        header::CONTENT_DISPOSITION,
        content_disposition(name, disposition)?,
    );
    protect(headers, caching);
    Ok(response)
}

/// The answer to a request whose copy is current.
pub(crate) fn not_modified(etag: String) -> Response {
    let mut response = StatusCode::NOT_MODIFIED.into_response();
    protect(response.headers_mut(), Caching::Revalidate(etag));
    response
}

/// A leased attachment or avatar. With the `request`, the response offers
/// byte ranges and sends the one range the request asks for.
pub(crate) async fn leased(
    mut read: FileRead,
    request: Option<&HeaderMap>,
    disposition: Disposition,
    caching: Caching,
) -> AppResult<Response> {
    let size = read
        .byte_limit
        .map_or(read.size, |limit| read.size.min(limit));
    let range = request.map_or(SingleRange::Ignore, |request| {
        requested_range(request, size, &caching)
    });
    let (start, length) = match range {
        SingleRange::Ignore => (0, size),
        SingleRange::Range(start, end) => (start, end - start + 1),
        SingleRange::Unsatisfiable => {
            let mut response = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
            let headers = response.headers_mut();
            headers.insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&format!("bytes */{size}")).expect("integer content range"),
            );
            protect(headers, caching);
            return Ok(response);
        }
    };
    if start > 0 {
        read.file.seek(SeekFrom::Start(start)).await?;
    }
    let mut response = full(
        Body::from_stream(chunks(read.file, length)),
        length,
        &read.media_type,
        &read.name,
        disposition,
        caching,
    )?;
    let headers = response.headers_mut();
    if request.is_some() {
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }
    if let SingleRange::Range(start, end) = range {
        headers.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes {start}-{end}/{size}"))
                .expect("integer range header"),
        );
        *response.status_mut() = StatusCode::PARTIAL_CONTENT;
    }
    Ok(response)
}

/// The next `length` bytes of `file`, read as they are taken.
pub(crate) fn chunks(file: LeasedFile, length: u64) -> ReaderStream<Take<LeasedFile>> {
    ReaderStream::with_capacity(file.take(length), 64 * 1024)
}

/// A preview that caches revalidate: the file shown inline, or 304.
pub(crate) async fn conditional(read: ConditionalRead, request: &HeaderMap) -> AppResult<Response> {
    match read {
        ConditionalRead::NotModified(etag) => Ok(not_modified(etag)),
        ConditionalRead::Modified(read) => {
            let caching = Caching::Revalidate(read.etag.clone());
            leased(*read, Some(request), Disposition::Inline, caching).await
        }
    }
}

/// Lets only the app's preview frame load a preview. On its own in a tab, a
/// page could pass for oneloop at oneloop's address, so anything else that
/// asks for one, such as an older link, goes to the file in the app, where
/// someone signed out signs in first.
pub(crate) async fn only_in_frame(request: Request, next: Next) -> Response {
    let framed = request
        .headers()
        .get("sec-fetch-dest")
        .is_some_and(|destination| destination == "iframe");
    if framed {
        next.run(request).await
    } else {
        Redirect::to(&app_address(request.uri())).into_response()
    }
}

/// Where the app shows the file of the preview address `uri`, at full window.
fn app_address(uri: &Uri) -> String {
    let owner = uri.path().split('/').nth(3).unwrap_or_default();
    if uri.path().starts_with("/api/attachments/") {
        return format!("/#/file/{owner}");
    }
    let mut route = Url::parse("https://knowledge").expect("a static address");
    for (name, value) in url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes()) {
        if name == "path" {
            route
                .path_segments_mut()
                .expect("an https address has a path")
                .extend(value.split('/'));
        }
    }
    format!("/#/knowledge/{owner}/blob{}?view=full", route.path())
}

/// An HTML attachment or Knowledge file for the preview frame, from the
/// `chunks` of its `size` bytes. Caches keep the page and check it with the
/// server before each use, as for other previews. A `reload` gets a new copy,
/// which caches don't keep.
pub(crate) fn html_preview<S, B, E>(chunks: S, size: u64, etag: String, reload: bool) -> Response
where
    S: Stream<Item = Result<B, E>> + Send + Unpin + 'static,
    B: AsRef<[u8]> + From<Vec<u8>> + Into<Bytes> + 'static,
    E: Into<axum::BoxError> + 'static,
{
    let page = PreviewPage::new(chunks, size);
    let length = page.length;
    let mut response = Response::new(Body::from_stream(page));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    protect(
        headers,
        if reload {
            Caching::NoStore
        } else {
            Caching::Revalidate(etag)
        },
    );
    frame(headers);
    response
}

/// The answer to a preview request whose copy is current. A cache replaces the
/// headers of its copy with these.
pub(crate) fn html_preview_not_modified(etag: String) -> Response {
    let mut response = not_modified(etag);
    frame(response.headers_mut());
    response
}

/// The addresses written in the HTML file of `chunks`, which the app opens at
/// once. Caches check them with the server, as they do the file's page.
pub(crate) async fn html_preview_links<S, B, E>(chunks: S, etag: String) -> Result<Response, E>
where
    S: Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let links = written_links(chunks).await?;
    let mut response = Json(serde_json::json!({ "links": links })).into_response();
    protect(response.headers_mut(), Caching::Revalidate(etag));
    Ok(response)
}

/// Marks the page of `html_preview_error`, which API errors keep as it is.
#[derive(Clone, Copy)]
pub(crate) struct PreviewErrorPage;

/// What the preview frame shows when `error` stops a preview: a short, fixed
/// page that says why. It has the preview's own headers, so the frame may show
/// it, and its script, so Escape closes the file. It keeps the status and
/// `Retry-After` of the error.
pub(crate) fn html_preview_error(error: AppError) -> Response {
    let reference = error.log_server_error();
    let problem = match &error {
        AppError::NotFound { .. } => {
            "This file is no longer available. It may have been deleted or changed."
        }
        AppError::Unauthorized => "Your session has ended. Sign in to oneloop again.",
        _ => "This preview can't be shown.",
    };
    // A fault's reference lets an administrator find it in the log.
    let reference = reference
        .filter(|_| error.status() == StatusCode::INTERNAL_SERVER_ERROR)
        .map(|reference| format!("<p class=reference>Reference: {reference}</p>"))
        .unwrap_or_default();
    let page = format!(
        "<!doctype html><html lang=en><meta charset=utf-8>{PAGE_SCRIPT}\
         <meta name=color-scheme content=\"light dark\"><title>Preview unavailable</title>\
         <style>:root{{color-scheme:light dark}}body{{margin:0;min-height:100vh;display:grid;\
         place-items:center;background:Canvas;color:CanvasText;font:15px/1.6 system-ui,sans-serif}}\
         main{{max-width:44ch;padding:32px 20px;text-align:center}}h1{{margin:0 0 8px;font-size:17px}}\
         p{{margin:8px 0}}.reference{{font-size:13px;opacity:.75}}</style>\
         <main><h1>Preview unavailable</h1><p>{problem}</p>\
         <p>Reload the preview to try again.</p>{reference}</main>"
    );
    let mut response = (error.status(), page).into_response();
    response.extensions_mut().insert(PreviewErrorPage);
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    if let Some(seconds) = error.retry_after() {
        headers.insert(header::RETRY_AFTER, HeaderValue::from(seconds));
    }
    protect(headers, Caching::NoStore);
    frame(headers);
    response
}

/// The headers that let the app's preview frame, and only it, show a page. The
/// page's scripts run, but in an origin of their own: they can't read the app
/// or use its session, and the sandbox gives them no window, message box or
/// download. The page loads nothing but what is inside it, and the app's own
/// `frame-src 'self'` stops it from going to another site.
/// `Connection-Allowlist` also closes the ways out that a policy doesn't
/// cover, such as WebRTC, in the browsers that know it.
fn frame(headers: &mut HeaderMap) {
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_FRAME_OPTIONS,
        HeaderValue::from_static("SAMEORIGIN"),
    );
    headers.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        "permissions-policy",
        HeaderValue::from_static(
            "camera=(), microphone=(), geolocation=(), clipboard-read=(), fullscreen=(), payment=(), usb=()",
        ),
    );
    headers.insert(
        "content-security-policy",
        HeaderValue::from_static(
            "sandbox allow-scripts allow-forms; default-src 'none'; \
             script-src 'unsafe-inline' 'unsafe-eval' data: blob:; \
             style-src 'unsafe-inline' data: blob:; img-src data: blob:; font-src data: blob:; \
             media-src data: blob:; connect-src data: blob:; worker-src data: blob:; \
             base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
        ),
    );
    headers.insert("connection-allowlist", HeaderValue::from_static("()"));
    headers.insert("x-dns-prefetch-control", HeaderValue::from_static("off"));
}

/// The headers that every file response carries, whatever its status.
fn protect(headers: &mut HeaderMap, caching: Caching) {
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    let cache_control = match caching {
        Caching::NoStore => "private, no-store",
        Caching::Revalidate(etag) => {
            headers.insert(
                header::ETAG,
                HeaderValue::from_str(&etag).expect("checksum ETag"),
            );
            "private, no-cache"
        }
    };
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control),
    );
}

#[derive(Debug, PartialEq, Eq)]
enum SingleRange {
    Ignore,
    Unsatisfiable,
    Range(u64, u64),
}

/// The one byte range of a file of `size` bytes that `request` asks for.
fn requested_range(request: &HeaderMap, size: u64, caching: &Caching) -> SingleRange {
    // A stale If-Range asks for the whole file, not a part of it.
    if let Caching::Revalidate(etag) = caching
        && request
            .get(header::IF_RANGE)
            .is_some_and(|value| value.to_str().ok() != Some(etag))
    {
        return SingleRange::Ignore;
    }
    if request.get_all(header::RANGE).iter().count() > 1 {
        return SingleRange::Ignore;
    }
    parse_single_range(request.get(header::RANGE), size)
}

fn parse_single_range(value: Option<&HeaderValue>, size: u64) -> SingleRange {
    let Some(raw) = value
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("bytes="))
    else {
        return SingleRange::Ignore;
    };
    let Some((start, end)) = raw.split_once('-') else {
        return SingleRange::Ignore;
    };
    if (start.is_empty() && end.is_empty())
        || !start.bytes().chain(end.bytes()).all(|b| b.is_ascii_digit())
    {
        return SingleRange::Ignore;
    }
    // Decimal values larger than u64 are valid syntax. Saturation preserves
    // suffix/end clipping and makes an enormous start unsatisfiable.
    let number = |s: &str| s.parse::<u64>().unwrap_or(u64::MAX);
    if start.is_empty() {
        let suffix = number(end);
        if size == 0 || suffix == 0 {
            return SingleRange::Unsatisfiable;
        }
        return SingleRange::Range(size.saturating_sub(suffix), size - 1);
    }
    let start = number(start);
    let end = if end.is_empty() {
        u64::MAX
    } else {
        number(end)
    };
    if start > end {
        return SingleRange::Ignore;
    }
    if start >= size {
        return SingleRange::Unsatisfiable;
    }
    SingleRange::Range(start, end.min(size - 1))
}

fn content_disposition(name: &str, disposition: Disposition) -> AppResult<HeaderValue> {
    // Old uploads may predate filename validation. Do not propagate directional
    // overrides to download-manager labels; preserve ordinary RTL and joiners.
    let name: String = name
        .chars()
        .filter(|c| {
            !matches!(c,
        '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .collect();
    let fallback: String = name
        .chars()
        .map(|c| {
            if c.is_ascii() && !c.is_ascii_control() && !matches!(c, '"' | '\\' | '/' | ';') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let fallback = if fallback.trim().is_empty() {
        "download"
    } else {
        &fallback
    };
    let encoded = name
        .as_bytes()
        .iter()
        .flat_map(|byte| {
            if byte.is_ascii_alphanumeric()
                || matches!(
                    *byte,
                    b'!' | b'#'
                        | b'$'
                        | b'&'
                        | b'+'
                        | b'-'
                        | b'.'
                        | b'^'
                        | b'_'
                        | b'`'
                        | b'|'
                        | b'~'
                )
            {
                vec![(*byte as char).to_string()]
            } else {
                vec![format!("%{byte:02X}")]
            }
        })
        .collect::<String>();
    let kind = match disposition {
        Disposition::Inline => "inline",
        Disposition::Attachment => "attachment",
    };
    HeaderValue::from_str(&format!(
        "{kind}; filename=\"{fallback}\"; filename*=UTF-8''{encoded}"
    ))
    .map_err(|error| AppError::internal(format!("content disposition failed: {error}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_are_bounded_and_single() {
        let exact = HeaderValue::from_static("bytes=10-19");
        assert_eq!(
            parse_single_range(Some(&exact), 100),
            SingleRange::Range(10, 19)
        );
        let suffix = HeaderValue::from_static("bytes=-10");
        assert_eq!(
            parse_single_range(Some(&suffix), 100),
            SingleRange::Range(90, 99)
        );
        for raw in [
            "bytes=0-1,4-5",
            "items=0-1",
            "bytes=9-3",
            "bytes=abc",
            "bytes=+1-2",
            "bytes=-",
        ] {
            assert_eq!(
                parse_single_range(Some(&HeaderValue::from_str(raw).unwrap()), 100),
                SingleRange::Ignore
            );
        }
        for raw in ["bytes=100-", "bytes=-0", "bytes=999999999999999999999999-"] {
            assert_eq!(
                parse_single_range(Some(&HeaderValue::from_str(raw).unwrap()), 100),
                SingleRange::Unsatisfiable
            );
        }
        assert_eq!(
            parse_single_range(Some(&HeaderValue::from_bytes(b"bytes=\xff").unwrap()), 100),
            SingleRange::Ignore
        );
        assert_eq!(
            parse_single_range(Some(&exact), 0),
            SingleRange::Unsatisfiable
        );
    }

    #[test]
    fn filenames_are_encoded_in_content_disposition() {
        let value = content_disposition("report \"final\".pdf", Disposition::Attachment)
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        assert!(value.starts_with("attachment;"));
        assert!(value.contains("report%20%22final%22.pdf"));
        assert!(value.contains("filename=\"report _final_.pdf\""));
        let unicode = content_disposition("Résumé;\\\r\n.pdf", Disposition::Attachment).unwrap();
        assert!(
            unicode
                .to_str()
                .unwrap()
                .contains("filename=\"R_sum_____.pdf\"")
        );
    }

    proptest::proptest! {
        #![proptest_config(proptest::test_runner::Config { failure_persistence: None, ..proptest::test_runner::Config::default() })]
        #[test]
        fn generated_ranges_are_bounded(size in proptest::prelude::any::<u64>(), start in proptest::prelude::any::<u64>(), end in proptest::prelude::any::<u64>(), form in 0u8..4) {
            let raw = match form { 0 => format!("bytes={start}-{end}"), 1 => format!("bytes=-{end}"), 2 => format!("bytes={start}-"), _ => format!("bytes={start}-{end},0-1") };
            if let SingleRange::Range(s,e) = parse_single_range(Some(&raw.parse().unwrap()), size) {
                proptest::prop_assert!(s <= e && e < size);
            }
        }
    }
}
