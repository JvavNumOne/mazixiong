-- This selection never leaves the server in a manuscript or workspace export.
-- It grants no access on its own. API and Worker must both allow this workspace.
ALTER TABLE workspaces ADD COLUMN local_codex_revision uuid;
