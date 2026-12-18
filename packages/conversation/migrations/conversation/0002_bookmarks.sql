CREATE TABLE `bookmarks` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`event_id` text NOT NULL,
	`method` text NOT NULL,
	`created_at` text NOT NULL,
	`removed_at` text,
	FOREIGN KEY (`connection_id`) REFERENCES `live_connections`(`id`) ON UPDATE no action ON DELETE no action
);
