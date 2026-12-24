CREATE TABLE `exam_sessions` (
	`position` integer PRIMARY KEY AUTOINCREMENT,
	`id` text NOT NULL UNIQUE,
	`plan_id` text NOT NULL,
	`subject_id` text NOT NULL,
	`subject_name` text NOT NULL,
	`questions` integer NOT NULL,
	`queue` text NOT NULL,
	`cursor` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`problem` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `exam_turns` (
	`position` integer PRIMARY KEY AUTOINCREMENT,
	`id` text NOT NULL UNIQUE,
	`session_id` text NOT NULL,
	`number` integer NOT NULL,
	`follow_up` integer NOT NULL,
	`pages` text NOT NULL,
	`question` text NOT NULL,
	`points` text NOT NULL,
	`quote` text NOT NULL,
	`page` integer NOT NULL,
	`answer` text,
	`judgment` text,
	`error_id` text,
	`asked_at` integer NOT NULL
);
