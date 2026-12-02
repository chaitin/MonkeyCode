BEGIN;
-- Refuse rollback while WebP documents exist; export/remove them first.
ALTER TABLE knowledge_base_documents DROP CONSTRAINT knowledge_base_documents_file_type_check;
ALTER TABLE knowledge_base_documents ADD CONSTRAINT knowledge_base_documents_file_type_check
    CHECK (file_type IS NULL OR file_type IN ('txt','md','html','svg','csv','docx','xls','xlsx','pptx','pdf','jpg','png'));
DROP TABLE knowledge_base_models;
COMMIT;
