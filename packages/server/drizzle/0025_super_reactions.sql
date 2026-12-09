ALTER TABLE `dm_reactions` ADD `burst` integer DEFAULT false NOT NULL;--> statement-breakpoint
DELETE FROM `dm_reactions` WHERE `rowid` NOT IN (SELECT MIN(`rowid`) FROM `dm_reactions` GROUP BY `dm_message_id`, `user_id`, `emoji`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_dm_reactions_message_user_emoji` ON `dm_reactions` (`dm_message_id`,`user_id`,`emoji`);--> statement-breakpoint
ALTER TABLE `reactions` ADD `burst` integer DEFAULT false NOT NULL;--> statement-breakpoint
DELETE FROM `reactions` WHERE `rowid` NOT IN (SELECT MIN(`rowid`) FROM `reactions` GROUP BY `message_id`, `user_id`, `emoji`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_reactions_message_user_emoji` ON `reactions` (`message_id`,`user_id`,`emoji`);
