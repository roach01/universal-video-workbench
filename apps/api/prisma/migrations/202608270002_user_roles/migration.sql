ALTER TABLE `User` ADD COLUMN `role` ENUM('ADMIN', 'USER') NOT NULL DEFAULT 'USER';

UPDATE `User`
SET `role` = 'ADMIN'
WHERE `id` = (
  SELECT `first_user`.`id`
  FROM (SELECT `id` FROM `User` ORDER BY `createdAt` ASC, `id` ASC LIMIT 1) AS `first_user`
);
