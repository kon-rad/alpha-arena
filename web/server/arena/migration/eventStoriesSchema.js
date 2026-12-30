// Bundled copy of 003_event_stories.sql, checked by accountMigrations.test.mjs.
export const EVENT_STORIES_SCHEMA_SQL = `CREATE TABLE arena_event_layers (
 id uuid PRIMARY KEY, owner_id text NOT NULL, config jsonb NOT NULL,
 items jsonb NOT NULL DEFAULT '[]', next_run timestamptz NOT NULL DEFAULT now(),
 checked_at timestamptz, failed boolean NOT NULL DEFAULT false
);
CREATE INDEX arena_event_due ON arena_event_layers(next_run);
CREATE INDEX arena_event_owner ON arena_event_layers(owner_id);
CREATE TABLE arena_event_stories (
 id uuid PRIMARY KEY, owner_id text NOT NULL, document jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX arena_story_owner ON arena_event_stories(owner_id);
`;
