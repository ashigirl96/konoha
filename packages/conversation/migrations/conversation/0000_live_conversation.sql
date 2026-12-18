CREATE TABLE `conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`study_session_id` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_study_session_id_unique` ON `conversations` (`study_session_id`);--> statement-breakpoint
CREATE TABLE `live_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`live_session_id` text NOT NULL,
	`connected_at` text NOT NULL,
	`closed_confirmed_at` text,
	`ended_at` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `transcript_fragments` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`connection_id` text NOT NULL,
	`event_id` text NOT NULL,
	`type` text NOT NULL,
	`delta` text NOT NULL,
	`start_ms` integer NOT NULL,
	`end_ms` integer NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `live_connections`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `transcript_fragments_connection_id_event_id_unique` ON `transcript_fragments` (`connection_id`,`event_id`);