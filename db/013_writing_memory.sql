-- Derived chapter metadata lives under the same workspace policy as the prose.
-- There are no cross-book pointers. Deleting a chapter removes its cues too.
ALTER TABLE chapters ADD COLUMN writing_memory jsonb;
