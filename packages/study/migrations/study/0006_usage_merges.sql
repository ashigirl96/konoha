CREATE TABLE `usage_merges` (
	`id` text PRIMARY KEY NOT NULL,
	`from_usage_id` text NOT NULL,
	`into_usage_id` text NOT NULL,
	`items` text NOT NULL,
	`history` text NOT NULL,
	`merged_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `usage_splits` (
	`from_usage_id` text NOT NULL,
	`into_usage_id` text NOT NULL,
	PRIMARY KEY(`from_usage_id`, `into_usage_id`)
);
