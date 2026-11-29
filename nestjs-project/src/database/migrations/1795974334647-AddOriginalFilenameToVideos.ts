import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOriginalFilenameToVideos1795974334647 implements MigrationInterface {
  name = 'AddOriginalFilenameToVideos1795974334647';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" ADD "original_filename" character varying(255)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" DROP COLUMN "original_filename"`,
    );
  }
}
