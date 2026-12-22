ALTER TABLE `job_archive` ADD `auto` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `purged_jobs` ADD `url` text;