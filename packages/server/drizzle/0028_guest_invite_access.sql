ALTER TABLE `users` ADD `is_guest` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `spaces` ADD `allow_guest_join` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `invite_links` ADD `allow_guest` integer DEFAULT 0 NOT NULL;
