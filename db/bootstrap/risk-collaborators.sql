CREATE TABLE IF NOT EXISTS `project_risk_collaborators` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`risk_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`risk_id`) REFERENCES `project_risks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX IF NOT EXISTS `idx_project_risk_collaborator_unique` ON `project_risk_collaborators` (`risk_id`,`user_id`);

CREATE INDEX IF NOT EXISTS `idx_project_risk_collaborator_project` ON `project_risk_collaborators` (`project_id`,`risk_id`);
