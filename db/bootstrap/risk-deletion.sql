ALTER TABLE `project_risks` ADD `deleted_at` integer;

ALTER TABLE `project_risks` ADD `deleted_by` integer REFERENCES users(id);
