-- Search compares titles without case, accents and apostrophes, so the
-- Board's copy of each title drops them too.
DROP TRIGGER task_title_normalize_insert;
DROP TRIGGER task_title_normalize_update;

CREATE TRIGGER task_title_normalize_insert AFTER INSERT ON tasks BEGIN
    UPDATE tasks SET search_title = oneloop_fold(NEW.title) WHERE id = NEW.id;
END;

CREATE TRIGGER task_title_normalize_update AFTER UPDATE OF title ON tasks WHEN NEW.title <> OLD.title BEGIN
    UPDATE tasks SET search_title = oneloop_fold(NEW.title) WHERE id = NEW.id;
END;

UPDATE tasks SET search_title = oneloop_fold(title) WHERE search_title <> oneloop_fold(title);

-- Every text that search across projects reads, the task or epic it belongs
-- to, and its place there: 0 the title, 1 the description or a checklist
-- item, 2 a comment. A source is known by its ID alone, because no two tasks,
-- epics, checklist items or comments share one. A deleted task or epic keeps
-- its texts, and reads leave it out, because it can be restored.
CREATE VIEW search_texts (source_id, place, item_id, text) AS
    SELECT id, 0, id, title FROM tasks
    UNION ALL SELECT id, 1, id, description FROM tasks WHERE description <> ''
    UNION ALL SELECT id, 1, task_id, title FROM task_checklist_items
    UNION ALL SELECT id, 2, task_id, content FROM comments WHERE deleted_at IS NULL
    UNION ALL SELECT id, 0, id, title FROM epics
    UNION ALL SELECT id, 1, id, description FROM epics WHERE description <> '';

-- One row for each of those texts. Its number names the text's words in
-- `search_index`, which holds no copy of the text itself.
CREATE TABLE search_entries (
    id INTEGER PRIMARY KEY,
    source_id TEXT NOT NULL,
    place INTEGER NOT NULL CHECK (place IN (0, 1, 2)),
    item_id TEXT NOT NULL,
    UNIQUE (source_id, place)
) STRICT;

-- `oneloop_words` says what a word is and puts spaces between them, which is
-- where this tokenizer splits. The index knows which texts have a word, not
-- where in them it is.
CREATE VIRTUAL TABLE search_index USING fts5(
    words, content='', contentless_delete=1, detail='none', prefix='2 3', tokenize='ascii'
);

-- The hourly maintenance merges the parts of the index, in short steps. Saves
-- would do it too by default, which takes longer the more often the index was
-- rewritten, and most of the time of deleting a project. Also by default, a
-- step does nothing after two or three saves, and the rest of the rewrite
-- never comes.
INSERT INTO search_index (search_index, rank) VALUES ('automerge', 0), ('usermerge', 2);

-- The distinct words of the index, for close matches of a misspelled word.
CREATE VIRTUAL TABLE search_words USING fts5vocab(search_index, 'row');

CREATE TRIGGER search_entry_insert AFTER INSERT ON search_entries BEGIN
    INSERT INTO search_index (rowid, words)
    SELECT NEW.id, oneloop_words(text) FROM search_texts
    WHERE source_id = NEW.source_id AND place = NEW.place;
END;

CREATE TRIGGER search_entry_delete AFTER DELETE ON search_entries BEGIN
    DELETE FROM search_index WHERE rowid = OLD.id;
END;

INSERT INTO search_entries (source_id, place, item_id)
SELECT source_id, place, item_id FROM search_texts;

-- A written text replaces its entries. Every write goes through here, also
-- the ones that a deleted project or an old deleted comment causes.
CREATE TRIGGER search_task_insert AFTER INSERT ON tasks BEGIN
    INSERT INTO search_entries (source_id, place, item_id)
    SELECT source_id, place, item_id FROM search_texts WHERE source_id = NEW.id;
END;

CREATE TRIGGER search_task_update AFTER UPDATE OF title, description ON tasks
WHEN NEW.title <> OLD.title OR NEW.description <> OLD.description BEGIN
    DELETE FROM search_entries WHERE source_id = NEW.id;
    INSERT INTO search_entries (source_id, place, item_id)
    SELECT source_id, place, item_id FROM search_texts WHERE source_id = NEW.id;
END;

CREATE TRIGGER search_task_delete AFTER DELETE ON tasks BEGIN
    DELETE FROM search_entries WHERE source_id = OLD.id;
END;

CREATE TRIGGER search_checklist_insert AFTER INSERT ON task_checklist_items BEGIN
    INSERT INTO search_entries (source_id, place, item_id)
    SELECT source_id, place, item_id FROM search_texts WHERE source_id = NEW.id;
END;

CREATE TRIGGER search_checklist_update AFTER UPDATE OF title ON task_checklist_items
WHEN NEW.title <> OLD.title BEGIN
    DELETE FROM search_entries WHERE source_id = NEW.id;
    INSERT INTO search_entries (source_id, place, item_id)
    SELECT source_id, place, item_id FROM search_texts WHERE source_id = NEW.id;
END;

CREATE TRIGGER search_checklist_delete AFTER DELETE ON task_checklist_items BEGIN
    DELETE FROM search_entries WHERE source_id = OLD.id;
END;

CREATE TRIGGER search_comment_insert AFTER INSERT ON comments BEGIN
    INSERT INTO search_entries (source_id, place, item_id)
    SELECT source_id, place, item_id FROM search_texts WHERE source_id = NEW.id;
END;

CREATE TRIGGER search_comment_update AFTER UPDATE OF content, deleted_at ON comments
WHEN NEW.content <> OLD.content OR (NEW.deleted_at IS NULL) <> (OLD.deleted_at IS NULL) BEGIN
    DELETE FROM search_entries WHERE source_id = NEW.id;
    INSERT INTO search_entries (source_id, place, item_id)
    SELECT source_id, place, item_id FROM search_texts WHERE source_id = NEW.id;
END;

CREATE TRIGGER search_comment_delete AFTER DELETE ON comments BEGIN
    DELETE FROM search_entries WHERE source_id = OLD.id;
END;

CREATE TRIGGER search_epic_insert AFTER INSERT ON epics BEGIN
    INSERT INTO search_entries (source_id, place, item_id)
    SELECT source_id, place, item_id FROM search_texts WHERE source_id = NEW.id;
END;

CREATE TRIGGER search_epic_update AFTER UPDATE OF title, description ON epics
WHEN NEW.title <> OLD.title OR NEW.description <> OLD.description BEGIN
    DELETE FROM search_entries WHERE source_id = NEW.id;
    INSERT INTO search_entries (source_id, place, item_id)
    SELECT source_id, place, item_id FROM search_texts WHERE source_id = NEW.id;
END;

CREATE TRIGGER search_epic_delete AFTER DELETE ON epics BEGIN
    DELETE FROM search_entries WHERE source_id = OLD.id;
END;
