CREATE TABLE `self_assessments` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`usage_ids` text NOT NULL,
	`rating` text NOT NULL,
	`at` text NOT NULL
);
