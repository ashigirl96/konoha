ALTER TABLE `knowledge_items` ADD `edited_fields` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `knowledge_items` ADD `retracted_corrections` text DEFAULT '[]' NOT NULL;