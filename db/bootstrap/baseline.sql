-- FDE SQLite new-database baseline. Generated in isolated CI; review before committing.

-- Initial source: 83e67b00eb3f6161b62a7b44f27cbda2ccd0e82b

CREATE TABLE `ai_service_configs` (
	`id` integer PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	`encrypted_key` text,
	`nonce` text,
	`auth_tag` text,
	`base_url` text,
	`model` text,
	`thinking_enabled` integer DEFAULT true NOT NULL,
	`version` integer NOT NULL,
	`checks_json` text,
	`checked_at` integer,
	`updated_by` integer NOT NULL,
	`updated_at` integer NOT NULL
);


CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`display_name` text,
	`real_name` text,
	`source` text DEFAULT 'local' NOT NULL,
	`role` text DEFAULT 'user' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`must_change_password` integer DEFAULT false NOT NULL,
	`token_version` integer DEFAULT 0 NOT NULL,
	`github_id` text,
	`email` text,
	`avatar_url` text,
	`updated_at` integer,
	`created_at` integer
);


CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);

CREATE UNIQUE INDEX `users_github_id_unique` ON `users` (`github_id`);

CREATE INDEX `idx_users_status_created` ON `users` (`status`,`created_at`);

CREATE TABLE `user_permissions` (
	`user_id` integer NOT NULL,
	`permission` text NOT NULL,
	`granted_by` integer,
	`created_at` integer,
	PRIMARY KEY(`user_id`, `permission`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`granted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_user_permissions_permission` ON `user_permissions` (`permission`,`user_id`);

CREATE TABLE `login_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer,
	`username` text NOT NULL,
	`ip` text,
	`success` integer DEFAULT 1 NOT NULL,
	`created_at` integer
);


CREATE INDEX `idx_login_logs_perf` ON `login_logs` (`success`,`user_id`,`created_at`);

CREATE TABLE `customers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`industry` text,
	`summary` text,
	`data` text NOT NULL,
	`source` text DEFAULT 'upload' NOT NULL,
	`user_id` integer,
	`created_by_name` text,
	`meeting_context` text,
	`visit_number` integer,
	`visit_purpose` text,
	`stage_id` integer,
	`visit_at` integer,
	`customer_group_id` integer,
	`created_at` integer,
	`updated_at` integer
);


CREATE UNIQUE INDEX `customers_slug_unique` ON `customers` (`slug`);

CREATE TABLE `customer_groups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`primary_business_state` text DEFAULT 'opportunity' NOT NULL,
	`created_at` integer,
	`updated_at` integer
);


CREATE UNIQUE INDEX `customer_groups_normalized_name_unique` ON `customer_groups` (`normalized_name`);

CREATE TABLE `projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`customer_group_id` integer NOT NULL,
	`name` text NOT NULL,
	`business_type` text DEFAULT 'opportunity' NOT NULL,
	`stage_id` integer,
	`status` text DEFAULT 'active' NOT NULL,
	`is_blocked` integer DEFAULT 0 NOT NULL,
	`access_level` text DEFAULT 'internal' NOT NULL,
	`background` text,
	`objective` text,
	`scope` text,
	`acceptance` text,
	`current_situation` text,
	`owner_user_id` integer NOT NULL,
	`risk_level` text DEFAULT 'low' NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`memory_revision` integer DEFAULT 0 NOT NULL,
	`summary_status` text DEFAULT 'stale' NOT NULL,
	`summary_generated_from_revision` integer,
	`start_at` integer,
	`due_at` integer,
	`completed_at` integer,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`customer_group_id`) REFERENCES `customer_groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_projects_code` ON `projects` (`code`);

CREATE INDEX `idx_projects_customer_status` ON `projects` (`customer_group_id`,`status`,`id`);

CREATE INDEX `idx_projects_owner_status` ON `projects` (`owner_user_id`,`status`,`id`);

CREATE INDEX `idx_projects_updated` ON `projects` (`updated_at`,`id`);

CREATE TABLE `project_key_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`key` text NOT NULL,
	`text` text NOT NULL,
	`initial_text` text NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`last_operation` text NOT NULL,
	`created_by` integer NOT NULL,
	`updated_by` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_key_items_key` ON `project_key_items` (`project_id`,`key`);

CREATE INDEX `idx_project_key_items_order` ON `project_key_items` (`project_id`,`created_at`,`id`);

CREATE TABLE `project_architecture_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`key` text NOT NULL,
	`draft_id` text NOT NULL,
	`name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`storage_key` text NOT NULL,
	`state` text DEFAULT 'staged' NOT NULL,
	`uploaded_by` integer NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`cleared_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_architecture_file_key` ON `project_architecture_files` (`project_id`,`key`);

CREATE TABLE `project_architecture_collections` (
	`project_id` integer PRIMARY KEY NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE TABLE `project_architecture_drafts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`draft_id` text NOT NULL,
	`actor_id` integer NOT NULL,
	`cancelled` integer DEFAULT 0 NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_architecture_draft` ON `project_architecture_drafts` (`project_id`,`draft_id`);

CREATE TABLE `project_architecture_revisions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`version` integer NOT NULL,
	`operation_id` text NOT NULL,
	`request_hash` text NOT NULL,
	`snapshot` text NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_architecture_revision` ON `project_architecture_revisions` (`project_id`,`version`);

CREATE UNIQUE INDEX `idx_project_architecture_operation` ON `project_architecture_revisions` (`project_id`,`operation_id`);

CREATE TABLE `project_members` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`role` text NOT NULL,
	`can_view_confidential` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`joined_at` integer,
	`left_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_members_active` ON `project_members` (`project_id`,`user_id`) WHERE "project_members"."left_at" IS NULL;

CREATE INDEX `idx_project_members_user_active` ON `project_members` (`user_id`,`left_at`,`project_id`);

CREATE TABLE `project_state_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`change_type` text NOT NULL,
	`before_json` text,
	`after_json` text,
	`reason` text,
	`changed_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`changed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_project_state_history_project` ON `project_state_history` (`project_id`,`id`);

CREATE TABLE `legacy_record_assignments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_group_id` integer NOT NULL,
	`source_type` text NOT NULL,
	`source_id` integer NOT NULL,
	`suggested_project_id` integer NOT NULL,
	`confidence` integer,
	`suggestion_reason` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`reviewed_by` integer,
	`reviewed_at` integer,
	`review_reason` text,
	`version` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`customer_group_id`) REFERENCES `customer_groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`suggested_project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_legacy_assignment_unique` ON `legacy_record_assignments` (`source_type`,`source_id`,`suggested_project_id`);

CREATE INDEX `idx_legacy_assignment_inbox` ON `legacy_record_assignments` (`customer_group_id`,`status`,`id`);

CREATE TABLE `project_source_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`customer_group_id` integer NOT NULL,
	`source_type` text NOT NULL,
	`source_id` integer NOT NULL,
	`visibility` text DEFAULT 'project' NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`customer_group_id`) REFERENCES `customer_groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_source_unique` ON `project_source_links` (`project_id`,`source_type`,`source_id`);

CREATE INDEX `idx_project_source_lookup` ON `project_source_links` (`source_type`,`source_id`,`project_id`);

CREATE INDEX `idx_project_source_customer` ON `project_source_links` (`customer_group_id`,`id`);

CREATE TABLE `source_documents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`customer_group_id` integer NOT NULL,
	`source_type` text NOT NULL,
	`title` text NOT NULL,
	`summary` text,
	`content_text` text,
	`external_url` text,
	`original_file_name` text,
	`mime_type` text,
	`file_size` integer,
	`file_sha256` text,
	`storage_key` text,
	`visibility` text DEFAULT 'members' NOT NULL,
	`occurred_at` integer NOT NULL,
	`replaces_source_document_id` integer,
	`created_by` integer NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`archived_at` integer,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`customer_group_id`) REFERENCES `customer_groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_source_documents_project_time` ON `source_documents` (`project_id`,`occurred_at`,`id`);

CREATE INDEX `idx_source_documents_customer` ON `source_documents` (`customer_group_id`,`id`);

CREATE UNIQUE INDEX `idx_source_documents_project_hash` ON `source_documents` (`project_id`,`file_sha256`) WHERE "source_documents"."file_sha256" IS NOT NULL;

CREATE TABLE `source_document_extractions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_document_id` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`parser_type` text NOT NULL,
	`parser_version` text NOT NULL,
	`file_sha256` text,
	`content_text` text,
	`locator_json` text,
	`confidence` integer,
	`page_count` integer,
	`sheet_names_json` text,
	`character_count` integer DEFAULT 0 NOT NULL,
	`requires_review` integer DEFAULT 0 NOT NULL,
	`reviewed_by` integer,
	`reviewed_at` integer,
	`error_code` text,
	`error_message` text,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`source_document_id`) REFERENCES `source_documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_source_extractions_version` ON `source_document_extractions` (`source_document_id`,`version`);

CREATE INDEX `idx_source_extractions_status` ON `source_document_extractions` (`status`,`id`);

CREATE TABLE `project_ai_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`source_scope_json` text NOT NULL,
	`model` text NOT NULL,
	`prompt_version` text NOT NULL,
	`input_hash` text NOT NULL,
	`base_memory_revision` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`started_at` integer,
	`completed_at` integer,
	`error_message` text,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_ai_runs_input` ON `project_ai_runs` (`project_id`,`input_hash`,`prompt_version`);

CREATE INDEX `idx_project_ai_runs_status` ON `project_ai_runs` (`project_id`,`status`,`id`);

CREATE TABLE `project_ai_candidates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`ai_run_id` integer NOT NULL,
	`candidate_type` text NOT NULL,
	`operation_type` text DEFAULT 'create' NOT NULL,
	`target_entity_type` text,
	`target_entity_id` integer,
	`base_memory_revision` integer DEFAULT 0 NOT NULL,
	`candidate_key` text,
	`dependency_keys_json` text,
	`payload_version` integer DEFAULT 1 NOT NULL,
	`payload_json` text NOT NULL,
	`source_document_id` integer NOT NULL,
	`evidence_quote` text NOT NULL,
	`evidence_locator_json` text NOT NULL,
	`duplicate_of_type` text,
	`duplicate_of_id` integer,
	`dedupe_key` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`target_mode` text,
	`accepted_entity_type` text,
	`accepted_entity_id` integer,
	`reviewed_by` integer,
	`reviewed_at` integer,
	`review_reason` text,
	`version` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`ai_run_id`) REFERENCES `project_ai_runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_document_id`) REFERENCES `source_documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_ai_candidates_dedupe` ON `project_ai_candidates` (`dedupe_key`);

CREATE INDEX `idx_project_ai_candidates_inbox` ON `project_ai_candidates` (`project_id`,`status`,`candidate_type`,`id`);

CREATE TABLE `project_progress_updates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`title` text NOT NULL,
	`completed_items` text,
	`in_progress_items` text,
	`blockers` text,
	`next_steps` text,
	`occurred_at` integer NOT NULL,
	`source_document_id` integer,
	`origin` text DEFAULT 'manual' NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_document_id`) REFERENCES `source_documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_project_progress_project_time` ON `project_progress_updates` (`project_id`,`occurred_at`,`id`);

CREATE INDEX `idx_project_progress_source` ON `project_progress_updates` (`source_document_id`,`id`);

CREATE TABLE `project_stakeholders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`name` text NOT NULL,
	`title` text,
	`project_role` text,
	`concerns` text,
	`influence` text DEFAULT 'medium' NOT NULL,
	`attitude` text DEFAULT 'neutral' NOT NULL,
	`last_interaction_at` integer,
	`source_document_id` integer,
	`version` integer DEFAULT 0 NOT NULL,
	`archived_at` integer,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_document_id`) REFERENCES `source_documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_project_stakeholders_project` ON `project_stakeholders` (`project_id`,`archived_at`,`id`);

CREATE TABLE `project_risks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`code` text NOT NULL,
	`description` text NOT NULL,
	`impact` text,
	`likelihood` text DEFAULT 'medium' NOT NULL,
	`mitigation` text,
	`owner_user_id` integer,
	`status` text DEFAULT 'open' NOT NULL,
	`source_document_id` integer,
	`version` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_document_id`) REFERENCES `source_documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_risks_code` ON `project_risks` (`project_id`,`code`);

CREATE INDEX `idx_project_risks_status` ON `project_risks` (`project_id`,`status`,`id`);

CREATE TABLE `project_summaries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`memory_revision` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`summary_json` text,
	`evidence_json` text,
	`model` text NOT NULL,
	`prompt_version` text NOT NULL,
	`error_message` text,
	`created_by` integer,
	`created_at` integer,
	`completed_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_summaries_revision` ON `project_summaries` (`project_id`,`memory_revision`);

CREATE INDEX `idx_project_summaries_status` ON `project_summaries` (`project_id`,`status`,`id`);

CREATE TABLE `project_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`event_type` text NOT NULL,
	`title` text NOT NULL,
	`summary` text,
	`occurred_at` integer NOT NULL,
	`source_state` text DEFAULT 'human' NOT NULL,
	`target_type` text,
	`target_id` integer,
	`action_type` text,
	`importance` text,
	`batch_key` text,
	`metadata_json` text,
	`unique_key` text NOT NULL,
	`created_by` integer,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_events_unique_key` ON `project_events` (`unique_key`);

CREATE INDEX `idx_project_events_timeline` ON `project_events` (`project_id`,`occurred_at`,`id`);

CREATE INDEX `idx_project_events_type` ON `project_events` (`project_id`,`event_type`,`id`);

CREATE INDEX `idx_project_events_batch` ON `project_events` (`project_id`,`batch_key`);

CREATE TABLE `requirements` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`code` text NOT NULL,
	`title` text NOT NULL,
	`customer_statement` text,
	`business_value` text,
	`priority` text DEFAULT 'medium' NOT NULL,
	`status` text DEFAULT 'proposed' NOT NULL,
	`owner_user_id` integer,
	`confirmation_note` text,
	`confirmed_by` integer,
	`confirmed_at` integer,
	`rejection_reason` text,
	`version` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`confirmed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_requirements_project_code` ON `requirements` (`project_id`,`code`);

CREATE INDEX `idx_requirements_project_status` ON `requirements` (`project_id`,`status`,`id`);

CREATE TABLE `requirement_revisions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`requirement_id` integer NOT NULL,
	`revision` integer NOT NULL,
	`before_json` text NOT NULL,
	`after_json` text NOT NULL,
	`change_reason` text NOT NULL,
	`changed_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`changed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_requirement_revisions_number` ON `requirement_revisions` (`requirement_id`,`revision`);

CREATE INDEX `idx_requirement_revisions_requirement` ON `requirement_revisions` (`requirement_id`,`id`);

CREATE TABLE `project_plan_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`parent_id` integer,
	`item_type` text NOT NULL,
	`code` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`owner_user_id` integer,
	`assigned_by` integer,
	`assigned_at` integer,
	`priority` text DEFAULT 'medium' NOT NULL,
	`status` text DEFAULT 'not_started' NOT NULL,
	`progress` integer DEFAULT 0 NOT NULL,
	`planned_start_date` text,
	`planned_end_date` text,
	`actual_start_at` integer,
	`actual_end_at` integer,
	`estimated_days` integer,
	`expected_outcome` text,
	`actual_outcome` text,
	`dependency_note` text,
	`blocker_note` text,
	`notes` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_plan_code` ON `project_plan_items` (`project_id`,`code`);

CREATE INDEX `idx_project_plan_hierarchy` ON `project_plan_items` (`project_id`,`parent_id`,`sort_order`,`id`);

CREATE INDEX `idx_project_plan_owner_status` ON `project_plan_items` (`owner_user_id`,`status`,`id`);

CREATE TABLE `project_task_requirement_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`task_id` integer NOT NULL,
	`requirement_id` integer NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `project_plan_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_task_requirement_unique` ON `project_task_requirement_links` (`task_id`,`requirement_id`);

CREATE INDEX `idx_project_task_requirement_project` ON `project_task_requirement_links` (`project_id`,`requirement_id`,`task_id`);

CREATE TABLE `project_plan_item_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_id` integer NOT NULL,
	`event_type` text NOT NULL,
	`old_value_json` text,
	`new_value_json` text,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`item_id`) REFERENCES `project_plan_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_project_plan_events_item` ON `project_plan_item_events` (`item_id`,`id`);

CREATE TABLE `delivery_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`version_no` text NOT NULL,
	`name` text NOT NULL,
	`scope` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`owner_user_id` integer,
	`planned_release_date` text,
	`released_at` integer,
	`deployment_environment` text,
	`known_issues` text,
	`customer_feedback` text,
	`acceptance_conclusion` text,
	`accepted_at` integer,
	`version` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_delivery_versions_project_no` ON `delivery_versions` (`project_id`,`version_no`);

CREATE INDEX `idx_delivery_versions_project_status` ON `delivery_versions` (`project_id`,`status`,`id`);

CREATE TABLE `delivery_artifacts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`delivery_version_id` integer NOT NULL,
	`artifact_type` text NOT NULL,
	`name` text NOT NULL,
	`external_url` text,
	`description` text,
	`version` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`delivery_version_id`) REFERENCES `delivery_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_delivery_artifacts_version` ON `delivery_artifacts` (`delivery_version_id`,`id`);

CREATE TABLE `delivery_test_records` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`delivery_version_id` integer NOT NULL,
	`name` text NOT NULL,
	`test_type` text DEFAULT 'functional' NOT NULL,
	`scope` text,
	`environment` text,
	`passed_count` integer DEFAULT 0 NOT NULL,
	`failed_count` integer DEFAULT 0 NOT NULL,
	`conclusion` text,
	`executed_at` integer,
	`version` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`delivery_version_id`) REFERENCES `delivery_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_delivery_tests_version` ON `delivery_test_records` (`delivery_version_id`,`id`);

CREATE TABLE `delivery_requirement_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`delivery_version_id` integer NOT NULL,
	`requirement_id` integer NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`delivery_version_id`) REFERENCES `delivery_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_delivery_requirement_unique` ON `delivery_requirement_links` (`delivery_version_id`,`requirement_id`);

CREATE INDEX `idx_delivery_requirement_project` ON `delivery_requirement_links` (`project_id`,`requirement_id`);

CREATE TABLE `delivery_decision_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`delivery_version_id` integer NOT NULL,
	`decision_id` integer NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`delivery_version_id`) REFERENCES `delivery_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_delivery_decision_unique` ON `delivery_decision_links` (`delivery_version_id`,`decision_id`);

CREATE TABLE `delivery_task_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`delivery_version_id` integer NOT NULL,
	`task_id` integer NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`delivery_version_id`) REFERENCES `delivery_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `project_plan_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_delivery_task_unique` ON `delivery_task_links` (`delivery_version_id`,`task_id`);

CREATE TABLE `deployment_records` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`delivery_version_id` integer NOT NULL,
	`environment_type` text NOT NULL,
	`environment_name` text NOT NULL,
	`deployment_url` text,
	`revision` text,
	`status` text DEFAULT 'deployed' NOT NULL,
	`verification_conclusion` text,
	`rollback_revision` text,
	`deployed_at` integer NOT NULL,
	`deployed_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`delivery_version_id`) REFERENCES `delivery_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`deployed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_deployment_records_version` ON `deployment_records` (`delivery_version_id`,`deployed_at`,`id`);

CREATE TABLE `project_repositories` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`provider` text DEFAULT 'github' NOT NULL,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`default_branch` text DEFAULT 'main' NOT NULL,
	`directory_filter` text,
	`status` text DEFAULT 'active' NOT NULL,
	`last_synced_at` integer,
	`last_error` text,
	`version` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_project_repositories_unique` ON `project_repositories` (`project_id`,`provider`,`owner`,`name`);

CREATE TABLE `external_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`repository_id` integer NOT NULL,
	`external_id` text NOT NULL,
	`event_type` text NOT NULL,
	`title` text NOT NULL,
	`url` text,
	`author` text,
	`sha` text,
	`occurred_at` integer NOT NULL,
	`payload_json` text,
	`link_status` text DEFAULT 'unmatched' NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`repository_id`) REFERENCES `project_repositories`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_external_events_unique` ON `external_events` (`repository_id`,`external_id`);

CREATE INDEX `idx_external_events_inbox` ON `external_events` (`project_id`,`link_status`,`id`);

CREATE TABLE `github_event_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`external_event_id` integer NOT NULL,
	`target_type` text NOT NULL,
	`target_id` integer NOT NULL,
	`relation_type` text DEFAULT 'implements' NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`external_event_id`) REFERENCES `external_events`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_github_event_link_unique` ON `github_event_links` (`external_event_id`,`target_type`,`target_id`,`relation_type`);

CREATE TABLE `integration_sync_state` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repository_id` integer NOT NULL,
	`cursor` text,
	`status` text DEFAULT 'idle' NOT NULL,
	`last_error` text,
	`last_started_at` integer,
	`last_completed_at` integer,
	`version` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`repository_id`) REFERENCES `project_repositories`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_integration_sync_repository` ON `integration_sync_state` (`repository_id`);

CREATE TABLE `decisions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`code` text NOT NULL,
	`title` text NOT NULL,
	`background` text,
	`problem` text,
	`final_choice` text,
	`rationale` text,
	`status` text DEFAULT 'proposed' NOT NULL,
	`confirmation_note` text,
	`confirmed_by` integer,
	`confirmed_at` integer,
	`superseded_by_decision_id` integer,
	`terminal_reason` text,
	`version` integer DEFAULT 0 NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`confirmed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_decisions_project_code` ON `decisions` (`project_id`,`code`);

CREATE INDEX `idx_decisions_project_status` ON `decisions` (`project_id`,`status`,`id`);

CREATE TABLE `decision_options` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`decision_id` integer NOT NULL,
	`title` text NOT NULL,
	`pros` text,
	`cons` text,
	`cost` text,
	`risk` text,
	`selected` integer DEFAULT 0 NOT NULL,
	`rejection_reason` text,
	`version` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_decision_options_decision` ON `decision_options` (`decision_id`,`id`);

CREATE TABLE `evidence_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` integer NOT NULL,
	`source_document_id` integer NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_document_id`) REFERENCES `source_documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_evidence_links_unique` ON `evidence_links` (`entity_type`,`entity_id`,`source_document_id`);

CREATE INDEX `idx_evidence_links_project` ON `evidence_links` (`project_id`,`entity_type`,`entity_id`);

CREATE TABLE `poc_scenarios` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`name` text NOT NULL,
	`goal` text,
	`success_criteria` text DEFAULT '[]' NOT NULL,
	`steps` text DEFAULT '[]' NOT NULL,
	`key_points` text DEFAULT '[]' NOT NULL,
	`likely_questions` text DEFAULT '[]' NOT NULL,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `pain_points` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`pain` text NOT NULL,
	`impact` text,
	`urgency` text DEFAULT 'medium' NOT NULL,
	`evidence_quote` text,
	`evidence_conclusion` text,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `ai_opportunities` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`scenario` text NOT NULL,
	`type` text DEFAULT 'explicit' NOT NULL,
	`priority` text DEFAULT 'P1' NOT NULL,
	`value` text,
	`difficulty` text,
	`risk` text,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `talk_tracks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`scene` text,
	`script` text NOT NULL,
	`type` text DEFAULT 'value_guidance' NOT NULL,
	`intent` text,
	`risk` text,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `faq_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`question` text NOT NULL,
	`answer` text NOT NULL,
	`risk` text DEFAULT 'low' NOT NULL,
	`needs_internal_confirmation` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `risk_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`risk` text NOT NULL,
	`level` text DEFAULT 'medium' NOT NULL,
	`category` text DEFAULT 'general' NOT NULL,
	`mitigation` text,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `stakeholders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`role` text NOT NULL,
	`speaker` text,
	`influence` text DEFAULT 'medium' NOT NULL,
	`attitude` text,
	`concerns` text DEFAULT '[]' NOT NULL,
	`evidence_quote` text,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `open_questions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`question` text NOT NULL,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `generate_tasks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`progress` integer DEFAULT 0 NOT NULL,
	`step` text DEFAULT 'idle' NOT NULL,
	`result_json` text,
	`error_msg` text,
	`transcript_text` text,
	`raw_response` text,
	`customer_name` text,
	`customer_industry` text,
	`visit_number` integer,
	`visit_purpose` text,
	`participants` text,
	`started_at` integer,
	`completed_at` integer
);


CREATE TABLE `stages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`order` integer DEFAULT 0 NOT NULL,
	`color` text DEFAULT '#94a3b8' NOT NULL,
	`is_default` integer DEFAULT 0 NOT NULL,
	`stage_type` text DEFAULT 'opportunity' NOT NULL,
	`created_at` integer
);


CREATE TABLE `customer_stage_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`from_stage_id` integer,
	`to_stage_id` integer NOT NULL,
	`changed_at` integer,
	`changed_by` integer,
	`note` text
);


CREATE TABLE `weekly_progress` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`project_id` integer,
	`week_start` text NOT NULL,
	`customer_dynamic` text,
	`our_action` text,
	`next_plan` text,
	`blockers` text,
	`resolution` text,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `fde_staff` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`role` text DEFAULT '初级FDE' NOT NULL,
	`expertise` text DEFAULT '[]',
	`status` text DEFAULT '在岗' NOT NULL,
	`phone` text,
	`email` text,
	`entry_date` text,
	`remark` text,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `fde_staff_projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`staff_id` integer NOT NULL,
	`customer_id` integer NOT NULL,
	`role_in_project` text DEFAULT '协助' NOT NULL,
	`project_content` text,
	`start_date` text,
	`end_date` text,
	`status` text DEFAULT '进行中' NOT NULL,
	`created_at` integer
);


CREATE TABLE `milestones` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`customer_group_id` integer,
	`project_id` integer,
	`type` text DEFAULT 'milestone' NOT NULL,
	`title` text NOT NULL,
	`date` text NOT NULL,
	`status` text DEFAULT 'upcoming' NOT NULL,
	`note` text,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `weekly_reports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`week_start` text NOT NULL,
	`title` text,
	`content` text NOT NULL,
	`raw_content` text,
	`aggregated_data` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`created_by` integer,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `transcripts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`content` text NOT NULL,
	`segments_json` text,
	`source` text DEFAULT 'upload' NOT NULL,
	`created_at` integer
);


CREATE UNIQUE INDEX `transcripts_customer_id_unique` ON `transcripts` (`customer_id`);

CREATE TABLE `action_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_group_id` integer NOT NULL,
	`project_id` integer,
	`source_visit_id` integer NOT NULL,
	`source_summary_id` integer,
	`fingerprint` text NOT NULL,
	`content` text NOT NULL,
	`owner` text NOT NULL,
	`due_date` text,
	`assignee_user_id` integer,
	`assigned_by` integer,
	`assigned_at` integer,
	`priority` text DEFAULT 'normal' NOT NULL,
	`notes` text,
	`source_type` text DEFAULT 'visit_commitment' NOT NULL,
	`source_ref_id` integer,
	`created_by` integer,
	`completed_at` integer,
	`version` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`status_source` text DEFAULT 'ai' NOT NULL,
	`proposed_status` text,
	`proposed_evidence` text,
	`proposed_assignee_role` text,
	`proposed_priority` text,
	`assignment_proposal_reason` text,
	`proposal_summary_id` integer,
	`confirmed_by` integer,
	`confirmed_at` integer,
	`evidence_quote` text,
	`evidence_start` integer,
	`evidence_end` integer,
	`created_at` integer,
	`updated_at` integer
);


CREATE UNIQUE INDEX `action_items_fingerprint_unique` ON `action_items` (`fingerprint`);

CREATE TABLE `business_state_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_group_id` integer NOT NULL,
	`from_state` text NOT NULL,
	`to_state` text NOT NULL,
	`from_stage_id` integer,
	`to_stage_id` integer,
	`changed_by` integer NOT NULL,
	`note` text,
	`created_at` integer
);


CREATE TABLE `group_role_assignments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_group_id` integer NOT NULL,
	`role` text NOT NULL,
	`user_id` integer NOT NULL,
	`updated_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer
);


CREATE TABLE `action_item_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`action_item_id` integer NOT NULL,
	`event_type` text NOT NULL,
	`old_value_json` text,
	`new_value_json` text,
	`created_by` integer NOT NULL,
	`created_at` integer
);


CREATE TABLE `extraction_candidates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`candidate_type` text NOT NULL,
	`operation` text NOT NULL,
	`customer_group_id` integer NOT NULL,
	`source_visit_id` integer NOT NULL,
	`source_summary_id` integer NOT NULL,
	`target_entity_id` integer,
	`payload_version` integer NOT NULL,
	`payload_json` text NOT NULL,
	`evidence_quote` text NOT NULL,
	`evidence_start` integer,
	`evidence_end` integer,
	`dedupe_key` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`model` text NOT NULL,
	`prompt_version` text NOT NULL,
	`reviewed_by` integer,
	`reviewed_at` integer,
	`review_reason` text,
	`accepted_entity_type` text,
	`accepted_entity_id` integer,
	`version` integer DEFAULT 0 NOT NULL,
	`created_at` integer,
	`updated_at` integer
);


CREATE UNIQUE INDEX `idx_extraction_candidates_dedupe` ON `extraction_candidates` (`dedupe_key`);

CREATE INDEX `idx_extraction_candidates_inbox` ON `extraction_candidates` (`customer_group_id`,`status`,`id`);

CREATE INDEX `idx_extraction_candidates_visit` ON `extraction_candidates` (`source_visit_id`,`status`,`id`);

CREATE TABLE `audit_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`actor_user_id` integer,
	`entity_type` text NOT NULL,
	`entity_id` integer NOT NULL,
	`action` text NOT NULL,
	`before_json` text,
	`after_json` text,
	`source` text DEFAULT 'human' NOT NULL,
	`created_at` integer
);


CREATE TABLE `domain_outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`event_type` text NOT NULL,
	`aggregate_type` text NOT NULL,
	`aggregate_id` integer NOT NULL,
	`aggregate_version` integer NOT NULL,
	`unique_key` text NOT NULL,
	`payload_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 8 NOT NULL,
	`available_at` integer,
	`locked_at` integer,
	`run_token` text,
	`last_error` text,
	`processed_at` integer,
	`created_at` integer,
	`updated_at` integer
);


CREATE UNIQUE INDEX `idx_domain_outbox_unique_key` ON `domain_outbox` (`unique_key`);

CREATE INDEX `idx_domain_outbox_claim` ON `domain_outbox` (`status`,`available_at`,`id`);

CREATE INDEX `idx_domain_outbox_aggregate` ON `domain_outbox` (`aggregate_type`,`aggregate_id`,`aggregate_version`);

CREATE TABLE `background_jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_type` text NOT NULL,
	`business_key` text NOT NULL,
	`payload_json` text NOT NULL,
	`result_json` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`progress` integer DEFAULT 0 NOT NULL,
	`step` text DEFAULT 'queued' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 5 NOT NULL,
	`available_at` integer,
	`locked_at` integer,
	`run_token` text,
	`last_error` text,
	`created_by` integer,
	`completed_at` integer,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_background_jobs_business_key` ON `background_jobs` (`business_key`);

CREATE INDEX `idx_background_jobs_claim` ON `background_jobs` (`status`,`available_at`,`id`);

CREATE INDEX `idx_background_jobs_type_status` ON `background_jobs` (`job_type`,`status`,`id`);

CREATE TABLE `knowledge_chunks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_key` text NOT NULL,
	`source_type` text NOT NULL,
	`source_id` integer NOT NULL,
	`chunk_index` integer DEFAULT 0 NOT NULL,
	`customer_group_id` integer,
	`customer_id` integer,
	`customer_name` text,
	`title` text NOT NULL,
	`content` text NOT NULL,
	`content_hash` text NOT NULL,
	`source_updated_at` integer,
	`indexed_at` integer,
	`visibility` text DEFAULT 'internal' NOT NULL
);


CREATE UNIQUE INDEX `knowledge_chunks_source_key_unique` ON `knowledge_chunks` (`source_key`);

CREATE TABLE `visit_summaries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`is_current` integer DEFAULT 1 NOT NULL,
	`summary_json` text NOT NULL,
	`delta_json` text,
	`prompt_version` text NOT NULL,
	`model` text NOT NULL,
	`input_hash` text NOT NULL,
	`stale` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'done' NOT NULL,
	`error_msg` text,
	`confirm_state` text DEFAULT 'ai_generated' NOT NULL,
	`created_at` integer
);


CREATE TABLE `visit_briefs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_group_id` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`is_current` integer DEFAULT 1 NOT NULL,
	`brief_json` text NOT NULL,
	`notes` text,
	`prompt_version` text NOT NULL,
	`model` text NOT NULL,
	`status` text DEFAULT 'done' NOT NULL,
	`error_msg` text,
	`created_at` integer
);


CREATE TABLE `analysis_tasks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`customer_id` integer,
	`customer_group_id` integer,
	`status` text DEFAULT 'pending' NOT NULL,
	`progress` integer DEFAULT 0 NOT NULL,
	`step` text DEFAULT 'idle' NOT NULL,
	`result_id` integer,
	`error_msg` text,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`created_by` integer,
	`version` integer DEFAULT 0 NOT NULL,
	`started_at` integer,
	`completed_at` integer,
	`updated_at` integer
);


CREATE TABLE `quote_price_books` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`version` integer NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`currency` text DEFAULT 'CNY' NOT NULL,
	`rules_json` text NOT NULL,
	`content_hash` text NOT NULL,
	`note` text,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`activated_at` integer,
	`retired_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_quote_price_books_name_version` ON `quote_price_books` (`name`,`version`);

CREATE INDEX `idx_quote_price_books_status` ON `quote_price_books` (`status`,`id`);

CREATE TABLE `quotes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quote_no` text NOT NULL,
	`title` text NOT NULL,
	`customer_name` text NOT NULL,
	`customer_group_id` integer,
	`project_id` integer,
	`owner_user_id` integer NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`currency` text DEFAULT 'CNY' NOT NULL,
	`presentation_json` text,
	`current_revision_no` integer DEFAULT 0 NOT NULL,
	`total_cents` integer DEFAULT 0 NOT NULL,
	`deleted_at` integer,
	`deleted_by` integer,
	`deleted_from_status` text,
	`created_by` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`deleted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `quotes_quote_no_unique` ON `quotes` (`quote_no`);

CREATE INDEX `idx_quotes_owner` ON `quotes` (`owner_user_id`,`id`);

CREATE INDEX `idx_quotes_status` ON `quotes` (`status`,`id`);

CREATE INDEX `idx_quotes_deleted` ON `quotes` (`deleted_at`,`id`);

CREATE TABLE `quote_revisions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quote_id` integer NOT NULL,
	`revision_no` integer NOT NULL,
	`price_book_id` integer NOT NULL,
	`price_book_version` integer NOT NULL,
	`price_book_hash` text NOT NULL,
	`pricing_version` text NOT NULL,
	`input_json` text NOT NULL,
	`breakdown_json` text NOT NULL,
	`subtotal_cents` integer NOT NULL,
	`discount_cents` integer NOT NULL,
	`tax_cents` integer NOT NULL,
	`total_cents` integer NOT NULL,
	`content_hash` text NOT NULL,
	`change_note` text,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`quote_id`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`price_book_id`) REFERENCES `quote_price_books`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE UNIQUE INDEX `idx_quote_revisions_no` ON `quote_revisions` (`quote_id`,`revision_no`);

CREATE INDEX `idx_quote_revisions_created` ON `quote_revisions` (`quote_id`,`created_at`);

CREATE TABLE `quote_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quote_id` integer NOT NULL,
	`revision_no` integer,
	`event_type` text NOT NULL,
	`summary` text NOT NULL,
	`metadata_json` text,
	`actor_user_id` integer,
	`created_at` integer,
	FOREIGN KEY (`quote_id`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_quote_events_timeline` ON `quote_events` (`quote_id`,`id`);

CREATE TABLE `quote_memory_notes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quote_id` integer NOT NULL,
	`revision_no` integer,
	`kind` text NOT NULL,
	`content` text NOT NULL,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`quote_id`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_quote_memory_quote` ON `quote_memory_notes` (`quote_id`,`id`);

CREATE TABLE `quote_retro_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project` text NOT NULL,
	`quoted_days` real NOT NULL,
	`actual_days` real NOT NULL,
	`note` text,
	`created_by` integer NOT NULL,
	`created_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);


CREATE INDEX `idx_quote_retro_created` ON `quote_retro_samples` (`created_at`);

CREATE TABLE `quote_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer
);
