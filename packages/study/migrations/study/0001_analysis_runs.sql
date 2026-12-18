CREATE TABLE `analysis_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`note_version` integer NOT NULL,
	`input` text NOT NULL,
	`status` text NOT NULL,
	`summary` text,
	`error` text,
	FOREIGN KEY (`session_id`) REFERENCES `study_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
