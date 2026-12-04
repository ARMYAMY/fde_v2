CREATE TABLE `project_tech_stacks` (
	`project_id` integer PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`rows_json` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE TABLE `project_tech_stack_operations` (
	`project_id` integer NOT NULL,
	`actor_id` integer NOT NULL,
	`operation_id` text NOT NULL,
	`expected_version` integer NOT NULL,
	`payload_hash` text NOT NULL,
	PRIMARY KEY(`project_id`, `actor_id`, `operation_id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
