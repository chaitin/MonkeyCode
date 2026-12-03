-- Backfill existing documents without changing the table schema.
UPDATE knowledge_base_documents SET file_type = 'md' WHERE file_type IS NULL;
