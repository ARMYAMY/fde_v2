CREATE TABLE IF NOT EXISTS `project_risk_images` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`risk_id` integer NOT NULL,
	`key` text NOT NULL,
	`uploaded_by` integer NOT NULL,
	`name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`storage_key` text NOT NULL,
	`state` text DEFAULT 'uploading' NOT NULL,
	`lease_until` integer NOT NULL,
	`cleared_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`risk_id`) REFERENCES `project_risks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX IF NOT EXISTS `idx_risk_image_operation` ON `project_risk_images` (`project_id`,`risk_id`,`key`);

CREATE INDEX IF NOT EXISTS `idx_risk_image_cleanup` ON `project_risk_images` (`state`,`cleared_at`);

CREATE TABLE IF NOT EXISTS `project_risk_image_files` (
	`storage_key` text PRIMARY KEY NOT NULL,
	`image_id` integer NOT NULL,
	`cleared_at` integer,
	FOREIGN KEY (`image_id`) REFERENCES `project_risk_images`(`id`) ON UPDATE no action ON DELETE no action
);
