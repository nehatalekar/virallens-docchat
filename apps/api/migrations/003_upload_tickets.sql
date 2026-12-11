-- Single-use permission to upload one file straight to the API, for hosts
-- where the web app's proxy can't carry large request bodies.
create table upload_tickets (
  token_hash  text primary key,
  user_id     uuid not null references users (id) on delete cascade,
  document_id uuid references documents (id) on delete cascade,
  expires_at  timestamptz not null
);
create index upload_tickets_expires_idx on upload_tickets (expires_at);
