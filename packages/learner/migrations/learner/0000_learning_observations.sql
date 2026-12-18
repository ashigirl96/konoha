CREATE TABLE `learning_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`date` text NOT NULL,
	`session_id` text NOT NULL,
	`usage_id` text,
	`section` text,
	`outcome` text NOT NULL,
	`support` text NOT NULL,
	`retry_of_id` text,
	`intent` text,
	`scene` text,
	`sources` text NOT NULL,
	FOREIGN KEY (`retry_of_id`) REFERENCES `learning_observations`(`id`) ON UPDATE no action ON DELETE no action
);
