CREATE TABLE `collection_diagnostics` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`fingerprint` text NOT NULL UNIQUE,
	`identity_hash` text NOT NULL,
	`run_id` text NOT NULL,
	`kind` text NOT NULL,
	`source` text NOT NULL,
	`phase` text NOT NULL,
	`reason` text NOT NULL,
	`first_hit` integer NOT NULL,
	`last_hit` integer NOT NULL,
	`last_evaluation` integer,
	`hits` integer NOT NULL,
	`evidence` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `collection_diagnostics_run_idx` ON `collection_diagnostics` (`run_id`,`id`);--> statement-breakpoint
CREATE INDEX `collection_diagnostics_reason_idx` ON `collection_diagnostics` (`reason`,`id`);--> statement-breakpoint
CREATE INDEX `collection_diagnostics_retention_idx` ON `collection_diagnostics` (`last_hit`,`id`);--> statement-breakpoint
CREATE INDEX `collection_diagnostics_identity_idx` ON `collection_diagnostics` (`identity_hash`,`last_evaluation`);