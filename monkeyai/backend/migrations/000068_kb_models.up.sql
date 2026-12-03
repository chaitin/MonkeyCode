BEGIN;
CREATE TABLE IF NOT EXISTS knowledge_base_models (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL UNIQUE CHECK (kind = 'vision'),
 model_id text NOT NULL,
 base_url text NOT NULL,
 api_key text NOT NULL,
 protocol text NOT NULL,
 proxy_id text NOT NULL DEFAULT '',
 advanced_config jsonb NOT NULL DEFAULT '{}',
 enabled boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (jsonb_typeof(advanced_config) = 'object'),
 CHECK (protocol IN ('openai_chat_completions','openai_responses','anthropic'))
);
COMMIT;

BEGIN;
ALTER TABLE knowledge_base_documents DROP CONSTRAINT knowledge_base_documents_file_type_check;
ALTER TABLE knowledge_base_documents ADD CONSTRAINT knowledge_base_documents_file_type_check
    CHECK (file_type IS NULL OR file_type IN ('txt','md','html','svg','csv','docx','xls','xlsx','pptx','pdf','jpg','png','webp'));
COMMIT;
