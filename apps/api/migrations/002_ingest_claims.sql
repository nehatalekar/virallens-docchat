-- When a worker took the job. A version stuck in 'processing' long past this
-- means the worker died mid-ingest, and it is put back in the queue.
alter table document_versions add column claimed_at timestamptz;
