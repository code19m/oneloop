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
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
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

/// Where a group continues: after the last match that a page showed, so work
/// that is added or deleted meanwhile doesn't move the next page.
#[derive(Debug, Deserialize, Serialize)]
struct SearchCursor {
    group: Group,
    after: Match,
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
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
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
    after: Option<Match>,
    limit: usize,
}

pub(super) fn search_connection(
    connection: &rusqlite::Connection,
    actor: &Actor,
    query: SearchQuery,
) -> AppResult<SearchResults> {
    let words = matching::words(&query.query);
    if !matching::searchable(&words) {
        return Err(AppError::validation(
            "query",
            "must have at least 2 letters or a digit",
        ));
    }
    let (only, after) = match query.cursor.as_deref().map(paging::decode).transpose()? {
        Some(SearchCursor { group, after }) => (Some(group), Some(after)),
        None => (None, None),
    };
    let search = Search {
        connection,
        projects: json_ids(
            readable_projects(connection, actor)?
                .iter()
                .map(|project| &project.id),
        )?,
        project_id: query.project_id,
        after,
        limit: paging::page_limit(query.limit, SEARCH_LIMIT, PAGE_SIZE),
    };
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
    // Only a search that found nothing by its name may have a typo. The index
    // has the words of every project, so the group is there also when no word
    // is close: without it, someone would learn which words other projects use.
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
        let mut found = HashMap::new();
        if close.iter().any(|word| !word.close.is_empty()) {
            found = search.find(&close)?;
            found.retain(|_, item| item.close);
        }
        let mut matches = search.matches(TASK_MATCHES_SQL, &found)?;
        matches.extend(search.matches(EPIC_MATCHES_SQL, &found)?);
        results.close = Some(search.group(Group::Close, matches, &close)?);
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
        if let Some(after) = &self.after {
            let shown = matches.partition_point(|item| item <= after);
            matches.drain(..shown);
        }
        let more = matches.len() > self.limit;
        matches.truncate(self.limit);
        let ids = json_ids(matches.iter().map(|item| &item.id.0))?;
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
            self.add_excerpts(place, &matches, &mut hits, words)?;
        }
        let items: Vec<SearchHit> = matches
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
                next_cursor: matches
                    .pop()
                    .filter(|_| more)
                    .map(|after| paging::encode(&SearchCursor { group, after })),
                total: total as i64,
                items,
            },
        })
    }

    /// Gives each match at `place` the part of its texts there that shows
    /// best why it matched, of equal ones the description or the newest.
    fn add_excerpts(
        &self,
        place: i64,
        matches: &[Match],
        hits: &mut HashMap<String, SearchHit>,
        words: &[Word],
    ) -> AppResult<()> {
        let ids: Vec<&String> = matches
            .iter()
            .filter(|item| item.place == place)
            .map(|item| &item.id.0)
            .collect();
        if ids.is_empty() {
            return Ok(());
        }
        let mut best: HashMap<String, Shown> = HashMap::new();
        let mut statement = self.connection.prepare_cached(ITEM_TEXTS_SQL)?;
        let mut rows = statement.query(params![place, json_ids(ids)?])?;
        while let Some(row) = rows.next()? {
            let item: String = row.get(0)?;
            let Some(hit) = hits.get(&item) else {
                continue;
            };
            let titled = words_found(&hit.title, words);
            let mut shown = Shown::new(row.get(1)?, row.get(2)?, words, &titled);
            // A description shows as its reader sees it, unless that hides a
            // word that only the text itself has, such as in a link's target.
            if shown.source == item {
                let text = markdown::plain_text(&shown.text);
                let plain = Shown::new(item.clone(), text, words, &titled);
                if plain.score.0 >= shown.score.0 {
                    shown = plain;
                }
            }
            if best.get(&item).is_none_or(|best| shown.score > best.score) {
                best.insert(item, shown);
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

/// A text of a match, and how well it shows why the task or epic matched.
struct Shown {
    /// How many words it has that the title lacks, then how many at all.
    score: (usize, usize),
    source: String,
    text: String,
    /// Where the first of those words starts in the folded text.
    at: usize,
}

impl Shown {
    fn new(source: String, text: String, words: &[Word], titled: &[Option<usize>]) -> Self {
        let found = words_found(&text, words);
        let all = || found.iter().copied().flatten();
        let lacking = || {
            std::iter::zip(&found, titled)
                .filter(|(_, titled)| titled.is_none())
                .filter_map(|(at, _)| *at)
        };
        Self {
            score: (lacking().count(), all().count()),
            at: lacking().min().or(all().min()).unwrap_or(0),
            source,
            text,
        }
    }
}

/// Where a text has each of the words first, in its folded form.
fn words_found(text: &str, words: &[Word]) -> Vec<Option<usize>> {
    let mut found = vec![None; words.len()];
    for (at, text) in matching::words_in(&matching::fold(text)) {
        for (place, word) in std::iter::zip(&mut found, words) {
            if place.is_none() && word.matches(text) {
                *place = Some(at);
            }
        }
    }
    found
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

/// Takes the words of deleted texts out of the search index. No search finds
/// them any more, but the index keeps them until it happens to rewrite the
/// part of itself that has them.
pub(crate) fn forget_deleted_texts(connection: &rusqlite::Connection) -> AppResult<()> {
    connection.execute_batch("INSERT INTO search_index(search_index) VALUES('optimize')")?;
    Ok(())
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
const TASK_BY_PREFIX_SQL: &str = "SELECT id FROM tasks WHERE task_number=?2
    AND project_id=(SELECT project_id FROM project_prefixes WHERE prefix=?1)";

/// The texts that have a word. This statement and the next two find many rows
/// by their numbers or IDs. With `IN` SQLite reads each table once at most,
/// also when its statistics are of a database that was almost empty. A join
/// would then read one table again for each row of the other.
const WORD_HITS_SQL: &str = "SELECT item_id,place FROM search_entries
    WHERE id IN (SELECT rowid FROM search_index WHERE search_index MATCH ?1)";

/// What ranks the live tasks of the ids in `?1` and the projects in `?2`,
/// where `?3` is the project that comes first.
const TASK_MATCHES_SQL: &str = "SELECT id,project_id IS NOT ?3,status='done',updated_at FROM tasks
    WHERE id IN (SELECT value FROM json_each(?1)) AND deleted_at IS NULL
    AND project_id IN (SELECT value FROM json_each(?2))";

/// The same for epics.
const EPIC_MATCHES_SQL: &str = "SELECT id,project_id IS NOT ?3,state='done',updated_at FROM epics
    WHERE id IN (SELECT value FROM json_each(?1)) AND deleted_at IS NULL
    AND project_id IN (SELECT value FROM json_each(?2))";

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
