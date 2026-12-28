CREATE EXTENSION IF NOT EXISTS vector;
ALTER TABLE knowledge_chunks ADD COLUMN IF NOT EXISTS embedding vector(1024);
ALTER TABLE knowledge_chunks ADD COLUMN IF NOT EXISTS embedding_model text;
ALTER TABLE catalog_chunks ADD COLUMN IF NOT EXISTS embedding vector(1024);
ALTER TABLE catalog_chunks ADD COLUMN IF NOT EXISTS embedding_model text;
