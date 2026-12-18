CREATE TABLE `conversation_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `conversations` ADD `settings` text;