//! Search across the projects an actor may read: the tasks and epics whose
//! texts hold every word of a query. Migration 11 keeps the index of those
//! texts current.

use std::{cmp::Reverse, collections::HashMap};

use super::*;
use crate::{
    domain::{FoundIn, SearchGroup, SearchHit, SearchResults},
    markdown, matching,
};

/// How many results a group has when the query doesn't say.
const SEARCH_LIMIT: usize = 10;

/// The most words of the index that one misspelled word may stand for.
const CLOSE_WORDS_MAX: usize = 50;

/// The places of `search_texts`, and before them a task that the query names
/// by its key.
const KEY: i64 = -1;
const TITLE: i64 = 0;
const TEXT: i64 = 1;
const COMMENT: i64 = 2;

/// What to search for. The first page has every group, and a cursor
/// continues one of them.
#[derive(Clone, Debug)]
pub struct SearchQuery {
    pub query: String,
    /// The project whose results come first among equal ones, and whose tasks
    /// a number alone names.
    pub project_id: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Group {
    Tasks,
    Epics,
    Close,
}

/// Where a group continues.
#[derive(Debug, Deserialize, Serialize)]
struct SearchCursor {
    group: Group,
    after: usize,
}

/// A word to find: any word that starts with it, or one of the words that are
/// close to it.
struct Word {
    start: String,
    close: Vec<String>,
}

impl Word {
    fn matches(&self, word: &str) -> bool {
        word.starts_with(&self.start) || self.close.iter().any(|close| close == word)
    }
}

/// What a search knows of an item that has the words so far.
struct Found {
    /// The place of the word that is hardest to see: a match whose words are
    /// all in the title comes before one that needs a comment.
    place: i64,
    /// Whether one of the words is there only as a close one.
    close: bool,
    /// Both of these for the word that the search looks for now, once found.
    word: Option<(i64, bool)>,
}

/// A task or epic to show. The fields are in the order that ranks it.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Match {
    place: i64,
    elsewhere: bool,
    done: bool,
    updated_at: Reverse<i64>,
    id: Reverse<String>,
}

/// What every part of one search needs.
struct Search<'a> {
    connection: &'a rusqlite::Connection,
    /// The projects to search, as JSON.
    projects: String,
    project_id: Option<String>,
    after: usize,
    limit: usize,
}

pub(super) fn search_connection(
    connection: &rusqlite::Connection,
    actor: &Actor,
    query: SearchQuery,
) -> AppResult<SearchResults> {
    let words = matching::words(&query.query);
    let mut letters = words.iter().flat_map(|word| word.chars());
    if letters.clone().count() < 2 && !letters.any(char::is_numeric) {
        return Err(AppError::validation(
            "query",
            "must have at least 2 letters or a digit",
        ));
    }
    let cursor: Option<SearchCursor> = query.cursor.as_deref().map(paging::decode).transpose()?;
    let search = Search {
        connection,
        projects: json_ids(
            readable_projects(connection, actor)?
                .iter()
                .map(|project| &project.id),
        )?,
        project_id: query.project_id,
        after: cursor.as_ref().map_or(0, |cursor| cursor.after),
        limit: paging::page_limit(query.limit, SEARCH_LIMIT, PAGE_SIZE),
    };
    let only = cursor.map(|cursor| cursor.group);
    let wanted = |group| only.is_none_or(|only| only == group);
    let mut results = SearchResults::default();
    let exact: Vec<Word> = words
        .iter()
        .map(|word| Word {
            start: word.clone(),
            close: Vec::new(),
        })
        .collect();
    let mut named_or_titled = false;
    if only != Some(Group::Close) {
        let mut found = search.find(&exact)?;
        for id in search.named_tasks(&query.query)? {
            let named = Found {
                place: KEY,
                close: false,
                word: None,
            };
            found.insert(id, named);
        }
        for (group, sql, page) in [
            (Group::Tasks, TASK_MATCHES_SQL, &mut results.tasks),
            (Group::Epics, EPIC_MATCHES_SQL, &mut results.epics),
        ] {
            if wanted(group) {
                let matches = search.matches(sql, &found)?;
                named_or_titled |= matches.iter().any(|item| item.place <= TITLE);
                *page = Some(search.group(group, matches, &exact)?);
            }
        }
    }
    // Only a search that found nothing by its name may have a typo.
    if wanted(Group::Close) && !named_or_titled {
        let close = words
            .into_iter()
            .map(|start| {
                Ok(Word {
                    close: search.close_words(&start)?,
                    start,
                })
            })
            .collect::<AppResult<Vec<_>>>()?;
        if close.iter().any(|word| !word.close.is_empty()) {
            let mut found = search.find(&close)?;
            found.retain(|_, item| item.close);
            let mut matches = search.matches(TASK_MATCHES_SQL, &found)?;
            matches.extend(search.matches(EPIC_MATCHES_SQL, &found)?);
            results.close = Some(search.group(Group::Close, matches, &close)?);
        }
    }
    Ok(results)
}

impl Search<'_> {
    /// The tasks that the query names: by a key in it, as a pasted title or
    /// link has one, or by what may be all of it, such as `one31`, `one 31`
    /// or a number alone.
    fn named_tasks(&self, query: &str) -> AppResult<Vec<String>> {
        let folded = matching::fold(query);
        let parts: Vec<(usize, &str)> = matching::words_in(&folded).collect();
        let mut keys: Vec<(&str, &str)> = parts
            .windows(2)
            .filter(|pair| {
                let between = &folded[pair[0].0 + pair[0].1.len()..pair[1].0];
                between == "-" || parts.len() == 2
            })
            .map(|pair| (pair[0].1, pair[1].1))
            .collect();
        let mut named = Vec::new();
        if let [(_, whole)] = parts[..] {
            // A prefix has 2 to 4 letters or digits.
            keys.extend((2..=4).filter_map(|end| whole.split_at_checked(end)));
            if let Some(number) = task_number(whole) {
                let projects = match &self.project_id {
                    Some(id) => json_ids([id])?,
                    None => self.projects.clone(),
                };
                let mut statement = self.connection.prepare_cached(TASKS_BY_NUMBER_SQL)?;
                for id in statement.query_map(params![projects, number], |row| row.get(0))? {
                    named.push(id?);
                }
            }
        }
        let mut statement = self.connection.prepare_cached(TASK_BY_PREFIX_SQL)?;
        for (prefix, number) in keys {
            if let Some(number) = task_number(number) {
                named.extend(
                    statement
                        .query_row(params![prefix, number], |row| row.get(0))
                        .optional()?,
                );
            }
        }
        Ok(named)
    }

    /// The items that have every word, readable or not.
    fn find(&self, words: &[Word]) -> AppResult<HashMap<String, Found>> {
        let mut found: HashMap<String, Found> = HashMap::new();
        let mut statement = self.connection.prepare_cached(WORD_HITS_SQL)?;
        for (number, word) in words.iter().enumerate() {
            // Words have only letters and digits, so quotes keep them whole.
            let mut expressions = vec![(format!("\"{}\"*", word.start), false)];
            if !word.close.is_empty() {
                expressions.push((format!("\"{}\"", word.close.join("\" OR \"")), true));
            }
            for (expression, close) in expressions {
                let mut rows = statement.query([expression])?;
                while let Some(row) = rows.next()? {
                    let id = row.get_ref(0)?.as_str().map_err(rusqlite::Error::from)?;
                    let place: i64 = row.get(1)?;
                    if let Some(item) = found.get_mut(id) {
                        let (first, only_close) = item.word.unwrap_or((place, close));
                        item.word = Some((first.min(place), only_close && close));
                    } else if number == 0 {
                        let item = Found {
                            place: TITLE,
                            close: false,
                            word: Some((place, close)),
                        };
                        found.insert(id.to_owned(), item);
                    }
                }
            }
            found.retain(|_, item| {
                let Some((place, close)) = item.word.take() else {
                    return false;
                };
                item.place = item.place.max(place);
                item.close |= close;
                true
            });
        }
        Ok(found)
    }

    /// The found tasks or epics that are live and in a project to search.
    fn matches(&self, sql: &str, found: &HashMap<String, Found>) -> AppResult<Vec<Match>> {
        // In order, because new ids follow each other and so do their rows.
        let mut ids: Vec<&String> = found.keys().collect();
        ids.sort_unstable();
        let mut statement = self.connection.prepare_cached(sql)?;
        let matches = statement.query_map(
            params![json_ids(ids)?, self.projects, self.project_id],
            |row| {
                let id: String = row.get(0)?;
                Ok(Match {
                    place: found[&id].place,
                    elsewhere: row.get(1)?,
                    done: row.get(2)?,
                    updated_at: Reverse(row.get(3)?),
                    id: Reverse(id),
                })
            },
        )?;
        Ok(matches.collect::<Result<_, _>>()?)
    }

    /// The words of the index that `word` may be a misspelling of: with the
    /// same first letter, and one letter missing, extra, wrong or swapped
    /// with the next, or two in a word of eight letters or more. A longer
    /// word counts by its start. Short words and numbers have too many
    /// neighbors to guess.
    fn close_words(&self, word: &str) -> AppResult<Vec<String>> {
        const SHORTEST: usize = 4;
        let letters: Vec<char> = word.chars().collect();
        if letters.len() < SHORTEST || letters.iter().any(|letter| letter.is_numeric()) {
            return Ok(Vec::new());
        }
        let allowed = if letters.len() < 8 { 1 } else { 2 };
        let mut statement = self.connection.prepare_cached(WORDS_BY_LETTER_SQL)?;
        let mut rows = statement.query([letters[0].to_string()])?;
        let mut found: Vec<(usize, Reverse<i64>, String)> = Vec::new();
        let mut candidate = Vec::new();
        while let Some(row) = rows.next()? {
            let term: String = row.get(0)?;
            if term.starts_with(word) {
                continue;
            }
            candidate.clear();
            candidate.extend(term.chars().take(letters.len() + allowed));
            if candidate.len() < SHORTEST.max(letters.len() - allowed) {
                continue;
            }
            let edits = edits_to_start(&letters, &candidate);
            if edits <= allowed {
                found.push((edits, Reverse(row.get(1)?), term));
            }
        }
        found.sort_unstable();
        Ok(found
            .into_iter()
            .take(CLOSE_WORDS_MAX)
            .map(|(.., term)| term)
            .collect())
    }

    /// One page of a group, best matches first.
    fn group(
        &self,
        group: Group,
        mut matches: Vec<Match>,
        words: &[Word],
    ) -> AppResult<SearchGroup> {
        let total = matches.len();
        matches.sort_unstable();
        let page: Vec<Match> = matches
            .into_iter()
            .skip(self.after)
            .take(self.limit)
            .collect();
        let ids = json_ids(page.iter().map(|item| &item.id.0))?;
        let mut hits: HashMap<String, SearchHit> = self
            .connection
            .prepare_cached(HITS_SQL)?
            .query_map([&ids], |row| {
                Ok(SearchHit {
                    kind: row.get(0)?,
                    id: row.get(1)?,
                    key: row.get(2)?,
                    title: row.get(3)?,
                    status: row.get(4)?,
                    project_id: row.get(5)?,
                    found_in: FoundIn::Title,
                    excerpt: None,
                    comment_id: None,
                    author: None,
                })
            })?
            .map(|hit| hit.map(|hit| (hit.id.clone(), hit)))
            .collect::<Result<_, _>>()?;
        for place in [TEXT, COMMENT] {
            self.add_excerpts(place, &page, &mut hits, words)?;
        }
        let end = self.after + page.len();
        let items: Vec<SearchHit> = page
            .iter()
            .filter_map(|item| {
                let mut hit = hits.remove(&item.id.0)?;
                if item.place == KEY {
                    hit.found_in = FoundIn::Key;
                }
                Some(hit)
            })
            .collect();
        Ok(SearchGroup {
            words: words_to_mark(words, &items),
            page: Page {
                next_cursor: (!items.is_empty() && end < total)
                    .then(|| paging::encode(&SearchCursor { group, after: end })),
                total: total as i64,
                items,
            },
        })
    }

    /// Gives each match at `place` the part of its texts there that shows
    /// best why it matched: the one with the most words that its title lacks,
    /// then with the most words, then the description or the newest.
    fn add_excerpts(
        &self,
        place: i64,
        page: &[Match],
        hits: &mut HashMap<String, SearchHit>,
        words: &[Word],
    ) -> AppResult<()> {
        let ids: Vec<&String> = page
            .iter()
            .filter(|item| item.place == place)
            .map(|item| &item.id.0)
            .collect();
        if ids.is_empty() {
            return Ok(());
        }
        /// A text of an item, with its words that matter.
        struct Shown {
            score: (usize, usize),
            source: String,
            text: String,
            at: usize,
        }
        let mut best: HashMap<String, Shown> = HashMap::new();
        let mut statement = self.connection.prepare_cached(ITEM_TEXTS_SQL)?;
        let mut rows = statement.query(params![place, json_ids(ids)?])?;
        while let Some(row) = rows.next()? {
            let (item, source): (String, String) = (row.get(0)?, row.get(1)?);
            let mut text: String = row.get(2)?;
            let Some(hit) = hits.get(&item) else {
                continue;
            };
            let (titled, _) = words_found(&matching::fold(&hit.title), words, &[]);
            let (mut found, mut at) = words_found(&matching::fold(&text), words, &titled);
            // A description shows as its reader sees it, unless the words are
            // only where its marks hide them, such as in a link's target.
            if source == item {
                let plain = markdown::plain_text(&text);
                let seen = words_found(&matching::fold(&plain), words, &titled);
                if seen.0.contains(&true) {
                    (found, at) = seen;
                    text = plain;
                }
            }
            let count = |titled_too: bool| {
                std::iter::zip(&found, &titled)
                    .filter(|(found, titled)| **found && (titled_too || !**titled))
                    .count()
            };
            let score = (count(false), count(true));
            if best.get(&item).is_none_or(|shown| score > shown.score) {
                best.insert(
                    item,
                    Shown {
                        score,
                        source,
                        text,
                        at,
                    },
                );
            }
        }
        let mut authors: HashMap<String, String> = HashMap::new();
        if place == COMMENT {
            let ids = json_ids(best.values().map(|shown| &shown.source))?;
            let mut statement = self.connection.prepare_cached(COMMENT_AUTHORS_SQL)?;
            for row in statement.query_map([ids], |row| Ok((row.get(0)?, row.get(1)?)))? {
                let (comment, author) = row?;
                authors.insert(comment, author);
            }
        }
        for (item, shown) in best {
            let Some(hit) = hits.get_mut(&item) else {
                continue;
            };
            hit.excerpt = Some(matching::excerpt(&shown.text, shown.at));
            if place == COMMENT {
                hit.found_in = FoundIn::Comment;
                hit.author = authors.remove(&shown.source);
                hit.comment_id = Some(shown.source);
            } else if shown.source == item {
                hit.found_in = FoundIn::Description;
            } else {
                hit.found_in = FoundIn::Checklist;
            }
        }
        Ok(())
    }
}

/// Which of the words a folded text has, and where the first of them starts
/// that isn't in the `titled` ones, or else the first of any.
fn words_found(folded: &str, words: &[Word], titled: &[bool]) -> (Vec<bool>, usize) {
    let mut found = vec![false; words.len()];
    let (mut first, mut first_new) = (None, None);
    for (at, text) in matching::words_in(folded) {
        for (number, word) in words.iter().enumerate() {
            if word.matches(text) {
                found[number] = true;
                first.get_or_insert(at);
                if !titled.get(number).is_some_and(|titled| *titled) {
                    first_new.get_or_insert(at);
                }
            }
        }
    }
    (found, first_new.or(first).unwrap_or(0))
}

/// The words to mark in the results: the ones of the query, and the close
/// ones that the results show. The rest of the close ones stay here, because
/// the index has the words of every project.
fn words_to_mark(words: &[Word], hits: &[SearchHit]) -> Vec<String> {
    let mut marked: Vec<String> = words.iter().map(|word| word.start.clone()).collect();
    if words.iter().all(|word| word.close.is_empty()) {
        return marked;
    }
    for text in hits
        .iter()
        .flat_map(|hit| [Some(&hit.title), hit.excerpt.as_ref()])
        .flatten()
    {
        for (_, shown) in matching::words_in(&matching::fold(text)) {
            if words.iter().any(|word| word.matches(shown)) && !marked.iter().any(|w| w == shown) {
                marked.push(shown.to_owned());
            }
        }
    }
    marked
}

/// The fewest letters to add, remove, replace or swap with the next to turn
/// `word` into the start of `other`, or into all of it.
fn edits_to_start(word: &[char], other: &[char]) -> usize {
    // One row for each start of `word`: the edits to each start of `other`.
    let mut before = Vec::new();
    let mut last: Vec<usize> = (0..=other.len()).collect();
    for (i, letter) in word.iter().enumerate() {
        let mut row = vec![i + 1];
        for (j, theirs) in other.iter().enumerate() {
            let mut edits = (last[j] + usize::from(letter != theirs))
                .min(last[j + 1] + 1)
                .min(row[j] + 1);
            if i > 0 && j > 0 && *letter == other[j - 1] && word[i - 1] == *theirs {
                edits = edits.min(before[j - 1] + 1);
            }
            row.push(edits);
        }
        before = std::mem::replace(&mut last, row);
    }
    last.into_iter().min().unwrap_or_default()
}

/// A task number as people write it, with or without leading zeros.
fn task_number(digits: &str) -> Option<i64> {
    digits
        .bytes()
        .all(|byte| byte.is_ascii_digit())
        .then(|| digits.parse().ok())
        .flatten()
}

fn json_ids(ids: impl IntoIterator<Item = impl AsRef<str>>) -> AppResult<String> {
    let ids: Vec<_> = ids.into_iter().collect();
    serde_json::to_string(&ids.iter().map(AsRef::as_ref).collect::<Vec<&str>>())
        .map_err(|error| AppError::internal(error.to_string()))
}

const TASKS_BY_NUMBER_SQL: &str = "SELECT id FROM tasks
    WHERE project_id IN (SELECT value FROM json_each(?1)) AND task_number=?2";

/// A project keeps the prefixes it had before.
const TASK_BY_PREFIX_SQL: &str = "SELECT t.id FROM project_prefixes p
    JOIN tasks t ON t.project_id=p.project_id AND t.task_number=?2 WHERE p.prefix=?1";

/// The texts that have a word.
const WORD_HITS_SQL: &str = "SELECT e.item_id,e.place
    FROM search_index JOIN search_entries e ON e.id=search_index.rowid
    WHERE search_index MATCH ?1";

/// What ranks the live tasks of the ids in `?1` and the projects in `?2`,
/// where `?3` is the project that comes first. `CROSS JOIN` keeps the ids
/// first: few rows in `tasks` would have SQLite read them all for each row.
pub(super) const TASK_MATCHES_SQL: &str =
    "SELECT t.id,t.project_id IS NOT ?3,t.status='done',t.updated_at
    FROM json_each(?1) CROSS JOIN tasks t ON t.id=value
    WHERE t.deleted_at IS NULL AND t.project_id IN (SELECT value FROM json_each(?2))";

/// The same for epics.
pub(super) const EPIC_MATCHES_SQL: &str =
    "SELECT e.id,e.project_id IS NOT ?3,e.state='done',e.updated_at
    FROM json_each(?1) CROSS JOIN epics e ON e.id=value
    WHERE e.deleted_at IS NULL AND e.project_id IN (SELECT value FROM json_each(?2))";

/// The words of the index that start with a letter. No letter comes after
/// U+10FFFF.
const WORDS_BY_LETTER_SQL: &str = "SELECT term,doc FROM search_words
    WHERE term>=?1 AND term<?1||char(0x10ffff)";

const HITS_SQL: &str = "SELECT 'task',id,task_key,title,status,project_id FROM tasks
    WHERE id IN (SELECT value FROM json_each(?1))
    UNION ALL SELECT 'epic',id,NULL,title,state,project_id FROM epics
    WHERE id IN (SELECT value FROM json_each(?1))";

/// The texts of tasks and epics at one place: for each the description first,
/// then the newest first.
pub(super) const ITEM_TEXTS_SQL: &str = "SELECT item_id,source_id,text FROM search_texts
    WHERE place=?1 AND item_id IN (SELECT value FROM json_each(?2))
    ORDER BY item_id,source_id=item_id DESC,source_id DESC";

const COMMENT_AUTHORS_SQL: &str = "SELECT c.id,u.display_name FROM comments c
    JOIN users u ON u.id=c.author_id WHERE c.id IN (SELECT value FROM json_each(?1))";
