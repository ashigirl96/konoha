CREATE TABLE `knowledge_item_usages` (
	`item_id` text NOT NULL,
	`usage_id` text NOT NULL,
	PRIMARY KEY(`item_id`, `usage_id`),
	FOREIGN KEY (`item_id`) REFERENCES `knowledge_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`usage_id`) REFERENCES `usages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `usages` (
	`id` text PRIMARY KEY NOT NULL,
	`pattern` text NOT NULL,
	`meaning` text NOT NULL
);
