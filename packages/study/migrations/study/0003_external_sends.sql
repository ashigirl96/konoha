CREATE TABLE `external_sends` (
	`id` text PRIMARY KEY NOT NULL,
	`sent_at` text NOT NULL,
	`destination` text NOT NULL,
	`scope` text NOT NULL
);
