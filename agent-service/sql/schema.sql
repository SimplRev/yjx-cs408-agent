CREATE TABLE IF NOT EXISTS course_user (
    id UUID PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_thread (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES course_user(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('note', 'exam')),
    title TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_thread_owner ON chat_thread(user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS study_plan (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES course_user(id) ON DELETE CASCADE,
    thread_id UUID REFERENCES chat_thread(id) ON DELETE SET NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS study_plan_owner ON study_plan(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS kb_active (
    slot BOOLEAN PRIMARY KEY CHECK (slot),
    generation TEXT NOT NULL,
    collection TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pdf_parent (
    generation TEXT NOT NULL,
    id TEXT NOT NULL,
    payload JSONB NOT NULL,
    PRIMARY KEY (generation, id)
);
