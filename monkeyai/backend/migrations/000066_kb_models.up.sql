BEGIN;
CREATE TABLE knowledge_base_models (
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
