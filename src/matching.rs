//! How every search compares text. Case, accents and apostrophes make no
//! difference, so `qongiroq` and `qo'ng'iroq` find `Qoʻngʻiroq`. The browser
//! compares the same way in `frontend/src/data/matching.js`, and both sides
//! are tested with the cases in `tests/fixtures/matching.json`.
//!
//! The database keeps folded titles and the words of every text, so a change to
//! `fold` or `words_in` needs a migration that writes them again.

use icu_normalizer::properties::{CanonicalDecompositionBorrowed, Decomposed};

const DECOMPOSITION: CanonicalDecompositionBorrowed<'static> =
    CanonicalDecompositionBorrowed::new();

/// The length of the part of a query that is read, and the most words it
/// gives.
const QUERY_CHARS_MAX: usize = 200;
const WORDS_MAX: usize = 8;

/// The length of an excerpt in characters.
const EXCERPT_CHARS: usize = 160;

/// Text as searches compare it: in lower case, without accents and
/// apostrophes.
pub(crate) fn fold(text: &str) -> String {
    let mut folded = String::with_capacity(text.len());
    for character in text.chars() {
        // Most text is ASCII, which has no accents to look up.
        if character.is_ascii() && !is_apostrophe(character) {
            folded.push(character.to_ascii_lowercase());
        } else {
            folded.extend(fold_char(character));
        }
    }
    folded
}

/// What `fold` makes of one character: usually one other, and nothing of an
/// apostrophe or an accent.
fn fold_char(character: char) -> impl Iterator<Item = char> {
    let mut letter = character;
    // An accented letter is a letter and an accent, or another accented
    // letter and an accent. Characters built from other parts, such as Hangul
    // syllables, stay whole.
    loop {
        letter = match DECOMPOSITION.decompose(letter) {
            Decomposed::Singleton(same) => same,
            Decomposed::Expansion(base, accent) if is_accent(accent) => base,
            _ => break,
        };
    }
    (!is_accent(letter) && !is_apostrophe(letter))
        .then(|| letter.to_lowercase())
        .into_iter()
        .flatten()
}

fn is_accent(character: char) -> bool {
    matches!(character, '\u{300}'..='\u{36f}')
}

/// Every mark people type for an apostrophe, or for the letters oʻ and gʻ.
fn is_apostrophe(character: char) -> bool {
    matches!(
        character,
        '\'' | '`' | '´' | '\u{2bb}' | '\u{2bc}' | '\u{2018}' | '\u{2019}'
    )
}

/// The part of a query that is read.
pub(crate) fn read_part(query: &str) -> &str {
    let end = query.char_indices().nth(QUERY_CHARS_MAX);
    end.map_or(query, |(end, _)| &query[..end])
}

/// The folded parts of a query between spaces, each once. A filter that finds
/// text anywhere looks for all of them.
pub(crate) fn terms(query: &str) -> Vec<String> {
    distinct(query, char::is_whitespace)
}

/// The folded words of a query, letters and digits only, each once. Search
/// across projects looks for words that start with them.
pub(crate) fn words(query: &str) -> Vec<String> {
    distinct(query, |character| !character.is_alphanumeric())
}

fn distinct(query: &str, separator: fn(char) -> bool) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for part in fold(read_part(query))
        .split(separator)
        .filter(|part| !part.is_empty())
    {
        if found.len() == WORDS_MAX {
            break;
        }
        if !found.iter().any(|earlier| earlier == part) {
            found.push(part.to_owned());
        }
    }
    found
}

/// Whether a search across projects has enough to look for: two letters, or a
/// digit.
pub(crate) fn searchable(words: &[String]) -> bool {
    let mut characters = words.iter().flat_map(|word| word.chars());
    characters.clone().count() > 1 || characters.any(char::is_numeric)
}

/// The folded words of a text with a space between them, for the index of
/// search across projects.
pub(crate) fn spaced_words(text: &str) -> String {
    let mut spaced = String::with_capacity(text.len());
    for (_, word) in words_in(&fold(text)) {
        if !spaced.is_empty() {
            spaced.push(' ');
        }
        spaced.push_str(word);
    }
    spaced
}

/// The words of folded text, each with the byte it starts at.
pub(crate) fn words_in(folded: &str) -> impl Iterator<Item = (usize, &str)> {
    let separates = |character: char| !character.is_alphanumeric();
    let mut end = 0;
    folded
        .split_inclusive(separates)
        .map(move |part| {
            let start = end;
            end += part.len();
            (start, part.trim_end_matches(separates))
        })
        .filter(|(_, word)| !word.is_empty())
}

/// A short excerpt of `text` around the character that byte `found` of the
/// folded text came from. It is cut at spaces, or in the middle of a word when
/// that is needed to show the match, as in a long link or in Chinese. It works
/// on byte offsets, so a long text isn't copied.
pub(crate) fn excerpt(text: &str, found: usize) -> String {
    if text.chars().nth(EXCERPT_CHARS).is_none() {
        return text.to_owned();
    }
    let found = original(text, found);
    let mut start = text[..found]
        .char_indices()
        .rev()
        .nth(EXCERPT_CHARS / 3 - 1)
        .map_or(0, |(at, _)| at);
    if start > 0 {
        start += text[start..found].find(char::is_whitespace).unwrap_or(0);
    }
    let mut end = text[start..]
        .char_indices()
        .nth(EXCERPT_CHARS)
        .map_or(text.len(), |(at, _)| start + at);
    if end < text.len() {
        end = text[found..end]
            .rfind(char::is_whitespace)
            .map_or(end, |space| found + space);
    }
    let mut excerpt = text[start..end].trim().to_owned();
    if start > 0 {
        excerpt.insert_str(0, "… ");
    }
    if end < text.len() {
        excerpt.push_str(" …");
    }
    excerpt
}

/// The byte of `text` that byte `at` of its folded form came from.
fn original(text: &str, at: usize) -> usize {
    let mut folded = 0;
    text.char_indices()
        .find(|(_, character)| {
            folded += fold_char(*character).map(char::len_utf8).sum::<usize>();
            folded > at
        })
        .map_or(text.len(), |(start, _)| start)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// The cases that the browser's copy of these rules is tested with too.
    fn shared(name: &str) -> Vec<Value> {
        let cases: Value =
            serde_json::from_str(include_str!("../tests/fixtures/matching.json")).unwrap();
        cases[name].as_array().unwrap().clone()
    }

    #[test]
    fn text_and_queries_fold_as_they_do_in_the_browser() {
        for case in shared("fold") {
            assert_eq!(fold(case[0].as_str().unwrap()), case[1].as_str().unwrap());
        }
        for (name, split) in [
            ("terms", terms as fn(&str) -> Vec<String>),
            ("words", words),
        ] {
            for case in shared(name) {
                let query = case[0].as_str().unwrap();
                assert_eq!(serde_json::json!(split(query)), case[1], "{name} {query}");
            }
        }
    }

    #[test]
    fn a_search_needs_two_letters_or_a_digit() {
        for case in shared("searchable") {
            let query = case[0].as_str().unwrap();
            assert_eq!(searchable(&words(query)), case[1], "{query}");
        }
    }

    #[test]
    fn a_long_query_is_read_in_part() {
        assert_eq!(terms(&format!("{} end", "x".repeat(250)))[0].len(), 200);
    }

    #[test]
    fn words_keep_their_place_in_the_text() {
        let found: Vec<_> = words_in("one-031 · ёлка").collect();
        assert_eq!(found, [(0, "one"), (4, "031"), (11, "ёлка")]);
    }

    #[test]
    fn an_excerpt_shows_the_match_between_whole_words() {
        // Each word loses two bytes when it is folded, so a place in the
        // folded text is far from the same place in the text.
        let text = format!(
            "{}Needle here {}",
            "o\u{2bb}zbek ".repeat(200),
            "tail ".repeat(60)
        );
        let shown = excerpt(&text, fold(&text).find("needle").unwrap());
        assert!(shown.starts_with("… o\u{2bb}zbek"), "{shown}");
        assert!(shown.contains("Needle here tail"), "{shown}");
        assert!(shown.ends_with("tail …"), "{shown}");
        assert!(shown.chars().count() <= EXCERPT_CHARS + 4);
        assert_eq!(excerpt("Short text", 6), "Short text");
    }

    #[test]
    fn an_excerpt_shows_a_match_that_no_space_is_near() {
        for (before, after) in [
            ("https://example.com/", "/reports"),
            ("", " and more words after it"),
            ("Words before a link https://example.com/", ""),
        ] {
            let text = format!(
                "{before}{}needle{}{after}",
                "path/".repeat(60),
                "/path".repeat(60)
            );
            let shown = excerpt(&text, text.find("needle").unwrap());
            assert!(shown.starts_with("… ") && shown.ends_with(" …"), "{shown}");
            assert!(shown.contains("path/needle/path"), "{shown}");
            assert!(shown.chars().count() <= EXCERPT_CHARS + 4, "{shown}");
        }
    }

    #[test]
    fn an_excerpt_of_a_long_text_copies_only_the_excerpt() {
        let text = format!(
            "{}the needle sits here {}",
            "word ".repeat(200_000),
            "tail ".repeat(60)
        );
        let found = text.find("needle").unwrap();
        let (shown, peak) = crate::test_memory::peak_heap(|| excerpt(&text, found));
        assert!(shown.contains("the needle sits here"), "{shown}");
        assert!(peak < 4096, "{peak} bytes for {} bytes of text", text.len());
    }
}
