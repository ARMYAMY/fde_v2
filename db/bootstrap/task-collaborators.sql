CREATE TABLE IF NOT EXISTS `project_task_collaborators` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`task_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `project_plan_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX IF NOT EXISTS `idx_project_task_collaborator_unique` ON `project_task_collaborators` (`task_id`,`user_id`);

CREATE INDEX IF NOT EXISTS `idx_project_task_collaborator_project` ON `project_task_collaborators` (`project_id`,`task_id`);
