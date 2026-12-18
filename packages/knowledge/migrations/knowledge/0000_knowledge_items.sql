CREATE TABLE `knowledge_items` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`headword` text NOT NULL,
	`meaning` text NOT NULL,
	`examples` text NOT NULL,
	`corrections` text NOT NULL,
	`sources` text NOT NULL
);
