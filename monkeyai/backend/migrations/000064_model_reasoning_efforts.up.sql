UPDATE models
SET advanced_config = jsonb_set(advanced_config, '{reasoning}',
    '{"supported_efforts":["minimal","low","medium","high","xhigh","max"],"default_effort":"medium"}'::jsonb),
    updated_at = now()
WHERE kind = 'text' AND advanced_config @> '{"supports_reasoning":true}'::jsonb
  AND NOT (advanced_config ? 'reasoning');
