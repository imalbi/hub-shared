CREATE TABLE `recap_state` (
	`id` integer PRIMARY KEY,
	`last_recap_at` integer
);
--> statement-breakpoint
ALTER TABLE `mail_checked` ADD `link_url` text;--> statement-breakpoint
ALTER TABLE `mail_proposals` ADD `undo_data` text;