CREATE TABLE `space_event_rsvps` (
	`event_id` text NOT NULL,
	`user_id` text NOT NULL,
	`status` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `space_events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_space_event_rsvps_event_id_user_id` ON `space_event_rsvps` (`event_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `idx_space_event_rsvps_user_id` ON `space_event_rsvps` (`user_id`);--> statement-breakpoint
CREATE TABLE `space_events` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`starts_at` integer NOT NULL,
	`ends_at` integer,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`cancelled_at` integer,
	`reminded_soon_at` integer,
	`reminded_start_at` integer,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_space_events_space_id_starts_at` ON `space_events` (`space_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `idx_space_events_channel_id` ON `space_events` (`channel_id`);--> statement-breakpoint
CREATE INDEX `idx_space_events_starts_at` ON `space_events` (`starts_at`);