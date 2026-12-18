CREATE TABLE `practice_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`edited` integer NOT NULL,
	`based_on` text,
	`themes` text NOT NULL,
	`excluded` text NOT NULL,
	`chat` text NOT NULL,
	`practice` text,
	`discarded_at` text
);
--> statement-breakpoint
ALTER TABLE `study_sessions` ADD `practice_plan_id` text;