ALTER TABLE `requirements` ADD `deleted_at` integer;

ALTER TABLE `requirements` ADD `deleted_by` integer REFERENCES users(id);

ALTER TABLE `project_plan_items` ADD `deleted_at` integer;

ALTER TABLE `project_plan_items` ADD `deleted_by` integer REFERENCES users(id);
