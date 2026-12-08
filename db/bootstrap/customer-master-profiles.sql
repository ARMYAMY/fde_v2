CREATE TABLE `customer_master_profiles` (
	`customer_group_id` integer PRIMARY KEY NOT NULL,
	`industry` text,
	`focus_stage_id` integer,
	`initial_follower_user_id` integer,
	FOREIGN KEY (`customer_group_id`) REFERENCES `customer_groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`focus_stage_id`) REFERENCES `stages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`initial_follower_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
