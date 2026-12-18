CREATE TABLE `section_starts` (
	`connection_id` text NOT NULL,
	`event_id` text NOT NULL,
	`section` text NOT NULL,
	`start_ms` integer NOT NULL,
	PRIMARY KEY(`connection_id`, `event_id`),
	FOREIGN KEY (`connection_id`) REFERENCES `live_connections`(`id`) ON UPDATE no action ON DELETE no action
);
