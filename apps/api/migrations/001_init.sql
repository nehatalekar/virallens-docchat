create extension if not exists vector;

create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  password_hash text not null,
  created_at    timestamptz not null default now()
);
create unique index users_email_key on users (lower(email));

-- Opaque session tokens; only the SHA-256 is stored so a DB leak can't be replayed.
create table sessions (
  token_hash  text primary key,
  user_id     uuid not null references users(id) on delete cascade,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
create index sessions_user_idx on sessions (user_id);

-- A logical document ("Lease agreement.pdf"). Uploading a file with the same
-- name creates a new version; only current_version_id is ever searched.
create table documents (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references users(id) on delete cascade,
  name               text not null,
  name_key           text not null,
  current_version_id uuid,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (user_id, name_key)
);

create type version_status as enum ('queued', 'processing', 'ready', 'failed', 'superseded');

create table document_versions (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references documents(id) on delete cascade,
  user_id      uuid not null references users(id) on delete cascade,
  version      int not null,
  filename     text not null,
  mime_type    text not null,
  size_bytes   int not null,
  sha256       text not null,
  status       version_status not null default 'queued',
  error        text,
  page_count   int,
  attempts     int not null default 0,
  created_at   timestamptz not null default now(),
  processed_at timestamptz,
  unique (document_id, version)
);
create index document_versions_queue_idx on document_versions (created_at) where status = 'queued';

alter table documents
  add constraint documents_current_version_fk
  foreign key (current_version_id) references document_versions(id) on delete set null;

-- Raw upload bytes, held only until ingestion finishes, then deleted.
create table upload_blobs (
  version_id uuid primary key references document_versions(id) on delete cascade,
  data       bytea not null
);

-- Extracted text per page, used to show the cited passage in context.
create table pages (
  version_id  uuid not null references document_versions(id) on delete cascade,
  page_number int not null,
  content     text not null,
  primary key (version_id, page_number)
);

create table chunks (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  version_id  uuid not null references document_versions(id) on delete cascade,
  chunk_index int not null,
  page_start  int not null,
  page_end    int not null,
  content     text not null,
  embedding   vector(1536) not null,
  tsv         tsvector generated always as (to_tsvector('english', content)) stored
);
create index chunks_version_idx on chunks (version_id);
create index chunks_user_idx on chunks (user_id);
create index chunks_embedding_idx on chunks using hnsw (embedding vector_cosine_ops);
create index chunks_tsv_idx on chunks using gin (tsv);

create table conversations (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  title      text not null default 'New chat',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index conversations_user_idx on conversations (user_id, updated_at desc);

create type message_role as enum ('user', 'assistant');

create table messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  user_id         uuid not null references users(id) on delete cascade,
  role            message_role not null,
  content         text not null,
  created_at      timestamptz not null default now()
);
create index messages_conversation_idx on messages (conversation_id, created_at);

-- One row per source an answer cited. Deleting a document version cascades
-- here, and the delete handler redacts the answers that relied on it.
create table message_citations (
  message_id  uuid not null references messages(id) on delete cascade,
  marker      int not null,
  version_id  uuid not null references document_versions(id) on delete cascade,
  chunk_id    bigint references chunks(id) on delete set null,
  page_start  int not null,
  page_end    int not null,
  quote       text not null,
  primary key (message_id, marker)
);
create index message_citations_version_idx on message_citations (version_id);
