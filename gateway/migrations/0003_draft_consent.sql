UPDATE agents
SET scopes = (
  SELECT json_group_array(value) FROM json_each(agents.scopes) WHERE value <> 'memory.draft'
)
WHERE revoked_at IS NULL AND json_valid(scopes) AND json_type(scopes) = 'array'
  AND EXISTS (SELECT 1 FROM json_each(agents.scopes) WHERE value = 'memory.draft');
