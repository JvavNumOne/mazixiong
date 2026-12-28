-- A super administrator is also an administrator for the existing read
-- policies. Only an explicit server-side grant can assign this role.
ALTER TABLE users ADD COLUMN is_super_admin boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD CONSTRAINT users_super_admin_check CHECK (NOT is_super_admin OR is_admin);
