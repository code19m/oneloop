//! The page made from an HTML file, and the addresses found in one.

use super::*;
use scraper::Html;

/// `text` in chunks of `size` bytes, as a file is read.
fn chunks(text: &[u8], size: usize) -> impl Stream<Item = std::io::Result<Vec<u8>>> + Unpin {
    let chunks: Vec<_> = text.chunks(size).map(|chunk| Ok(chunk.to_vec())).collect();
    tokio_stream::iter(chunks)
}

async fn page_of(text: &str, size: usize) -> String {
    let mut page = PreviewPage::new(chunks(text.as_bytes(), size), text.len() as u64);
    let length = page.length;
    let mut sent = Vec::new();
    while let Some(chunk) = page.next().await {
        sent.extend(chunk.unwrap());
    }
    assert_eq!(sent.len() as u64, length);
    String::from_utf8(sent).unwrap()
}

#[tokio::test]
async fn the_page_script_comes_first_and_keeps_the_layout_rules_of_the_page() {
    for (before, after) in [
        // After the doctype, whatever a browser skips on its way there.
        ("<!doctype html>", "<html lang=en><title>Plan</title>"),
        ("\u{feff}<!DOCTYPE html>", "<p>Plan</p>"),
        (" \n\t<!-- > <!doctype> --><!Doctype HTML>", "<p>Plan</p>"),
        ("<!--><!doctype html>", "<p>Plan</p>"),
        ("<!---><!doctype html>", "<p>Plan</p>"),
        (
            "<?xml version=\"1.0\"?>\n<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\" \
             \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\">",
            "<html xmlns=\"http://www.w3.org/1999/xhtml\"></html>",
        ),
        // At the start of a page without one.
        ("", ""),
        ("", "<p>Plan</p><!doctype html>"),
        ("\u{feff}", "<!-- no doctype --><p>Plan</p>"),
        ("", "<!-- never closed <!doctype html>"),
        ("", "<!doctype html"),
    ] {
        let source = format!("{before}{after}");
        let expected = format!("{before}{PAGE_SCRIPT}{after}");
        for size in [1, 7, START_BYTES] {
            assert!(
                page_of(&source, size).await == expected,
                "{before:?} and {after:?} in chunks of {size}"
            );
        }
        assert_eq!(
            Html::parse_document(&expected).quirks_mode,
            Html::parse_document(&source).quirks_mode,
            "{before:?} and {after:?}"
        );
    }
}

#[tokio::test]
async fn a_page_longer_than_its_searched_start_arrives_whole() {
    let source = format!("<!doctype html>{}", "é".repeat(2 * START_BYTES));
    for size in [1000, START_BYTES, source.len()] {
        assert!(
            page_of(&source, size).await == source.replacen('>', &format!(">{PAGE_SCRIPT}"), 1)
        );
    }
}

#[test]
fn nothing_ends_the_page_script_early() {
    let page = Html::parse_document(PAGE_SCRIPT);
    let script = scraper::Selector::parse("script").unwrap();
    let text: String = page
        .select(&script)
        .flat_map(|element| element.text())
        .collect();
    assert_eq!(format!("<script>{text}</script>"), PAGE_SCRIPT);
}

#[tokio::test]
async fn written_addresses_are_listed_as_a_browser_writes_them() {
    let long = format!("https://example.com/{}", "a".repeat(MAX_LINK_BYTES - 20));
    // The longest name, and the address with it.
    let name = format!("a{}", "ü".repeat(MAX_HOST_BYTES / 2));
    let host = Url::parse(&format!("https://{name}/")).unwrap().to_string();
    for (source, expected) in [
        // In markup: quoted, minified, and in the text.
        (
            r#"<a href="https://example.com/a?b=1&amp;c=2">See https://example.com</a>"#,
            &["https://example.com/", "https://example.com/a?b=1&c=2"][..],
        ),
        (
            "<a href=http://example.com/x\nid=x>x</a><a href='https://example.com/y'>y</a>",
            &["http://example.com/x", "https://example.com/y"],
        ),
        // Quotes hold spaces, brackets and other quotes, also as references.
        (
            r#"<a href="https://example.com/Moore's law (1965)">"#,
            &["https://example.com/Moore's%20law%20(1965)"],
        ),
        (
            "<a href='HTTPS://example.com/?q=&quot;a&#39;s&quot;&#x26;b&c;&'>",
            &["https://example.com/?q=%22a%27s%22&b&c;&"],
        ),
        // In a script, in JSON inside a string, and in Markdown.
        (
            r#"open(`https://example.com/1 a`); '{\"to\":\"https://example.com/2\"}'; "[a](https://example.com/3)""#,
            &[
                "https://example.com/1%20a",
                "https://example.com/2",
                "https://example.com/3",
            ],
        ),
        (
            r#""https://BÜCHER.example:443/ü#a""#,
            &["https://xn--bcher-kva.example/%C3%BC#a"],
        ),
        // One inside another is a part of it, and text in quotes may hold two.
        (
            "https://example.com/https://example.org/",
            &["https://example.com/https://example.org/"],
        ),
        (
            "'https://example.com/a https://example.com/b'",
            &[
                "https://example.com/a%20https://example.com/b",
                "https://example.com/b",
            ],
        ),
        (&long, &[&long]),
        (&format!("{long}a"), &[]),
        (&format!("https://{name}/ https:///{name}a/"), &[&host]),
        ("data:x;http https:/x ftp://example.com http:// ://", &[]),
    ] {
        for size in [1, 3, 5000] {
            let links = written_links(chunks(source.as_bytes(), size)).await;
            assert_eq!(links.unwrap(), expected, "{source} in chunks of {size}");
        }
    }
}

#[tokio::test]
async fn an_address_is_found_wherever_a_chunk_ends() {
    let page: String = (0..1000)
        .map(|number| format!("<a href=\"https://example.com/{number}/https://a.example/ b\">"))
        .collect();
    for size in [7, 1000] {
        let listed = written_links(chunks(page.as_bytes(), size)).await.unwrap();
        assert_eq!(listed.len(), 1000, "in chunks of {size}");
        assert!(
            listed.iter().all(|link| link.ends_with("/%20b")),
            "in chunks of {size}"
        );
    }
}

#[tokio::test]
async fn a_page_with_too_many_addresses_lists_none() {
    let width = MAX_LINK_BYTES - "https://example.com/".len();
    let count = MAX_LIST_BYTES / MAX_LINK_BYTES;
    let mut page: String = (0..count)
        .map(|number| format!("https://example.com/{number:0>width$} "))
        .collect();
    page = page.repeat(2);
    let listed = written_links(chunks(page.as_bytes(), 4096)).await.unwrap();
    assert_eq!(listed.len(), count);
    page.push_str("https://example.com/one-more");
    let listed = written_links(chunks(page.as_bytes(), 4096)).await.unwrap();
    assert!(listed.is_empty());
}
