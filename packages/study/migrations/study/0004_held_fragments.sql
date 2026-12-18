CREATE TABLE `held_fragments` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`excerpt` text NOT NULL,
	`reason` text NOT NULL,
	`sources` text NOT NULL,
	`settled_by_run_id` text,
	FOREIGN KEY (`run_id`) REFERENCES `analysis_runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`settled_by_run_id`) REFERENCES `analysis_runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `analysis_runs` ADD `reanalyzes` text;